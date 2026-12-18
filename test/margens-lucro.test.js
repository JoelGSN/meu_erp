import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-margem-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

let server;
let base;
let db;
let outbox;
let tokenDono;
let tokenVendas;
let prodComNfId;
let prodManualId;
let prodSemMargemId;
let clienteId;
let condId;

async function req(url, { method = 'GET', body, session = tokenDono } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers['x-session-token'] = session;
  const response = await fetch(base + url, {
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
  await outbox.pararWorkerOutbox();

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST', session: null, body: { username: 'dono_margem', nomeExibicao: 'Dono Margem de Lucro', senha },
  });
  tokenDono = (await req('/api/auth/login', {
    method: 'POST', session: null, body: { username: 'dono_margem', senha },
  })).data.tokenSessao;

  // Usuário apenas de vendas (sem permissão de gerenciar Margem de Lucro)
  const uVendas = (await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'vend_margem', nomeExibicao: 'Vendedor', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  })).data.usuario;
  await req(`/api/opcoes/rbac/usuarios/${uVendas.id}/governanca`, {
    method: 'PUT',
    body: {
      perfisIds: [],
      excecoes: [
        { permissaoCodigo: 'vendas.orcamento.criar', tipo: 'CONCEDER' },
        { permissaoCodigo: 'vendas.pedido.criar', tipo: 'CONCEDER' },
        { permissaoCodigo: 'cadastros.margem_lucro.visualizar', tipo: 'CONCEDER' },
      ],
      senhaConfirmacao: senha,
    },
  });
  tokenVendas = (await req('/api/auth/login', {
    method: 'POST', session: null, body: { username: 'vend_margem', senha },
  })).data.tokenSessao;

  prodComNfId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto Com NFs', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;

  prodManualId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto Base Manual', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;

  prodSemMargemId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto Sem Margem de Lucro', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente Margem de Lucro', nomeSistema: 'Cliente Margem de Lucro' },
  })).data.cliente.id;

  condId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'À Vista Margem de Lucro', tipo: 'PRAZO', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;

  // Insere 4 notas de entrada para prodComNfId (10, 20, 30, 40) -> média das últimas 3 = (20+30+40)/3 = 30,00 (3000 centavos)
  const valores = [1000, 2000, 3000, 4000];
  for (let i = 0; i < valores.length; i += 1) {
    const contaId = crypto.randomUUID();
    const codRes = await db.run('INSERT INTO contas_pagar_codigos (reservado_em) VALUES (?)', [new Date().toISOString()]);
    const ts = `2026-12-0${i + 1}T10:00:00.000Z`;
    await db.run(
      `INSERT INTO contas_pagar
       (id, codigo, operacao_id, payload_hash, favorecido, descricao, origem, documento_numero,
        data_emissao, data_lancamento, valor_original_centavos, valor_reconhecido_centavos, status,
        criado_por, criado_por_nome, criado_em, atualizado_em)
       VALUES (?, ?, ?, ?, 'Forn Teste', 'NF Entrada', 'MANUAL', ?, ?, ?, ?, ?, 'EM_ABERTO', 'sistema', 'Sistema', ?, ?)`,
      [contaId, codRes.lastID, `op-nf-${i}`, `h-${i}`, `NF-00${i + 1}`, `2026-12-0${i + 1}`, `2026-12-0${i + 1}`, valores[i], valores[i], ts, ts]
    );
    await db.run(
      `INSERT INTO contas_pagar_itens
       (id, conta_id, produto_id, descricao_item, quantidade_micros, unidade_medida, valor_unitario_centavos, subtotal_centavos, criado_em)
       VALUES (?, ?, ?, 'Produto Com NFs', 1000000, 'UN', ?, ?, ?)`,
      [crypto.randomUUID(), contaId, prodComNfId, valores[i], valores[i], ts]
    );
  }
});

after(async () => {
  if (outbox?.pararWorkerOutbox) await outbox.pararWorkerOutbox();
  if (server) await new Promise((r) => server.close(r));
  if (db?.closeDb) await db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Margem de Lucro de lucro: média das últimas 3 NFs, RBAC, preço manual e bloqueio/travamento em Vendas', async () => {
  // 1. Vendedor sem permissão gerenciar recebe 403
  const semPerm = await req(`/api/cadastros/margens-lucro/${prodComNfId}`, {
    method: 'PUT',
    session: tokenVendas,
    body: { margemPercentual: 25 },
  });
  assert.equal(semPerm.response.status, 403);

  // 2. Produto sem NF exige preço base manual
  const semNf = await req(`/api/cadastros/margens-lucro/${prodManualId}`, {
    method: 'PUT',
    body: { margemPercentual: 20 },
  });
  assert.equal(semNf.response.status, 400);

  // Salva produto com preço base manual (R$ 50,00 + 20% = R$ 60,00)
  const comManual = await req(`/api/cadastros/margens-lucro/${prodManualId}`, {
    method: 'PUT',
    body: { margemPercentual: 20, precoBaseManual: '50.00' },
  });
  assert.equal(comManual.response.status, 200);
  assert.equal(comManual.data.item.precoVendaCentavos, 6000);
  assert.equal(comManual.data.item.origemCusto, 'MANUAL');

  // 3. Produto com 4 NFs: média das últimas 3 (20, 30, 40) = R$ 30,00; Margem de Lucro 25% -> R$ 37,50 (3750 centavos)
  const salvoNf = await req(`/api/cadastros/margens-lucro/${prodComNfId}`, {
    method: 'PUT',
    body: { margemPercentual: 25 },
  });
  assert.equal(salvoNf.response.status, 200);
  assert.equal(salvoNf.data.item.qtdNotas, 3);
  assert.equal(salvoNf.data.item.custoMedioCentavos, 3000);
  assert.equal(salvoNf.data.item.origemCusto, 'NOTAS_ENTRADA');
  assert.equal(salvoNf.data.item.precoVendaCentavos, 3750);

  // 4. Pedido com produto sem Margem de Lucro -> bloqueado (409)
  const pedSemMargem = await req('/api/vendas/pedidos', {
    method: 'POST',
    session: tokenVendas,
    body: {
      operacaoId: crypto.randomUUID(),
      clienteId,
      condicaoPagamentoId: condId,
      itens: [{ produtoId: prodSemMargemId, quantidade: '1', valorUnitarioCentavos: 1000 }],
    },
  });
  assert.equal(pedSemMargem.response.status, 409);

  // 5. Pedido tentando enviar valorUnitarioCentavos menor (100 = R$ 1,00) é forçado para R$ 37,50 (3750), aceitando desconto (R$ 2,50 -> R$ 35,00)
  const pedTravado = await req('/api/vendas/pedidos', {
    method: 'POST',
    session: tokenVendas,
    body: {
      operacaoId: crypto.randomUUID(),
      clienteId,
      condicaoPagamentoId: condId,
      itens: [{ produtoId: prodComNfId, quantidade: '1', valorUnitarioCentavos: 100, descontoCentavos: 250 }],
    },
  });
  assert.equal(pedTravado.response.status, 201);
  assert.equal(pedTravado.data.pedido.itens[0].valorUnitarioCentavos, 3750);
  assert.equal(pedTravado.data.pedido.itens[0].descontoCentavos, 250);
  assert.equal(pedTravado.data.pedido.valorTotalCentavos, 3500);

  // 6. Orçamento também força preço tabelado e bloqueia produto sem Margem de Lucro
  const orcTravado = await req('/api/vendas/orcamentos', {
    method: 'POST',
    session: tokenVendas,
    body: {
      operacaoId: crypto.randomUUID(),
      clienteId,
      itens: [{ produtoId: prodManualId, quantidade: '2', valorUnitarioCentavos: 500, descontoCentavos: 1000 }],
    },
  });
  assert.equal(orcTravado.response.status, 201);
  assert.equal(orcTravado.data.orcamento.itens[0].valorUnitarioCentavos, 6000);
  assert.equal(orcTravado.data.orcamento.valorTotalCentavos, 11000);

  // 7. Data de vigência futura programa elevação de margem sem alterar o preço vigente atual
  const progFutura = await req(`/api/cadastros/margens-lucro/${prodComNfId}`, {
    method: 'PUT',
    body: { margemPercentual: 50, dataVigencia: '2099-12-31' },
  });
  assert.equal(progFutura.response.status, 200);
  assert.equal(progFutura.data.item.margemPercentual, 25);
  assert.equal(progFutura.data.item.precoVendaCentavos, 3750);
  assert.equal(progFutura.data.item.margemProgramadaPercentual, 50);
  assert.equal(progFutura.data.item.dataVigenciaProgramada, '2099-12-31');
  assert.equal(progFutura.data.item.precoVendaProgramadoCentavos, 4500);

  // Quando a data de vigência chega (<= hoje), o preço tabelado passa a ser o programado (30,00 + 50% = 45,00)
  const hoje = new Date().toISOString().slice(0, 10);
  await db.run('UPDATE produtos_margens_lucro SET data_vigencia_programada = ? WHERE produto_id = ?', [hoje, prodComNfId]);
  const vigenteAgora = await req(`/api/cadastros/margens-lucro/${prodComNfId}`);
  assert.equal(vigenteAgora.data.item.margemPercentual, 50);
  assert.equal(vigenteAgora.data.item.precoVendaCentavos, 4500);
  assert.equal(vigenteAgora.data.item.margemProgramadaPercentual, null);

  // 8. Exclusão de histórico exige senha do usuário, registra auditoria e cancela margem programada se aplicável
  const novaFutura = await req(`/api/cadastros/margens-lucro/${prodComNfId}`, {
    method: 'PUT',
    body: { margemPercentual: 65, dataVigencia: '2099-12-31' },
  });
  assert.equal(novaFutura.response.status, 200);
  assert.equal(novaFutura.data.item.margemProgramadaPercentual, 65);

  const histGeral = await req('/api/cadastros/margens-lucro-historico');
  assert.equal(histGeral.response.status, 200);
  assert.ok(histGeral.data.historico.length >= 1);

  const histResp = await req(`/api/cadastros/margens-lucro/${prodComNfId}/historico`);
  assert.equal(histResp.response.status, 200);
  const regFutura = histResp.data.historico[0];
  assert.equal(regFutura.data_vigencia, '2099-12-31');

  const semSenha = await req(`/api/cadastros/margens-lucro/${prodComNfId}/historico/${regFutura.id}`, {
    method: 'DELETE',
    body: {},
  });
  assert.equal(semSenha.response.status, 400);

  const senhaErrada = await req(`/api/cadastros/margens-lucro/${prodComNfId}/historico/${regFutura.id}`, {
    method: 'DELETE',
    body: { senha: 'SenhaErrada!99' },
  });
  assert.equal(senhaErrada.response.status, 401);

  const excluiu = await req(`/api/cadastros/margens-lucro/${prodComNfId}/historico/${regFutura.id}`, {
    method: 'DELETE',
    body: { senha: 'TesteSeguro2026!' },
  });
  assert.equal(excluiu.response.status, 200);
  assert.equal(excluiu.data.item.margemProgramadaPercentual, null);
  assert.equal(excluiu.data.item.dataVigenciaProgramada, null);

  const logs = await db.all(
    "SELECT acao FROM logs_acesso WHERE acao IN ('CADASTRO_MARGEM_HISTORICO_SENHA_INVALIDA', 'CADASTRO_MARGEM_HISTORICO_EXCLUIDO') ORDER BY criado_em ASC"
  );
  assert.deepEqual(logs.map((l) => l.acao), [
    'CADASTRO_MARGEM_HISTORICO_SENHA_INVALIDA',
    'CADASTRO_MARGEM_HISTORICO_EXCLUIDO',
  ]);

  // 9. Excluir todos os registros do histórico zera a margem do produto como se nunca tivesse existido
  const todosHist = await req(`/api/cadastros/margens-lucro/${prodComNfId}/historico`);
  for (const h of todosHist.data.historico) {
    const rDel = await req(`/api/cadastros/margens-lucro/${prodComNfId}/historico/${h.id}`, {
      method: 'DELETE',
      body: { senha: 'TesteSeguro2026!' },
    });
    assert.equal(rDel.response.status, 200);
  }
  const prodZerado = await req(`/api/cadastros/margens-lucro/${prodComNfId}`);
  assert.equal(prodZerado.data.item.possuiMargem, false);
  assert.equal(prodZerado.data.item.margemPercentual, null);
  assert.equal(prodZerado.data.item.precoVendaCentavos, null);
  assert.equal(prodZerado.data.item.margemProgramadaPercentual, null);
});
