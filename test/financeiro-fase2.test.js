import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-fase2-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let tokenDono;
let tokenSemPerm;
let bancoAId;
let bancoBId;

async function req(url, { method = 'GET', body, session = tokenDono } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers['x-session-token'] = session;
  const response = await fetchOriginal(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { response, data, text };
}

before(async () => {
  db = await import('../src/core/db.js');
  await db.aplicarMigracoesTeste();
  outbox = await import('../src/core/outbox.js');
  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_fase2', nomeExibicao: 'Dono Fase 2', senha },
  });
  const loginDono = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_fase2', senha },
  });
  tokenDono = loginDono.data.tokenSessao;

  await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'leitor_simples', nomeExibicao: 'Leitor Simples', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  });
  const loginSemPerm = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'leitor_simples', senha },
  });
  tokenSemPerm = loginSemPerm.data.tokenSessao;

  const ts = new Date().toISOString();
  bancoAId = crypto.randomUUID();
  bancoBId = crypto.randomUUID();
  for (const [id, nome] of [[bancoAId, 'Conta Principal Inter'], [bancoBId, 'Conta Reserva MP']]) {
    await db.run(
      `INSERT INTO bancos_cadastrados
       (id, provedor, nome_identificacao, ambiente, ativa, nome_banco, agencia, conta, tipo_conta,
        nome_titular, documento, documento_mascarado, ispb, cidade_recebedor, payment_institution_id, criado_em, atualizado_em)
       VALUES (?, 'pluggy', ?, 'PRODUCAO', 1, ?, '0001', '12345-6', 'CHECKING_ACCOUNT',
               'Empresa Teste', '12345678000195', '**.345.678/0001-**', '077', 'SAO PAULO', 'inst-1', ?, ?)`,
      [id, nome, nome, ts, ts]
    );
  }
});

after(async () => {
  await outbox.pararWorkerOutbox();
  if (server) await new Promise((ok) => server.close(ok));
  await db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 2 — migração 005 aplicada e RBAC bloqueia usuário sem permissão', async () => {
  const mig = await db.get('SELECT versao FROM schema_migrations WHERE versao = 5');
  assert.equal(Number(mig?.versao), 5);

  const r1 = await req('/api/financeiro/contas-receber', { session: tokenSemPerm });
  const r2 = await req('/api/financeiro/bancos/saldos', { session: tokenSemPerm });
  const r3 = await req('/api/financeiro/fluxo-caixa', { session: tokenSemPerm });
  assert.equal(r1.response.status, 403);
  assert.equal(r2.response.status, 403);
  assert.equal(r3.response.status, 403);
});

test('Fase 2 — saldo inicial e transferência entre contas próprias não afetam receita/despesa', async () => {
  const s1 = await req(`/api/financeiro/bancos/${bancoAId}/saldo-inicial`, {
    method: 'PUT',
    body: { saldoInicial: '1000,00', dataSaldoInicial: '2026-12-01' },
  });
  assert.equal(s1.response.status, 200);
  assert.equal(s1.data.conta.saldoAtualCentavos, 100000);

  const tr = await req('/api/financeiro/bancos/transferencias', {
    method: 'POST',
    body: {
      operacaoId: 'op-transf-1',
      bancoOrigemId: bancoAId,
      bancoDestinoId: bancoBId,
      valor: '250,00',
      dataTransferencia: '2026-12-10',
      descricao: 'Aporte para reserva',
    },
  });
  assert.equal(tr.response.status, 201);

  const saldos = await req('/api/financeiro/bancos/saldos');
  const a = saldos.data.contas.find((c) => c.id === bancoAId);
  const b = saldos.data.contas.find((c) => c.id === bancoBId);
  assert.equal(a.saldoAtualCentavos, 75000);
  assert.equal(b.saldoAtualCentavos, 25000);

  const fc = await req('/api/financeiro/fluxo-caixa?dataInicial=2026-12-01&dataFinal=2026-12-31');
  assert.equal(fc.data.resumo.entradasRealizadasCentavos, 0);
  assert.equal(fc.data.resumo.saidasRealizadasCentavos, 0);
  assert.equal(fc.data.resumo.saldoInicialCentavos, 100000);
});

test('Fase 2 — Contas a Receber: criação, parcelamento em centavos, recebimento parcial, estorno e Outbox idempotente', async () => {
  const criacao = await req('/api/financeiro/contas-receber', {
    method: 'POST',
    body: {
      operacaoId: 'op-cr-1',
      sacado: 'Cliente Alfa Ltda',
      descricao: 'Serviço mensal de suporte',
      valorOriginal: '300,00',
      dataEmissao: '2026-12-10',
      primeiroVencimento: '2026-12-15',
      quantidadeParcelas: 2,
      intervaloDias: 30,
    },
  });
  assert.equal(criacao.response.status, 201);
  const conta = criacao.data.conta;
  assert.match(conta.numero, /^CR\d{6}$/);
  assert.equal(conta.parcelas.length, 2);

  const p1 = conta.parcelas[0];
  const rec1 = await req(`/api/financeiro/contas-receber/${conta.id}/parcelas/${p1.id}/receber`, {
    method: 'POST',
    body: {
      operacaoId: 'op-rec-1',
      valor: '100,00',
      formaPagamento: 'PIX',
      dataRecebimento: '2026-12-15',
      contaBancariaId: bancoAId,
    },
  });
  assert.equal(rec1.response.status, 200);
  assert.equal(rec1.data.conta.status, 'PARCIALMENTE_RECEBIDO');

  // Processar Outbox e verificar idempotência em reprocessamento
  await outbox.processarOutboxPendente({ limite: 20 });
  await outbox.processarOutboxPendente({ limite: 20 });

  const saldosAposRec = await req('/api/financeiro/bancos/saldos');
  const bancoA = saldosAposRec.data.contas.find((c) => c.id === bancoAId);
  assert.equal(bancoA.saldoAtualCentavos, 85000); // 750 + 100

  const fc = await req('/api/financeiro/fluxo-caixa?dataInicial=2026-12-01&dataFinal=2026-12-31&agrupamento=DIARIO');
  assert.equal(fc.data.resumo.entradasRealizadasCentavos, 10000);
  assert.equal(fc.data.resumo.recebimentosPrevistosCentavos, 5000); // restante da parcela 1 dentro de dezembro (15/12)

  // Estorno do recebimento
  const est = await req(`/api/financeiro/contas-receber/${conta.id}/recebimentos/${rec1.data.recebimentoId}/estorno`, {
    method: 'POST',
    body: { operacaoId: 'op-est-cr-1', justificativa: 'Cliente cancelou TED' },
  });
  assert.equal(est.response.status, 200);
  assert.equal(est.data.conta.status, 'EM_ABERTO');

  await outbox.processarOutboxPendente({ limite: 20 });
  const saldosAposEst = await req('/api/financeiro/bancos/saldos');
  assert.equal(saldosAposEst.data.contas.find((c) => c.id === bancoAId).saldoAtualCentavos, 75000);

  // Exportação CSV
  const csvRes = await req('/api/financeiro/contas-receber/relatorios/exportar?tipo=EM_ABERTO');
  assert.equal(csvRes.response.status, 200);
  assert.match(csvRes.text, /Cliente Alfa Ltda/);
});

test('Fase 2 — Contas a Pagar publica Outbox (TITULO_PAGO e TITULO_ESTORNADO) e conciliação vincula pagamento/recebimento', async () => {
  const ts = new Date().toISOString();
  const ccRes = await req('/api/cadastros/centros-custo', { method: 'POST', body: { nome: 'Admin Fase 2' } });
  assert.equal(ccRes.response.status, 201);
  const ccId = ccRes.data.centro.id;

  const catRes = await req('/api/financeiro/contas-pagar/categorias', { method: 'POST', body: { nome: 'Servicos Fase 2', centroCustoId: ccId } });
  assert.equal(catRes.response.status, 201);
  const catId = catRes.data.categoria.id;

  const fornRes = await req('/api/fornecedores', { method: 'POST', body: { tipoPessoa: 'J', documento: '19131243000197', nomeSistema: 'Fornecedor Teste', razaoSocial: 'Fornecedor Teste Ltda' } });
  assert.equal(fornRes.response.status, 201);
  const fornId = fornRes.data.fornecedor.id;

  const cpRes = await req('/api/financeiro/contas-pagar', {
    method: 'POST',
    body: {
      operacaoId: 'op-cp-f2-1',
      origem: 'MANUAL',
      fornecedorId: fornId,
      centroCustoId: ccId,
      categoriaId: catId,
      descricao: 'Energia elétrica',
      documentoNumero: 'FAT-9901',
      dataEmissao: '2026-12-10',
      dataCompetencia: '2026-12-01',
      valorOriginal: '200.00',
      valorReconhecido: '200.00',
      parcelas: [{ vencimento: '2026-12-20', valor: '200.00' }],
    },
  });
  assert.equal(cpRes.response.status, 201);
  const cp = cpRes.data.conta;
  const parcelaCp = cp.parcelas[0];

  const pag = await req(`/api/financeiro/contas-pagar/${cp.id}/parcelas/${parcelaCp.id}/pagamentos`, {
    method: 'POST',
    body: {
      operacaoId: 'op-cp-pag-1',
      valor: '200,00',
      formaPagamento: 'PIX',
      dataPagamento: '2026-12-20',
      contaBancariaId: bancoAId,
    },
  });
  assert.equal(pag.response.status, 200);
  await outbox.processarOutboxPendente({ limite: 20 });

  const saldos = await req('/api/financeiro/bancos/saldos');
  assert.equal(saldos.data.contas.find((c) => c.id === bancoAId).saldoAtualCentavos, 55000); // 750 - 200

  // Conciliação com transação de extrato
  await db.run("INSERT OR IGNORE INTO contas (id, item_id, tipo, subtipo, nome, numero, saldo, atualizado_em) VALUES ('acc-1', 'item-1', 'BANK', 'CHECKING_ACCOUNT', 'Inter', '123', 550, ?)", [ts]);
  await db.run("INSERT INTO transacoes (id, account_id, tipo_conta, data, descricao, valor, categoria, metodo_pagamento) VALUES ('tx-cp-1', 'acc-1', 'BANK', '2026-12-20T12:00:00Z', 'PGTO ENERGIA', -200, 'Servicos', 'PIX')");
  const conc = await req('/api/conciliacao/conciliar', {
    method: 'POST',
    body: { grupoNumero: 10, extratoIds: ['tx-cp-1'], pagamentoCpIds: [pag.data.pagamentoId] },
  });
  assert.equal(conc.response.status, 200);
  assert.equal(conc.data.resultado.diferenca, 0);

  // Estorno do pagamento CP
  const estCp = await req(`/api/financeiro/contas-pagar/${cp.id}/pagamentos/${pag.data.pagamentoId}/estorno`, {
    method: 'POST',
    body: { operacaoId: 'op-cp-est-1', justificativa: 'Estorno teste integração' },
  });
  assert.equal(estCp.response.status, 200);
  await outbox.processarOutboxPendente({ limite: 20 });

  const saldosFinal = await req('/api/financeiro/bancos/saldos');
  assert.equal(saldosFinal.data.contas.find((c) => c.id === bancoAId).saldoAtualCentavos, 75000);
});

test('Fase 2.1 — Fluxo de Caixa filtrado por banco reflete transferências anteriores, CP valida contaBancariaId, Pix sincroniza sem duplicidade e Conciliação lista CP/CR', async () => {
  // 1. Transferência anterior ao período (novembro) deve compor saldoInicialCentavos no filtro por banco em dezembro
  const trNov = await req('/api/financeiro/bancos/transferencias', {
    method: 'POST',
    body: {
      operacaoId: 'op-transf-nov-f21',
      bancoOrigemId: bancoAId,
      bancoDestinoId: bancoBId,
      valor: '100,00',
      dataTransferencia: '2026-11-15',
      descricao: 'Transferência novembro',
    },
  });
  assert.equal(trNov.response.status, 201);

  const fcBancoB = await req(`/api/financeiro/fluxo-caixa?dataInicial=2026-12-01&dataFinal=2026-12-31&bancoId=${encodeURIComponent(bancoBId)}`);
  assert.equal(fcBancoB.response.status, 200);
  assert.equal(fcBancoB.data.resumo.saldoInicialCentavos, 10000); // +100,00 de novembro no bancoB

  // 2. Contas a Pagar rejeita contaBancariaId inexistente antes de gravar pagamento ou Outbox
  const ccRes = await req('/api/cadastros/centros-custo', { method: 'POST', body: { nome: 'Admin F21' } });
  const catRes = await req('/api/financeiro/contas-pagar/categorias', { method: 'POST', body: { nome: 'Servicos F21', centroCustoId: ccRes.data.centro.id } });
  const fornRes = await req('/api/fornecedores', { method: 'POST', body: { tipoPessoa: 'J', documento: '11222333000181', nomeSistema: 'Forn F21', razaoSocial: 'Forn F21 Ltda' } });
  const cpRes = await req('/api/financeiro/contas-pagar', {
    method: 'POST',
    body: {
      operacaoId: 'op-cp-f21-1',
      origem: 'MANUAL',
      fornecedorId: fornRes.data.fornecedor.id,
      centroCustoId: ccRes.data.centro.id,
      categoriaId: catRes.data.categoria.id,
      descricao: 'Teste banco inválido',
      documentoNumero: 'FAT-F21',
      dataEmissao: '2026-12-10',
      dataCompetencia: '2026-12-01',
      valorOriginal: '50.00',
      valorReconhecido: '50.00',
      parcelas: [{ vencimento: '2026-12-20', valor: '50.00' }],
    },
  });
  assert.equal(cpRes.response.status, 201);
  const pagInvalido = await req(`/api/financeiro/contas-pagar/${cpRes.data.conta.id}/parcelas/${cpRes.data.conta.parcelas[0].id}/pagamentos`, {
    method: 'POST',
    body: {
      operacaoId: 'op-pag-invalido-f21',
      valor: '50,00',
      formaPagamento: 'PIX',
      dataPagamento: '2026-12-20',
      contaBancariaId: 'banco-inexistente-999',
    },
  });
  assert.equal(pagInvalido.response.status, 404);

  // 3. Integração Pix -> Contas a Receber -> Outbox (idempotente mesmo com webhook + consulta simultâneos)
  const ts = new Date().toISOString();
  const pixId = `pix-f21-${crypto.randomUUID()}`;
  await db.run(
    `INSERT INTO cobrancas_pix
     (id, valor, descricao, cobrar_de, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em, concluido_em)
     VALUES (?, 150.00, 'Venda Pix F21', 'Pagador Pix F21', 'COMPLETED', 'CONFIRMADO', ?, ?, ?, ?)`,
    [pixId, bancoBId, ts, ts, ts]
  );

  const { sincronizarCobrancaPixConfirmada } = await import('../src/financeiro/contasReceber.js');
  const s1 = await sincronizarCobrancaPixConfirmada({
    cobrancaPixId: pixId,
    bancoId: bancoBId,
    valorReais: 150.00,
    descricao: 'Venda Pix F21',
    cobrarDe: 'Pagador Pix F21',
    confirmadoEm: '2026-12-15T10:00:00Z',
  });
  const s2 = await sincronizarCobrancaPixConfirmada({
    cobrancaPixId: pixId,
    bancoId: bancoBId,
    valorReais: 150.00,
    descricao: 'Venda Pix F21',
    cobrarDe: 'Pagador Pix F21',
    confirmadoEm: '2026-12-15T10:00:00Z',
  });
  assert.equal(s1.sincronizado, true);
  assert.equal(s1.repetido, false);
  assert.equal(s2.repetido, true);
  assert.equal(s1.contaId, s2.contaId);

  await outbox.processarOutboxPendente({ limite: 20 });
  const saldosPosPix = await req('/api/financeiro/bancos/saldos');
  // bancoB tinha 250 (transf dez) + 100 (transf nov) + 150 (Pix F21) = 500,00 (50000 centavos)
  assert.equal(saldosPosPix.data.contas.find((c) => c.id === bancoBId).saldoAtualCentavos, 50000);

  // 4. Conciliação lista pagamentosCp e recebimentosCr e resumo calcula diferenca=0 corretamente
  const concList = await req('/api/conciliacao/lancamentos');
  assert.equal(concList.response.status, 200);
  assert.ok(Array.isArray(concList.data.pagamentosCp));
  assert.ok(Array.isArray(concList.data.recebimentosCr));
  assert.ok(concList.data.recebimentosCr.some((r) => r.id === s1.recebimentoId));

  const concRes = await req('/api/conciliacao/resumo');
  assert.equal(concRes.response.status, 200);
  assert.equal(concRes.data.resumo.diferencasValor.length, 0);
});

test('Fase 2.1.1 — Conciliação impede duplicidade entre grupos (EXTRATO, COBRANCA, PAGAMENTO_CP, RECEBIMENTO_CR), concorrência e reutilização após desfazer', async () => {
  const mig6 = await db.get('SELECT versao FROM schema_migrations WHERE versao = 6');
  assert.equal(Number(mig6?.versao), 6);

  const ts = new Date().toISOString();
  const txId = `tx-f211-${crypto.randomUUID()}`;
  const pixId = `pix-f211-${crypto.randomUUID()}`;
  await db.run(
    "INSERT INTO transacoes (id, account_id, tipo_conta, data, descricao, valor, categoria, metodo_pagamento) VALUES (?, 'acc-1', 'BANK', '2026-12-21T10:00:00Z', 'TX F211', 80, 'Vendas', 'PIX')",
    [txId]
  );
  await db.run(
    "INSERT INTO cobrancas_pix (id, valor, descricao, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 80.00, 'PIX F211', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)",
    [pixId, bancoAId, ts, ts]
  );

  // Criar um pagamento CP e um recebimento CR dedicados
  const crRes = await req('/api/financeiro/contas-receber', {
    method: 'POST',
    body: {
      operacaoId: `op-cr-f211-${crypto.randomUUID()}`,
      sacado: 'Sacado Conciliacao',
      descricao: 'Titulo Conciliacao',
      valorOriginal: '80,00',
      dataEmissao: '2026-12-21',
      primeiroVencimento: '2026-12-21',
    },
  });
  const recRes = await req(`/api/financeiro/contas-receber/${crRes.data.conta.id}/parcelas/${crRes.data.conta.parcelas[0].id}/receber`, {
    method: 'POST',
    body: { operacaoId: `op-rec-f211-${crypto.randomUUID()}`, valor: '80,00', formaPagamento: 'PIX', dataRecebimento: '2026-12-21', contaBancariaId: bancoAId },
  });
  const recId = recRes.data.recebimentoId;

  const ccRes = await req('/api/cadastros/centros-custo', { method: 'POST', body: { nome: 'CC Conc F211' } });
  const catRes = await req('/api/financeiro/contas-pagar/categorias', { method: 'POST', body: { nome: 'Cat Conc F211', centroCustoId: ccRes.data.centro.id } });
  const fornRes = await req('/api/fornecedores', { method: 'POST', body: { tipoPessoa: 'J', documento: '04252011000110', nomeSistema: 'Forn Conc F211', razaoSocial: 'Forn Conc F211 Ltda' } });
  assert.equal(fornRes.response.status, 201);
  const cpRes = await req('/api/financeiro/contas-pagar', {
    method: 'POST',
    body: {
      operacaoId: `op-cp-f211-${crypto.randomUUID()}`,
      origem: 'MANUAL',
      fornecedorId: fornRes.data.fornecedor.id,
      centroCustoId: ccRes.data.centro.id,
      categoriaId: catRes.data.categoria.id,
      descricao: 'Despesa Conciliacao',
      documentoNumero: 'FAT-F211',
      dataEmissao: '2026-12-21',
      dataCompetencia: '2026-12-01',
      valorOriginal: '40.00',
      valorReconhecido: '40.00',
      parcelas: [{ vencimento: '2026-12-21', valor: '40.00' }],
    },
  });
  const pagRes = await req(`/api/financeiro/contas-pagar/${cpRes.data.conta.id}/parcelas/${cpRes.data.conta.parcelas[0].id}/pagamentos`, {
    method: 'POST',
    body: { operacaoId: `op-pag-f211-${crypto.randomUUID()}`, valor: '40,00', formaPagamento: 'PIX', dataPagamento: '2026-12-21', contaBancariaId: bancoAId },
  });
  const pagId = pagRes.data.pagamentoId;

  // Concilia no Grupo 101
  const g1 = await req('/api/conciliacao/conciliar', {
    method: 'POST',
    body: { grupoNumero: 101, extratoIds: [txId], cobrancaIds: [pixId], pagamentoCpIds: [pagId], recebimentoCrIds: [recId] },
  });
  assert.equal(g1.response.status, 200);

  // Tenta conciliar cada um dos 4 lados no Grupo 102 -> todos 409
  for (const body of [
    { grupoNumero: 102, extratoIds: [txId] },
    { grupoNumero: 102, cobrancaIds: [pixId] },
    { grupoNumero: 102, pagamentoCpIds: [pagId] },
    { grupoNumero: 102, recebimentoCrIds: [recId] },
  ]) {
    const dup = await req('/api/conciliacao/conciliar', { method: 'POST', body });
    assert.equal(dup.response.status, 409);
  }

  // Repetir no mesmo grupo -> 409
  const dupMesmo = await req('/api/conciliacao/conciliar', { method: 'POST', body: { grupoNumero: 101, extratoIds: [txId] } });
  assert.equal(dupMesmo.response.status, 409);

  // Desfazer Grupo 101 permite reutilizar no Grupo 102; concorrência simultânea permite apenas 1 sucesso
  const desf = await req('/api/conciliacao/desfazer/101', { method: 'POST' });
  assert.equal(desf.response.status, 200);

  const [c1, c2] = await Promise.all([
    req('/api/conciliacao/conciliar', { method: 'POST', body: { grupoNumero: 102, extratoIds: [txId] } }),
    req('/api/conciliacao/conciliar', { method: 'POST', body: { grupoNumero: 103, extratoIds: [txId] } }),
  ]);
  const statuses = [c1.response.status, c2.response.status].sort();
  assert.deepEqual(statuses, [200, 409]);
});

test('Fase 2.1.1 — Conferência de valores Pix, contas bancárias inativas, concorrência real (Promise.all) e webhook HTTP', async () => {
  const { sincronizarCobrancaPixConfirmada } = await import('../src/financeiro/contasReceber.js');
  const { criptografarSegredo } = await import('../src/core/criptoCredenciais.js');
  const ts = new Date().toISOString();

  // 1. Conta inativa bloqueada em CP (individual e lote), CR e Pix
  const bancoInativoId = crypto.randomUUID();
  await db.run(
    `INSERT INTO bancos_cadastrados
     (id, provedor, nome_identificacao, ambiente, ativa, nome_banco, agencia, conta, tipo_conta,
      nome_titular, documento, documento_mascarado, ispb, cidade_recebedor, payment_institution_id, criado_em, atualizado_em)
     VALUES (?, 'pluggy', 'Banco Inativo', 'PRODUCAO', 0, 'Banco Inativo', '0001', '99999-0', 'CHECKING_ACCOUNT',
             'Empresa Teste', '12345678000195', '**.345.678/0001-**', '077', 'SAO PAULO', 'inst-2', ?, ?)`,
    [bancoInativoId, ts, ts]
  );

  const crTeste = await req('/api/financeiro/contas-receber', {
    method: 'POST',
    body: { operacaoId: `op-cr-inat-${crypto.randomUUID()}`, sacado: 'Sacado Inat', descricao: 'CR Inat', valorOriginal: '50,00', dataEmissao: '2026-12-21', primeiroVencimento: '2026-12-21' },
  });
  const recInativo = await req(`/api/financeiro/contas-receber/${crTeste.data.conta.id}/parcelas/${crTeste.data.conta.parcelas[0].id}/receber`, {
    method: 'POST',
    body: { operacaoId: `op-rec-inat-${crypto.randomUUID()}`, valor: '50,00', formaPagamento: 'PIX', dataRecebimento: '2026-12-21', contaBancariaId: bancoInativoId },
  });
  assert.equal(recInativo.response.status, 409);

  // Pix sem conta válida não gera baixa nem fallback null
  const pixSemBanco = `pix-sembanco-${crypto.randomUUID()}`;
  await db.run("INSERT INTO cobrancas_pix (id, valor, descricao, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 50.00, 'Pix Sem Banco', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)", [pixSemBanco, bancoInativoId, ts, ts]);
  const resSemBanco = await sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixSemBanco, bancoId: bancoInativoId, valorReais: 50.00 });
  assert.equal(resSemBanco.sincronizado, false);
  assert.equal(resSemBanco.divergencia, true);
  assert.equal(resSemBanco.motivo, 'CONTA_BANCARIA_INATIVA');

  // 2. Divergência de valor (Pix menor que saldo devido) e título cancelado
  const pixDiv = `pix-div-${crypto.randomUUID()}`;
  await db.run("INSERT INTO cobrancas_pix (id, valor, descricao, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 100.00, 'Pix Div', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)", [pixDiv, bancoAId, ts, ts]);
  const crDiv = await req('/api/financeiro/contas-receber', {
    method: 'POST',
    body: {
      operacaoId: `op-cr-div-${crypto.randomUUID()}`,
      sacado: 'Sacado Div',
      descricao: 'Titulo maior que Pix',
      cobrancaPixId: pixDiv,
      valorOriginal: '150,00',
      dataEmissao: '2026-12-21',
      primeiroVencimento: '2026-12-21',
    },
  });
  assert.equal(crDiv.response.status, 201);
  const resDiv = await sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixDiv, bancoId: bancoAId, valorReais: 100.00 });
  assert.equal(resDiv.sincronizado, false);
  assert.equal(resDiv.divergencia, true);
  assert.equal(resDiv.motivo, 'VALOR_DIVERGENTE');
  const divRow = await db.get("SELECT status, motivo FROM pix_sincronizacao_divergencias WHERE cobranca_pix_id = ? AND status = 'PENDENTE'", [pixDiv]);
  assert.equal(divRow?.motivo, 'VALOR_DIVERGENTE');

  // 3. Concorrência real (Promise.all) em sincronizarCobrancaPixConfirmada -> exatamente 1 título, 1 recebimento e 1 Outbox
  const pixConc = `pix-conc-${crypto.randomUUID()}`;
  await db.run("INSERT INTO cobrancas_pix (id, valor, descricao, cobrar_de, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 120.00, 'Pix Concorrente', 'Pagador Conc', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)", [pixConc, bancoAId, ts, ts]);
  const lotes = await Promise.all([
    sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixConc, bancoId: bancoAId, valorReais: 120.00, descricao: 'Pix Concorrente', cobrarDe: 'Pagador Conc', confirmadoEm: '2026-12-21T12:00:00Z' }),
    sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixConc, bancoId: bancoAId, valorReais: 120.00, descricao: 'Pix Concorrente', cobrarDe: 'Pagador Conc', confirmadoEm: '2026-12-21T12:00:00Z' }),
    sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixConc, bancoId: bancoAId, valorReais: 120.00, descricao: 'Pix Concorrente', cobrarDe: 'Pagador Conc', confirmadoEm: '2026-12-21T12:00:00Z' }),
    sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixConc, bancoId: bancoAId, valorReais: 120.00, descricao: 'Pix Concorrente', cobrarDe: 'Pagador Conc', confirmadoEm: '2026-12-21T12:00:00Z' }),
  ]);
  assert.equal(lotes.filter((r) => !r.repetido).length, 1);
  const qtdTitulos = await db.get('SELECT COUNT(*) AS n FROM contas_receber WHERE cobranca_pix_id = ?', [pixConc]);
  const qtdRecs = await db.get("SELECT COUNT(*) AS n FROM contas_receber_recebimentos WHERE operacao_id = ?", [`PIX_CR_REC:${pixConc}`]);
  const qtdOutbox = await db.get("SELECT COUNT(*) AS n FROM outbox_eventos WHERE chave_idempotencia LIKE 'RECEBIMENTO_EFETIVADO:%' AND payload_json LIKE ?", [`%${pixConc}%`]);
  assert.equal(Number(qtdTitulos.n), 1);
  assert.equal(Number(qtdRecs.n), 1);
  assert.equal(Number(qtdOutbox.n), 1);

  // 4. Endpoint HTTP real de webhook (payment_request/updated) com Pluggy fetch mockado e idempotência
  const secretWebhook = 'whsec_teste_fase211_123456';
  const pixWebhookId = `pix-wh-${crypto.randomUUID()}`;
  await db.run(
    'UPDATE bancos_cadastrados SET client_id_enc = ?, client_secret_enc = ?, webhook_secret_enc = ? WHERE id = ?',
    [criptografarSegredo('cid-teste'), criptografarSegredo('csec-teste'), criptografarSegredo(secretWebhook), bancoAId]
  );
  await db.run(
    "INSERT INTO cobrancas_pix (id, valor, descricao, cobrar_de, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 75.00, 'Pix Webhook', 'Cliente WH', 'CREATED', 'NAO_CONFIRMADO', ?, ?, ?)",
    [pixWebhookId, bancoAId, ts, ts]
  );

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.pluggy.ai/auth')) {
      return new Response(JSON.stringify({ apiKey: 'mock-api-key' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`https://api.pluggy.ai/payments/requests/${pixWebhookId}`)) {
      return new Response(JSON.stringify({
        id: pixWebhookId,
        amount: 75,
        description: 'Pix Webhook',
        status: 'COMPLETED',
        completedAt: '2026-12-21T14:00:00Z',
        updatedAt: '2026-12-21T14:00:00Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return fetchOriginal(url, init);
  };

  try {
    const rawBody = JSON.stringify({ event: 'payment_request/updated', eventId: 'evt-wh-1', paymentRequestId: pixWebhookId });
    const tNow = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', secretWebhook).update(`${tNow}.${rawBody}`, 'utf8').digest('hex');

    const wh1 = await fetchOriginal(`${base}/api/webhook/banco-inter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pluggy-Signature': `t=${tNow},v1=${sig}` },
      body: rawBody,
    });
    const wh1Data = await wh1.json();
    assert.equal(wh1.status, 200);
    assert.equal(wh1Data.duplicado, false);

    // Webhook duplicado com mesmo eventId
    const wh2 = await fetchOriginal(`${base}/api/webhook/banco-inter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pluggy-Signature': `t=${tNow},v1=${sig}` },
      body: rawBody,
    });
    const wh2Data = await wh2.json();
    assert.equal(wh2.status, 200);
    assert.equal(wh2Data.duplicado, true);

    const cobrancaPos = await db.get('SELECT status_confirmacao_financeira FROM cobrancas_pix WHERE id = ?', [pixWebhookId]);
    assert.equal(cobrancaPos?.status_confirmacao_financeira, 'CONFIRMADO');
    const recWh = await db.get('SELECT COUNT(*) AS n FROM contas_receber_recebimentos WHERE operacao_id = ?', [`PIX_CR_REC:${pixWebhookId}`]);
    assert.equal(Number(recWh.n), 1);
  } finally {
    globalThis.fetch = fetchOriginal;
  }
});

test('Fase 2.1.1 Corretiva — Desfazimento transacional com histórico e rollback, divergências Pix (cancelado/parcelamento/maior/manual), lote inativo, webhook+polling concorrentes e admin reprocessamento', async () => {
  const mig7 = await db.get('SELECT versao FROM schema_migrations WHERE versao = 7');
  assert.equal(Number(mig7?.versao), 7);

  const { sincronizarCobrancaPixConfirmada } = await import('../src/financeiro/contasReceber.js');
  const { atualizarStatusCobrancaRecebimentoPixBancoInter } = await import('../src/pix/bancoInterPix.js');
  const ts = new Date().toISOString();

  // 1. Desfazimento com falha simulada (rollback integral) + desfazimento normal com histórico detalhado
  const txDesf = `tx-desf-${crypto.randomUUID()}`;
  await db.run(
    "INSERT INTO transacoes (id, account_id, tipo_conta, data, descricao, valor, categoria, metodo_pagamento) VALUES (?, 'acc-1', 'BANK', '2026-12-22T10:00:00Z', 'TX Desf', 60, 'Vendas', 'PIX')",
    [txDesf]
  );
  const gDesf = await req('/api/conciliacao/conciliar', { method: 'POST', body: { grupoNumero: 201, extratoIds: [txDesf] } });
  assert.equal(gDesf.response.status, 200);

  await db.run("CREATE TRIGGER trg_teste_falha_conc BEFORE DELETE ON conciliacoes WHEN OLD.grupo_numero = 201 BEGIN SELECT RAISE(ABORT, 'Falha simulada conc'); END");
  const desfFalha = await req('/api/conciliacao/desfazer/201', { method: 'POST', body: { motivo: 'Teste falha' } });
  assert.equal(desfFalha.response.status, 500);
  await db.run('DROP TRIGGER trg_teste_falha_conc');

  // Rollback preservou tanto conciliacao quanto conciliacao_itens e não gravou histórico órfão
  const itemPreservado = await db.get("SELECT COUNT(*) AS n FROM conciliacao_itens WHERE referencia_id = ?", [txDesf]);
  const histAntes = await db.get('SELECT COUNT(*) AS n FROM conciliacoes_historico WHERE grupo_numero = 201');
  assert.equal(Number(itemPreservado.n), 1);
  assert.equal(Number(histAntes.n), 0);

  const desfOk = await req('/api/conciliacao/desfazer/201', { method: 'POST', body: { motivo: 'Correção de vínculo' } });
  assert.equal(desfOk.response.status, 200);
  const histDepois = await db.get('SELECT motivo, dados_json FROM conciliacoes_historico WHERE grupo_numero = 201');
  assert.equal(histDepois?.motivo, 'Correção de vínculo');
  assert.ok(JSON.parse(histDepois.dados_json).itens.some((i) => i.referencia_id === txDesf));

  // 2. Pagamento em lote em Contas a Pagar com conta inativa -> 409 e nenhum pagamento gravado
  const bancoInativo = await db.get("SELECT id FROM bancos_cadastrados WHERE ativa = 0 LIMIT 1");
  const ccRes = await req('/api/cadastros/centros-custo', { method: 'POST', body: { nome: 'CC Lote Inat' } });
  const catRes = await req('/api/financeiro/contas-pagar/categorias', { method: 'POST', body: { nome: 'Cat Lote Inat', centroCustoId: ccRes.data.centro.id } });
  const fornRes = await req('/api/fornecedores', { method: 'POST', body: { tipoPessoa: 'J', documento: '33000167000101', nomeSistema: 'Forn Lote Inat', razaoSocial: 'Forn Lote Inat Ltda' } });
  const cpLote = await req('/api/financeiro/contas-pagar', {
    method: 'POST',
    body: {
      operacaoId: `op-cp-lote-${crypto.randomUUID()}`,
      origem: 'MANUAL',
      fornecedorId: fornRes.data.fornecedor.id,
      centroCustoId: ccRes.data.centro.id,
      categoriaId: catRes.data.categoria.id,
      descricao: 'Lote inativo',
      documentoNumero: 'FAT-LOTE-INAT',
      dataEmissao: '2026-12-22',
      dataCompetencia: '2026-12-01',
      valorOriginal: '100.00',
      valorReconhecido: '100.00',
      parcelas: [{ vencimento: '2026-12-22', valor: '100.00' }],
    },
  });
  const loteInat = await req('/api/financeiro/contas-pagar/pagamentos-lote', {
    method: 'POST',
    body: {
      operacaoId: `op-lote-inat-${crypto.randomUUID()}`,
      formaPagamento: 'PIX',
      dataPagamento: '2026-12-22',
      contaBancariaId: bancoInativo.id,
      itens: [{ contaId: cpLote.data.conta.id, parcelaId: cpLote.data.conta.parcelas[0].id, valor: '100,00' }],
    },
  });
  assert.equal(loteInat.response.status, 409);

  // 3. Divergências: TITULO_CANCELADO, PARCELAMENTO_INCOMPATIVEL, Pix superior ao saldo, baixa manual divergente vs compatível
  const pixCanc = `pix-canc-${crypto.randomUUID()}`;
  await db.run("INSERT INTO cobrancas_pix (id, valor, descricao, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 50.00, 'Pix Canc', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)", [pixCanc, bancoAId, ts, ts]);
  const crCanc = await req('/api/financeiro/contas-receber', {
    method: 'POST',
    body: { operacaoId: `op-cr-canc-${crypto.randomUUID()}`, sacado: 'Canc', descricao: 'CR Canc', cobrancaPixId: pixCanc, valorOriginal: '50,00', dataEmissao: '2026-12-22', primeiroVencimento: '2026-12-22' },
  });
  await req(`/api/financeiro/contas-receber/${crCanc.data.conta.id}/cancelar`, { method: 'POST', body: { justificativa: 'Cancelado antes do Pix' } });
  const rCanc = await sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixCanc, bancoId: bancoAId, valorReais: 50.00 });
  assert.equal(rCanc.motivo, 'TITULO_CANCELADO');

  const pixParc = `pix-parc-${crypto.randomUUID()}`;
  await db.run("INSERT INTO cobrancas_pix (id, valor, descricao, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 90.00, 'Pix Parc', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)", [pixParc, bancoAId, ts, ts]);
  await req('/api/financeiro/contas-receber', {
    method: 'POST',
    body: { operacaoId: `op-cr-parc-${crypto.randomUUID()}`, sacado: 'Parc', descricao: 'CR Parc', cobrancaPixId: pixParc, valorOriginal: '90,00', dataEmissao: '2026-12-22', primeiroVencimento: '2026-12-22', quantidadeParcelas: 2 },
  });
  const rParc = await sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixParc, bancoId: bancoAId, valorReais: 90.00 });
  assert.equal(rParc.motivo, 'PARCELAMENTO_INCOMPATIVEL');

  // Pix superior ao saldo devido + baixa manual com desconto (incompatível) vs baixa manual integral (compatível)
  const pixMaior = `pix-maior-${crypto.randomUUID()}`;
  await db.run("INSERT INTO cobrancas_pix (id, valor, descricao, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 120.00, 'Pix Maior', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)", [pixMaior, bancoAId, ts, ts]);
  const crMaior = await req('/api/financeiro/contas-receber', {
    method: 'POST',
    body: { operacaoId: `op-cr-maior-${crypto.randomUUID()}`, sacado: 'Maior', descricao: 'CR Menor', cobrancaPixId: pixMaior, valorOriginal: '100,00', dataEmissao: '2026-12-22', primeiroVencimento: '2026-12-22' },
  });
  const rMaior = await sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixMaior, bancoId: bancoAId, valorReais: 120.00 });
  assert.equal(rMaior.motivo, 'VALOR_DIVERGENTE');

  // Baixa manual com desconto (90 < 120) não deve resolver divergência!
  await req(`/api/financeiro/contas-receber/${crMaior.data.conta.id}/parcelas/${crMaior.data.conta.parcelas[0].id}/receber`, {
    method: 'POST',
    body: { operacaoId: `op-rec-desc-${crypto.randomUUID()}`, valor: '90,00', desconto: '10,00', formaPagamento: 'PIX', dataRecebimento: '2026-12-22', contaBancariaId: bancoAId },
  });
  const rManualDesc = await sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixMaior, bancoId: bancoAId, valorReais: 120.00 });
  assert.equal(rManualDesc.sincronizado, false);
  assert.equal(rManualDesc.motivo, 'BAIXA_MANUAL_VALOR_DIVERGENTE');

  // 4. Reprocessamento administrativo (consulta + reprocessar concorrente + RBAC 403)
  const pixRep = `pix-rep-${crypto.randomUUID()}`;
  await db.run("INSERT INTO cobrancas_pix (id, valor, descricao, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 65.00, 'Pix Rep', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)", [pixRep, bancoInativo.id, ts, ts]);
  const rInat = await sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixRep, bancoId: bancoInativo.id, valorReais: 65.00 });
  assert.equal(rInat.motivo, 'CONTA_BANCARIA_INATIVA');

  const negDiv = await req('/api/financeiro/pix/divergencias', { session: tokenSemPerm });
  assert.equal(negDiv.response.status, 403);
  const listaDiv = await req('/api/financeiro/pix/divergencias?status=PENDENTE');
  assert.equal(listaDiv.response.status, 200);
  const divAlvo = listaDiv.data.divergencias.find((d) => d.cobranca_pix_id === pixRep);
  assert.ok(divAlvo);

  // Regularizar conta bancária para ativa e reprocessar em concorrência (Promise.all)
  await db.run('UPDATE bancos_cadastrados SET ativa = 1 WHERE id = ?', [bancoInativo.id]);
  const [rep1, rep2] = await Promise.all([
    req(`/api/financeiro/pix/divergencias/${divAlvo.id}/reprocessar`, { method: 'POST' }),
    req(`/api/financeiro/pix/divergencias/${divAlvo.id}/reprocessar`, { method: 'POST' }),
  ]);
  assert.deepEqual([rep1.response.status, rep2.response.status].sort(), [200, 409]);
  const repOk = rep1.response.status === 200 ? rep1 : rep2;
  assert.equal(repOk.data.divergencia.status, 'RESOLVIDA');
  const qtdRecRep = await db.get('SELECT COUNT(*) AS n FROM contas_receber_recebimentos WHERE operacao_id = ?', [`PIX_CR_REC:${pixRep}`]);
  assert.equal(Number(qtdRecRep.n), 1);

  // 5. Concorrência simultânea entre Webhook HTTP e Polling para a mesma cobrança
  const pixCorr = `pix-corr-${crypto.randomUUID()}`;
  await db.run("INSERT INTO cobrancas_pix (id, valor, descricao, cobrar_de, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 88.00, 'Pix Corr', 'Cli Corr', 'CREATED', 'NAO_CONFIRMADO', ?, ?, ?)", [pixCorr, bancoAId, ts, ts]);
  const secretWebhook = 'whsec_teste_fase211_123456';
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.pluggy.ai/auth')) {
      return new Response(JSON.stringify({ apiKey: 'mock-api-key' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`https://api.pluggy.ai/payments/requests/${pixCorr}`)) {
      return new Response(JSON.stringify({ id: pixCorr, amount: 88, description: 'Pix Corr', status: 'COMPLETED', completedAt: '2026-12-22T15:00:00Z' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return fetchOriginal(url, init);
  };
  try {
    const rawBody = JSON.stringify({ event: 'payment_request/updated', eventId: 'evt-wh-corr', paymentRequestId: pixCorr });
    const tNow = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', secretWebhook).update(`${tNow}.${rawBody}`, 'utf8').digest('hex');

    const [whResp, pollResp] = await Promise.all([
      fetchOriginal(`${base}/api/webhook/banco-inter`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Pluggy-Signature': `t=${tNow},v1=${sig}` },
        body: rawBody,
      }),
      atualizarStatusCobrancaRecebimentoPixBancoInter(pixCorr),
    ]);
    assert.equal(whResp.status, 200);
    assert.equal(pollResp.id, pixCorr);
    await outbox.processarOutboxPendente({ limite: 30 });

    const qtdTitCorr = await db.get('SELECT COUNT(*) AS n FROM contas_receber WHERE cobranca_pix_id = ?', [pixCorr]);
    const qtdRecCorr = await db.get('SELECT COUNT(*) AS n FROM contas_receber_recebimentos WHERE operacao_id = ?', [`PIX_CR_REC:${pixCorr}`]);
    const qtdMovCorr = await db.get("SELECT COUNT(*) AS n FROM bancos_movimentacoes WHERE origem_modulo = 'CONTAS_RECEBER' AND descricao LIKE ?", [`%${pixCorr}%`]);
    const qtdOutCorr = await db.get("SELECT COUNT(*) AS n FROM outbox_eventos WHERE tipo = 'RECEBIMENTO_EFETIVADO' AND payload_json LIKE ?", [`%${pixCorr}%`]);
    assert.equal(Number(qtdTitCorr.n), 1);
    assert.equal(Number(qtdRecCorr.n), 1);
    assert.equal(Number(qtdOutCorr.n), 1);
    assert.ok(Number(qtdMovCorr.n) <= 1);
  } finally {
    globalThis.fetch = fetchOriginal;
  }
});

test('Fase 2.1.2 — XSS seguro em pix-divergencias.js e bloqueio de reprocessamento de divergência RESOLVIDA (inclusive concorrente)', async () => {
  // 1. Verificar ausência de innerHTML em pix-divergencias.js e renderização literal via textContent
  const vm = await import('node:vm');
  const scriptPath = path.resolve('frontend/modulos/menu_inicial/financeiro/contas-a-receber/pix-divergencias/pix-divergencias.js');
  const codigoUi = fs.readFileSync(scriptPath, 'utf8');
  assert.equal(codigoUi.includes('innerHTML'), false, 'pix-divergencias.js não deve usar innerHTML');

  const criarNo = (tag) => {
    const no = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      _text: '',
      title: '',
      listeners: {},
      set innerHTML(_v) { throw new Error('innerHTML proibido em pix-divergencias.js'); },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v ?? ''); },
      appendChild(c) { this.children.push(c); return c; },
      append(...args) { for (const a of args) this.children.push(a); },
      replaceChildren(...args) { this.children = [...args]; },
      addEventListener(ev, fn) { this.listeners[ev] = fn; },
    };
    return no;
  };

  const elementos = {
    filtroStatusDiv: { value: 'PENDENTE' },
    filtroIniDiv: { value: '' },
    filtroFimDiv: { value: '' },
    btnAtualizarDiv: criarNo('button'),
    tbodyDivergencias: criarNo('tbody'),
    statusDivMsg: criarNo('p'),
  };

  const xss1 = '<img src=x onerror=alert(1)>';
  const xss2 = '<script>alert(1)</script>';
  const sandbox = {
    document: {
      createElement: criarNo,
      getElementById: (id) => elementos[id] || null,
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        divergencias: [{
          id: 'div-xss-1',
          cobranca_pix_id: xss1,
          detalhes: xss2,
          numero_titulo: xss2,
          motivo: xss1,
          valor_pix_centavos: 5000,
          valor_titulo_saldo_centavos: 10000,
          status: 'PENDENTE',
          tentativas: 1,
          ultima_tentativa_em: '2026-12-15T20:00:00Z',
        }],
      }),
    }),
    URLSearchParams,
    console,
  };
  vm.runInNewContext(codigoUi, sandbox);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elementos.tbodyDivergencias.children.length, 1);
  const linha = elementos.tbodyDivergencias.children[0];
  assert.equal(linha.children[0].textContent, xss1);
  assert.equal(linha.children[0].title, xss2);
  assert.equal(linha.children[1].textContent, xss2);
  assert.equal(linha.children[2].textContent, xss1);
  assert.equal(linha.children[8].children[0].textContent, 'Reprocessar');

  // 2. Bloqueio 409 ao reprocessar divergência já RESOLVIDA (individual e concorrente) e concorrência em PENDENTE
  const { sincronizarCobrancaPixConfirmada } = await import('../src/financeiro/contasReceber.js');
  const ts = new Date().toISOString();
  const bancoTempId = crypto.randomUUID();
  await db.run(
    `INSERT INTO bancos_cadastrados
     (id, provedor, nome_identificacao, ambiente, ativa, nome_banco, agencia, conta, tipo_conta,
      nome_titular, documento, documento_mascarado, ispb, cidade_recebedor, payment_institution_id, criado_em, atualizado_em)
     VALUES (?, 'pluggy', 'Banco F212', 'PRODUCAO', 0, 'Banco F212', '0001', '77777-0', 'CHECKING_ACCOUNT',
             'Empresa F212', '12345678000195', '**.345.678/0001-**', '077', 'SAO PAULO', 'inst-f212', ?, ?)`,
    [bancoTempId, ts, ts]
  );

  const pixF212 = `pix-f212-${crypto.randomUUID()}`;
  await db.run(
    "INSERT INTO cobrancas_pix (id, valor, descricao, cobrar_de, status, status_confirmacao_financeira, banco_id, criado_em, atualizado_em) VALUES (?, 95.00, 'Pix F212', 'Cli F212', 'COMPLETED', 'CONFIRMADO', ?, ?, ?)",
    [pixF212, bancoTempId, ts, ts]
  );
  const rDiv = await sincronizarCobrancaPixConfirmada({ cobrancaPixId: pixF212, bancoId: bancoTempId, valorReais: 95.00 });
  assert.equal(rDiv.motivo, 'CONTA_BANCARIA_INATIVA');
  const divRow = await db.get("SELECT id FROM pix_sincronizacao_divergencias WHERE cobranca_pix_id = ? AND status = 'PENDENTE'", [pixF212]);

  // Ativar banco e disparar 2 reprocessamentos simultâneos para a divergência PENDENTE -> exatamente 1 (200) e 1 (409)
  await db.run('UPDATE bancos_cadastrados SET ativa = 1 WHERE id = ?', [bancoTempId]);
  const [p1, p2] = await Promise.all([
    req(`/api/financeiro/pix/divergencias/${divRow.id}/reprocessar`, { method: 'POST' }),
    req(`/api/financeiro/pix/divergencias/${divRow.id}/reprocessar`, { method: 'POST' }),
  ]);
  assert.deepEqual([p1.response.status, p2.response.status].sort(), [200, 409]);

  // Mais 2 solicitações simultâneas na divergência já RESOLVIDA -> ambas 409
  const [r1, r2] = await Promise.all([
    req(`/api/financeiro/pix/divergencias/${divRow.id}/reprocessar`, { method: 'POST' }),
    req(`/api/financeiro/pix/divergencias/${divRow.id}/reprocessar`, { method: 'POST' }),
  ]);
  assert.equal(r1.response.status, 409);
  assert.equal(r2.response.status, 409);

  const divFinal = await db.get('SELECT status, tentativas FROM pix_sincronizacao_divergencias WHERE id = ?', [divRow.id]);
  assert.equal(divFinal.status, 'RESOLVIDA');
  assert.equal(Number(divFinal.tentativas), 1);

  const qtdTit = await db.get('SELECT COUNT(*) AS n FROM contas_receber WHERE cobranca_pix_id = ?', [pixF212]);
  const qtdRec = await db.get('SELECT COUNT(*) AS n FROM contas_receber_recebimentos WHERE operacao_id = ?', [`PIX_CR_REC:${pixF212}`]);
  const qtdOut = await db.get("SELECT COUNT(*) AS n FROM outbox_eventos WHERE tipo = 'RECEBIMENTO_EFETIVADO' AND payload_json LIKE ?", [`%${pixF212}%`]);
  assert.equal(Number(qtdTit.n), 1);
  assert.equal(Number(qtdRec.n), 1);
  assert.equal(Number(qtdOut.n), 1);
});
