import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-fase0-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let tokenDono;
let tokenOperador;

async function req(url, { method = 'GET', body, session = tokenDono } = {}) {
  const headers = {};
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  if (session) headers['x-session-token'] = session;
  const response = await fetchOriginal(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : (body instanceof FormData ? body : JSON.stringify(body)),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

before(async () => {
  db = await import('../src/core/db.js');
  await db.aplicarMigracoesTeste();
  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;

  const senha = 'TesteSeguro2026!';
  const s = await req('/api/auth/cadastro', { method: 'POST', session: '', body: { username: 'dono-fase0', senha, nomeExibicao: 'Dono' } });
  assert.equal(s.response.status, 201);
  const l = await req('/api/auth/login', { method: 'POST', session: '', body: { username: 'dono-fase0', senha } });
  assert.equal(l.response.status, 200);
  tokenDono = l.data.tokenSessao;

  const u = await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'operador-fase0', nomeExibicao: 'Operador', perfil: 'OPERADOR', senha, senhaConfirmacao: senha },
  });
  assert.equal(u.response.status, 201);
  const lOp = await req('/api/auth/login', { method: 'POST', session: '', body: { username: 'operador-fase0', senha } });
  assert.equal(lOp.response.status, 200);
  tokenOperador = lOp.data.tokenSessao;
});

after(async () => {
  globalThis.fetch = fetchOriginal;
  if (server) await new Promise((r) => server.close(r));
  if (db?.closeDb) await db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 0: PRAGMAs SQLite, migrações versionadas, integridade, backup e correlationId', async () => {
  const jm = await db.get('PRAGMA journal_mode');
  const bt = await db.get('PRAGMA busy_timeout');
  const fk = await db.get('PRAGMA foreign_keys');
  assert.equal(String(jm.journal_mode).toLowerCase(), 'wal');
  assert.equal(Number(bt.timeout), 10000);
  assert.equal(Number(fk.foreign_keys), 1);

  const negado = await req('/api/opcoes/banco/integridade', { session: tokenOperador });
  assert.equal(negado.response.status, 403);
  assert.ok(negado.response.headers.get('x-correlation-id'), 'toda resposta deve incluir X-Correlation-Id');

  const integ = await req('/api/opcoes/banco/integridade');
  assert.equal(integ.response.status, 200);
  assert.equal(integ.data.integridade.integro, true);
  assert.ok(integ.data.migracoes.some((m) => m.versao === 1));
  assert.ok(integ.data.migracoes.some((m) => m.versao === 2));
  assert.ok(integ.data.migracoes.some((m) => m.versao === 4));

  const bkp = await req('/api/opcoes/banco/backup', { method: 'POST', body: {} });
  assert.equal(bkp.response.status, 201, JSON.stringify(bkp.data));
  assert.ok(fs.existsSync(bkp.data.backup.arquivo));
  assert.ok(bkp.data.backup.tamanhoBytes > 0);
});

test('Fase 0: storage privado de documentos com validação de conteúdo real, SHA-256 e download autenticado', async () => {
  const cc = await req('/api/cadastros/centros-custo', { method: 'POST', body: { nome: 'Centro Docs Fase0' } });
  assert.equal(cc.response.status, 201);
  const forn = await req('/api/fornecedores', { method: 'POST', body: { tipoPessoa: 'J', documento: '19131243000197', nomeSistema: 'Fornecedor Docs Ltda' } });
  assert.equal(forn.response.status, 201);
  const prod = await req('/api/cadastros/produtos', { method: 'POST', body: { operacaoId: crypto.randomUUID(), nome: 'Produto Docs', unidadeMedida: 'UN', saldoInicial: '0' } });
  assert.equal(prod.response.status, 201);
  const cond = await req('/api/cadastros/condicoes-pagamento', { method: 'POST', body: { nome: 'À vista Docs', tipo: 'AVISTA', quantidadeParcelas: 1, primeiroVencimentoDias: 0 } });
  assert.equal(cond.response.status, 201);
  const ord = await req('/api/compras/ordens/direta', { method: 'POST', body: { operacaoId: crypto.randomUUID(), centroCustoId: cc.data.centro.id, condicaoPagamento: cond.data.condicao.id, itens: [{ produtoId: prod.data.produto.id, fornecedorId: forn.data.fornecedor.id, quantidade: '1', valorUnitario: '50.00' }] } });
  assert.equal(ord.response.status, 201);
  const rec = await req(`/api/compras/ordens/${ord.data.ordens[0].id}/recebimentos`, { method: 'POST', body: { operacaoId: crypto.randomUUID(), itens: [{ ordemItemId: ord.data.ordens[0].itens[0].id, quantidade: '1' }] } });
  assert.equal(rec.response.status, 200);
  const nf = await req('/api/financeiro/contas-pagar', { method: 'POST', body: { operacaoId: crypto.randomUUID(), origem: 'ORDEM_DE_COMPRA', ordemCompraId: ord.data.ordens[0].id, recebimentoIds: [rec.data.recebimentoId], fornecedorId: forn.data.fornecedor.id, documentoOrigem: 'NF-e', documentoNumero: 'NF-DOCS-01', dataEmissao: '2026-12-15', descricao: 'NF para anexo', valorOriginal: '50.00', valorReconhecido: '50.00', parcelas: [{ vencimento: '2026-12-25', valor: '50.00' }] } });
  assert.equal(nf.response.status, 201);
  const nfId = nf.data.conta.id;

  const formFake = new FormData();
  formFake.append('entidadeTipo', 'NOTA_FISCAL');
  formFake.append('entidadeId', nfId);
  formFake.append('arquivo', new Blob(['conteudo falso sem header pdf'], { type: 'application/pdf' }), 'falso.pdf');
  const invalido = await req('/api/documentos', { method: 'POST', body: formFake });
  assert.equal(invalido.response.status, 400);

  const xmlBytes = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><nfeProc><NFe>teste</NFe></nfeProc>', 'utf8');
  const formXml = new FormData();
  formXml.append('entidadeTipo', 'NOTA_FISCAL');
  formXml.append('entidadeId', nfId);
  formXml.append('categoria', 'XML_NFE');
  formXml.append('arquivo', new Blob([xmlBytes], { type: 'application/xml' }), 'nota-123.xml');
  const criado = await req('/api/documentos', { method: 'POST', body: formXml });
  assert.equal(criado.response.status, 201, JSON.stringify(criado.data));
  assert.equal(criado.data.documento.sha256, crypto.createHash('sha256').update(xmlBytes).digest('hex'));

  const lista = await req(`/api/documentos?entidadeTipo=NOTA_FISCAL&entidadeId=${nfId}`);
  assert.equal(lista.response.status, 200);
  assert.equal(lista.data.documentos.length, 1);

  const publicoBloqueado = await fetchOriginal(`${base}/storage/documentos/nota_fiscal/${criado.data.documento.id}.xml`);
  assert.equal(publicoBloqueado.status, 404, 'storage privado não pode ser servido estaticamente');

  const downloadSemToken = await fetchOriginal(`${base}/api/documentos/${criado.data.documento.id}/download`);
  assert.equal(downloadSemToken.status, 401);

  const downloadOk = await fetchOriginal(`${base}/api/documentos/${criado.data.documento.id}/download`, {
    headers: { 'x-session-token': tokenDono },
  });
  assert.equal(downloadOk.status, 200);
  const baixado = Buffer.from(await downloadOk.arrayBuffer());
  assert.deepEqual(baixado, xmlBytes);

  const removido = await req(`/api/documentos/${criado.data.documento.id}`, { method: 'DELETE' });
  assert.equal(removido.response.status, 200);
  const aposRemover = await req(`/api/documentos?entidadeTipo=NOTA_FISCAL&entidadeId=${nfId}`);
  assert.equal(aposRemover.data.documentos.length, 0);
});
