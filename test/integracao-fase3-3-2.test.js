import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-f332-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let estoque;
let contasReceber;
let tokenDono;
let usuarioDono;
let clienteId;
let produtoId;
let deposito1Id;
let deposito2Id;
let condicaoId;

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
  contasReceber = await import('../src/financeiro/contasReceber.js');
  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_f332', nomeExibicao: 'Dono 332', senha },
  });
  const l = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_f332', senha },
  });
  tokenDono = l.data.tokenSessao;
  usuarioDono = l.data.usuario;

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente Reserva', nomeSistema: 'Cliente Reserva' },
  })).data.cliente.id;

  produtoId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Produto Reserva', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;
  await req(`/api/cadastros/margens-lucro/${produtoId}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 1000 },
  });

  deposito1Id = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito Principal 332' },
  })).data.deposito.id;

  deposito2Id = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito Secundário 332' },
  })).data.deposito.id;

  condicaoId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: '30 Dias 332', tipo: 'PRAZO', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 30 },
  })).data.condicao.id;

  // Entrada de 10 UN no Depósito 1
  const ent = await req(`/api/cadastros/produtos/${produtoId}/movimentacoes`, {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      tipo: 'ENTRADA',
      quantidade: '10',
      depositoId: deposito1Id,
      motivo: 'Saldo inicial teste 332',
    },
  });
  assert.equal(ent.response.status, 200);
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 3.3.2: migração 010, reservas de estoque, bloqueio de saída/transferência e Contas a Receber com pedidoVendaId', async () => {
  const mig10 = await db.get('SELECT versao, nome FROM schema_migrations WHERE versao = 10');
  assert.equal(Number(mig10?.versao), 10);
  assert.equal(mig10?.nome, 'fase3_3_integracao_vendas_estoque_financeiro');

  // Cria pedido de 6 UN
  const pedRes = await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId,
      condicaoPagamentoId: condicaoId,
      itens: [{ produtoId, quantidade: '6', valorUnitarioCentavos: 1000 }],
    },
  });
  assert.equal(pedRes.response.status, 201);
  const pedido = pedRes.data.pedido;
  const itemId = pedido.itens[0].id;

  // Inserir reserva ATIVA de 6 UN (6_000_000 micros)
  const resId1 = crypto.randomUUID();
  const agora = new Date().toISOString();
  await db.run(
    `INSERT INTO estoque_reservas
     (id, pedido_id, pedido_item_id, produto_id, deposito_id, unidade_medida, quantidade_micros, status, criado_em, atualizado_em)
     VALUES (?, ?, ?, ?, ?, 'UN', 6000000, 'ATIVA', ?, ?)`,
    [resId1, pedido.id, itemId, produtoId, deposito1Id, agora, agora]
  );

  // Saldo físico = 10 UN, disponível = 4 UN
  assert.equal(await estoque.saldoNoLocal(produtoId, 'UN', deposito1Id), 10_000_000);
  assert.equal(await estoque.saldoDisponivelNoLocal(produtoId, 'UN', deposito1Id), 4_000_000);

  // Impedir segunda reserva ATIVA para o mesmo item (ux_estoque_reservas_item_ativa)
  await assert.rejects(() => db.run(
    `INSERT INTO estoque_reservas
     (id, pedido_id, pedido_item_id, produto_id, deposito_id, unidade_medida, quantidade_micros, status, criado_em, atualizado_em)
     VALUES (?, ?, ?, ?, ?, 'UN', 1000000, 'ATIVA', ?, ?)`,
    [crypto.randomUUID(), pedido.id, itemId, produtoId, deposito1Id, agora, agora]
  ), /UNIQUE/);

  // Saída manual de 5 UN (acima de 4 disponíveis) -> bloqueada (409)
  const saidaBloq = await req(`/api/cadastros/produtos/${produtoId}/movimentacoes`, {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      tipo: 'SAIDA',
      quantidade: '5',
      depositoId: deposito1Id,
      motivo: 'Tentativa consumir reserva via API',
      consumirReserva: true, // não pode ser aceito pela rota pública!
    },
  });
  assert.equal(saidaBloq.response.status, 409);

  // Transferência de 5 UN -> bloqueada (409)
  const transfBloq = await req('/api/estoque/transferencias', {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      produtoId,
      depositoOrigemId: deposito1Id,
      depositoDestinoId: deposito2Id,
      quantidade: '5',
      motivo: 'Transferência acima do disponível',
    },
  });
  assert.equal(transfBloq.response.status, 409);

  // Saída manual de 4 UN (dentro do disponível) -> permitida (201)
  const saidaOk = await req(`/api/cadastros/produtos/${produtoId}/movimentacoes`, {
    method: 'POST',
    body: {
      operacaoId: crypto.randomUUID(),
      tipo: 'SAIDA',
      quantidade: '4',
      depositoId: deposito1Id,
      motivo: 'Saída livre',
    },
  });
  assert.equal(saidaOk.response.status, 200);
  assert.equal(await estoque.saldoDisponivelNoLocal(produtoId, 'UN', deposito1Id), 0);

  // Liberar reserva preserva histórico e permite nova reserva histórica para o mesmo item
  await db.run("UPDATE estoque_reservas SET status = 'LIBERADA', atualizado_em = ? WHERE id = ?", [agora, resId1]);
  assert.equal(await estoque.saldoDisponivelNoLocal(produtoId, 'UN', deposito1Id), 6_000_000);

  const resId2 = crypto.randomUUID();
  await db.run(
    `INSERT INTO estoque_reservas
     (id, pedido_id, pedido_item_id, produto_id, deposito_id, unidade_medida, quantidade_micros, status, criado_em, atualizado_em)
     VALUES (?, ?, ?, ?, ?, 'UN', 6000000, 'ATIVA', ?, ?)`,
    [resId2, pedido.id, itemId, produtoId, deposito1Id, agora, agora]
  );

  // Consumo interno controlado (4º argumento interno) baixa estoque reservado
  await db.run("UPDATE estoque_reservas SET status = 'CONSUMIDA', atualizado_em = ? WHERE id = ?", [agora, resId2]);
  const baixaInterna = await estoque.registrarMovimentacaoEstoque(
    produtoId,
    { operacaoId: crypto.randomUUID(), tipo: 'SAIDA', quantidade: '6', depositoId: deposito1Id, motivo: 'Consumo reserva teste', origem: 'PEDIDO_VENDA' },
    usuarioDono,
    { consumirReserva: true }
  );
  assert.equal(baixaInterna.repetida, false);
  assert.equal(await estoque.saldoNoLocal(produtoId, 'UN', deposito1Id), 0);

  // Contas a Receber com pedidoVendaId + idempotência + unicidade + refaturamento após cancelamento
  const opCr = `cr-ped-${pedido.id}`;
  const cr1 = await contasReceber.criarContaReceber({
    operacaoId: opCr,
    origem: 'PEDIDO_VENDA',
    pedidoVendaId: pedido.id,
    clienteId,
    sacado: 'Cliente Reserva',
    descricao: `Pedido ${pedido.codigoFormatado}`,
    valorOriginalCentavos: 6000,
    quantidadeParcelas: 1,
    primeiroVencimento: '2026-12-30',
  }, usuarioDono);
  assert.equal(cr1.pedido_venda_id, pedido.id);

  // Idempotência com mesmo opId
  const crIdemp = await contasReceber.criarContaReceber({
    operacaoId: opCr,
    origem: 'PEDIDO_VENDA',
    pedidoVendaId: pedido.id,
    clienteId,
    sacado: 'Cliente Reserva',
    descricao: `Pedido ${pedido.codigoFormatado}`,
    valorOriginalCentavos: 6000,
    quantidadeParcelas: 1,
    primeiroVencimento: '2026-12-30',
  }, usuarioDono);
  assert.equal(crIdemp.id, cr1.id);

  // Segundo título ativo para o mesmo pedido com outro opId -> 409
  await assert.rejects(() => contasReceber.criarContaReceber({
    operacaoId: `cr-dup-${crypto.randomUUID()}`,
    origem: 'PEDIDO_VENDA',
    pedidoVendaId: pedido.id,
    clienteId,
    sacado: 'Cliente Reserva',
    descricao: 'Duplicado',
    valorOriginalCentavos: 6000,
    quantidadeParcelas: 1,
    primeiroVencimento: '2026-12-30',
  }, usuarioDono), (e) => e.status === 409);

  // Cancelar título e permitir refaturamento (índice parcial ux_contas_receber_pedido_venda)
  await contasReceber.cancelarContaReceber(cr1.id, 'Cancelamento para refaturamento', usuarioDono);
  const cr2 = await contasReceber.criarContaReceber({
    operacaoId: `cr-refat-${crypto.randomUUID()}`,
    origem: 'PEDIDO_VENDA',
    pedidoVendaId: pedido.id,
    clienteId,
    sacado: 'Cliente Reserva',
    descricao: `Refaturamento ${pedido.codigoFormatado}`,
    valorOriginalCentavos: 6000,
    quantidadeParcelas: 1,
    primeiroVencimento: '2026-12-30',
  }, usuarioDono);
  assert.notEqual(cr2.id, cr1.id);
  assert.equal(cr2.pedido_venda_id, pedido.id);

  const intg = await db.verificarIntegridadeBanco();
  assert.equal(intg.integro, true);
  assert.equal((await db.all('PRAGMA foreign_key_check')).length, 0);
});

test('Fase 3.3.2: migração 010 sobre banco 001..009 preserva pedidos e itens existentes', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const sqlite3 = (await import('sqlite3')).default;

  const tmpMigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig010-preserva-'));
  const dbTestPath = path.join(tmpMigDir, 'banco009.sqlite');
  try {
    // Cria banco 1..10 e regride manualmente para 1..9 com pedido/item existente
    await execFileAsync(process.execPath, [path.resolve('src/core/db/migrate.js')], {
      env: { ...process.env, API_BANCO_SQLITE_PATH: dbTestPath },
    });

    const rw = new sqlite3.Database(dbTestPath, sqlite3.OPEN_READWRITE);
    const runRaw = (sql, p = []) => new Promise((res, rej) => rw.run(sql, p, (e) => (e ? rej(e) : res())));
    const allRaw = (sql, p = []) => new Promise((res, rej) => rw.all(sql, p, (e, r) => (e ? rej(e) : res(r))));
    try {
      await runRaw('PRAGMA foreign_keys = OFF');
      await runRaw('DROP TABLE IF EXISTS produtos_margens_historico');
      await runRaw('DROP TABLE IF EXISTS produtos_margens_lucro');
      await runRaw('DROP TABLE IF EXISTS estoque_reservas');
      await runRaw('DELETE FROM schema_migrations WHERE versao >= 10');
      const agora = new Date().toISOString();
      await runRaw("INSERT INTO clientes_codigos (reservado_em) VALUES (?)", [agora]);
      const cid = crypto.randomUUID();
      await runRaw("INSERT INTO clientes (id, codigo, tipo_pessoa, cpf, nome_sistema, nome_completo, ativo, criado_em, atualizado_em) VALUES (?, 1, 'F', '52998224725', 'Cli 009', 'Cli 009', 1, ?, ?)", [cid, agora, agora]);
      await runRaw("INSERT INTO condicoes_pagamento_codigos (reservado_em) VALUES (?)", [agora]);
      const cpid = crypto.randomUUID();
      await runRaw("INSERT INTO condicoes_pagamento (id, codigo, nome, nome_normalizado, tipo, quantidade_parcelas, status, criado_em, atualizado_em) VALUES (?, 1, 'Vista', 'vista', 'AVISTA', 1, 'ATIVA', ?, ?)", [cpid, agora, agora]);
      await runRaw("INSERT INTO produtos_codigos (reservado_em) VALUES (?)", [agora]);
      const prodId = crypto.randomUUID();
      await runRaw("INSERT INTO produtos (id, codigo, operacao_criacao_id, payload_hash, nome, unidade_medida, status, criado_em, atualizado_em) VALUES (?, 1, 'op-p', 'h', 'Prod 009', 'UN', 'ATIVO', ?, ?)", [prodId, agora, agora]);
      await runRaw("INSERT INTO pedidos_venda_codigos (reservado_em) VALUES (?)", [agora]);
      const pedId = crypto.randomUUID();
      await runRaw("INSERT INTO pedidos_venda (id, codigo, operacao_id, cliente_id, condicao_pagamento_id, status, subtotal_centavos, desconto_centavos, valor_total_centavos, criado_por, criado_por_nome, criado_em, atualizado_em) VALUES (?, 1, 'op-ped', ?, ?, 'CONFIRMADO', 1000, 0, 1000, 'u1', 'Admin', ?, ?)", [pedId, cid, cpid, agora, agora]);
      await runRaw("INSERT INTO pedidos_venda_itens (id, pedido_id, produto_id, codigo_produto, nome_produto, unidade_medida, quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos, criado_em) VALUES (?, ?, ?, 'PROD000001', 'Prod 009', 'UN', 2000000, 500, 0, 1000, ?)", [crypto.randomUUID(), pedId, prodId, agora]);
    } finally {
      await new Promise((res) => rw.close(res));
    }

    const resMig = await execFileAsync(process.execPath, [path.resolve('src/core/db/migrate.js')], {
      env: { ...process.env, API_BANCO_SQLITE_PATH: dbTestPath },
    });
    const out = JSON.parse(resMig.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.aplicadas, '10 (fase3_3_integracao_vendas_estoque_financeiro), 11 (tabela_margem_lucro), 12 (margem_lucro_vigencia), 13 (bancos_provedor_caixa), 14 (pdv_caixa_sessoes), 15 (pdv_venda_numero), 16 (fiscal_fechamentos), 17 (nota_fiscal_titulos)');

    const ro = new sqlite3.Database(dbTestPath, sqlite3.OPEN_READONLY);
    const allRo = (sql, p = []) => new Promise((res, rej) => ro.all(sql, p, (e, r) => (e ? rej(e) : res(r))));
    try {
      const peds = await allRo('SELECT id, codigo, status, valor_total_centavos FROM pedidos_venda');
      const itens = await allRo('SELECT id, pedido_id, quantidade_micros FROM pedidos_venda_itens');
      assert.equal(peds.length, 1);
      assert.equal(peds[0].status, 'CONFIRMADO');
      assert.equal(itens.length, 1);
      assert.equal(itens[0].pedido_id, peds[0].id);
    } finally {
      await new Promise((res) => ro.close(res));
    }
  } finally {
    fs.rmSync(tmpMigDir, { recursive: true, force: true });
  }
});
