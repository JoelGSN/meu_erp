import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-faturamento-334-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let estoque;
let reservas;
let vendas;
let contasReceber;
let tokenDono;
let usuarioDono;
let tokenVendedorSemFat;
let tokenFaturista;
let clienteId;
let prodId;
let depId;
let condVistaId;
let condPrazo15Id;
let condMultiId;

async function req(url, { method = 'GET', body, session = tokenDono } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers['x-session-token'] = session;
  const response = await fetchOriginal(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function somarDiasIso(iso, dias) {
  const [a, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + Number(dias || 0))).toISOString().slice(0, 10);
}

async function criarEConfirmarPedido({ quantidade = '4', valorUnitarioCentavos = 2500, descontoCentavos = 1000, condId = condVistaId, cliId = clienteId } = {}) {
  await req(`/api/cadastros/margens-lucro/${prodId}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: valorUnitarioCentavos },
  });
  const p = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId: cliId,
      condicaoPagamentoId: condId,
      descontoCentavos,
      itens: [{ produtoId: prodId, quantidade, valorUnitarioCentavos }],
    },
  })).data.pedido;
  const conf = await req(`/api/vendas/pedidos/${p.id}/confirmar`, { method: 'POST' });
  assert.equal(conf.response.status, 200);
  return conf.data.pedido;
}

before(async () => {
  db = await import('../src/core/db.js');
  await db.aplicarMigracoesTeste();
  outbox = await import('../src/core/outbox.js');
  estoque = await import('../src/estoque/estoque.js');
  reservas = await import('../src/estoque/reservas.js');
  vendas = await import('../src/vendas/vendas.js');
  contasReceber = await import('../src/financeiro/contasReceber.js');

  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_fat334', nomeExibicao: 'Dono 334', senha },
  });
  const l = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_fat334', senha },
  });
  tokenDono = l.data.tokenSessao;
  usuarioDono = l.data.usuario;

  // Usuário sem permissão vendas.pedido.faturar
  const uSem = (await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'vend_sem_fat', nomeExibicao: 'Vendedor Sem Faturar', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  })).data.usuario;
  await req(`/api/opcoes/rbac/usuarios/${uSem.id}/governanca`, {
    method: 'PUT',
    body: {
      perfisIds: [],
      excecoes: [{ permissaoCodigo: 'vendas.pedido.visualizar', tipo: 'CONCEDER' }],
      senhaConfirmacao: senha,
    },
  });
  tokenVendedorSemFat = (await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'vend_sem_fat', senha },
  })).data.tokenSessao;

  // Usuário com permissão vendas.pedido.faturar
  const uFat = (await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'faturista_334', nomeExibicao: 'Faturista 334', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  })).data.usuario;
  await req(`/api/opcoes/rbac/usuarios/${uFat.id}/governanca`, {
    method: 'PUT',
    body: {
      perfisIds: [],
      excecoes: [{ permissaoCodigo: 'vendas.pedido.faturar', tipo: 'CONCEDER' }],
      senhaConfirmacao: senha,
    },
  });
  tokenFaturista = (await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'faturista_334', senha },
  })).data.tokenSessao;

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente Faturamento 334', nomeSistema: 'Cliente Fat 334' },
  })).data.cliente.id;

  prodId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod Fat 334', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;

  depId = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito Fat 334' },
  })).data.deposito.id;

  condVistaId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'Vista Fat 334', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;

  condPrazo15Id = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: '15D Fat 334', tipo: 'PRAZO', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 15 },
  })).data.condicao.id;

  condMultiId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: '2x Fat 334', tipo: 'PRAZO', quantidadeParcelas: 2, intervaloDias: 30, primeiroVencimentoDias: 30 },
  })).data.condicao.id;

  await estoque.registrarMovimentacaoEstoque(prodId, {
    operacaoId: crypto.randomUUID(),
    tipo: 'ENTRADA',
    quantidade: '100',
    depositoId: depId,
    motivo: 'Saldo inicial 334',
  }, usuarioDono);
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 3.3.4: RBAC, elegibilidade, validações comerciais/reservas, faturamento completo, idempotência e concorrência', async () => {
  await req(`/api/cadastros/margens-lucro/${prodId}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 1000 },
  });
  const pedAberto = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condVistaId, itens: [{ produtoId: prodId, quantidade: '2', valorUnitarioCentavos: 1000 }] },
  })).data.pedido;

  // 1. RBAC: usuário sem vendas.pedido.faturar recebe 403 (HTTP e serviço)
  const r403 = await req(`/api/vendas/pedidos/${pedAberto.id}/faturar`, { method: 'POST', session: tokenVendedorSemFat });
  assert.equal(r403.response.status, 403);
  await assert.rejects(() => vendas.faturarPedidoVenda(pedAberto.id, {}, { id: 'x', username: 'x' }), (e) => e.status === 403);

  // 3. Pedido inexistente -> 404
  const r404 = await req(`/api/vendas/pedidos/${crypto.randomUUID()}/faturar`, { method: 'POST', session: tokenFaturista });
  assert.equal(r404.response.status, 404);

  // 4. Pedido ABERTO -> 409
  const rAberto = await req(`/api/vendas/pedidos/${pedAberto.id}/faturar`, { method: 'POST', session: tokenFaturista });
  assert.equal(rAberto.response.status, 409);

  // 5. Pedido CANCELADO -> 409
  await req(`/api/vendas/pedidos/${pedAberto.id}/cancelar`, { method: 'POST', body: { justificativa: 'Cancelamento teste 334' } });
  const rCanc = await req(`/api/vendas/pedidos/${pedAberto.id}/faturar`, { method: 'POST', session: tokenFaturista });
  assert.equal(rCanc.response.status, 409);

  // 7. Cliente inativo -> 409
  const cliInatId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '11144477735', nomeCompleto: 'Cliente Inat 334', nomeSistema: 'Cli Inat 334' },
  })).data.cliente.id;
  const pedCliInat = await criarEConfirmarPedido({ cliId: cliInatId, quantidade: '2', descontoCentavos: 0 });
  await reservas.criarReservaEstoque({ pedidoId: pedCliInat.id, pedidoItemId: pedCliInat.itens[0].id, depositoId: depId, quantidade: '2' });
  await db.run('UPDATE clientes SET ativo = 0 WHERE id = ?', [cliInatId]);
  assert.equal((await req(`/api/vendas/pedidos/${pedCliInat.id}/faturar`, { method: 'POST' })).response.status, 409);

  // 8 & 9. Valor total zero e negativo -> 409
  const pedZero = await criarEConfirmarPedido({ quantidade: '2', valorUnitarioCentavos: 1000, descontoCentavos: 2000 });
  await reservas.criarReservaEstoque({ pedidoId: pedZero.id, pedidoItemId: pedZero.itens[0].id, depositoId: depId, quantidade: '2' });
  assert.equal((await req(`/api/vendas/pedidos/${pedZero.id}/faturar`, { method: 'POST' })).response.status, 409);
  await db.run('PRAGMA ignore_check_constraints = ON');
  await db.run('UPDATE pedidos_venda SET valor_total_centavos = -100 WHERE id = ?', [pedZero.id]);
  await db.run('PRAGMA ignore_check_constraints = OFF');
  assert.equal((await req(`/api/vendas/pedidos/${pedZero.id}/faturar`, { method: 'POST' })).response.status, 409);
  await db.run('UPDATE pedidos_venda SET valor_total_centavos = 0 WHERE id = ?', [pedZero.id]);

  // 11. Condição INATIVA -> 409
  const condInatId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'Cond Inat 334', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;
  const pedCondInat = await criarEConfirmarPedido({ condId: condInatId, quantidade: '2', descontoCentavos: 0 });
  await reservas.criarReservaEstoque({ pedidoId: pedCondInat.id, pedidoItemId: pedCondInat.itens[0].id, depositoId: depId, quantidade: '2' });
  await db.run("UPDATE condicoes_pagamento SET status = 'INATIVA' WHERE id = ?", [condInatId]);
  assert.equal((await req(`/api/vendas/pedidos/${pedCondInat.id}/faturar`, { method: 'POST' })).response.status, 409);

  // 12. Condição com vencimentos_json inconsistente -> 409 (parcelamento válido habilitado na Fase 3.5)
  const pedMulti = await criarEConfirmarPedido({ condId: condMultiId, quantidade: '2', descontoCentavos: 0 });
  await reservas.criarReservaEstoque({ pedidoId: pedMulti.id, pedidoItemId: pedMulti.itens[0].id, depositoId: depId, quantidade: '2' });
  await db.run("UPDATE condicoes_pagamento SET vencimentos_json = '[30]' WHERE id = ?", [condMultiId]);
  assert.equal((await req(`/api/vendas/pedidos/${pedMulti.id}/faturar`, { method: 'POST' })).response.status, 409);

  // 14, 15, 16. Reserva inexistente, parcial e superior -> 409
  const pedRes = await criarEConfirmarPedido({ quantidade: '5', descontoCentavos: 0 });
  assert.equal((await req(`/api/vendas/pedidos/${pedRes.id}/faturar`, { method: 'POST' })).response.status, 409); // inexistente
  const rParc = await reservas.criarReservaEstoque({ pedidoId: pedRes.id, pedidoItemId: pedRes.itens[0].id, depositoId: depId, quantidade: '3' });
  assert.equal((await req(`/api/vendas/pedidos/${pedRes.id}/faturar`, { method: 'POST' })).response.status, 409); // parcial
  await db.run('UPDATE estoque_reservas SET quantidade_micros = 6000000 WHERE id = ?', [rParc.id]);
  assert.equal((await req(`/api/vendas/pedidos/${pedRes.id}/faturar`, { method: 'POST' })).response.status, 409); // superior
  await db.run('UPDATE estoque_reservas SET quantidade_micros = 3000000 WHERE id = ?', [rParc.id]);
  await reservas.liberarReservaEstoque(rParc.id);

  // 21..33. Faturamento válido (condição 15 dias, valor bruto 10000 - desconto 1000 = 9000 centavos, 4 UN)
  const pedOk = await criarEConfirmarPedido({ quantidade: '4', valorUnitarioCentavos: 2500, descontoCentavos: 1000, condId: condPrazo15Id });
  const rOk = await reservas.criarReservaEstoque({ pedidoId: pedOk.id, pedidoItemId: pedOk.itens[0].id, depositoId: depId, quantidade: '4' });
  const movsAntes = (await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c;
  const saldoAntes = await estoque.saldoNoLocal(prodId, 'UN', depId);

  // 2. Usuário autorizado (faturista_334) fatura o pedido
  const fatRes = await req(`/api/vendas/pedidos/${pedOk.id}/faturar`, { method: 'POST', session: tokenFaturista });
  assert.equal(fatRes.response.status, 200);
  assert.equal(fatRes.data.repetida, false);
  assert.equal(fatRes.data.pedido.status, 'FATURADO');
  assert.ok(fatRes.data.pedido.faturadoPor);
  assert.ok(fatRes.data.pedido.faturadoEm);
  assert.equal(fatRes.data.pedido.contaReceberId, fatRes.data.contaReceber.id);

  const cr = fatRes.data.contaReceber;
  assert.equal(cr.origem, 'PEDIDO_VENDA');
  assert.equal(cr.pedido_venda_id, pedOk.id);
  assert.equal(cr.valor_original_centavos, 9000);
  assert.equal(cr.desconto_centavos, 0);
  assert.equal(cr.valor_reconhecido_centavos, 9000);
  assert.equal(cr.status, 'EM_ABERTO');
  assert.equal(cr.parcelas.length, 1);
  assert.equal(cr.parcelas[0].vencimento, somarDiasIso(cr.data_emissao, 15));

  // Reserva CONSUMIDA e 1 movimentação física registrada
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [rOk.id])).status, 'CONSUMIDA');
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c, movsAntes + 1);
  assert.equal(await estoque.saldoNoLocal(prodId, 'UN', depId), saldoAntes - 4_000_000);

  // Histórico PEDIDO_FATURADO e auditoria PEDIDO_VENDA_FATURADO
  const hist = await db.get("SELECT * FROM vendas_historico WHERE entidade_id = ? AND evento = 'PEDIDO_FATURADO'", [pedOk.id]);
  assert.ok(hist);
  const logsAntesIdemp = (await db.get("SELECT COUNT(*) AS c FROM logs_acesso WHERE acao = 'PEDIDO_VENDA_FATURADO'")).c;
  assert.equal(logsAntesIdemp, 1);

  // 34..37. Idempotência: retentativa retorna repetida=true, não duplica título/movimentação/auditoria; operacaoId divergente -> 409
  const fatIdemp = await req(`/api/vendas/pedidos/${pedOk.id}/faturar`, { method: 'POST', session: tokenFaturista });
  assert.equal(fatIdemp.response.status, 200);
  assert.equal(fatIdemp.data.repetida, true);
  assert.equal(fatIdemp.data.contaReceber.id, cr.id);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c, movsAntes + 1);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM contas_receber WHERE pedido_venda_id = ?', [pedOk.id])).c, 1);
  assert.equal((await db.get("SELECT COUNT(*) AS c FROM logs_acesso WHERE acao = 'PEDIDO_VENDA_FATURADO'")).c, 1);

  const fatOpDiv = await req(`/api/vendas/pedidos/${pedOk.id}/faturar`, {
    method: 'POST',
    session: tokenFaturista,
    body: { operacaoId: crypto.randomUUID() },
  });
  assert.equal(fatOpDiv.response.status, 409);

  // 17. Combinação ATIVA + CONSUMIDA totalizando a quantidade do item
  const pedComb = await criarEConfirmarPedido({ quantidade: '5', valorUnitarioCentavos: 1000, descontoCentavos: 0 });
  const rComb1 = await reservas.criarReservaEstoque({ pedidoId: pedComb.id, pedidoItemId: pedComb.itens[0].id, depositoId: depId, quantidade: '2' });
  await reservas.consumirReservaEstoque(rComb1.id, {}, usuarioDono);
  const rComb2 = await reservas.criarReservaEstoque({ pedidoId: pedComb.id, pedidoItemId: pedComb.itens[0].id, depositoId: depId, quantidade: '3' });
  const movsAntesComb = (await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c;
  const fatComb = await req(`/api/vendas/pedidos/${pedComb.id}/faturar`, { method: 'POST' });
  assert.equal(fatComb.response.status, 200);
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [rComb2.id])).status, 'CONSUMIDA');
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c, movsAntesComb + 1); // só rComb2

  // 18. Reserva já CONSUMIDA integralmente -> aprovada sem nova baixa
  const pedCons = await criarEConfirmarPedido({ quantidade: '2', valorUnitarioCentavos: 1000, descontoCentavos: 0 });
  const rCons = await reservas.criarReservaEstoque({ pedidoId: pedCons.id, pedidoItemId: pedCons.itens[0].id, depositoId: depId, quantidade: '2' });
  await reservas.consumirReservaEstoque(rCons.id, {}, usuarioDono);
  const movsAntesCons = (await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c;
  const fatCons = await req(`/api/vendas/pedidos/${pedCons.id}/faturar`, { method: 'POST' });
  assert.equal(fatCons.response.status, 200);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c, movsAntesCons);

  // 38. Concorrência: duas chamadas simultâneas ao faturamento -> 1 única criação, 1 movimentação
  const pedConc = await criarEConfirmarPedido({ quantidade: '2', valorUnitarioCentavos: 1000, descontoCentavos: 0 });
  await reservas.criarReservaEstoque({ pedidoId: pedConc.id, pedidoItemId: pedConc.itens[0].id, depositoId: depId, quantidade: '2' });
  const movsAntesConc = (await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c;
  const [cA, cB] = await Promise.all([
    req(`/api/vendas/pedidos/${pedConc.id}/faturar`, { method: 'POST' }),
    req(`/api/vendas/pedidos/${pedConc.id}/faturar`, { method: 'POST' }),
  ]);
  assert.equal(cA.response.status, 200);
  assert.equal(cB.response.status, 200);
  assert.equal([cA.data.repetida, cB.data.repetida].filter(Boolean).length, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM contas_receber WHERE pedido_venda_id = ?', [pedConc.id])).c, 1);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE produto_id = ?', [prodId])).c, movsAntesConc + 1);
});

test('Fase 3.3.4: rollback atômico, proteção contra cancelamentos e integridade SQLite', async () => {
  // 39..42. Rollback atômico em todas as etapas após consumo/título/pedido/histórico
  const pedRb = await criarEConfirmarPedido({ quantidade: '2', valorUnitarioCentavos: 1500, descontoCentavos: 0 });
  const rRb = await reservas.criarReservaEstoque({ pedidoId: pedRb.id, pedidoItemId: pedRb.itens[0].id, depositoId: depId, quantidade: '2' });
  const movsAntes = (await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque')).c;
  const crAntes = (await db.get('SELECT COUNT(*) AS c FROM contas_receber')).c;

  for (const hook of ['aposConsumoTeste', 'aposTituloTeste', 'aposAtualizacaoPedidoTeste', 'aposHistoricoTeste']) {
    await assert.rejects(() => vendas.faturarPedidoVenda(pedRb.id, {
      [hook]: async () => { throw new Error(`Falha simulada em ${hook}`); },
    }, usuarioDono), /Falha simulada/);

    const pedRow = await db.get('SELECT status, conta_receber_id FROM pedidos_venda WHERE id = ?', [pedRb.id]);
    assert.equal(pedRow.status, 'CONFIRMADO');
    assert.equal(pedRow.conta_receber_id, null);
    assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [rRb.id])).status, 'ATIVA');
    assert.equal((await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque')).c, movsAntes);
    assert.equal((await db.get('SELECT COUNT(*) AS c FROM contas_receber')).c, crAntes);
  }

  // Fatura com sucesso para testar cancelamentos
  const fat = await vendas.faturarPedidoVenda(pedRb.id, {}, usuarioDono);
  assert.equal(fat.pedido.status, 'FATURADO');

  // 43. Cancelar pedido FATURADO -> 409
  const rCancPed = await req(`/api/vendas/pedidos/${pedRb.id}/cancelar`, {
    method: 'POST',
    body: { justificativa: 'Tentativa indevida em faturado' },
  });
  assert.equal(rCancPed.response.status, 409);

  // 44. Cancelar título de pedido FATURADO -> 409
  const rCancCr = await req(`/api/financeiro/contas-receber/${fat.contaReceber.id}/cancelar`, {
    method: 'POST',
    body: { justificativa: 'Tentativa indevida de cancelar titulo faturado' },
  });
  assert.equal(rCancCr.response.status, 409);

  // 45 & 46. Cancelar título com pedido inexistente ou vínculo divergente -> 409
  const crManual = await contasReceber.criarContaReceber({
    operacaoId: crypto.randomUUID(),
    origem: 'MANUAL',
    sacado: 'Sacado Teste 334',
    descricao: 'Titulo manual teste 334',
    valorOriginalCentavos: 1000,
  }, usuarioDono);
  await db.run('UPDATE contas_receber SET pedido_venda_id = ? WHERE id = ?', [crypto.randomUUID(), crManual.id]);
  await assert.rejects(() => contasReceber.cancelarContaReceber(crManual.id, 'Cancelamento pedido inexistente', usuarioDono), (e) => e.status === 409);

  const pedDiv = await criarEConfirmarPedido({ quantidade: '1', valorUnitarioCentavos: 1000, descontoCentavos: 0 });
  await db.run('UPDATE pedidos_venda SET conta_receber_id = ? WHERE id = ?', [crypto.randomUUID(), pedDiv.id]);
  await db.run('UPDATE contas_receber SET pedido_venda_id = ? WHERE id = ?', [pedDiv.id, crManual.id]);
  await assert.rejects(() => contasReceber.cancelarContaReceber(crManual.id, 'Cancelamento vinculo divergente', usuarioDono), (e) => e.status === 409);

  // 47. Cancelar título MANUAL sem pedido_venda_id -> preserva comportamento atual
  await db.run('UPDATE contas_receber SET pedido_venda_id = NULL WHERE id = ?', [crManual.id]);
  const crManualCanc = await contasReceber.cancelarContaReceber(crManual.id, 'Cancelamento manual normal', usuarioDono);
  assert.equal(crManualCanc.status, 'CANCELADO');

  // 48, 49, 50. Integridade SQLite
  const intg = await db.verificarIntegridadeBanco();
  assert.equal(intg.integro, true);
  assert.equal((await db.get('PRAGMA integrity_check')).integrity_check, 'ok');
  assert.equal((await db.all('PRAGMA foreign_key_check')).length, 0);
});
