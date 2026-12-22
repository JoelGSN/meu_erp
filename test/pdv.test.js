import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-pdv-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let estoque;
let tokenDono;
let tokenSemPerm;
let tokenOperadorPdv;
let tokenEstornoPdv;
let clienteAtivoId;
let prodId;
let depId;
let condAvistaId;
let bancoCaixaId;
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
  const data = await response.json().catch(() => ({}));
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
    body: { username: 'dono_pdv', nomeExibicao: 'Dono PDV', senha },
  });
  tokenDono = (await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_pdv', senha },
  })).data.tokenSessao;

  const criarUserComPerms = async (username, permissoes) => {
    const u = await req('/api/opcoes/usuarios', {
      method: 'POST',
      body: { username, nomeExibicao: username, senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
    });
    assert.equal(u.response.status, 201);
    if (permissoes.length) {
      const gov = await req(`/api/opcoes/rbac/usuarios/${u.data.usuario.id}/governanca`, {
        method: 'PUT',
        body: {
          perfisIds: [],
          excecoes: permissoes.map((p) => ({ permissaoCodigo: p, tipo: 'CONCEDER' })),
          senhaConfirmacao: senha,
        },
      });
      assert.equal(gov.response.status, 200);
    }
    return (await req('/api/auth/login', { method: 'POST', session: null, body: { username, senha } })).data.tokenSessao;
  };

  tokenSemPerm = await criarUserComPerms('sem_perm_pdv', []);
  tokenOperadorPdv = await criarUserComPerms('op_pdv', ['vendas.pdv.operar']);
  tokenEstornoPdv = await criarUserComPerms('estorno_pdv', ['vendas.pdv.operar', 'vendas.pdv.estornar']);

  clienteAtivoId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente PDV Teste', nomeSistema: 'Cliente PDV Teste' },
  })).data.cliente.id;

  prodId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto PDV Teste', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;
  await req(`/api/cadastros/margens-lucro/${prodId}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 2500 },
  });

  depId = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito PDV' },
  })).data.deposito.id;

  await estoque.registrarMovimentacaoEstoque(prodId, {
    operacaoId: crypto.randomUUID(),
    tipo: 'ENTRADA',
    quantidade: '50',
    depositoId: depId,
    motivo: 'Carga inicial PDV',
  }, { id: 'seed-pdv', username: 'dono_pdv', nomeExibicao: 'Dono PDV', perfil: 'PROPRIETARIO', flags: {} });

  condAvistaId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'À Vista PDV', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;

  const bancoRes = await req('/api/cadastros/bancos', {
    method: 'POST',
    body: {
      provedor: 'caixa',
      nomeBanco: 'Caixa (Dinheiro em Mãos)',
      nomeIdentificacao: 'Caixa Balcão',
      ativa: true,
      senhaConfirmacao: senha,
    },
  });
  assert.equal(bancoRes.response.status, 201);
  bancoCaixaId = bancoRes.data.banco.id;
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PDV: RBAC, caixa (abertura/fechamento), vendas com/sem cliente, numeração sequencial, relatório por origem e estorno', async () => {
  // 1. RBAC
  assert.equal((await req('/api/vendas/pdv/caixa', { session: tokenSemPerm })).response.status, 403);
  assert.equal((await req('/api/vendas/pdv/ultimas', { session: tokenOperadorPdv })).response.status, 403);
  assert.equal((await req('/api/vendas/pdv/validar-estorno', { method: 'POST', body: { senhaConfirmacao: senha }, session: tokenOperadorPdv })).response.status, 403);

  // 2. Estado inicial do caixa e numeração PDV
  const cx0 = await req('/api/vendas/pdv/caixa', { session: tokenOperadorPdv });
  assert.equal(cx0.response.status, 200);
  assert.equal(cx0.data.caixaAtual, null);
  assert.equal(cx0.data.proximoCodigoPdv, 'PDV000001');

  // 3. Abertura de caixa
  const abrir = await req('/api/vendas/pdv/caixa/abrir', {
    method: 'POST',
    session: tokenOperadorPdv,
    body: { valorAberturaCentavos: 15000, contaBancariaId: bancoCaixaId, observacoes: 'Troco inicial' },
  });
  assert.equal(abrir.response.status, 201);
  assert.equal(abrir.data.caixa.status, 'ABERTO');
  assert.equal(abrir.data.caixa.valorAberturaCentavos, 15000);

  const abrirDup = await req('/api/vendas/pdv/caixa/abrir', {
    method: 'POST',
    session: tokenOperadorPdv,
    body: { valorAberturaCentavos: 1000 },
  });
  assert.equal(abrirDup.response.status, 409);

  // 4. Sublogin de operador
  const opLogin = await req('/api/vendas/pdv/operador', {
    method: 'POST',
    session: tokenOperadorPdv,
    body: { username: 'op_pdv', senha },
  });
  assert.equal(opLogin.response.status, 200);
  assert.ok(opLogin.data.operadorToken);

  // 5. Venda PDV sem cliente em Dinheiro
  const v1 = await req('/api/vendas/pdv/finalizar', {
    method: 'POST',
    session: tokenOperadorPdv,
    body: {
      operacaoId: crypto.randomUUID(),
      depositoId: depId,
      condicaoPagamentoId: condAvistaId,
      formaPagamento: 'DINHEIRO',
      receberAgora: true,
      contaBancariaId: bancoCaixaId,
      operadorToken: opLogin.data.operadorToken,
      itens: [{ produtoId: prodId, quantidade: '2' }],
    },
  });
  assert.equal(v1.response.status, 201);
  assert.equal(v1.data.pedido.codigoPdvFormatado, 'PDV000001');
  assert.equal(v1.data.pedido.valorTotalCentavos, 5000);
  assert.equal(v1.data.recebimentoRealizado, true);

  // 6. Venda PDV com cliente e desconto em Pix
  const v2 = await req('/api/vendas/pdv/finalizar', {
    method: 'POST',
    session: tokenOperadorPdv,
    body: {
      operacaoId: crypto.randomUUID(),
      clienteId: clienteAtivoId,
      depositoId: depId,
      condicaoPagamentoId: condAvistaId,
      formaPagamento: 'PIX',
      descontoCentavos: 500,
      receberAgora: true,
      contaBancariaId: bancoCaixaId,
      operadorToken: opLogin.data.operadorToken,
      itens: [{ produtoId: prodId, quantidade: '1' }],
    },
  });
  assert.equal(v2.response.status, 201);
  assert.equal(v2.data.pedido.codigoPdvFormatado, 'PDV000002');
  assert.equal(v2.data.pedido.valorTotalCentavos, 2000);

  // 7. Pedido normal (não-PDV) com observacoes NULL para validar filtro do relatório
  const pedNormal = await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      clienteId: clienteAtivoId,
      condicaoPagamentoId: condAvistaId,
      itens: [{ produtoId: prodId, quantidade: '1' }],
    },
  });
  assert.equal(pedNormal.response.status, 201);

  const relPdv = await req('/api/vendas/relatorios?origemVenda=PDV');
  assert.equal(relPdv.response.status, 200);
  assert.equal(relPdv.data.linhas.length, 2);
  assert.ok(relPdv.data.linhas.every((l) => l.origemVenda === 'PDV'));

  const relPedido = await req('/api/vendas/relatorios?origemVenda=PEDIDO');
  assert.equal(relPedido.response.status, 200);
  assert.equal(relPedido.data.linhas.length, 1);
  assert.equal(relPedido.data.linhas[0].origemVenda, 'PEDIDO');
  assert.equal(relPedido.data.linhas[0].id, pedNormal.data.pedido.id);

  // 8. Listagem de últimas vendas PDV (sem cliente deve vir como 'Sem cliente')
  const ultimas = await req('/api/vendas/pdv/ultimas', { session: tokenEstornoPdv });
  assert.equal(ultimas.response.status, 200);
  assert.equal(ultimas.data.pedidos.length, 2);
  const vendaSemCli = ultimas.data.pedidos.find((p) => p.id === v1.data.pedido.id);
  assert.equal(vendaSemCli.clienteId, null);
  assert.equal(vendaSemCli.clienteNome, 'Sem cliente');

  // 9. Fechamento de caixa (150,00 troco + 50,00 dinheiro = 200,00 esperado)
  const fechar = await req('/api/vendas/pdv/caixa/fechar', {
    method: 'POST',
    session: tokenOperadorPdv,
    body: { valorInformadoDinheiroCentavos: 20000, observacoes: 'Conferido' },
  });
  assert.equal(fechar.response.status, 200);
  assert.equal(fechar.data.caixa.status, 'FECHADO');
  assert.equal(fechar.data.caixa.saldoEsperadoDinheiroCentavos, 20000);
  assert.equal(fechar.data.caixa.diferencaCentavos, 0);

  // 10. Estorno de venda PDV com validação de senha
  const valEst = await req('/api/vendas/pdv/validar-estorno', {
    method: 'POST',
    session: tokenEstornoPdv,
    body: { senhaConfirmacao: senha },
  });
  assert.equal(valEst.response.status, 200);

  const saldoAntes = await estoque.saldoDisponivelNoLocal(prodId, 'UN', depId);

  const est = await req(`/api/vendas/pdv/estornar/${v1.data.pedido.id}`, {
    method: 'POST',
    session: tokenEstornoPdv,
    body: { justificativa: 'Cliente desistiu no balcão' },
  });
  assert.equal(est.response.status, 200);
  assert.equal(est.data.pedido.status, 'CANCELADO');

  const saldoDepois = await estoque.saldoDisponivelNoLocal(prodId, 'UN', depId);
  assert.equal(saldoDepois, saldoAntes + 2_000_000);
});
