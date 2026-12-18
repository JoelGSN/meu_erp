import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-reservas-336-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let outboxHandlers;
let fluxoCaixa;
let estoque;
let reservas;
let vendas;
let contasReceber;
let tokenDono;
let tokenSemPerm;
let usuarioDono;
let clienteId;
let prod1Id;
let prod2Id;
let depId;
let condVistaId;
let bancoId;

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

before(async () => {
  db = await import('../src/core/db.js');
  await db.aplicarMigracoesTeste();
  outbox = await import('../src/core/outbox.js');
  outboxHandlers = await import('../src/financeiro/outboxHandlers.js');
  fluxoCaixa = await import('../src/financeiro/fluxoCaixa.js');
  estoque = await import('../src/estoque/estoque.js');
  reservas = await import('../src/estoque/reservas.js');
  vendas = await import('../src/vendas/vendas.js');
  contasReceber = await import('../src/financeiro/contasReceber.js');

  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;
  await outbox.pararWorkerOutbox();
  outboxHandlers.registrarHandlersOutboxFinanceiro();

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_res336', nomeExibicao: 'Dono 336', senha },
  });
  const l = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_res336', senha },
  });
  tokenDono = l.data.tokenSessao;
  usuarioDono = l.data.usuario;

  await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'sem_perm_res336', nomeExibicao: 'Sem Perm 336', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  });
  tokenSemPerm = (await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'sem_perm_res336', senha },
  })).data.tokenSessao;

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente 336', nomeSistema: 'Cliente 336' },
  })).data.cliente.id;

  prod1Id = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod 336 A', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;
  await req(`/api/cadastros/margens-lucro/${prod1Id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 1000 },
  });

  prod2Id = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod 336 B', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;
  await req(`/api/cadastros/margens-lucro/${prod2Id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 2500 },
  });

  depId = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito 336' },
  })).data.deposito.id;

  condVistaId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'Vista 336', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;

  bancoId = crypto.randomUUID();
  const agoraBanco = new Date().toISOString();
  await db.run(
    `INSERT INTO bancos_cadastrados
     (id, provedor, nome_identificacao, ambiente, ativa, nome_banco, agencia, conta, tipo_conta,
      nome_titular, documento, documento_mascarado, ispb, cidade_recebedor, payment_institution_id, criado_em, atualizado_em)
     VALUES (?, 'pluggy', 'Conta Teste 336', 'PRODUCAO', 1, 'Banco Teste 336', '0001', '12345-6', 'CHECKING_ACCOUNT',
      'Titular Teste', '19131243000197', '19.***.***/0001-97', '00416968', 'SAO PAULO', 'inst-336', ?, ?)`,
    [bancoId, agoraBanco, agoraBanco]
  );

  await estoque.registrarMovimentacaoEstoque(prod1Id, {
    operacaoId: crypto.randomUUID(), tipo: 'ENTRADA', quantidade: '20', depositoId: depId, motivo: 'Carga A 336',
  }, usuarioDono);
  await estoque.registrarMovimentacaoEstoque(prod2Id, {
    operacaoId: crypto.randomUUID(), tipo: 'ENTRADA', quantidade: '20', depositoId: depId, motivo: 'Carga B 336',
  }, usuarioDono);
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 3.3.6: cancelamento com reservas ATIVA/LIBERADA/CONSUMIDA, rollback e endpoints HTTP + RBAC', async () => {
  // 1. Cancelamento com uma reserva ATIVA
  const p1 = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condVistaId, itens: [{ produtoId: prod1Id, quantidade: '5', valorUnitarioCentavos: 1000 }] },
  })).data.pedido;

  // 12. Acesso sem permissão RBAC -> 403
  assert.equal((await req(`/api/vendas/pedidos/${p1.id}/reservas`, { session: tokenSemPerm })).response.status, 403);
  assert.equal((await req(`/api/vendas/pedidos/${p1.id}/reservas`, {
    method: 'POST', session: tokenSemPerm, body: { pedidoItemId: p1.itens[0].id, depositoId: depId, quantidade: '5' },
  })).response.status, 403);

  // 14. Criação de reserva via HTTP -> 201
  const r1Http = await req(`/api/vendas/pedidos/${p1.id}/reservas`, {
    method: 'POST',
    body: { pedidoItemId: p1.itens[0].id, depositoId: depId, quantidade: '5' },
  });
  assert.equal(r1Http.response.status, 201);
  assert.equal(r1Http.data.reserva.status, 'ATIVA');
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', depId), 15_000_000);

  // 12. Liberação sem permissão RBAC -> 403
  assert.equal((await req(`/api/vendas/pedidos/${p1.id}/reservas/${r1Http.data.reserva.id}/liberar`, {
    method: 'POST', session: tokenSemPerm,
  })).response.status, 403);

  // 13. Consulta de reservas via HTTP e enriquecimento de obterPedidoVenda()
  const listHttp = await req(`/api/vendas/pedidos/${p1.id}/reservas`);
  assert.equal(listHttp.response.status, 200);
  assert.equal(listHttp.data.reservas.length, 1);
  const detP1 = (await req(`/api/vendas/pedidos/${p1.id}`)).data.pedido;
  assert.equal(detP1.reservas.length, 1);

  // Cancelar p1 libera automaticamente a reserva ATIVA
  const canc1 = await req(`/api/vendas/pedidos/${p1.id}/cancelar`, {
    method: 'POST', body: { justificativa: 'Cancelamento com 1 reserva ativa' },
  });
  assert.equal(canc1.response.status, 200);
  assert.equal(canc1.data.pedido.status, 'CANCELADO');
  assert.equal(canc1.data.pedido.reservas[0].status, 'LIBERADA');
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', depId), 20_000_000);

  // 2, 3, 4 & 6. Múltiplas reservas ATIVA + preservação de LIBERADA + rollback na 2ª liberação
  const p2 = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId,
      condicaoPagamentoId: condVistaId,
      itens: [
        { produtoId: prod1Id, quantidade: '4', valorUnitarioCentavos: 1000 },
        { produtoId: prod2Id, quantidade: '6', valorUnitarioCentavos: 1000 },
      ],
    },
  })).data.pedido;
  await req(`/api/vendas/pedidos/${p2.id}/confirmar`, { method: 'POST' });

  const item2A = p2.itens.find((i) => i.produtoId === prod1Id);
  const item2B = p2.itens.find((i) => i.produtoId === prod2Id);

  // Cria reserva e libera para verificar preservação de LIBERADA
  const rLibPrev = (await req(`/api/vendas/pedidos/${p2.id}/reservas`, {
    method: 'POST', body: { pedidoItemId: item2A.id, depositoId: depId, quantidade: '2' },
  })).data.reserva;
  // 15 & 11. Liberação via HTTP + repetição idempotente
  const libOk = await req(`/api/vendas/pedidos/${p2.id}/reservas/${rLibPrev.id}/liberar`, { method: 'POST' });
  assert.equal(libOk.response.status, 200);
  assert.equal(libOk.data.repetida, false);
  const libRep = await req(`/api/vendas/pedidos/${p2.id}/reservas/${rLibPrev.id}/liberar`, { method: 'POST' });
  assert.equal(libRep.response.status, 200);
  assert.equal(libRep.data.repetida, true);
  const atualizadoAntes = (await db.get('SELECT atualizado_em FROM estoque_reservas WHERE id = ?', [rLibPrev.id])).atualizado_em;

  // Cria 2 reservas ATIVA (uma para cada item)
  const rA = (await req(`/api/vendas/pedidos/${p2.id}/reservas`, {
    method: 'POST', body: { pedidoItemId: item2A.id, depositoId: depId, quantidade: '4' },
  })).data.reserva;
  const rB = (await req(`/api/vendas/pedidos/${p2.id}/reservas`, {
    method: 'POST', body: { pedidoItemId: item2B.id, depositoId: depId, quantidade: '6' },
  })).data.reserva;

  // 4. Rollback quando a 2ª liberação falhar -> pedido fica CONFIRMADO e ambas ficam ATIVA
  await assert.rejects(() => vendas.cancelarPedidoVenda(p2.id, 'Falha na segunda liberacao', usuarioDono, {
    aposLiberacaoTeste: async (_r, count) => {
      if (count === 2) throw new Error('Falha simulada na segunda liberação');
    },
  }), /Falha simulada na segunda liberação/);

  assert.equal((await db.get('SELECT status FROM pedidos_venda WHERE id = ?', [p2.id])).status, 'CONFIRMADO');
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [rA.id])).status, 'ATIVA');
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [rB.id])).status, 'ATIVA');

  // Cancelamento real libera ambas as ATIVA e preserva rLibPrev sem reescrita
  await vendas.cancelarPedidoVenda(p2.id, 'Cancelamento com múltiplas ativas', usuarioDono);
  assert.equal((await db.get('SELECT status FROM pedidos_venda WHERE id = ?', [p2.id])).status, 'CANCELADO');
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [rA.id])).status, 'LIBERADA');
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [rB.id])).status, 'LIBERADA');
  assert.equal((await db.get('SELECT atualizado_em FROM estoque_reservas WHERE id = ?', [rLibPrev.id])).atualizado_em, atualizadoAntes);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', depId), 20_000_000);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod2Id, 'UN', depId), 20_000_000);

  // 5, 7 & 8. Bloqueio de cancelamento com reserva CONSUMIDA (sem liberar ATIVA) + reserva de outro pedido
  const p3 = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId,
      condicaoPagamentoId: condVistaId,
      itens: [
        { produtoId: prod1Id, quantidade: '3', valorUnitarioCentavos: 1000 },
        { produtoId: prod2Id, quantidade: '3', valorUnitarioCentavos: 1000 },
      ],
    },
  })).data.pedido;
  await req(`/api/vendas/pedidos/${p3.id}/confirmar`, { method: 'POST' });
  const item3A = p3.itens.find((i) => i.produtoId === prod1Id);
  const item3B = p3.itens.find((i) => i.produtoId === prod2Id);
  const r3Cons = (await req(`/api/vendas/pedidos/${p3.id}/reservas`, {
    method: 'POST', body: { pedidoItemId: item3A.id, depositoId: depId, quantidade: '3' },
  })).data.reserva;
  const r3Ativa = (await req(`/api/vendas/pedidos/${p3.id}/reservas`, {
    method: 'POST', body: { pedidoItemId: item3B.id, depositoId: depId, quantidade: '3' },
  })).data.reserva;
  await reservas.consumirReservaEstoque(r3Cons.id, {}, usuarioDono);

  // 8. Tentativa de liberar reserva pertencente a outro pedido -> 409
  const libOutro = await req(`/api/vendas/pedidos/${p2.id}/reservas/${r3Ativa.id}/liberar`, { method: 'POST' });
  assert.equal(libOutro.response.status, 409);

  // 7 & 5. Bloqueia cancelamento de p3 e mantém r3Cons = CONSUMIDA e r3Ativa = ATIVA
  const canc3 = await req(`/api/vendas/pedidos/${p3.id}/cancelar`, {
    method: 'POST', body: { justificativa: 'Tentativa com reserva consumida' },
  });
  assert.equal(canc3.response.status, 409);
  assert.equal((await db.get('SELECT status FROM pedidos_venda WHERE id = ?', [p3.id])).status, 'CONFIRMADO');
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [r3Cons.id])).status, 'CONSUMIDA');
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [r3Ativa.id])).status, 'ATIVA');

  // Libera r3Ativa para não travar prod2 nos testes seguintes
  await req(`/api/vendas/pedidos/${p3.id}/reservas/${r3Ativa.id}/liberar`, { method: 'POST' });

  // 9 & 10. Saldo insuficiente (disponível prod1 = 17 UN) e solicitações simultâneas via HTTP
  const p4 = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condVistaId, itens: [{ produtoId: prod1Id, quantidade: '18', valorUnitarioCentavos: 1000 }] },
  })).data.pedido;
  assert.equal((await req(`/api/vendas/pedidos/${p4.id}/reservas`, {
    method: 'POST', body: { pedidoItemId: p4.itens[0].id, depositoId: depId, quantidade: '18' },
  })).response.status, 409);

  const p5a = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condVistaId, itens: [{ produtoId: prod1Id, quantidade: '10', valorUnitarioCentavos: 1000 }] },
  })).data.pedido;
  const p5b = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condVistaId, itens: [{ produtoId: prod1Id, quantidade: '10', valorUnitarioCentavos: 1000 }] },
  })).data.pedido;
  const [simA, simB] = await Promise.all([
    req(`/api/vendas/pedidos/${p5a.id}/reservas`, { method: 'POST', body: { pedidoItemId: p5a.itens[0].id, depositoId: depId, quantidade: '10' } }),
    req(`/api/vendas/pedidos/${p5b.id}/reservas`, { method: 'POST', body: { pedidoItemId: p5b.itens[0].id, depositoId: depId, quantidade: '10' } }),
  ]);
  assert.equal([simA.response.status, simB.response.status].filter((s) => s === 201).length, 1);
  assert.equal([simA.response.status, simB.response.status].filter((s) => s === 409).length, 1);
});

test('Fase 3.3.6: ciclo E2E completo via HTTP (criar -> confirmar -> reservar -> faturar -> receber -> fluxo de caixa) + integridade', async () => {
  // 16. Faturamento sem reserva suficiente -> 409
  const ped = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condVistaId, itens: [{ produtoId: prod2Id, quantidade: '4', valorUnitarioCentavos: 2500 }] },
  })).data.pedido;
  await req(`/api/vendas/pedidos/${ped.id}/confirmar`, { method: 'POST' });
  assert.equal((await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST' })).response.status, 409);

  // Reservar via HTTP -> Faturar via HTTP
  const resHttp = await req(`/api/vendas/pedidos/${ped.id}/reservas`, {
    method: 'POST', body: { pedidoItemId: ped.itens[0].id, depositoId: depId, quantidade: '4' },
  });
  assert.equal(resHttp.response.status, 201);

  const saldoAntes = await estoque.saldoNoLocal(prod2Id, 'UN', depId);
  const fatHttp = await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST' });
  assert.equal(fatHttp.response.status, 200);
  assert.equal(fatHttp.data.pedido.status, 'FATURADO');
  assert.equal(await estoque.saldoNoLocal(prod2Id, 'UN', depId), saldoAntes - 4_000_000);
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [resHttp.data.reserva.id])).status, 'CONSUMIDA');

  // Enriquecimento de obterPedidoVenda() com reservas + contaReceber
  const det = (await req(`/api/vendas/pedidos/${ped.id}`)).data.pedido;
  assert.equal(det.reservas.length, 1);
  assert.equal(det.reservas[0].status, 'CONSUMIDA');
  assert.equal(det.contaReceber.id, fatHttp.data.contaReceber.id);
  assert.equal(det.contaReceber.valorReconhecidoCentavos, 10000);

  // Outbox PEDIDO_VENDA_FATURADO preservado e processado sem gerar lançamento realizado
  const evFat = await db.get('SELECT * FROM outbox_eventos WHERE chave_idempotencia = ?', [`PEDIDO_VENDA_FATURADO:${ped.id}`]);
  assert.ok(evFat);
  await outbox.processarOutboxPendente({ ignorarAgenda: true });
  assert.equal((await db.get('SELECT status FROM outbox_eventos WHERE id = ?', [evFat.id])).status, 'PROCESSADO');
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM fluxo_caixa_lancamentos')).c, 0);

  // Previsto -> Receber título -> Realizado sem dupla contagem
  const hoje = new Date().toISOString().slice(0, 10);
  const fcPrev = await fluxoCaixa.obterFluxoCaixa({ dataInicial: hoje, dataFinal: hoje });
  assert.equal(fcPrev.resumo.recebimentosPrevistosCentavos, 10000);

  const recHttp = await req(`/api/financeiro/contas-receber/${fatHttp.data.contaReceber.id}/parcelas/${fatHttp.data.contaReceber.parcelas[0].id}/receber`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), valorCentavos: 10000, formaPagamento: 'PIX', contaBancariaId: bancoId, dataRecebimento: hoje },
  });
  assert.equal(recHttp.response.status, 200);
  await outbox.processarOutboxPendente({ ignorarAgenda: true });

  const fcReal = await fluxoCaixa.obterFluxoCaixa({ dataInicial: hoje, dataFinal: hoje });
  assert.equal(fcReal.resumo.entradasRealizadasCentavos, 10000);
  assert.equal(fcReal.resumo.recebimentosPrevistosCentavos, 0);
  assert.equal(fcReal.resumo.saldoProjetadoCentavos, 10000);

  // 17, 18, 19. Integridade referencial e SQLite
  const intg = await db.verificarIntegridadeBanco();
  assert.equal(intg.integro, true);
  assert.equal((await db.get('PRAGMA integrity_check')).integrity_check, 'ok');
  assert.equal((await db.all('PRAGMA foreign_key_check')).length, 0);
});
