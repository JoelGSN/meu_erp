import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-fase35-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let estoque;
let tokenDono;
let usuarioDono;
let clienteId;
let prodId;
let depId;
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

function somarDiasIso(iso, dias) {
  const [a, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d + Number(dias || 0)));
  return dt.toISOString().slice(0, 10);
}

async function criarPedidoConfirmadoReservado(condicaoPagamentoId, valorUnitarioCentavos) {
  await req(`/api/cadastros/margens-lucro/${prodId}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: valorUnitarioCentavos },
  });
  const ped = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId,
      condicaoPagamentoId,
      itens: [{ produtoId: prodId, quantidade: '1', valorUnitarioCentavos }],
    },
  })).data.pedido;
  await req(`/api/vendas/pedidos/${ped.id}/confirmar`, { method: 'POST' });
  await req(`/api/vendas/pedidos/${ped.id}/reservas`, {
    method: 'POST',
    body: { pedidoItemId: ped.itens[0].id, depositoId: depId, quantidade: '1' },
  });
  return ped;
}

before(async () => {
  db = await import('../src/core/db.js');
  await db.aplicarMigracoesTeste();
  outbox = await import('../src/core/outbox.js');
  estoque = await import('../src/estoque/estoque.js');

  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;
  await outbox.pararWorkerOutbox();

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST', session: null, body: { username: 'dono_35', nomeExibicao: 'Dono 35', senha },
  });
  const l = await req('/api/auth/login', {
    method: 'POST', session: null, body: { username: 'dono_35', senha },
  });
  tokenDono = l.data.tokenSessao;
  usuarioDono = l.data.usuario;

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente 35', nomeSistema: 'Cliente 35' },
  })).data.cliente.id;

  prodId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod 35', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;

  depId = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito 35' },
  })).data.deposito.id;

  const bancoRes = await req('/api/cadastros/bancos', {
    method: 'POST',
    body: {
      provedor: 'mercadopago',
      nomeBanco: 'Mercado Pago',
      nomeIdentificacao: 'Conta Principal 35',
      ambiente: 'SANDBOX',
      ativa: true,
      agencia: '0001',
      conta: '123456',
      tipoConta: 'CHECKING_ACCOUNT',
      nomeTitular: 'Empresa Teste 35',
      documento: '19131243000197',
      ispb: '10573521',
      accessToken: 'APP_USR_MP_TOKEN_35',
      publicKey: 'APP_USR_MP_PUB_35',
      webhookSecret: 'mp-wh-secret-35',
      senhaConfirmacao: senha,
    },
  });
  assert.equal(bancoRes.response.status, 201, JSON.stringify(bancoRes.data));
  bancoId = bancoRes.data.banco.id;

  await estoque.registrarMovimentacaoEstoque(prodId, {
    operacaoId: crypto.randomUUID(), tipo: 'ENTRADA', quantidade: '50', depositoId: depId, motivo: 'Carga inicial 35',
  }, usuarioDono);
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 3.5 (Testes 1, 2, 4, 5, 6, 7, 8, 9, 10, 11): faturamento 3x com vencimentos personalizados, centavos, idempotência, fluxo de caixa, baixa parcial, liquidação, estorno e consulta', async () => {
  // Condição 3x com vencimentos personalizados [15, 45, 75]
  const condPers = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: {
      nome: '3x Personalizada 15/45/75',
      tipo: 'PRAZO',
      quantidadeParcelas: 3,
      intervaloDias: 30,
      primeiroVencimentoDias: 15,
      vencimentosDias: [15, 45, 75],
    },
  })).data.condicao;

  // Pedido de R$ 100,00 (10000 centavos) -> 3333 + 3333 + 3334
  const ped = await criarPedidoConfirmadoReservado(condPers.id, 10000);
  const opId = crypto.randomUUID();

  // Teste 1, 2 e 4: Faturamento 3x, vencimentos [15, 45, 75] e distribuição de centavos
  const fat = await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST', body: { operacaoId: opId } });
  assert.equal(fat.response.status, 200);
  assert.equal(fat.data.pedido.status, 'FATURADO');
  assert.equal(fat.data.contaReceber.parcelas.length, 3);

  const emissao = fat.data.contaReceber.data_emissao;
  const parcelas = fat.data.contaReceber.parcelas;
  assert.deepEqual(
    parcelas.map((p) => ({ numero: p.numero, valor: p.valor_original_centavos, venc: p.vencimento })),
    [
      { numero: 1, valor: 3333, venc: somarDiasIso(emissao, 15) },
      { numero: 2, valor: 3333, venc: somarDiasIso(emissao, 45) },
      { numero: 3, valor: 3334, venc: somarDiasIso(emissao, 75) },
    ]
  );
  assert.equal(parcelas.reduce((s, p) => s + Number(p.valor_original_centavos), 0), 10000);

  // Teste 5: Idempotência (mesmo operacaoId, inclusive simulando virada do dia na emissão)
  const fatDup = await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST', body: { operacaoId: opId } });
  assert.equal(fatDup.response.status, 200);
  assert.equal(fatDup.data.repetida, true);
  assert.equal(fatDup.data.contaReceber.id, fat.data.contaReceber.id);
  assert.equal(fatDup.data.contaReceber.parcelas.length, 3);

  // Simula título faturado no dia anterior e repetição após virada do dia
  const ontem = somarDiasIso(emissao, -1);
  await db.run('UPDATE contas_receber SET data_emissao = ? WHERE id = ?', [ontem, fat.data.contaReceber.id]);
  const fatVirada = await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST', body: { operacaoId: opId } });
  assert.equal(fatVirada.response.status, 200);
  assert.equal(fatVirada.data.repetida, true);
  assert.equal(fatVirada.data.contaReceber.data_emissao, ontem);
  const qtdTitulosPed = await db.get('SELECT COUNT(*) AS qtd FROM contas_receber WHERE pedido_venda_id = ?', [ped.id]);
  assert.equal(Number(qtdTitulosPed.qtd), 1);

  // Processa Outbox do faturamento
  await outbox.processarOutboxPendente({ limite: 20 });

  // Teste 6: Fluxo de Caixa Previsto — cada parcela na respectiva data de vencimento
  const fcPrev = await req(`/api/financeiro/fluxo-caixa?dataInicial=${somarDiasIso(emissao, 10)}&dataFinal=${somarDiasIso(emissao, 80)}`);
  assert.equal(fcPrev.response.status, 200);
  const previstasPed = fcPrev.data.previstos.receber.filter((r) => r.titulo === fat.data.contaReceber.numero);
  assert.equal(previstasPed.length, 3);
  assert.deepEqual(
    previstasPed.map((r) => ({ data: r.data_prevista, saldo: r.saldo_centavos })),
    [
      { data: somarDiasIso(emissao, 15), saldo: 3333 },
      { data: somarDiasIso(emissao, 45), saldo: 3333 },
      { data: somarDiasIso(emissao, 75), saldo: 3334 },
    ]
  );

  // Teste 7: Recebimento parcial da parcela 1 (R$ 10,00 = 1000 centavos)
  const recParcial = await req(`/api/financeiro/contas-receber/${fat.data.contaReceber.id}/parcelas/${parcelas[0].id}/receber`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), valorCentavos: 1000, formaPagamento: 'PIX', dataRecebimento: emissao, contaBancariaId: bancoId },
  });
  assert.equal(recParcial.response.status, 200);
  assert.equal(recParcial.data.conta.status, 'PARCIALMENTE_RECEBIDO');
  assert.equal(recParcial.data.conta.parcelas[0].status, 'PARCIALMENTE_RECEBIDO');
  assert.equal(recParcial.data.conta.parcelas[1].status, 'EM_ABERTO');
  assert.equal(recParcial.data.conta.saldo_centavos, 9000);

  // Teste 11 (parcial): obterPedidoVenda reflete saldo e status parcial da parcela 1
  const detParcial = await req(`/api/vendas/pedidos/${ped.id}`);
  assert.equal(detParcial.response.status, 200);
  assert.equal(detParcial.data.pedido.contaReceber.parcelas.length, 3);
  assert.equal(detParcial.data.pedido.contaReceber.parcelas[0].recebidoCentavos, 1000);
  assert.equal(detParcial.data.pedido.contaReceber.parcelas[0].saldoCentavos, 2333);
  assert.equal(detParcial.data.pedido.contaReceber.parcelas[0].status, 'PARCIALMENTE_RECEBIDO');

  // Teste 8: Liquidação das parcelas restantes
  await req(`/api/financeiro/contas-receber/${fat.data.contaReceber.id}/parcelas/${parcelas[0].id}/receber`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), valorCentavos: 2333, formaPagamento: 'PIX', dataRecebimento: emissao, contaBancariaId: bancoId },
  });
  await req(`/api/financeiro/contas-receber/${fat.data.contaReceber.id}/parcelas/${parcelas[1].id}/receber`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), valorCentavos: 3333, formaPagamento: 'PIX', dataRecebimento: emissao, contaBancariaId: bancoId },
  });
  const recFinal = await req(`/api/financeiro/contas-receber/${fat.data.contaReceber.id}/parcelas/${parcelas[2].id}/receber`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), valorCentavos: 3334, formaPagamento: 'PIX', dataRecebimento: emissao, contaBancariaId: bancoId },
  });
  assert.equal(recFinal.data.conta.status, 'RECEBIDO');
  assert.ok(recFinal.data.conta.parcelas.every((p) => p.status === 'RECEBIDO'));

  // Teste 9: Fluxo de Caixa Realizado após processar Outbox
  await outbox.processarOutboxPendente({ limite: 20 });
  const fcReal = await req(`/api/financeiro/fluxo-caixa?dataInicial=${emissao}&dataFinal=${emissao}&bancoId=${bancoId}`);
  assert.equal(fcReal.response.status, 200);
  assert.equal(fcReal.data.resumo.entradasRealizadasCentavos, 10000);

  // Teste 10: Estorno de um recebimento (R$ 10,00) -> saldo volta para 1000, parcela 1 volta para PARCIALMENTE_RECEBIDO
  const est = await req(`/api/financeiro/contas-receber/${fat.data.contaReceber.id}/recebimentos/${recParcial.data.recebimentoId}/estorno`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), justificativa: 'Estorno teste Fase 3.5' },
  });
  assert.equal(est.response.status, 200);
  assert.equal(est.data.conta.status, 'PARCIALMENTE_RECEBIDO');
  assert.equal(est.data.conta.saldo_centavos, 1000);
  assert.equal(est.data.conta.parcelas[0].status, 'PARCIALMENTE_RECEBIDO');

  await outbox.processarOutboxPendente({ limite: 20 });
  const fcAposEst = await req(`/api/financeiro/fluxo-caixa?dataInicial=${emissao}&dataFinal=${emissao}&bancoId=${bancoId}`);
  assert.equal(fcAposEst.data.resumo.entradasRealizadasCentavos - fcAposEst.data.resumo.saidasRealizadasCentavos, 9000);

  // Teste 11 (após estorno): consulta do pedido reflete o estorno
  const detPosEst = await req(`/api/vendas/pedidos/${ped.id}`);
  assert.equal(detPosEst.data.pedido.contaReceber.status, 'PARCIALMENTE_RECEBIDO');
  assert.equal(detPosEst.data.pedido.contaReceber.parcelas[0].recebidoCentavos, 2333);
  assert.equal(detPosEst.data.pedido.contaReceber.parcelas[0].saldoCentavos, 1000);
});

test('Fase 3.5 (Teste 3 + UI): condição com intervalo fixo (sem vencimentos personalizados) e marcadores na UI de Pedidos', async () => {
  // Condição sem vencimentos_json personalizado (usa primeiroVencimentoDias=10 e intervaloDias=20)
  const condFixa = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: {
      nome: '2x Fixa 10+20',
      tipo: 'PRAZO',
      quantidadeParcelas: 2,
      intervaloDias: 20,
      primeiroVencimentoDias: 10,
    },
  })).data.condicao;

  // Limpa vencimentos_json para exercitar explicitamente o fallback de intervalo fixo
  await db.run("UPDATE condicoes_pagamento SET vencimentos_json = '[]' WHERE id = ?", [condFixa.id]);

  const ped = await criarPedidoConfirmadoReservado(condFixa.id, 5000);
  const fat = await req(`/api/vendas/pedidos/${ped.id}/faturar`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID() },
  });
  assert.equal(fat.response.status, 200);
  const emissao = fat.data.contaReceber.data_emissao;
  assert.deepEqual(
    fat.data.contaReceber.parcelas.map((p) => ({ v: p.valor_original_centavos, venc: p.vencimento })),
    [
      { v: 2500, venc: somarDiasIso(emissao, 10) },
      { v: 2500, venc: somarDiasIso(emissao, 30) },
    ]
  );

  // Verifica marcadores de parcelas somente leitura na UI de Pedidos
  const html = fs.readFileSync('frontend/modulos/menu_inicial/vendas/pedidos/pedidos.html', 'utf8');
  const js = fs.readFileSync('frontend/modulos/menu_inicial/vendas/pedidos/pedidos.js', 'utf8');
  assert.ok(html.includes('id="tbodyParcelasFinPed"'));
  assert.ok(js.includes('tbodyParcelasFinPed'));
  assert.ok(js.includes('formatarDataBr'));
  assert.ok(js.includes('condicaoQuantidadeParcelas'));
  const vm = await import('node:vm');
  new vm.Script(js, { filename: 'pedidos.js' });
});
