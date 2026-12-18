import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-vendas-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let tokenDono;
let tokenSemPerm;
let tokenVendedor;
let clienteAtivoId;
let clienteInativoId;
let prodAtivo1Id;
let prodAtivo2Id;
let prodInativoId;
let condicaoAtivaId;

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
  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_vendas', nomeExibicao: 'Dono Vendas', senha },
  });
  const lDono = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_vendas', senha },
  });
  tokenDono = lDono.data.tokenSessao;

  await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'sem_perm_vendas', nomeExibicao: 'Sem Perm', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  });
  tokenSemPerm = (await req('/api/auth/login', { method: 'POST', session: null, body: { username: 'sem_perm_vendas', senha } })).data.tokenSessao;

  const uVend = await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'vendedor_teste', nomeExibicao: 'Vendedor Teste', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  });
  const perfis = (await req('/api/opcoes/rbac/perfis')).data.perfis;
  const perfilVendas = perfis.find((p) => p.codigo === 'COMERCIAL_VENDAS');
  assert.ok(perfilVendas);
  const gov = await req(`/api/opcoes/rbac/usuarios/${uVend.data.usuario.id}/governanca`, {
    method: 'PUT',
    body: { perfisIds: [perfilVendas.id], excecoes: [], senhaConfirmacao: senha },
  });
  assert.equal(gov.response.status, 200);
  tokenVendedor = (await req('/api/auth/login', { method: 'POST', session: null, body: { username: 'vendedor_teste', senha } })).data.tokenSessao;

  // Cadastros base via módulos existentes
  const cAtivo = await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente Ativo Vendas', nomeSistema: 'Cliente Ativo' },
  });
  clienteAtivoId = cAtivo.data.cliente.id;

  const cInativo = await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '11144477735', nomeCompleto: 'Cliente Inativo Vendas', nomeSistema: 'Cliente Inativo', ativo: false },
  });
  clienteInativoId = cInativo.data.cliente.id;

  const p1 = await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto Venda A', unidadeMedida: 'UN', status: 'ATIVO' },
  });
  prodAtivo1Id = p1.data.produto.id;
  await req(`/api/cadastros/margens-lucro/${prodAtivo1Id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 1500 },
  });

  const p2 = await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto Venda B', unidadeMedida: 'KG', status: 'ATIVO' },
  });
  prodAtivo2Id = p2.data.produto.id;
  await req(`/api/cadastros/margens-lucro/${prodAtivo2Id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 2000 },
  });

  const pInat = await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto Inativo Venda', unidadeMedida: 'UN', status: 'INATIVO' },
  });
  prodInativoId = pInat.data.produto.id;

  const cond = await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: '30/60 Dias Vendas', tipo: 'PRAZO', quantidadeParcelas: 2, intervaloDias: 30, primeiroVencimentoDias: 30 },
  });
  condicaoAtivaId = cond.data.condicao.id;
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Vendas: migração 009, RBAC, Orçamento (itens, cálculos, aprovação, reabertura, validade, conversão concorrente) e Pedido direto', async () => {
  const mig9 = await db.get('SELECT versao, nome FROM schema_migrations WHERE versao = 9');
  assert.equal(Number(mig9?.versao), 9);
  assert.equal(mig9?.nome, 'fase3_2_orcamentos_pedidos_venda');

  // Segurança RBAC
  assert.equal((await req('/api/vendas/orcamentos', { session: null })).response.status, 401);
  assert.equal((await req('/api/vendas/orcamentos', { session: tokenSemPerm })).response.status, 403);
  assert.equal((await req('/api/vendas/pedidos', { session: tokenSemPerm })).response.status, 403);

  // Vendedor tem leitura compartilhada, mas não cria cliente
  assert.equal((await req('/api/clientes?status=ATIVO', { session: tokenVendedor })).response.status, 200);
  assert.equal((await req('/api/cadastros/produtos?status=ATIVO', { session: tokenVendedor })).response.status, 200);
  assert.equal((await req('/api/cadastros/condicoes-pagamento?status=ATIVA', { session: tokenVendedor })).response.status, 200);
  assert.equal((await req('/api/clientes', { method: 'POST', session: tokenVendedor, body: {} })).response.status, 403);

  // Validação de cliente e produto inativos
  assert.equal((await req('/api/vendas/orcamentos', {
    method: 'POST',
    session: tokenVendedor,
    body: { clienteId: clienteInativoId, itens: [{ produtoId: prodAtivo1Id, quantidade: '1', valorUnitarioCentavos: 1000 }] },
  })).response.status, 409);

  assert.equal((await req('/api/vendas/orcamentos', {
    method: 'POST',
    session: tokenVendedor,
    body: { clienteId: clienteAtivoId, itens: [{ produtoId: prodInativoId, quantidade: '1', valorUnitarioCentavos: 1000 }] },
  })).response.status, 409);

  // Criar orçamento ORC000001 com 2 itens + desconto e idempotência
  const opOrc = crypto.randomUUID();
  const orcRes = await req('/api/vendas/orcamentos', {
    method: 'POST',
    session: tokenVendedor,
    body: {
      operacaoId: opOrc,
      clienteId: clienteAtivoId,
      validadeEm: '2099-12-31',
      descontoCentavos: 500,
      observacoes: 'Proposta comercial',
      itens: [
        { produtoId: prodAtivo1Id, quantidade: '2', valorUnitarioCentavos: 1500, descontoCentavos: 100 }, // 2900
        { produtoId: prodAtivo2Id, quantidade: '1.5', valorUnitarioCentavos: 2000, descontoCentavos: 0 }, // 3000
      ],
    },
  });
  assert.equal(orcRes.response.status, 201);
  assert.equal(orcRes.data.orcamento.codigoFormatado, 'ORC000001');
  assert.equal(orcRes.data.orcamento.subtotalCentavos, 5900);
  assert.equal(orcRes.data.orcamento.valorTotalCentavos, 5400);

  const orcIdemp = await req('/api/vendas/orcamentos', {
    method: 'POST',
    session: tokenVendedor,
    body: {
      operacaoId: opOrc,
      clienteId: clienteAtivoId,
      itens: [{ produtoId: prodAtivo1Id, quantidade: '1', valorUnitarioCentavos: 100 }],
    },
  });
  assert.equal(orcIdemp.response.status, 201);
  assert.equal(orcIdemp.data.orcamento.id, orcRes.data.orcamento.id);

  // Aprovar -> bloqueia edição -> reabrir -> editar -> aprovar
  assert.equal((await req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}/aprovar`, { method: 'POST', session: tokenVendedor })).response.status, 200);
  assert.equal((await req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}`, {
    method: 'PUT',
    session: tokenVendedor,
    body: { clienteId: clienteAtivoId, itens: [{ produtoId: prodAtivo1Id, quantidade: '1', valorUnitarioCentavos: 1000 }] },
  })).response.status, 409);

  assert.equal((await req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}/reabrir`, { method: 'POST', session: tokenVendedor })).response.status, 200);
  await req(`/api/cadastros/margens-lucro/${prodAtivo1Id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 2000 },
  });
  const orcEdit = await req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}`, {
    method: 'PUT',
    session: tokenVendedor,
    body: {
      clienteId: clienteAtivoId,
      validadeEm: '2099-12-31',
      descontoCentavos: 0,
      itens: [{ produtoId: prodAtivo1Id, quantidade: '3', valorUnitarioCentavos: 2000, descontoCentavos: 0 }],
    },
  });
  assert.equal(orcEdit.response.status, 200);
  assert.equal(orcEdit.data.orcamento.valorTotalCentavos, 6000);
  assert.equal((await req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}/aprovar`, { method: 'POST', session: tokenVendedor })).response.status, 200);

  // Conversão concorrente -> exatamente 1 (201) e 1 (409)
  const [conv1, conv2] = await Promise.all([
    req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}/converter`, {
      method: 'POST',
      session: tokenVendedor,
      body: { condicaoPagamentoId: condicaoAtivaId },
    }),
    req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}/converter`, {
      method: 'POST',
      session: tokenVendedor,
      body: { condicaoPagamentoId: condicaoAtivaId },
    }),
  ]);
  assert.deepEqual([conv1.response.status, conv2.response.status].sort(), [201, 409]);
  const pedidoConv = conv1.response.status === 201 ? conv1.data.pedido : conv2.data.pedido;
  assert.equal(pedidoConv.codigoFormatado, 'PV000001');
  assert.equal(pedidoConv.valorTotalCentavos, 6000);

  const qtdPed = await db.get('SELECT COUNT(*) AS total FROM pedidos_venda WHERE orcamento_id = ?', [orcRes.data.orcamento.id]);
  assert.equal(Number(qtdPed?.total), 1);

  // Orçamento vencido bloqueia conversão e cancelamento exige justificativa
  const orcVenc = await req('/api/vendas/orcamentos', {
    method: 'POST',
    session: tokenVendedor,
    body: {
      clienteId: clienteAtivoId,
      validadeEm: '2020-01-01',
      itens: [{ produtoId: prodAtivo1Id, quantidade: '1', valorUnitarioCentavos: 1000 }],
    },
  });
  await req(`/api/vendas/orcamentos/${orcVenc.data.orcamento.id}/aprovar`, { method: 'POST', session: tokenVendedor });
  assert.equal((await req(`/api/vendas/orcamentos/${orcVenc.data.orcamento.id}/converter`, {
    method: 'POST',
    session: tokenVendedor,
    body: { condicaoPagamentoId: condicaoAtivaId },
  })).response.status, 409);
  assert.equal((await req(`/api/vendas/orcamentos/${orcVenc.data.orcamento.id}/cancelar`, {
    method: 'POST',
    session: tokenVendedor,
    body: { justificativa: 'abc' },
  })).response.status, 400);
  assert.equal((await req(`/api/vendas/orcamentos/${orcVenc.data.orcamento.id}/cancelar`, {
    method: 'POST',
    session: tokenVendedor,
    body: { justificativa: 'Cliente desistiu por prazo vencido' },
  })).response.status, 200);

  // Pedido direto PV000002 -> confirmar -> cancelar
  await req(`/api/cadastros/margens-lucro/${prodAtivo2Id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 2500 },
  });
  const pedDir = await req('/api/vendas/pedidos', {
    method: 'POST',
    session: tokenVendedor,
    body: {
      clienteId: clienteAtivoId,
      condicaoPagamentoId: condicaoAtivaId,
      itens: [{ produtoId: prodAtivo2Id, quantidade: '2', valorUnitarioCentavos: 2500 }],
    },
  });
  assert.equal(pedDir.response.status, 201);
  assert.equal(pedDir.data.pedido.codigoFormatado, 'PV000002');
  assert.equal((await req(`/api/vendas/pedidos/${pedDir.data.pedido.id}/confirmar`, { method: 'POST', session: tokenVendedor })).response.status, 200);
  assert.equal((await req(`/api/vendas/pedidos/${pedDir.data.pedido.id}/cancelar`, {
    method: 'POST',
    session: tokenVendedor,
    body: { justificativa: 'Cancelamento solicitado pelo cliente' },
  })).response.status, 200);

  // Excluir pedido cancelado (sem reservas) -> 200
  const delCancelado = await req(`/api/vendas/pedidos/${pedDir.data.pedido.id}`, {
    method: 'DELETE',
    session: tokenVendedor,
  });
  assert.equal(delCancelado.response.status, 200);

  // Pedido ABERTO pode ser excluído; pedido CONFIRMADO exige cancelamento antes (409)
  const pedParaExcluir = await req('/api/vendas/pedidos', {
    method: 'POST',
    session: tokenVendedor,
    body: {
      operacaoId: crypto.randomUUID(),
      clienteId: clienteAtivoId,
      condicaoPagamentoId: condicaoAtivaId,
      itens: [{ produtoId: prodAtivo2Id, quantidade: '1', valorUnitarioCentavos: 2500 }],
    },
  });
  assert.equal(pedParaExcluir.response.status, 201);
  assert.equal((await req(`/api/vendas/pedidos/${pedParaExcluir.data.pedido.id}`, {
    method: 'DELETE',
    session: tokenVendedor,
  })).response.status, 200);

  const pedConfBloq = await req('/api/vendas/pedidos', {
    method: 'POST',
    session: tokenVendedor,
    body: {
      operacaoId: crypto.randomUUID(),
      clienteId: clienteAtivoId,
      condicaoPagamentoId: condicaoAtivaId,
      itens: [{ produtoId: prodAtivo2Id, quantidade: '1', valorUnitarioCentavos: 2500 }],
    },
  });
  assert.equal((await req(`/api/vendas/pedidos/${pedConfBloq.data.pedido.id}/confirmar`, {
    method: 'POST',
    session: tokenVendedor,
  })).response.status, 200);
  assert.equal((await req(`/api/vendas/pedidos/${pedConfBloq.data.pedido.id}`, {
    method: 'DELETE',
    session: tokenVendedor,
  })).response.status, 409);

  // Cancelar pedido convertido retorna o orçamento para APROVADO e permite nova conversão
  assert.equal((await req(`/api/vendas/pedidos/${pedidoConv.id}/cancelar`, {
    method: 'POST',
    session: tokenVendedor,
    body: { justificativa: 'Cliente pediu alteração antes de confirmar' },
  })).response.status, 200);
  const orcRevertido = await req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}`, { session: tokenVendedor });
  assert.equal(orcRevertido.data.orcamento.status, 'APROVADO');
  assert.equal(orcRevertido.data.orcamento.pedidoVendaId, null);
  const reconv = await req(`/api/vendas/orcamentos/${orcRes.data.orcamento.id}/converter`, {
    method: 'POST',
    session: tokenVendedor,
    body: { condicaoPagamentoId: condicaoAtivaId },
  });
  assert.equal(reconv.response.status, 201);

  // Segurança frontend (sem innerHTML)
  const uiOrc = fs.readFileSync(path.resolve('frontend/modulos/menu_inicial/vendas/orcamentos/orcamentos.js'), 'utf8');
  const uiPed = fs.readFileSync(path.resolve('frontend/modulos/menu_inicial/vendas/pedidos/pedidos.js'), 'utf8');
  assert.equal(uiOrc.includes('innerHTML'), false);
  assert.equal(uiPed.includes('innerHTML'), false);

  const intg = await db.verificarIntegridadeBanco();
  assert.equal(intg.integro, true);
  assert.equal((await db.all('PRAGMA foreign_key_check')).length, 0);
});

test('Vendas RBAC: segregação estrita das 9 permissões (reabrir e confirmar exigem permissões próprias)', async () => {
  const senha = 'TesteSeguro2026!';
  // Confirmar que COMERCIAL_VENDAS possui todas as 9 permissões previstas
  const perfis = (await req('/api/opcoes/rbac/perfis')).data.perfis;
  const perfilVendas = perfis.find((p) => p.codigo === 'COMERCIAL_VENDAS');
  assert.ok(perfilVendas);
  for (const perm of [
    'vendas.orcamento.visualizar',
    'vendas.orcamento.criar',
    'vendas.orcamento.aprovar',
    'vendas.orcamento.reabrir',
    'vendas.orcamento.cancelar',
    'vendas.pedido.visualizar',
    'vendas.pedido.criar',
    'vendas.pedido.confirmar',
    'vendas.pedido.cancelar',
  ]) {
    assert.ok(perfilVendas.permissoes.includes(perm), `Faltando ${perm} no perfil COMERCIAL_VENDAS`);
  }

  // Usuário com vendas.orcamento.criar + vendas.orcamento.aprovar, mas SEM vendas.orcamento.reabrir
  const uAprov = await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'aprov_sem_reabrir', nomeExibicao: 'Aprovador', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  });
  await req(`/api/opcoes/rbac/usuarios/${uAprov.data.usuario.id}/governanca`, {
    method: 'PUT',
    body: {
      perfisIds: [],
      excecoes: [
        { permissaoCodigo: 'vendas.orcamento.criar', efeito: 'CONCEDER' },
        { permissaoCodigo: 'vendas.orcamento.aprovar', efeito: 'CONCEDER' },
      ],
      senhaConfirmacao: senha,
    },
  });
  const tokenAprovSemReabrir = (await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'aprov_sem_reabrir', senha },
  })).data.tokenSessao;

  // Usuário com vendas.pedido.criar, mas SEM vendas.pedido.confirmar
  const uPed = await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'ped_sem_confirmar', nomeExibicao: 'Criador Pedido', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  });
  await req(`/api/opcoes/rbac/usuarios/${uPed.data.usuario.id}/governanca`, {
    method: 'PUT',
    body: {
      perfisIds: [],
      excecoes: [{ permissaoCodigo: 'vendas.pedido.criar', efeito: 'CONCEDER' }],
      senhaConfirmacao: senha,
    },
  });
  const tokenPedSemConfirmar = (await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'ped_sem_confirmar', senha },
  })).data.tokenSessao;

  // Cria e aprova orçamento com tokenAprovSemReabrir
  const orc = await req('/api/vendas/orcamentos', {
    method: 'POST',
    session: tokenAprovSemReabrir,
    body: { clienteId: clienteAtivoId, itens: [{ produtoId: prodAtivo1Id, quantidade: '1', valorUnitarioCentavos: 1000 }] },
  });
  assert.equal(orc.response.status, 201);
  assert.equal((await req(`/api/vendas/orcamentos/${orc.data.orcamento.id}/aprovar`, {
    method: 'POST',
    session: tokenAprovSemReabrir,
  })).response.status, 200);

  // Sem vendas.orcamento.reabrir -> 403 (tanto tokenSemPerm quanto tokenAprovSemReabrir)
  assert.equal((await req(`/api/vendas/orcamentos/${orc.data.orcamento.id}/reabrir`, {
    method: 'POST',
    session: tokenSemPerm,
  })).response.status, 403);
  assert.equal((await req(`/api/vendas/orcamentos/${orc.data.orcamento.id}/reabrir`, {
    method: 'POST',
    session: tokenAprovSemReabrir,
  })).response.status, 403);

  // Com vendas.orcamento.reabrir (tokenVendedor) -> 200
  assert.equal((await req(`/api/vendas/orcamentos/${orc.data.orcamento.id}/reabrir`, {
    method: 'POST',
    session: tokenVendedor,
  })).response.status, 200);

  // Cria pedido com tokenPedSemConfirmar
  const ped = await req('/api/vendas/pedidos', {
    method: 'POST',
    session: tokenPedSemConfirmar,
    body: {
      clienteId: clienteAtivoId,
      condicaoPagamentoId: condicaoAtivaId,
      itens: [{ produtoId: prodAtivo1Id, quantidade: '1', valorUnitarioCentavos: 1200 }],
    },
  });
  assert.equal(ped.response.status, 201);

  // Sem vendas.pedido.confirmar -> 403 (tanto tokenSemPerm quanto tokenPedSemConfirmar)
  assert.equal((await req(`/api/vendas/pedidos/${ped.data.pedido.id}/confirmar`, {
    method: 'POST',
    session: tokenSemPerm,
  })).response.status, 403);
  assert.equal((await req(`/api/vendas/pedidos/${ped.data.pedido.id}/confirmar`, {
    method: 'POST',
    session: tokenPedSemConfirmar,
  })).response.status, 403);

  // Com vendas.pedido.confirmar (tokenVendedor) -> 200
  assert.equal((await req(`/api/vendas/pedidos/${ped.data.pedido.id}/confirmar`, {
    method: 'POST',
    session: tokenVendedor,
  })).response.status, 200);
});
