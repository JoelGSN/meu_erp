import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-credenciais-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');

const fetchOriginal = globalThis.fetch;
let app;
let server;
let base;
let db;
let rootToken;
const rootPassword = 'TesteSeguro2026!';
let cadastros;

async function req(url, { method = 'GET', body, token = rootToken } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['x-session-token'] = token;
  const response = await fetchOriginal(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, data: await response.json().catch(() => ({})) };
}

before(async () => {
  db = await import('../src/core/db.js');
  await db.aplicarMigracoesTeste();
  const mod = await import('../src/core/server.js');
  cadastros = await import('../src/pix/cadastrosPixBancos.js');
  app = mod.default;
  server = app.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => {
    server.once('listening', ok);
    server.once('error', bad);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  const cad = await req('/api/auth/cadastro', {
    token: '',
    method: 'POST',
    body: { username: 'dono-bancos', senha: rootPassword, nomeExibicao: 'Dono Bancos' },
  });
  assert.equal(cad.response.status, 201);
  const login = await req('/api/auth/login', {
    token: '',
    method: 'POST',
    body: { username: 'dono-bancos', senha: rootPassword },
  });
  assert.equal(login.response.status, 200);
  rootToken = login.data.tokenSessao;
});

after(async () => {
  globalThis.fetch = fetchOriginal;
  if (server) await new Promise((r) => server.close(r));
  if (db?.closeDb) await db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Credenciais bancárias: criptografia no SQLite, sem exposição ao frontend, edição preservada e repetição permitida', async () => {
  // Mocka API Pluggy para testar fluxo completo POST/PUT sem rede externa
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://api.pluggy.ai/payments/recipients/institutions')) {
      return new Response(JSON.stringify({ results: [{ id: 'inst-1', name: 'Banco Inter', ispb: '00416968' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.startsWith('https://api.pluggy.ai/payments/recipients') && (!opts?.method || opts.method === 'GET')) {
      return new Response(JSON.stringify({ results: [{ id: 'rec-1', paymentInstitution: { id: 'inst-1' }, account: { branch: '0001', number: '123456' }, taxNumber: '19131243000197' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.startsWith('https://api.pluggy.ai/payments/recipients') && opts?.method === 'POST') {
      return new Response(JSON.stringify({ id: 'rec-2' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.startsWith('https://api.pluggy.ai/auth')) {
      return new Response(JSON.stringify({ apiKey: 'api-key-teste' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return fetchOriginal(url, opts);
  };

  const payload1 = {
    nomeBanco: 'Banco Inter Principal',
    itemId: '11111111-1111-4111-8111-111111111111',
    agencia: '0001',
    conta: '123456',
    tipoConta: 'CHECKING_ACCOUNT',
    nomeTitular: 'Empresa Teste',
    documento: '19131243000197',
    ispb: '00416968',
    cidadeRecebedor: 'SAO PAULO',
    clientId: 'client-id-compartilhado',
    clientSecret: 'client-secret-compartilhado',
    accessToken: 'access-token-secreto-1',
    webhookSecret: 'wh-secret-1',
    publicKey: 'PUB-KEY-001',
    senhaConfirmacao: rootPassword,
  };

  const criado1 = await req('/api/cadastros/bancos', { method: 'POST', body: payload1 });
  assert.equal(criado1.response.status, 201, JSON.stringify(criado1.data));
  const b1 = criado1.data.banco;

  // Nunca retorna segredos descriptografados para o frontend
  assert.equal(b1.possuiClientId, true);
  assert.equal(b1.possuiClientSecret, true);
  assert.equal(b1.possuiAccessToken, true);
  assert.equal(b1.possuiWebhookSecret, true);
  assert.equal(b1.publicKey, 'PUB-KEY-001');
  assert.equal(b1.clientId, undefined);
  assert.equal(b1.clientSecret, undefined);
  assert.equal(b1.accessToken, undefined);
  assert.equal(b1.webhookSecret, undefined);

  // Verifica que no SQLite os campos estão criptografados (não texto puro)
  const raw1 = await db.get('SELECT client_id_enc, client_secret_enc, access_token_enc, webhook_secret_enc, public_key FROM bancos_cadastrados WHERE id = ?', [b1.id]);
  assert.ok(raw1.client_id_enc.startsWith('v1:'));
  assert.ok(raw1.client_secret_enc.startsWith('v1:'));
  assert.ok(raw1.access_token_enc.startsWith('v1:'));
  assert.ok(raw1.webhook_secret_enc.startsWith('v1:'));
  assert.notEqual(raw1.client_id_enc, 'client-id-compartilhado');
  assert.notEqual(raw1.client_secret_enc, 'client-secret-compartilhado');
  assert.equal(raw1.public_key, 'PUB-KEY-001');

  // Permite cadastrar segunda conta com os MESMOS client_id e client_secret (sem UNIQUE)
  const payload2 = {
    ...payload1,
    nomeBanco: 'Banco Inter Filial',
    itemId: '22222222-2222-4222-8222-222222222222',
    conta: '654321',
  };
  const criado2 = await req('/api/cadastros/bancos', { method: 'POST', body: payload2 });
  assert.equal(criado2.response.status, 201, JSON.stringify(criado2.data));

  // Editar deixando campos sensíveis em branco mantém os valores salvos
  const editado = await req(`/api/cadastros/bancos/${encodeURIComponent(b1.id)}`, {
    method: 'PUT',
    body: {
      nomeBanco: 'Banco Inter Atualizado',
      itemId: payload1.itemId,
      agencia: payload1.agencia,
      conta: payload1.conta,
      tipoConta: payload1.tipoConta,
      nomeTitular: payload1.nomeTitular,
      ispb: payload1.ispb,
      clientId: '',
      clientSecret: '',
      accessToken: '',
      webhookSecret: 'wh-secret-novo',
      publicKey: 'PUB-KEY-002',
      senhaConfirmacao: rootPassword,
    },
  });
  assert.equal(editado.response.status, 200, JSON.stringify(editado.data));
  assert.equal(editado.data.banco.publicKey, 'PUB-KEY-002');

  const credMem = await cadastros.obterCredenciaisBancoPorId(b1.id);
  assert.equal(credMem.clientId, 'client-id-compartilhado');
  assert.equal(credMem.clientSecret, 'client-secret-compartilhado');
  assert.equal(credMem.accessToken, 'access-token-secreto-1');
  assert.equal(credMem.webhookSecret, 'wh-secret-novo');
  assert.equal(credMem.publicKey, 'PUB-KEY-002');

  const credPorItem = await cadastros.obterCredenciaisBancoPorItemId(payload2.itemId);
  assert.equal(credPorItem.clientId, 'client-id-compartilhado');

  // Provedor Mercado Pago (sem item_id, exige accessToken, usa mercadoPagoAdapter)
  const mpSemToken = await req('/api/cadastros/bancos', {
    method: 'POST',
    body: {
      provedor: 'mercadopago',
      nomeBanco: 'Mercado Pago',
      nomeIdentificacao: 'Conta MP Loja',
      ambiente: 'SANDBOX',
      agencia: '0001',
      conta: '999999',
      tipoConta: 'CHECKING_ACCOUNT',
      nomeTitular: 'Empresa Teste',
      documento: '19131243000197',
      ispb: '10573521',
      senhaConfirmacao: rootPassword,
    },
  });
  assert.equal(mpSemToken.response.status, 400);

  const mpOk = await req('/api/cadastros/bancos', {
    method: 'POST',
    body: {
      provedor: 'mercadopago',
      nomeBanco: 'Mercado Pago',
      nomeIdentificacao: 'Conta MP Loja',
      ambiente: 'SANDBOX',
      ativa: true,
      agencia: '0001',
      conta: '999999',
      tipoConta: 'CHECKING_ACCOUNT',
      nomeTitular: 'Empresa Teste',
      documento: '19131243000197',
      ispb: '10573521',
      accessToken: 'APP_USR_MP_TOKEN_123',
      publicKey: 'APP_USR_MP_PUB_123',
      webhookSecret: 'mp-wh-secret',
      senhaConfirmacao: rootPassword,
    },
  });
  assert.equal(mpOk.response.status, 201, JSON.stringify(mpOk.data));
  assert.equal(mpOk.data.banco.provedor, 'mercadopago');
  assert.equal(mpOk.data.banco.nomeIdentificacao, 'Conta MP Loja');
  assert.equal(mpOk.data.banco.ambiente, 'SANDBOX');
  assert.equal(mpOk.data.banco.itemId, null);
  assert.equal(mpOk.data.banco.possuiAccessToken, true);
  assert.equal(mpOk.data.banco.accessToken, undefined);

  const mpCred = await cadastros.obterCredenciaisBancoPorId(mpOk.data.banco.id);
  assert.equal(mpCred.provedor, 'mercadopago');
  assert.equal(mpCred.accessToken, 'APP_USR_MP_TOKEN_123');
  assert.equal(mpCred.webhookSecret, 'mp-wh-secret');
  assert.equal(mpCred.publicKey, 'APP_USR_MP_PUB_123');
});
