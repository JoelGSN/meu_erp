import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-fase36-'));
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
let tokenDashVendas;
let tokenDashFin;
let tokenRelVis;
let tokenRelExp;
let tokenFaturista;
let tokenSemPerm;
let clienteId;
let clienteInjId;
let prodId;
let depId;
let condId;
let bancoId;

function hojeBr() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function somarDias(iso, dias) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

async function req(url, { method = 'GET', body, session = tokenDono } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers['x-session-token'] = session;
  const response = await fetchOriginal(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const buf = Buffer.from(await response.arrayBuffer());
  const text = buf.toString('utf8');
  let data = {};
  try { data = JSON.parse(text); } catch {}
  return { response, data, text, buf };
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
    method: 'POST', session: null, body: { username: 'dono_36', nomeExibicao: 'Dono 36', senha },
  });
  const l = await req('/api/auth/login', {
    method: 'POST', session: null, body: { username: 'dono_36', senha },
  });
  tokenDono = l.data.tokenSessao;
  usuarioDono = l.data.usuario;

  const criarUser = async (username, perms = []) => {
    const u = (await req('/api/opcoes/usuarios', {
      method: 'POST',
      body: { username, nomeExibicao: username, senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
    })).data.usuario;
    if (perms.length) {
      await req(`/api/opcoes/rbac/usuarios/${u.id}/governanca`, {
        method: 'PUT',
        body: {
          perfisIds: [],
          excecoes: perms.map((permissaoCodigo) => ({ permissaoCodigo, tipo: 'CONCEDER' })),
          senhaConfirmacao: senha,
        },
      });
    }
    return (await req('/api/auth/login', { method: 'POST', session: null, body: { username, senha } })).data.tokenSessao;
  };

  tokenDashVendas = await criarUser('u_dash_vendas_36', ['dashboard.vendas.visualizar']);
  tokenDashFin = await criarUser('u_dash_fin_36', ['dashboard.financeiro.visualizar']);
  tokenRelVis = await criarUser('u_rel_vis_36', ['vendas.relatorios.visualizar']);
  tokenRelExp = await criarUser('u_rel_exp_36', ['vendas.relatorios.exportar']);
  tokenFaturista = await criarUser('u_fat_36', ['vendas.pedido.faturar']);
  tokenSemPerm = await criarUser('u_sem_perm_36', []);

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente Normal João', nomeSistema: 'Cliente Normal João' },
  })).data.cliente.id;

  // Cliente com caracteres especiais, vírgulas, aspas, quebra de linha e prefixo CSV Injection
  clienteInjId = (await req('/api/clientes', {
    method: 'POST',
    body: {
      tipoPessoa: 'F',
      documento: '71428793860',
      nomeCompleto: '=SOMA(1,2); "Atenção", São Paulo',
      nomeSistema: '=SOMA(1,2); "Atenção", São Paulo',
    },
  })).data.cliente.id;

  prodId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod 36', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;

  depId = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito 36' },
  })).data.deposito.id;

  condId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'Vista 36', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;

  const bancoRes = await req('/api/cadastros/bancos', {
    method: 'POST',
    body: {
      provedor: 'mercadopago',
      nomeBanco: 'Mercado Pago',
      nomeIdentificacao: 'Conta 36',
      ambiente: 'SANDBOX',
      ativa: true,
      agencia: '0001',
      conta: '123456',
      tipoConta: 'CHECKING_ACCOUNT',
      nomeTitular: 'Empresa 36',
      documento: '19131243000197',
      ispb: '10573521',
      accessToken: 'APP_USR_36',
      publicKey: 'APP_PUB_36',
      webhookSecret: 'wh-36',
      senhaConfirmacao: senha,
    },
  });
  bancoId = bancoRes.data.banco.id;

  await estoque.registrarMovimentacaoEstoque(prodId, {
    operacaoId: crypto.randomUUID(), tipo: 'ENTRADA', quantidade: '100', depositoId: depId, motivo: 'Carga 36',
  }, usuarioDono);
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 3.6: Dashboard Vendas, Dashboard Contas a Receber (limites 0/10/11/20/21/30, estorno, cancelamento), Relatórios, CSV Injection, RBAC e Integridade', async () => {
  const hoje = hojeBr();

  const definirPreco = (c) => req(`/api/cadastros/margens-lucro/${prodId}`, { method: 'PUT', body: { margemPercentual: 0, precoBaseManualCentavos: c } });

  // --- Cenário de Vendas ---
  // 1 orçamento ABERTO, 1 APROVADO, 1 CANCELADO
  await definirPreco(1000);
  await req('/api/vendas/orcamentos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prodId, quantidade: '1', valorUnitarioCentavos: 1000 }] },
  });
  await definirPreco(2000);
  const orcApr = (await req('/api/vendas/orcamentos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prodId, quantidade: '1', valorUnitarioCentavos: 2000 }] },
  })).data.orcamento;
  await req(`/api/vendas/orcamentos/${orcApr.id}/aprovar`, { method: 'POST' });

  await definirPreco(3000);
  const orcCanc = (await req('/api/vendas/orcamentos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prodId, quantidade: '1', valorUnitarioCentavos: 3000 }] },
  })).data.orcamento;
  await req(`/api/vendas/orcamentos/${orcCanc.id}/cancelar`, { method: 'POST', body: { justificativa: 'Cancelado teste 36' } });

  // 1 pedido ABERTO, 1 CONFIRMADO, 1 CANCELADO, 2 FATURADOS
  await definirPreco(1500);
  await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prodId, quantidade: '1', valorUnitarioCentavos: 1500 }] },
  });
  await definirPreco(2500);
  const pedConf = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prodId, quantidade: '1', valorUnitarioCentavos: 2500 }] },
  })).data.pedido;
  await req(`/api/vendas/pedidos/${pedConf.id}/confirmar`, { method: 'POST' });

  await definirPreco(3500);
  const pedCanc = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prodId, quantidade: '1', valorUnitarioCentavos: 3500 }] },
  })).data.pedido;
  await req(`/api/vendas/pedidos/${pedCanc.id}/cancelar`, { method: 'POST', body: { justificativa: 'Pedido cancelado 36' } });

  const faturar = async (cId, valorCentavos) => {
    await definirPreco(valorCentavos);
    const p = (await req('/api/vendas/pedidos', {
      method: 'POST',
      body: { clienteId: cId, condicaoPagamentoId: condId, itens: [{ produtoId: prodId, quantidade: '1', valorUnitarioCentavos: valorCentavos }] },
    })).data.pedido;
    await req(`/api/vendas/pedidos/${p.id}/confirmar`, { method: 'POST' });
    await req(`/api/vendas/pedidos/${p.id}/reservas`, {
      method: 'POST',
      body: { pedidoItemId: p.itens[0].id, depositoId: depId, quantidade: '1' },
    });
    const f = await req(`/api/vendas/pedidos/${p.id}/faturar`, {
      method: 'POST',
      body: { operacaoId: crypto.randomUUID() },
    });
    assert.equal(f.response.status, 200);
    return f.data.pedido;
  };

  await faturar(clienteId, 10000); // R$ 100,00
  await faturar(clienteInjId, 5000); // R$ 50,00

  // --- Cenário de Contas a Receber (limites exatos) ---
  const criarCrComParcelas = async (parcelas, cancelar = false) => {
    const total = parcelas.reduce((s, p) => s + p.valorCentavos, 0);
    const cr = (await req('/api/financeiro/contas-receber', {
      method: 'POST',
      body: {
        operacaoId: crypto.randomUUID(),
        sacado: 'Sacado 36',
        descricao: 'Teste Limites 36',
        origem: 'MANUAL',
        valorOriginalCentavos: total,
        dataEmissao: hoje,
        parcelas,
      },
    })).data.conta;
    if (cancelar) {
      await req(`/api/financeiro/contas-receber/${cr.id}/cancelar`, {
        method: 'POST',
        body: { justificativa: 'Cancelado teste 36' },
      });
    }
    return cr;
  };

  // Vencida (-1d: 1000), Hoje (0d: 2000), +10d (3000), +11d (4000), +20d (5000), +21d (6000), +30d (7000), +31d (8000 - fora)
  const crLim = await criarCrComParcelas([
    { vencimento: somarDias(hoje, -1), valorCentavos: 1000 },
    { vencimento: hoje, valorCentavos: 2000 },
    { vencimento: somarDias(hoje, 10), valorCentavos: 3000 },
    { vencimento: somarDias(hoje, 11), valorCentavos: 4000 },
    { vencimento: somarDias(hoje, 20), valorCentavos: 5000 },
    { vencimento: somarDias(hoje, 21), valorCentavos: 6000 },
    { vencimento: somarDias(hoje, 30), valorCentavos: 7000 },
    { vencimento: somarDias(hoje, 31), valorCentavos: 8000 },
  ]);

  // Título cancelado (não deve contar)
  await criarCrComParcelas([{ vencimento: somarDias(hoje, -2), valorCentavos: 9999 }], true);

  // Recebimento parcial na parcela de hoje (500 de 2000 -> resta 1500)
  await req(`/api/financeiro/contas-receber/${crLim.id}/parcelas/${crLim.parcelas[1].id}/receber`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), valorCentavos: 500, formaPagamento: 'PIX', dataRecebimento: hoje, contaBancariaId: bancoId },
  });
  // Recebimento total na parcela +10d (3000) e depois estorno -> volta saldo 3000
  const rec10 = (await req(`/api/financeiro/contas-receber/${crLim.id}/parcelas/${crLim.parcelas[2].id}/receber`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), valorCentavos: 3000, formaPagamento: 'PIX', dataRecebimento: hoje, contaBancariaId: bancoId },
  })).data;
  await req(`/api/financeiro/contas-receber/${crLim.id}/recebimentos/${rec10.recebimentoId}/estorno`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), justificativa: 'Estorno teste 36' },
  });

  // Recebimento integral em outro título (1200) -> não deve contar como pendente, deve somar no recebido do mês (500 + 1200 = 1700)
  const crPago = await criarCrComParcelas([{ vencimento: hoje, valorCentavos: 1200 }]);
  await req(`/api/financeiro/contas-receber/${crPago.id}/parcelas/${crPago.parcelas[0].id}/receber`, {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), valorCentavos: 1200, formaPagamento: 'PIX', dataRecebimento: hoje, contaBancariaId: bancoId },
  });

  // Snapshot de integridade antes das consultas
  const snapAntes = await db.get(
    `SELECT
      (SELECT COUNT(*) FROM pedidos_venda) AS peds,
      (SELECT COUNT(*) FROM contas_receber_parcelas) AS parcs,
      (SELECT COUNT(*) FROM contas_receber_recebimentos) AS recs,
      (SELECT COUNT(*) FROM outbox_eventos) AS outs,
      (SELECT COUNT(*) FROM fluxo_caixa_lancamentos) AS fcs`
  );

  // --- Validação RBAC Dashboard ---
  const dVendas = await req('/api/dashboard', { session: tokenDashVendas });
  assert.equal(dVendas.response.status, 200);
  assert.ok(dVendas.data.vendas);
  assert.equal(dVendas.data.contasReceber, null);
  assert.equal(dVendas.data.financeiro, null);
  assert.equal(dVendas.data.vendas.orcamentosAbertos, 1);
  assert.equal(dVendas.data.vendas.orcamentosAprovadosNaoConvertidos, 1);
  assert.equal(dVendas.data.vendas.pedidosAbertos, 1);
  assert.equal(dVendas.data.vendas.pedidosAguardandoFaturamento, 1);
  assert.equal(dVendas.data.vendas.pedidosFaturadosMes, 2);
  assert.equal(dVendas.data.vendas.valorFaturadoMesCentavos, 15000);

  const dFin = await req('/api/dashboard', { session: tokenDashFin });
  assert.equal(dFin.response.status, 200);
  assert.equal(dFin.data.vendas, null);
  assert.ok(dFin.data.contasReceber);
  // Atraso: 1000 (1 parcela)
  assert.equal(dFin.data.contasReceber.totalAtrasoCentavos, 1000);
  assert.equal(dFin.data.contasReceber.qtdParcelasVencidas, 1);
  // 0..10d: (2000 - 500) + 3000 (estornado) + 10000 (ped fat 1) + 5000 (ped fat 2) = 19500
  assert.equal(dFin.data.contasReceber.aReceber10dCentavos, 19500);
  // 11..20d: 4000 + 5000 = 9000
  assert.equal(dFin.data.contasReceber.aReceber20dCentavos, 9000);
  // 21..30d: 6000 + 7000 = 13000
  assert.equal(dFin.data.contasReceber.aReceber30dCentavos, 13000);
  // Recebido no mês: 500 + 3000 - 3000 + 1200 = 1700
  assert.equal(dFin.data.contasReceber.totalRecebidoMesCentavos, 1700);

  // --- Relatórios & RBAC ---
  assert.equal((await req('/api/vendas/relatorios', { session: tokenSemPerm })).response.status, 403);
  assert.equal((await req('/api/vendas/relatorios', { session: tokenRelExp })).response.status, 403);
  assert.equal((await req('/api/vendas/relatorios/exportar', { session: tokenRelVis })).response.status, 403);
  assert.equal((await req('/api/vendas/relatorios', { session: tokenFaturista })).response.status, 403);

  const relTodos = await req('/api/vendas/relatorios', { session: tokenRelVis });
  assert.equal(relTodos.response.status, 200);
  assert.equal(relTodos.data.resumo.quantidadePedidos, 5);
  assert.equal(relTodos.data.resumo.quantidadeFaturados, 2);
  assert.equal(relTodos.data.resumo.valorFaturadosCentavos, 15000);
  assert.equal(relTodos.data.resumo.quantidadeCancelados, 1);

  const relClienteFat = await req(`/api/vendas/relatorios?clienteId=${clienteInjId}&situacaoFaturamento=FATURADO&dataInicial=${hoje}&dataFinal=${hoje}`, { session: tokenRelVis });
  assert.equal(relClienteFat.response.status, 200);
  assert.equal(relClienteFat.data.linhas.length, 1);
  assert.equal(relClienteFat.data.linhas[0].valorTotalCentavos, 5000);

  const relCancelados = await req('/api/vendas/relatorios?status=CANCELADO', { session: tokenRelVis });
  assert.equal(relCancelados.data.linhas.length, 1);
  assert.equal(relCancelados.data.resumo.quantidadeCancelados, 1);

  // --- Exportação CSV ---
  const csvRes = await req(`/api/vendas/relatorios/exportar?clienteId=${clienteInjId}`, { session: tokenRelExp });
  assert.equal(csvRes.response.status, 200);
  assert.deepEqual([...csvRes.buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV deve iniciar com BOM UTF-8 (EF BB BF)');
  assert.ok(csvRes.text.includes(`"'=SOMA(1,2); ""Atenção"", São Paulo"`), 'CSV deve proteger contra CSV Injection e escapar aspas');
  assert.ok(csvRes.text.includes('50,00'));

  // Testa também CSV com quebra de linha, +, -, @
  const { exportarRelatorioVendasCsv } = await import('../src/vendas/vendas.js');
  const csvEsp = exportarRelatorioVendasCsv({
    linhas: [
      { numeroPedido: 'PV999', clienteNome: '+10\nLinha2', dataPedido: hoje, statusPedido: 'ABERTO', valorTotalCentavos: 1234, dataFaturamento: null, situacaoFaturamento: 'NAO_FATURADO', contaReceberNumero: null },
      { numeroPedido: 'PV998', clienteNome: '@admin', dataPedido: hoje, statusPedido: 'ABERTO', valorTotalCentavos: 500, dataFaturamento: null, situacaoFaturamento: 'NAO_FATURADO', contaReceberNumero: null },
      { numeroPedido: 'PV997', clienteNome: '-cmd', dataPedido: hoje, statusPedido: 'ABERTO', valorTotalCentavos: 500, dataFaturamento: null, situacaoFaturamento: 'NAO_FATURADO', contaReceberNumero: null },
    ],
  });
  assert.ok(csvEsp.startsWith('\uFEFF'));
  assert.ok(csvEsp.includes(`"'+10\nLinha2"`));
  assert.ok(csvEsp.includes(`"'@admin"`));
  assert.ok(csvEsp.includes(`"'-cmd"`));

  // Snapshot após consultas -> zero mutação
  const snapDepois = await db.get(
    `SELECT
      (SELECT COUNT(*) FROM pedidos_venda) AS peds,
      (SELECT COUNT(*) FROM contas_receber_parcelas) AS parcs,
      (SELECT COUNT(*) FROM contas_receber_recebimentos) AS recs,
      (SELECT COUNT(*) FROM outbox_eventos) AS outs,
      (SELECT COUNT(*) FROM fluxo_caixa_lancamentos) AS fcs`
  );
  assert.deepEqual(snapDepois, snapAntes);

  // --- Sidebar & Frontend ---
  const sidebarJs = fs.readFileSync('frontend/compartilhado/js/sidebar.js', 'utf8');
  assert.ok(sidebarJs.includes('vendas.pedido.faturar'));
  assert.ok(sidebarJs.includes('vendas.reserva.consultar'));
  assert.ok(sidebarJs.includes('/vendas-relatorios.html'));
  const menuHtml = fs.readFileSync('frontend/modulos/navegacao/menu/menu.html', 'utf8');
  assert.ok(menuHtml.includes('id="setorVendas"'));
  assert.ok(menuHtml.includes('id="setorContasReceber"'));
});

test('ACH-36-02: proteção CSV Injection em campos textuais (com espaços/controles) preservando números negativos legítimos', async () => {
  const { sanitizarCelulaCsv, formatarCelulaNumericaCsv, exportarRelatorioVendasCsv } = await import('../src/vendas/vendas.js');

  // Campos textuais perigosos
  assert.equal(sanitizarCelulaCsv('=1+1'), `"'=1+1"`);
  assert.equal(sanitizarCelulaCsv(' =1+1'), `"' =1+1"`);
  assert.equal(sanitizarCelulaCsv('   =1+1'), `"'   =1+1"`);
  assert.equal(sanitizarCelulaCsv('+SUM(A1:A2)'), `"'+SUM(A1:A2)"`);
  assert.equal(sanitizarCelulaCsv(' @formula'), `"' @formula"`);
  assert.equal(sanitizarCelulaCsv('\t=1+1'), `"'\t=1+1"`);
  assert.equal(sanitizarCelulaCsv('\r=1+1'), `"'\r=1+1"`);
  assert.equal(sanitizarCelulaCsv('  -1+1'), `"'  -1+1"`);

  // Texto comum com espaços iniciais não deve ganhar apóstrofo
  assert.equal(sanitizarCelulaCsv('  Texto comum'), `"  Texto comum"`);
  // Acentos, aspas, vírgulas e quebras de linha preservados
  assert.equal(sanitizarCelulaCsv('São Paulo, "Centro"\nObs'), `"São Paulo, ""Centro""\nObs"`);

  // Campos numéricos legítimos (incluindo negativos) NÃO ganham apóstrofo
  assert.equal(formatarCelulaNumericaCsv('-100'), `"-100"`);
  assert.equal(formatarCelulaNumericaCsv('-0,50'), `"-0,50"`);
  assert.equal(formatarCelulaNumericaCsv('0'), `"0"`);
  assert.equal(formatarCelulaNumericaCsv('100'), `"100"`);
  assert.equal(formatarCelulaNumericaCsv(-1234.56), `"-1234.56"`);

  const csvNeg = exportarRelatorioVendasCsv({
    linhas: [
      { numeroPedido: 'PV1', clienteNome: ' =CMD()', dataPedido: '2026-12-16', statusPedido: 'ABERTO', valorTotalCentavos: -10050, dataFaturamento: null, situacaoFaturamento: 'NAO_FATURADO', contaReceberNumero: null },
    ],
  });
  assert.ok(csvNeg.includes(`"' =CMD()"`));
  assert.ok(csvNeg.includes(`"-100,50"`));
  assert.ok(!csvNeg.includes(`"'-100,50"`));
});

test('ACH-36-01: resumo consolidado dos relatórios considera todos os registros filtrados acima do limite padrão (500) e máximo (2000)', async () => {
  const agora = new Date().toISOString();
  const hoje = hojeBr();

  // Cenário B (600 pedidos) e Cenário C (> 2000 pedidos: inserimos 2050 pedidos para o clienteId)
  await db.withTransaction(async () => {
    for (let i = 0; i < 2050; i += 1) {
      const cod = (await db.run('INSERT INTO pedidos_venda_codigos (reservado_em) VALUES (?)', [agora])).lastID;
      const cancelado = i < 50; // 50 cancelados e 2000 ativos de 1000 centavos cada
      await db.run(
        `INSERT INTO pedidos_venda
         (id, codigo, operacao_id, orcamento_id, cliente_id, condicao_pagamento_id, status,
          previsao_entrega_em, subtotal_centavos, desconto_centavos, valor_total_centavos, observacoes,
          criado_por, criado_por_nome, criado_em, atualizado_em)
         VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, 1000, 0, 1000, NULL, ?, 'Dono 36', ?, ?)`,
        [
          crypto.randomUUID(),
          cod,
          crypto.randomUUID(),
          clienteId,
          condId,
          cancelado ? 'CANCELADO' : 'ABERTO',
          usuarioDono.id,
          agora,
          agora,
        ]
      );
    }
  });

  // Cenário B: limite padrão 500 com > 600 registros (ex.: filtro clienteId + status ABERTO -> 2001 registros: 1 anterior + 2000 novos)
  const relPadrao = await req(`/api/vendas/relatorios?clienteId=${clienteId}&status=ABERTO`, { session: tokenRelVis });
  assert.equal(relPadrao.response.status, 200);
  assert.equal(relPadrao.data.linhas.length, 500);
  assert.equal(relPadrao.data.resumo.quantidadePedidos, 2001);
  assert.equal(relPadrao.data.resumo.valorTotalCentavos, 2001500); // 1500 anterior + 2000*1000
  assert.equal(relPadrao.data.resumo.limitado, true);

  // Cenário C: limite acima do máximo (limite=5000 é limitado a 2000 pelo backend), mas resumo considera todos os 2054 pedidos do clienteId
  const relMax = await req(`/api/vendas/relatorios?clienteId=${clienteId}&limite=5000`, { session: tokenRelVis });
  assert.equal(relMax.response.status, 200);
  assert.equal(relMax.data.linhas.length, 2000);
  assert.equal(relMax.data.resumo.quantidadePedidos, 2054); // 4 anteriores + 2050 novos
  assert.equal(relMax.data.resumo.quantidadeCancelados, 51); // 1 anterior + 50 novos
  assert.equal(relMax.data.resumo.limitado, true);

  // Cenário D e E: filtros combinados (período + clienteId + status CANCELADO)
  const relCanc = await req(`/api/vendas/relatorios?clienteId=${clienteId}&status=CANCELADO&dataInicial=${hoje}&dataFinal=${hoje}`, { session: tokenRelVis });
  assert.equal(relCanc.response.status, 200);
  assert.equal(relCanc.data.linhas.length, 51);
  assert.equal(relCanc.data.resumo.quantidadePedidos, 51);
  assert.equal(relCanc.data.resumo.quantidadeCancelados, 51);
  assert.equal(relCanc.data.resumo.valorTotalCentavos, 0);
  assert.equal(relCanc.data.resumo.limitado, false);
});
