import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-e2e-nov-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let estoque;
let tokenDono;
const senha = 'TesteSeguro2026!';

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
  return { response, data };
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

  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_nov', nomeExibicao: 'Dono Novembro', senha },
  });
  tokenDono = (await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_nov', senha },
  })).data.tokenSessao;
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('E2E Novembro (2026-11): Solicitação -> OC -> Recebimento -> CP/Pagamento -> Pedido -> PDV (zerando estoque) -> Conciliação -> SPED zerado -> Fechamento Fiscal', async () => {
  // 1. Cadastros base
  const cliente = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente Novembro', nomeSistema: 'Cliente Novembro' },
  })).data.cliente;

  const fornecedor = (await req('/api/fornecedores', {
    method: 'POST',
    body: { tipoPessoa: 'J', documento: '19131243000197', razaoSocial: 'Fornecedor Nov Ltda', nomeSistema: 'Fornecedor Nov' },
  })).data.fornecedor;

  const centro = (await req('/api/cadastros/centros-custo', {
    method: 'POST',
    body: { nome: 'Operacional Nov' },
  })).data.centro;

  const catDesp = (await req('/api/financeiro/contas-pagar/categorias', {
    method: 'POST',
    body: { nome: 'Mercadorias Nov', centroCustoId: centro.id },
  })).data.categoria;

  const cond = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'À Vista Nov', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao;

  const dep = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito Novembro' },
  })).data.deposito;

  const prodA = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto A Nov', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto;
  const prodB = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto B Nov', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto;

  // Margem 0% com preço manual igual ao custo de compra (R$ 50,00 e R$ 100,00) para fechar SPED zerado
  await req(`/api/cadastros/margens-lucro/${prodA.id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 5000 },
  });
  await req(`/api/cadastros/margens-lucro/${prodB.id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 10000 },
  });

  const bancoCaixa = (await req('/api/cadastros/bancos', {
    method: 'POST',
    body: { provedor: 'caixa', nomeBanco: 'Caixa (Dinheiro em Mãos)', nomeIdentificacao: 'Caixa Nov', ativa: true, senhaConfirmacao: senha },
  })).data.banco;

  // 2. Solicitação de Compra -> Ordem de Compra (10 x R$ 50,00 + 5 x R$ 100,00 = R$ 1.000,00)
  const sol = await req('/api/compras/solicitacoes', {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      centroCustoId: centro.id,
      justificativa: 'Reposição de novembro',
      prioridade: 'NORMAL',
      itens: [
        { produtoId: prodA.id, quantidade: '10' },
        { produtoId: prodB.id, quantidade: '5' },
      ],
    },
  });
  assert.equal(sol.response.status, 201);

  const itemSolA = sol.data.solicitacao.itens.find((i) => i.produto_id === prodA.id);
  const itemSolB = sol.data.solicitacao.itens.find((i) => i.produto_id === prodB.id);
  const ocRes = await req('/api/compras/ordens', {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      solicitacaoId: sol.data.solicitacao.id,
      centroCustoId: centro.id,
      condicaoPagamentoId: cond.id,
      itens: [
        { solicitacaoItemId: itemSolA.id, produtoId: prodA.id, fornecedorId: fornecedor.id, quantidade: '10', valorUnitario: '50.00', desconto: '0' },
        { solicitacaoItemId: itemSolB.id, produtoId: prodB.id, fornecedorId: fornecedor.id, quantidade: '5', valorUnitario: '100.00', desconto: '0' },
      ],
    },
  });
  assert.equal(ocRes.response.status, 201);
  const oc = ocRes.data.ordens[0];

  // 3. Recebimento físico com NF em 2026-11-10
  const recRes = await req(`/api/compras/ordens/${oc.id}/recebimentos`, {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      documentoTipo: 'NFE',
      documentoNumero: '11001',
      dataEmissaoNF: '2026-11-10',
      depositoId: dep.id,
      itens: [
        { ordemItemId: oc.itens[0].id, quantidade: '10' },
        { ordemItemId: oc.itens[1].id, quantidade: '5' },
      ],
    },
  });
  assert.equal(recRes.response.status, 200);

  // 4. Lançamento Fiscal (CP) + Conferência + Pagamento em 2026-11-12 (R$ 1.000,00)
  const cpRes = await req('/api/financeiro/contas-pagar', {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      origem: 'ORDEM_DE_COMPRA',
      ordemCompraId: oc.id,
      recebimentoIds: [recRes.data.recebimento?.id || recRes.data.ordem.recebimentos[0].id],
      fornecedorId: fornecedor.id,
      centroCustoId: centro.id,
      categoriaId: catDesp.id,
      descricao: 'NF 11001 Compra Novembro',
      documentoOrigem: 'NFE',
      documentoNumero: '11001',
      dataEmissao: '2026-11-10',
      dataCompetencia: '2026-11-01',
      dataLancamento: '2026-11-10',
      valorOriginal: '1000.00',
      parcelas: [{ numero: 1, vencimento: '2026-11-12', valor: '1000.00' }],
    },
  });
  assert.equal(cpRes.response.status, 201);
  const cp = cpRes.data.conta;

  if (cp.situacao_conferencia !== 'CONFERIDO') {
    const conf = await req(`/api/financeiro/contas-pagar/${cp.id}/conferir`, {
      method: 'POST',
      body: { observacoes: 'NF conferida' },
    });
    assert.equal(conf.response.status, 200);
  }

  const pag = await req(`/api/financeiro/contas-pagar/${cp.id}/parcelas/${cp.parcelas[0].id}/pagamentos`, {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      valor: '1000.00',
      dataPagamento: '2026-11-12',
      formaPagamento: 'DINHEIRO',
      contaBancariaId: bancoCaixa.id,
    },
  });
  assert.equal(pag.response.status, 200);

  // 5. Venda por Pedido (6 un Prod A + 3 un Prod B = R$ 600,00) + Recebimento
  const pedRes = await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      clienteId: cliente.id,
      condicaoPagamentoId: cond.id,
      itens: [
        { produtoId: prodA.id, quantidade: '6' },
        { produtoId: prodB.id, quantidade: '3' },
      ],
    },
  });
  assert.equal(pedRes.response.status, 201);
  const ped = pedRes.data.pedido;

  assert.equal((await req(`/api/vendas/pedidos/${ped.id}/confirmar`, { method: 'POST' })).response.status, 200);
  for (const it of ped.itens) {
    assert.equal((await req(`/api/vendas/pedidos/${ped.id}/reservas`, {
      method: 'POST',
      body: { pedidoItemId: it.id, depositoId: dep.id, quantidade: String(it.quantidade) },
    })).response.status, 201);
  }
  const fatRes = await req(`/api/vendas/pedidos/${ped.id}/faturar`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID() },
  });
  assert.equal(fatRes.response.status, 200);
  const crPed = fatRes.data.contaReceber;
  assert.equal(crPed.valor_original_centavos, 60000);

  const recPed = await req(`/api/financeiro/contas-receber/${crPed.id}/parcelas/${crPed.parcelas[0].id}/receber`, {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      valor: '600.00',
      dataRecebimento: '2026-11-15',
      formaPagamento: 'DINHEIRO',
      contaBancariaId: bancoCaixa.id,
    },
  });
  assert.equal(recPed.response.status, 200);

  // 6. Venda por PDV com abertura/fechamento de caixa (4 un Prod A + 2 un Prod B = R$ 400,00 -> zera o estoque!)
  assert.equal((await req('/api/vendas/pdv/caixa/abrir', {
    method: 'POST',
    body: { valorAberturaCentavos: 0, contaBancariaId: bancoCaixa.id },
  })).response.status, 201);

  const pdvRes = await req('/api/vendas/pdv/finalizar', {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      depositoId: dep.id,
      condicaoPagamentoId: cond.id,
      formaPagamento: 'DINHEIRO',
      receberAgora: true,
      contaBancariaId: bancoCaixa.id,
      itens: [
        { produtoId: prodA.id, quantidade: '4' },
        { produtoId: prodB.id, quantidade: '2' },
      ],
    },
  });
  assert.equal(pdvRes.response.status, 201);
  assert.equal(pdvRes.data.pedido.valorTotalCentavos, 40000);

  assert.equal((await req('/api/vendas/pdv/caixa/fechar', {
    method: 'POST',
    body: { valorInformadoDinheiroCentavos: 40000 },
  })).response.status, 200);

  // Verificar estoques zerados
  assert.equal(await estoque.saldoDisponivelNoLocal(prodA.id, 'UN', dep.id), 0);
  assert.equal(await estoque.saldoDisponivelNoLocal(prodB.id, 'UN', dep.id), 0);

  // 7. Conciliação bancária (extrato entrada +600 x CR +600, e extrato saída -1000 x CP -1000)
  await db.run(
    `INSERT OR IGNORE INTO contas (id, item_id, tipo, subtipo, nome, numero, saldo, atualizado_em)
     VALUES ('acc-nov', 'item-nov', 'BANK', 'CHECKING_ACCOUNT', 'Conta Nov', '001', 0, ?)`,
    [new Date().toISOString()]
  );
  const extRecId = crypto.randomUUID();
  const extPagId = crypto.randomUUID();
  await db.run(
    `INSERT INTO transacoes (id, account_id, tipo_conta, data, descricao, valor, categoria, metodo_pagamento)
     VALUES (?, 'acc-nov', 'BANK', '2026-11-15T14:00:00Z', 'Recebimento pedido Nov', 600, 'Vendas', 'DINHEIRO')`,
    [extRecId]
  );
  await db.run(
    `INSERT INTO transacoes (id, account_id, tipo_conta, data, descricao, valor, categoria, metodo_pagamento)
     VALUES (?, 'acc-nov', 'BANK', '2026-11-12T14:00:00Z', 'Pagamento NF 11001 Nov', -1000, 'Compras', 'DINHEIRO')`,
    [extPagId]
  );
  const concRec = await req('/api/conciliacao/conciliar', {
    method: 'POST',
    body: { grupoNumero: 1, extratoIds: [extRecId], recebimentoCrIds: [recPed.data.recebimentoId] },
  });
  assert.equal(concRec.response.status, 200);
  const concPag = await req('/api/conciliacao/conciliar', {
    method: 'POST',
    body: { grupoNumero: 2, extratoIds: [extPagId], pagamentoCpIds: [pag.data.pagamentoId] },
  });
  assert.equal(concPag.response.status, 200);

  // 9. SPED Gerencial do ciclo completo deve fechar ZERADO (Entradas = Vendas = 1000, Recebido = Pago = 1000)
  const hojeIso = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const sped = await req(`/api/fiscal/sped-gerencial?dataInicial=2026-11-01&dataFinal=${hojeIso}`);
  assert.equal(sped.response.status, 200);
  assert.equal(sped.data.resumo.totalVendido, 1000);
  assert.equal(sped.data.resumo.totalNotasEntrada, 1000);
  assert.equal(sped.data.resumo.totalRecebido, 1000);
  assert.equal(sped.data.resumo.totalPago, 1000);
  assert.equal(sped.data.resumo.resultadoCaixaPeriodo, 0);
  assert.equal(sped.data.resumo.saldoOperacionalVendasEntradas, 0);

  // Soma do CSV Power BI (Valor_Assinado_BRL) deve fechar exatamente em 0,00
  const csvRes = await req(`/api/fiscal/sped-gerencial/exportar-csv?dataInicial=2026-11-01&dataFinal=${hojeIso}`);
  assert.equal(csvRes.response.status, 200);
  const linhasCsv = csvRes.data.raw.replace(/^\uFEFF/, '').trim().split(/\r?\n/).slice(1);
  let somaAssinado = 0;
  for (const linha of linhasCsv) {
    const cols = linha.split(';').map((c) => c.replace(/^"|"$/g, ''));
    const vAssinado = cols[cols.length - 1];
    if (vAssinado) somaAssinado += Number(vAssinado.replace(',', '.'));
  }
  assert.equal(Math.round(somaAssinado * 100), 0);

  // 10. Fechamento Fiscal de 2026-11 e verificação da trava de período
  const fech = await req('/api/fiscal/fechamentos/fechar', {
    method: 'POST',
    body: { competencia: '2026-11', observacoes: 'Fechamento de Novembro', senhaConfirmacao: senha },
  });
  assert.equal(fech.response.status, 200);
  assert.equal(fech.data.fechamento.status, 'FECHADO');

  // Tentar movimentar estoque ou pagar em 2026-11 deve retornar HTTP 409
  await assert.rejects(
    () => estoque.registrarMovimentacaoEstoque(prodA.id, {
      operacaoId: crypto.randomUUID(),
      tipo: 'ENTRADA',
      quantidade: '1',
      depositoId: dep.id,
      dataMovimentacao: '2026-11-20',
      motivo: 'Tentativa em período fechado',
    }, { id: 'dono', username: 'dono_nov', nomeExibicao: 'Dono', perfil: 'PROPRIETARIO', flags: {} }),
    (err) => err.status === 409 && /2026-11.*fechado/i.test(err.message)
  );

  // Reabrir período 2026-11 com justificativa
  const reab = await req('/api/fiscal/fechamentos/reabrir', {
    method: 'POST',
    body: { competencia: '2026-11', justificativa: 'Ajuste pós-conferência', senhaConfirmacao: senha },
  });
  assert.equal(reab.response.status, 200);
  assert.equal(reab.data.fechamento.status, 'ABERTO');
});
