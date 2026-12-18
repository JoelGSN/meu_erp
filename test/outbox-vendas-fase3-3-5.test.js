import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-outbox-335-'));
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
let usuarioDono;
let clienteId;
let prodId;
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

async function criarEConfirmarComReserva(qtd = '3', unit = 5000) {
  await req(`/api/cadastros/margens-lucro/${prodId}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: unit },
  });
  const ped = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId,
      condicaoPagamentoId: condVistaId,
      itens: [{ produtoId: prodId, quantidade: qtd, valorUnitarioCentavos: unit }],
    },
  })).data.pedido;
  await req(`/api/vendas/pedidos/${ped.id}/confirmar`, { method: 'POST' });
  await reservas.criarReservaEstoque({
    pedidoId: ped.id,
    pedidoItemId: ped.itens[0].id,
    depositoId: depId,
    quantidade: qtd,
  });
  return ped;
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
  // Garante worker parado para testes determinísticos de processamento Outbox
  await outbox.pararWorkerOutbox();
  outboxHandlers.registrarHandlersOutboxFinanceiro();

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_outbox335', nomeExibicao: 'Dono 335', senha },
  });
  const l = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_outbox335', senha },
  });
  tokenDono = l.data.tokenSessao;
  usuarioDono = l.data.usuario;

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente Outbox 335', nomeSistema: 'Cliente Outbox 335' },
  })).data.cliente.id;

  prodId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod Outbox 335', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;

  depId = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito Outbox 335' },
  })).data.deposito.id;

  condVistaId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'Vista Outbox 335', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;

  bancoId = crypto.randomUUID();
  const agoraBanco = new Date().toISOString();
  await db.run(
    `INSERT INTO bancos_cadastrados
     (id, provedor, nome_identificacao, ambiente, ativa, nome_banco, agencia, conta, tipo_conta,
      nome_titular, documento, documento_mascarado, ispb, cidade_recebedor, payment_institution_id, criado_em, atualizado_em)
     VALUES (?, 'pluggy', 'Conta Teste 335', 'PRODUCAO', 1, 'Banco Teste 335', '0001', '12345-6', 'CHECKING_ACCOUNT',
      'Titular Teste', '19131243000197', '19.***.***/0001-97', '00416968', 'SAO PAULO', 'inst-335', ?, ?)`,
    [bancoId, agoraBanco, agoraBanco]
  );

  await estoque.registrarMovimentacaoEstoque(prodId, {
    operacaoId: crypto.randomUUID(),
    tipo: 'ENTRADA',
    quantidade: '50',
    depositoId: depId,
    motivo: 'Saldo inicial 335',
  }, usuarioDono);
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 3.3.5: publicação transacional, rollback, processamento Outbox, fluxo previsto/realizado sem dupla contagem', async () => {
  // 2 & 3. Rollback atômico entre faturamento e Outbox
  const pedRb = await criarEConfirmarComReserva('2', 4000);
  await assert.rejects(() => vendas.faturarPedidoVenda(pedRb.id, {
    aposOutboxTeste: async () => { throw new Error('Falha após publicação Outbox'); },
  }, usuarioDono), /Falha após publicação Outbox/);

  assert.equal((await db.get('SELECT status FROM pedidos_venda WHERE id = ?', [pedRb.id])).status, 'CONFIRMADO');
  assert.equal(await db.get('SELECT * FROM outbox_eventos WHERE entidade_id = ?', [pedRb.id]), undefined);

  // 1. Faturamento válido publica PEDIDO_VENDA_FATURADO na mesma transação
  const ped = await criarEConfirmarComReserva('3', 5000); // 15.000 centavos
  const fat = await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST' });
  assert.equal(fat.response.status, 200);
  assert.equal(fat.data.repetida, false);

  const ev = await db.get('SELECT * FROM outbox_eventos WHERE chave_idempotencia = ?', [`PEDIDO_VENDA_FATURADO:${ped.id}`]);
  assert.ok(ev);
  assert.equal(ev.tipo, 'PEDIDO_VENDA_FATURADO');
  assert.equal(ev.entidade_tipo, 'PEDIDO_VENDA');
  assert.equal(ev.entidade_id, ped.id);
  assert.equal(ev.status, 'PENDENTE');
  const payloadEv = JSON.parse(ev.payload_json);
  assert.equal(payloadEv.pedidoId, ped.id);
  assert.equal(payloadEv.contaReceberId, fat.data.contaReceber.id);
  assert.equal(payloadEv.valorTotalCentavos, 15000);

  // 9. Faturamento repetido mantém exatamente 1 evento
  const fatRep = await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST' });
  assert.equal(fatRep.response.status, 200);
  assert.equal(fatRep.data.repetida, true);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM outbox_eventos WHERE chave_idempotencia = ?', [`PEDIDO_VENDA_FATURADO:${ped.id}`])).c, 1);

  // 13. Fluxo de caixa PREVISTO já reflete os 15.000 centavos antes do processamento/recebimento
  const hoje = new Date().toISOString().slice(0, 10);
  const fcAntes = await fluxoCaixa.obterFluxoCaixa({ dataInicial: hoje, dataFinal: hoje });
  assert.equal(fcAntes.resumo.recebimentosPrevistosCentavos, 15000);
  assert.equal(fcAntes.resumo.entradasRealizadasCentavos, 0);
  assert.equal(fcAntes.resumo.saldoProjetadoCentavos, 15000);

  // 4 & 10. Processamento do evento Outbox -> PROCESSADO, sem criar registro em fluxo_caixa_lancamentos
  const proc = await outbox.processarOutboxPendente({ ignorarAgenda: true });
  assert.equal(proc.processados >= 1, true);
  const evPos = await db.get('SELECT * FROM outbox_eventos WHERE id = ?', [ev.id]);
  assert.equal(evPos.status, 'PROCESSADO');
  assert.ok(evPos.processado_em);
  assert.equal(evPos.token_processamento, null);
  assert.equal(evPos.lease_expira_em, null);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM fluxo_caixa_lancamentos')).c, 0);

  // Reprocessamento idempotente direto do serviço
  const reproc = await fluxoCaixa.processarEventoPedidoVendaFaturado(payloadEv);
  assert.equal(reproc.idempotente, true);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM fluxo_caixa_lancamentos')).c, 0);

  // 14, 15 & 16. Recebimento do título dispara RECEBIMENTO_EFETIVADO -> fluxo realizado sem dupla contagem
  const parcelaId = fat.data.contaReceber.parcelas[0].id;
  const recRes = await contasReceber.registrarRecebimento(
    fat.data.contaReceber.id,
    parcelaId,
    { operacaoId: crypto.randomUUID(), valorCentavos: 15000, formaPagamento: 'PIX', contaBancariaId: bancoId, dataRecebimento: hoje },
    usuarioDono
  );
  assert.ok(!recRes.repetida);
  await outbox.processarOutboxPendente({ ignorarAgenda: true });

  const lancs = await db.all('SELECT * FROM fluxo_caixa_lancamentos WHERE origem_modulo = ?', ['CONTAS_RECEBER']);
  assert.equal(lancs.length, 1);
  assert.equal(lancs[0].valor_centavos, 15000);

  const fcDepois = await fluxoCaixa.obterFluxoCaixa({ dataInicial: hoje, dataFinal: hoje });
  assert.equal(fcDepois.resumo.entradasRealizadasCentavos, 15000);
  assert.equal(fcDepois.resumo.recebimentosPrevistosCentavos, 0);
  assert.equal(fcDepois.resumo.saldoProjetadoCentavos, 15000); // sem dupla contagem!

  // 16. Preservação do handler RECEBIMENTO_ESTORNADO
  const recId = recRes.conta.recebimentos[0].id;
  await contasReceber.estornarRecebimento(
    fat.data.contaReceber.id,
    recId,
    { operacaoId: crypto.randomUUID(), justificativa: 'Estorno teste 335', dataEstorno: hoje },
    usuarioDono
  );
  await outbox.processarOutboxPendente({ ignorarAgenda: true });
  const fcEst = await fluxoCaixa.obterFluxoCaixa({ dataInicial: hoje, dataFinal: hoje });
  assert.equal(fcEst.resumo.saidasRealizadasCentavos, 15000);
  assert.equal(fcEst.resumo.saldoFinalCentavos, 0);
});

test('Fase 3.3.5: validações do handler, evento incompatível, falha/backoff, recuperação de lease e integridade SQLite', async () => {
  // 5, 6, 7. Validações diretas de payload, vínculos e valores em processarEventoPedidoVendaFaturado
  await assert.rejects(() => fluxoCaixa.processarEventoPedidoVendaFaturado({}), (e) => e.status === 400);

  const ped = await criarEConfirmarComReserva('1', 2000);
  const fat = await vendas.faturarPedidoVenda(ped.id, {}, usuarioDono);

  await assert.rejects(() => fluxoCaixa.processarEventoPedidoVendaFaturado({
    pedidoId: ped.id, contaReceberId: crypto.randomUUID(), valorTotalCentavos: 2000,
  }), (e) => e.status === 404);

  await assert.rejects(() => fluxoCaixa.processarEventoPedidoVendaFaturado({
    pedidoId: ped.id, contaReceberId: fat.contaReceber.id, valorTotalCentavos: 9999,
  }), (e) => e.status === 409);

  // 8. Idempotência: evento preexistente incompatível com mesma chave bloqueia faturamento (409) e faz rollback
  const pedInc = await criarEConfirmarComReserva('1', 3000);
  await outbox.registrarEventoOutbox({
    chaveIdempotencia: `PEDIDO_VENDA_FATURADO:${pedInc.id}`,
    tipo: 'OUTRO_TIPO',
    entidadeTipo: 'PEDIDO_VENDA',
    entidadeId: pedInc.id,
    payload: { pedidoId: pedInc.id },
  });
  await assert.rejects(() => vendas.faturarPedidoVenda(pedInc.id, {}, usuarioDono), (e) => e.status === 409);
  assert.equal((await db.get('SELECT status FROM pedidos_venda WHERE id = ?', [pedInc.id])).status, 'CONFIRMADO');

  // 11 & 12. Falha do handler + recuperação de lease expirado + reprocessarEventoOutbox
  const chaveFalha = `PEDIDO_VENDA_FATURADO:falha-${crypto.randomUUID()}`;
  const evFalha = (await outbox.registrarEventoOutbox({
    chaveIdempotencia: chaveFalha,
    tipo: 'PEDIDO_VENDA_FATURADO',
    entidadeTipo: 'PEDIDO_VENDA',
    entidadeId: ped.id,
    payload: { pedidoId: ped.id, contaReceberId: fat.contaReceber.id, valorTotalCentavos: 0 }, // inválido
  })).evento;

  const rFalha = await outbox.processarOutboxPendente({ ignorarAgenda: true });
  assert.equal(rFalha.falhas >= 1, true);
  const evErro = await db.get('SELECT * FROM outbox_eventos WHERE id = ?', [evFalha.id]);
  assert.equal(evErro.status, 'ERRO');
  assert.equal(evErro.tentativas, 1);
  assert.ok(evErro.erro_mensagem);

  // Simula lease expirado em PROCESSANDO e verifica recuperação automática
  await db.run(
    "UPDATE outbox_eventos SET status = 'PROCESSANDO', token_processamento = 'tok-exp', lease_expira_em = '2000-01-01T00:00:00.000Z' WHERE id = ?",
    [evFalha.id]
  );
  const rRec = await outbox.processarOutboxPendente({ ignorarAgenda: true });
  assert.equal(rRec.recuperados >= 1, true);

  // Reprocessamento seguro via reprocessarEventoOutbox
  const repEv = await outbox.reprocessarEventoOutbox(evFalha.id);
  assert.equal(repEv.status, 'PENDENTE');
  assert.equal(repEv.tentativas, 0);

  // Integridade SQLite
  const intg = await db.verificarIntegridadeBanco();
  assert.equal(intg.integro, true);
  assert.equal((await db.get('PRAGMA integrity_check')).integrity_check, 'ok');
  assert.equal((await db.all('PRAGMA foreign_key_check')).length, 0);
});
