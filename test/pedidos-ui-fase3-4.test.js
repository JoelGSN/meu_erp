import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-fase34-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let estoque;
let reservas;
let tokenDono;
let usuarioDono;
let tokenReservaConsultar;
let tokenReservaCriar;
let tokenCompras;
let tokenSemPerm;
let clienteId;
let prodId;
let depId;
let condVistaId;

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
  reservas = await import('../src/estoque/reservas.js');

  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;
  await outbox.pararWorkerOutbox();

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST', session: null, body: { username: 'dono_34', nomeExibicao: 'Dono 34', senha },
  });
  const l = await req('/api/auth/login', {
    method: 'POST', session: null, body: { username: 'dono_34', senha },
  });
  tokenDono = l.data.tokenSessao;
  usuarioDono = l.data.usuario;

  const criarUserComPerm = async (username, perm) => {
    const u = (await req('/api/opcoes/usuarios', {
      method: 'POST',
      body: { username, nomeExibicao: username, senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
    })).data.usuario;
    if (perm) {
      await req(`/api/opcoes/rbac/usuarios/${u.id}/governanca`, {
        method: 'PUT',
        body: { perfisIds: [], excecoes: [{ permissaoCodigo: perm, tipo: 'CONCEDER' }], senhaConfirmacao: senha },
      });
    }
    return (await req('/api/auth/login', { method: 'POST', session: null, body: { username, senha } })).data.tokenSessao;
  };

  tokenReservaConsultar = await criarUserComPerm('u_res_cons_34', 'vendas.reserva.consultar');
  tokenReservaCriar = await criarUserComPerm('u_res_criar_34', 'vendas.reserva.criar');
  tokenCompras = await criarUserComPerm('u_compras_34', 'compras.ordem.criar');
  tokenSemPerm = await criarUserComPerm('u_sem_perm_34', null);

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente 34', nomeSistema: 'Cliente 34' },
  })).data.cliente.id;

  prodId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod 34', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;
  await req(`/api/cadastros/margens-lucro/${prodId}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 2500 },
  });

  depId = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito 34' },
  })).data.deposito.id;

  condVistaId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'Vista 34', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;

  await estoque.registrarMovimentacaoEstoque(prodId, {
    operacaoId: crypto.randomUUID(), tipo: 'ENTRADA', quantidade: '10', depositoId: depId, motivo: 'Carga inicial 34',
  }, usuarioDono);
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 3.4 Backend: RBAC de depósitos para vendas, filtro FATURADO e contratos consumidos pela UI', async () => {
  // 16, 17, 18. Depósitos: vendas.reserva.criar, vendas.reserva.consultar, compras.ordem.criar e 403 sem permissão
  assert.equal((await req('/api/estoque/depositos?ativos=1', { session: tokenReservaCriar })).response.status, 200);
  assert.equal((await req('/api/estoque/depositos?ativos=1', { session: tokenReservaConsultar })).response.status, 200);
  assert.equal((await req('/api/estoque/depositos?ativos=1', { session: tokenCompras })).response.status, 200);
  assert.equal((await req('/api/estoque/depositos?ativos=1', { session: tokenDono })).response.status, 200);
  assert.equal((await req('/api/estoque/depositos?ativos=1', { session: tokenSemPerm })).response.status, 403);

  // Garante que vendas.reserva.criar NÃO ganhou acesso a movimentações de estoque
  assert.equal((await req('/api/estoque/movimentacoes', { session: tokenReservaCriar })).response.status, 403);

  // Cria e confirma pedido para testar filtro FATURADO e exibição de contaReceber
  const ped = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condVistaId, itens: [{ produtoId: prodId, quantidade: '4', valorUnitarioCentavos: 2500 }] },
  })).data.pedido;
  await req(`/api/vendas/pedidos/${ped.id}/confirmar`, { method: 'POST' });

  // Faturamento sem reserva -> 409
  assert.equal((await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST' })).response.status, 409);

  // Reserva via HTTP (com tokenReservaCriar) e tentativa sem permissão (tokenSemPerm -> 403)
  assert.equal((await req(`/api/vendas/pedidos/${ped.id}/reservas`, {
    method: 'POST', session: tokenSemPerm, body: { pedidoItemId: ped.itens[0].id, depositoId: depId, quantidade: '4' },
  })).response.status, 403);

  const resOk = await req(`/api/vendas/pedidos/${ped.id}/reservas`, {
    method: 'POST', session: tokenReservaCriar, body: { pedidoItemId: ped.itens[0].id, depositoId: depId, quantidade: '4' },
  });
  assert.equal(resOk.response.status, 201);

  // Liberar reserva inexistente -> 404
  assert.equal((await req(`/api/vendas/pedidos/${ped.id}/reservas/${crypto.randomUUID()}/liberar`, { method: 'POST' })).response.status, 404);

  // Faturar elegível -> 200 + filtro ?status=FATURADO
  const opId = crypto.randomUUID();
  const fat = await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST', body: { operacaoId: opId } });
  assert.equal(fat.response.status, 200);
  assert.equal(fat.data.pedido.status, 'FATURADO');

  // Faturamento duplicado -> 200 repetida:true; liberar reserva CONSUMIDA -> 409
  const fatDup = await req(`/api/vendas/pedidos/${ped.id}/faturar`, { method: 'POST', body: { operacaoId: opId } });
  assert.equal(fatDup.response.status, 200);
  assert.equal(fatDup.data.repetida, true);
  assert.equal((await req(`/api/vendas/pedidos/${ped.id}/reservas/${resOk.data.reserva.id}/liberar`, { method: 'POST' })).response.status, 409);

  const listaFat = await req('/api/vendas/pedidos?status=FATURADO');
  assert.equal(listaFat.response.status, 200);
  assert.equal(listaFat.data.pedidos.length, 1);
  assert.equal(listaFat.data.pedidos[0].id, ped.id);
  assert.ok(listaFat.data.pedidos[0].contaReceberId);

  const det = await req(`/api/vendas/pedidos/${ped.id}`);
  assert.equal(det.response.status, 200);
  assert.equal(det.data.pedido.contaReceber.id, fat.data.contaReceber.id);
});

test('Fase 3.4 Frontend: estrutura HTML/CSS, permissões UI e integridade de scripts', async () => {
  const html = fs.readFileSync('frontend/modulos/menu_inicial/vendas/pedidos/pedidos.html', 'utf8');
  const js = fs.readFileSync('frontend/modulos/menu_inicial/vendas/pedidos/pedidos.js', 'utf8');
  const css = fs.readFileSync('frontend/modulos/menu_inicial/vendas/pedidos/pedidos.css', 'utf8');

  // Verifica elementos, atributos RBAC e proteção contra duplicidade/falhas no frontend
  for (const marcador of [
    'id="boxReservasPed"',
    'id="boxFormReservaPed"',
    'id="btnReservarEstoque"',
    'id="btnFaturarPed"',
    'id="boxFinanceiroPed"',
    'data-permissao="vendas.reserva.consultar"',
    'data-permissao="vendas.reserva.criar"',
    'data-permissao="vendas.pedido.faturar"',
    'value="FATURADO"',
    'vendas.reserva.liberar',
  ]) {
    assert.ok(html.includes(marcador), `HTML deve conter ${marcador}`);
  }

  for (const marcadorJs of [
    '/api/estoque/depositos?ativos=1',
    '/reservas',
    '/liberar',
    '/faturar',
    'operacaoEmAndamento',
    'operacaoIdFaturamento',
    'reconsultarPedidoAposFalha',
    'boxFinanceiroPed',
    'boxReservasPed',
    'btnFaturarPed',
  ]) {
    assert.ok(js.includes(marcadorJs), `pedidos.js deve conter ${marcadorJs}`);
  }

  for (const cls of ['.badge-FATURADO', '.badge-ATIVA', '.badge-CONSUMIDA', '.badge-LIBERADA']) {
    assert.ok(css.includes(cls), `pedidos.css deve conter ${cls}`);
  }

  // Valida sintaxe de pedidos.js via node --check (arquivo browser-safe sem imports)
  const vm = await import('node:vm');
  new vm.Script(js, { filename: 'pedidos.js' });
});
