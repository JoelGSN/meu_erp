import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-reservas-333-'));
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
let clienteId;
let prod1Id;
let prod2Id;
let dep1Id;
let dep2Id;
let condId;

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

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_res333', nomeExibicao: 'Dono 333', senha },
  });
  const l = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_res333', senha },
  });
  tokenDono = l.data.tokenSessao;
  usuarioDono = l.data.usuario;

  clienteId = (await req('/api/clientes', {
    method: 'POST',
    body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Cliente 333', nomeSistema: 'Cliente 333' },
  })).data.cliente.id;

  prod1Id = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod 333 A', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;
  await req(`/api/cadastros/margens-lucro/${prod1Id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 1000 },
  });

  prod2Id = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod 333 B', unidadeMedida: 'KG', status: 'ATIVO' },
  })).data.produto.id;
  await req(`/api/cadastros/margens-lucro/${prod2Id}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 1000 },
  });

  dep1Id = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito 333 Principal' },
  })).data.deposito.id;

  dep2Id = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito 333 Secundário' },
  })).data.deposito.id;

  condId = (await req('/api/cadastros/condicoes-pagamento', {
    method: 'POST',
    body: { nome: 'Vista 333', tipo: 'AVISTA', quantidadeParcelas: 1, intervaloDias: 0, primeiroVencimentoDias: 0 },
  })).data.condicao.id;

  // Saldo inicial: 10 UN de prod1 no dep1
  await estoque.registrarMovimentacaoEstoque(prod1Id, {
    operacaoId: crypto.randomUUID(),
    tipo: 'ENTRADA',
    quantidade: '10',
    depositoId: dep1Id,
    motivo: 'Carga inicial 333',
  }, usuarioDono);
});

after(async () => {
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 3.3.3: criação, validações, proteção de saída/transferência/ajuste, liberação e consumo atômico', async () => {
  const ped1 = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId,
      condicaoPagamentoId: condId,
      itens: [{ produtoId: prod1Id, quantidade: '6', valorUnitarioCentavos: 1000 }],
    },
  })).data.pedido;

  const ped2 = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId,
      condicaoPagamentoId: condId,
      itens: [{ produtoId: prod1Id, quantidade: '6', valorUnitarioCentavos: 1000 }],
    },
  })).data.pedido;

  // Define deposito_id em ped2 para testar incompatibilidade de depósito
  await db.run('UPDATE pedidos_venda SET deposito_id = ? WHERE id = ?', [dep1Id, ped2.id]);

  // 2. Acima do saldo disponível (10 UN) -> 409
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped1.itens[0].id, depositoId: dep1Id, quantidade: '11',
  }), (e) => e.status === 409 || e.status === 400);

  // 3. Quantidade zero ou negativa -> 400
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped1.itens[0].id, depositoId: dep1Id, quantidadeMicros: 0,
  }), (e) => e.status === 400);
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped1.itens[0].id, depositoId: dep1Id, quantidadeMicros: -100,
  }), (e) => e.status === 400);

  // 4. Pedido inexistente -> 404
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: crypto.randomUUID(), pedidoItemId: ped1.itens[0].id, depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 404);

  // 5. Item inexistente -> 404
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: crypto.randomUUID(), depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 404);

  // 6. Item pertencente a outro pedido -> 409
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped2.itens[0].id, depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 409);

  // 7. Produto incompatível -> 409
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped1.itens[0].id, produtoId: prod2Id, depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 409);

  // 8. Unidade incompatível -> 409
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped1.itens[0].id, unidadeMedida: 'KG', depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 409);

  // 9. Depósito incompatível -> 409
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped2.id, pedidoItemId: ped2.itens[0].id, depositoId: dep2Id, quantidade: '1',
  }), (e) => e.status === 409);

  // 1. Criação válida de 6 UN
  const r1 = await reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped1.itens[0].id, depositoId: dep1Id, quantidade: '6',
  });
  assert.equal(r1.status, 'ATIVA');
  assert.equal(r1.quantidadeMicros, 6_000_000);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 4_000_000);

  // 10. Duplicidade de reserva ativa -> 409
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped1.itens[0].id, depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 409);

  // 20, 21, 22. Saída manual, transferência e ajuste negativo respeitando reservas (6 UN reservadas de 10 UN)
  await assert.rejects(() => estoque.registrarMovimentacaoEstoque(prod1Id, {
    operacaoId: crypto.randomUUID(), tipo: 'SAIDA', quantidade: '5', depositoId: dep1Id, motivo: 'Excede disp',
  }, usuarioDono), (e) => e.status === 409);

  await assert.rejects(() => estoque.transferirEstoque({
    operacaoId: crypto.randomUUID(), produtoId: prod1Id, depositoOrigemId: dep1Id, depositoDestinoId: dep2Id, quantidade: '5', motivo: 'Excede disp',
  }, usuarioDono), (e) => e.status === 409);

  await assert.rejects(() => estoque.registrarMovimentacaoEstoque(prod1Id, {
    operacaoId: crypto.randomUUID(), tipo: 'AJUSTE', saldoDesejado: '5', depositoId: dep1Id, motivo: 'Abaixo reserva',
  }, usuarioDono), (e) => e.status === 409);

  // 11 & 14. Liberação de reserva e bloqueio de consumo em reserva liberada
  const lib = await reservas.liberarReservaEstoque(r1.id);
  assert.equal(lib.reserva.status, 'LIBERADA');
  assert.equal(lib.repetida, false);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 10_000_000);
  // Repetição idempotente da liberação
  assert.equal((await reservas.liberarReservaEstoque(r1.id)).repetida, true);
  // Consumo de reserva liberada -> 409
  await assert.rejects(() => reservas.consumirReservaEstoque(r1.id, {}, usuarioDono), (e) => e.status === 409);

  // Nova reserva para o mesmo item (histórico preservado!) -> 16 & 17 Rollback atômico
  const r2 = await reservas.criarReservaEstoque({
    pedidoId: ped1.id, pedidoItemId: ped1.itens[0].id, depositoId: dep1Id, quantidade: '6',
  });
  const movCountAntes = (await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque')).c;

  // 17. Falha após movimentação faz rollback da movimentação E da reserva
  await assert.rejects(() => reservas.consumirReservaEstoque(r2.id, {
    aposMovimentacaoTeste: async () => { throw new Error('Falha simulada após baixa'); },
  }, usuarioDono), /Falha simulada/);
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [r2.id])).status, 'ATIVA');
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque')).c, movCountAntes);

  // 16 & 19. Falha na movimentação (payload divergente com mesmo operacaoId) faz rollback da reserva
  const opConflito = crypto.randomUUID();
  const movDup = await estoque.registrarMovimentacaoEstoque(prod1Id, {
    operacaoId: opConflito, tipo: 'ENTRADA', quantidade: '1', depositoId: dep1Id, motivo: 'Conflito opId',
  }, usuarioDono);
  assert.equal(movDup.repetida, false);
  await assert.rejects(() => reservas.consumirReservaEstoque(r2.id, { operacaoId: opConflito }, usuarioDono), (e) => e.status === 409);
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [r2.id])).status, 'ATIVA');

  // 13, 15, 18. Consumo válido (agora saldo = 11 UN) + idempotência em retentativas + bloqueio de outro operacaoId
  const cons = await reservas.consumirReservaEstoque(r2.id, {}, usuarioDono);
  assert.equal(cons.reserva.status, 'CONSUMIDA');
  assert.equal(cons.repetida, false);
  assert.equal(await estoque.saldoNoLocal(prod1Id, 'UN', dep1Id), 5_000_000); // 11 - 6 = 5 UN

  // Retentativa idempotente com mesmo operacaoId determinístico -> repetida: true e saldo não muda!
  const consIdemp = await reservas.consumirReservaEstoque(r2.id, {}, usuarioDono);
  assert.equal(consIdemp.repetida, true);
  assert.equal(await estoque.saldoNoLocal(prod1Id, 'UN', dep1Id), 5_000_000);

  // Consumo duplicado com operacaoId diferente -> 409
  await assert.rejects(() => reservas.consumirReservaEstoque(r2.id, { operacaoId: crypto.randomUUID() }, usuarioDono), (e) => e.status === 409);

  // 12. Tentativa de liberar reserva já consumida -> 409
  await assert.rejects(() => reservas.liberarReservaEstoque(r2.id), (e) => e.status === 409);
});

test('Fase 3.3.3: concorrência (reservas simultâneas, consumos simultâneos e liberação x consumo) + integridade', async () => {
  // Saldo atual de prod1 no dep1 é 5 UN. Dois pedidos de 4 UN disputam 5 UN.
  const pA = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prod1Id, quantidade: '4', valorUnitarioCentavos: 1000 }] },
  })).data.pedido;
  const pB = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prod1Id, quantidade: '4', valorUnitarioCentavos: 1000 }] },
  })).data.pedido;

  // 23. Duas reservas concorrentes -> 1 sucesso e 1 rejeitada (409)
  const [resA, resB] = await Promise.allSettled([
    reservas.criarReservaEstoque({ pedidoId: pA.id, pedidoItemId: pA.itens[0].id, depositoId: dep1Id, quantidade: '4' }),
    reservas.criarReservaEstoque({ pedidoId: pB.id, pedidoItemId: pB.itens[0].id, depositoId: dep1Id, quantidade: '4' }),
  ]);
  const sucessos = [resA, resB].filter((r) => r.status === 'fulfilled');
  const falhas = [resA, resB].filter((r) => r.status === 'rejected');
  assert.equal(sucessos.length, 1);
  assert.equal(falhas.length, 1);
  assert.equal(falhas[0].reason.status, 409);

  const reservaAtiva = sucessos[0].value;

  // 24. Dois consumos concorrentes da mesma reserva -> exatamente 1 baixa física (saldo vai de 5 -> 1 UN)
  const [c1, c2] = await Promise.all([
    reservas.consumirReservaEstoque(reservaAtiva.id, {}, usuarioDono),
    reservas.consumirReservaEstoque(reservaAtiva.id, {}, usuarioDono),
  ]);
  assert.equal([c1.repetida, c2.repetida].filter(Boolean).length, 1);
  assert.equal(await estoque.saldoNoLocal(prod1Id, 'UN', dep1Id), 1_000_000);

  // 25. Liberação concorrente ao consumo em nova reserva de 1 UN
  const pC = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prod1Id, quantidade: '1', valorUnitarioCentavos: 1000 }] },
  })).data.pedido;
  const resC = await reservas.criarReservaEstoque({
    pedidoId: pC.id, pedidoItemId: pC.itens[0].id, depositoId: dep1Id, quantidade: '1',
  });
  const [libConc, consConc] = await Promise.allSettled([
    reservas.liberarReservaEstoque(resC.id),
    reservas.consumirReservaEstoque(resC.id, {}, usuarioDono),
  ]);
  assert.equal([libConc, consConc].filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal([libConc, consConc].filter((r) => r.status === 'rejected').length, 1);

  // 26. Integridade referencial e SQLite
  const intg = await db.verificarIntegridadeBanco();
  assert.equal(intg.integro, true);
  assert.equal((await db.all('PRAGMA foreign_key_check')).length, 0);
});

test('Fase 3.3.3 (Correção): limite acumulado ATIVA+CONSUMIDA, liberações, validações de status/inativos, listagem e idempotência estrita', async () => {
  // Garante saldo físico suficiente para o produto 1 no dep1 (somando +20 UN ao saldo atual de 1 UN -> 21 UN)
  await estoque.registrarMovimentacaoEstoque(prod1Id, {
    operacaoId: crypto.randomUUID(),
    tipo: 'ENTRADA',
    quantidade: '20',
    depositoId: dep1Id,
    motivo: 'Reposição para testes de limite acumulado',
  }, usuarioDono);

  const fisicoInicial = await estoque.saldoNoLocal(prod1Id, 'UN', dep1Id);
  assert.equal(fisicoInicial, 21_000_000);
  assert.equal(await estoque.reservasAtivasNoLocal(prod1Id, 'UN', dep1Id), 0);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 21_000_000);

  // Cenários obrigatórios — Item de pedido de 10 UN
  const ped10 = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: {
      clienteId,
      condicaoPagamentoId: condId,
      itens: [{ produtoId: prod1Id, quantidade: '10', valorUnitarioCentavos: 1000 }],
    },
  })).data.pedido;
  const item10Id = ped10.itens[0].id;

  // 6. Reserva de 11 unidades inicialmente -> rejeitada (400)
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped10.id, pedidoItemId: item10Id, depositoId: dep1Id, quantidade: '11',
  }), (e) => e.status === 400);

  // 7. Reserva de 6 unidades, seguida de liberação -> nova reserva de até 10 unidades permitida
  const resLib6 = await reservas.criarReservaEstoque({
    pedidoId: ped10.id, pedidoItemId: item10Id, depositoId: dep1Id, quantidade: '6',
  });
  assert.equal(resLib6.status, 'ATIVA');
  assert.equal(await estoque.reservasAtivasNoLocal(prod1Id, 'UN', dep1Id), 6_000_000);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 15_000_000);

  // 8. Reserva ativa de 6 unidades e nova solicitação de 5 -> rejeitada (409)
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped10.id, pedidoItemId: item10Id, depositoId: dep1Id, quantidade: '5',
  }), (e) => e.status === 409);

  await reservas.liberarReservaEstoque(resLib6.id);
  assert.equal((await db.get('SELECT status FROM estoque_reservas WHERE id = ?', [resLib6.id])).status, 'LIBERADA');
  assert.equal(await estoque.reservasAtivasNoLocal(prod1Id, 'UN', dep1Id), 0);

  // LIBERADA não entra no cálculo acumulado -> permite reservar 10 UN e depois liberar para seguir fluxo 6 + 4
  const resLib10 = await reservas.criarReservaEstoque({
    pedidoId: ped10.id, pedidoItemId: item10Id, depositoId: dep1Id, quantidade: '10',
  });
  assert.equal(resLib10.quantidadeMicros, 10_000_000);
  await reservas.liberarReservaEstoque(resLib10.id);

  // 1. Reserva de 6 unidades: permitida
  const r6 = await reservas.criarReservaEstoque({
    pedidoId: ped10.id, pedidoItemId: item10Id, depositoId: dep1Id, quantidade: '6',
  });
  assert.equal(r6.status, 'ATIVA');
  assert.equal(await estoque.reservasAtivasNoLocal(prod1Id, 'UN', dep1Id), 6_000_000);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 15_000_000);

  // 2. Consumo das 6 unidades: permitido
  const c6 = await reservas.consumirReservaEstoque(r6.id, { motivo: 'Consumo parcial 6 UN' }, usuarioDono);
  assert.equal(c6.reserva.status, 'CONSUMIDA');
  assert.equal(await estoque.saldoNoLocal(prod1Id, 'UN', dep1Id), 15_000_000);
  assert.equal(await estoque.reservasAtivasNoLocal(prod1Id, 'UN', dep1Id), 0);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 15_000_000);

  // Idempotência estrita em CONSUMIDA: depósito divergente -> 409
  await assert.rejects(() => reservas.consumirReservaEstoque(r6.id, {
    depositoId: dep2Id,
    motivo: 'Consumo parcial 6 UN',
  }, usuarioDono), (e) => e.status === 409);

  // Idempotência estrita em CONSUMIDA: quantidade divergente -> 409
  await assert.rejects(() => reservas.consumirReservaEstoque(r6.id, {
    quantidadeMicros: 5_000_000,
    motivo: 'Consumo parcial 6 UN',
  }, usuarioDono), (e) => e.status === 409);

  // Idempotência estrita em CONSUMIDA: motivo divergente (payload_hash diferente) -> 409
  await assert.rejects(() => reservas.consumirReservaEstoque(r6.id, {
    motivo: 'Motivo divergente na retentativa',
  }, usuarioDono), (e) => e.status === 409);

  // Idempotência válida com mesmo payload -> repetida: true e sem duplicar movimentação
  const c6Idemp = await reservas.consumirReservaEstoque(r6.id, { motivo: 'Consumo parcial 6 UN' }, usuarioDono);
  assert.equal(c6Idemp.repetida, true);
  const opIdR6 = reservas.gerarUuidV4Deterministico('ESTOQUE_CONSUMO_RESERVA', r6.id);
  const movsR6 = await db.get('SELECT COUNT(*) AS c FROM movimentacoes_estoque WHERE operacao_id = ?', [opIdR6]);
  assert.equal(movsR6.c, 1);

  // Tentativa de reservar 5 UN após já ter 6 UN consumidas (6 + 5 = 11 > 10) -> rejeitada (409)
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped10.id, pedidoItemId: item10Id, depositoId: dep1Id, quantidade: '5',
  }), (e) => e.status === 409);

  // 3. Nova reserva de 4 unidades (6 consumidas + 4 = 10): permitida
  const r4 = await reservas.criarReservaEstoque({
    pedidoId: ped10.id, pedidoItemId: item10Id, depositoId: dep1Id, quantidade: '4',
  });
  assert.equal(r4.status, 'ATIVA');
  assert.equal(await estoque.reservasAtivasNoLocal(prod1Id, 'UN', dep1Id), 4_000_000);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 11_000_000);

  // 4. Consumo das 4 unidades: permitido
  const c4 = await reservas.consumirReservaEstoque(r4.id, {}, usuarioDono);
  assert.equal(c4.reserva.status, 'CONSUMIDA');
  assert.equal(await estoque.saldoNoLocal(prod1Id, 'UN', dep1Id), 11_000_000);
  assert.equal(await estoque.reservasAtivasNoLocal(prod1Id, 'UN', dep1Id), 0);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 11_000_000);

  // 5. Reposição de estoque físico + tentativa de nova reserva de 1 unidade -> rejeitada por comprometimento do item (409)
  await estoque.registrarMovimentacaoEstoque(prod1Id, {
    operacaoId: crypto.randomUUID(),
    tipo: 'ENTRADA',
    quantidade: '50',
    depositoId: dep1Id,
    motivo: 'Reposição abundante após consumo total do item',
  }, usuarioDono);
  assert.equal(await estoque.saldoDisponivelNoLocal(prod1Id, 'UN', dep1Id), 61_000_000);
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: ped10.id, pedidoItemId: item10Id, depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 409);

  // Consulta listarReservasEstoque()
  const todasPed10 = await reservas.listarReservasEstoque({ pedidoId: ped10.id });
  assert.equal(todasPed10.length, 4);
  const consumidasPed10 = await reservas.listarReservasEstoque({ pedidoId: ped10.id, status: 'CONSUMIDA' });
  assert.equal(consumidasPed10.length, 2);
  const liberadasPed10 = await reservas.listarReservasEstoque({ pedidoId: ped10.id, status: 'LIBERADA' });
  assert.equal(liberadasPed10.length, 2);

  // Validações de produto inativo, depósito inativo, pedido FATURADO e pedido CANCELADO
  const prodInativoId = (await req('/api/cadastros/produtos', {
    method: 'POST',
    body: { operacaoId: crypto.randomUUID(), nome: 'Prod 333 Inativo Teste', unidadeMedida: 'UN', status: 'ATIVO' },
  })).data.produto.id;
  await estoque.registrarMovimentacaoEstoque(prodInativoId, {
    operacaoId: crypto.randomUUID(), tipo: 'ENTRADA', quantidade: '5', depositoId: dep1Id, motivo: 'Carga antes inativar',
  }, usuarioDono);
  await req(`/api/cadastros/margens-lucro/${prodInativoId}`, {
    method: 'PUT',
    body: { margemPercentual: 0, precoBaseManualCentavos: 500 },
  });
  const pedProdInat = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prodInativoId, quantidade: '2', valorUnitarioCentavos: 500 }] },
  })).data.pedido;
  await db.run("UPDATE produtos SET status = 'INATIVO' WHERE id = ?", [prodInativoId]);
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: pedProdInat.id, pedidoItemId: pedProdInat.itens[0].id, depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 409);

  const depInativoId = (await req('/api/estoque/depositos', {
    method: 'POST',
    body: { nome: 'Depósito 333 Inativo' },
  })).data.deposito.id;
  await db.run("UPDATE depositos SET status = 'INATIVO' WHERE id = ?", [depInativoId]);
  const pedOut = (await req('/api/vendas/pedidos', {
    method: 'POST',
    body: { clienteId, condicaoPagamentoId: condId, itens: [{ produtoId: prod1Id, quantidade: '2', valorUnitarioCentavos: 500 }] },
  })).data.pedido;
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: pedOut.id, pedidoItemId: pedOut.itens[0].id, depositoId: depInativoId, quantidade: '1',
  }), (e) => e.status === 409);

  // Pedido FATURADO -> 409
  await db.run("UPDATE pedidos_venda SET status = 'FATURADO' WHERE id = ?", [pedOut.id]);
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: pedOut.id, pedidoItemId: pedOut.itens[0].id, depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 409);

  // Pedido CANCELADO -> 409
  await db.run("UPDATE pedidos_venda SET status = 'CANCELADO' WHERE id = ?", [pedOut.id]);
  await assert.rejects(() => reservas.criarReservaEstoque({
    pedidoId: pedOut.id, pedidoItemId: pedOut.itens[0].id, depositoId: dep1Id, quantidade: '1',
  }), (e) => e.status === 409);

  // Integridade final do banco temporário
  const intg = await db.verificarIntegridadeBanco();
  assert.equal(intg.integro, true);
  assert.equal((await db.all('PRAGMA foreign_key_check')).length, 0);
});
