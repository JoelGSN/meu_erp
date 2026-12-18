import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { iniciarNavegadorE2E } from './navegadorHelper.js';
import { iniciarServidorIsolado } from './servidorIsolado.js';
import {
  SENHA_E2E,
  URL_CONTAS_RECEBER,
  abrirContasReceberAutenticado,
  cadastrarELogarDono,
  criarTituloE2E,
  criarUsuarioComPermissao,
  reqJson,
} from './massaContasReceber.js';

let srv;
let nav;
let db;
let dono;
let operadorConsulta;
let tituloTeste;

before(async () => {
  srv = await iniciarServidorIsolado();
  db = await import('../../src/core/db.js');
  dono = await cadastrarELogarDono(srv.baseUrl, 'dono_auth_e2e');
  operadorConsulta = await criarUsuarioComPermissao(
    srv.baseUrl,
    dono.token,
    'op_consulta_e2e',
    ['financeiro.contas_receber.visualizar']
  );
  tituloTeste = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Sacado Auth E2E',
    descricao: 'Título Auth RBAC E2E',
    valorOriginal: '80.00',
  });
  nav = await iniciarNavegadorE2E({ headless: true });
});

after(async () => {
  if (nav) await nav.encerrar();
  if (srv) await srv.encerrar();
});

test('AUTH-01: login válido via UI, sessionStorage e acesso a /api/auth/me', async () => {
  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(`${srv.baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
    await page.fill('#loginUsuario', dono.username);
    await page.fill('#loginSenha', SENHA_E2E);
    await Promise.all([
      page.waitForURL('**/menu.html'),
      page.click('#btnEntrar'),
    ]);

    const tokenSalvo = await page.evaluate(() => sessionStorage.getItem('api_banco_sessao_token'));
    assert.ok(tokenSalvo && tokenSalvo.length > 10, 'Token deve estar no sessionStorage');

    const me = await reqJson(srv.baseUrl, '/api/auth/me', { token: tokenSalvo });
    assert.equal(me.resp.status, 200);
    assert.equal(me.data.usuario?.username, dono.username);
  } finally {
    await ctx.close();
  }
});

test('AUTH-02: credenciais inválidas são rejeitadas na UI e backend', async () => {
  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(`${srv.baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
    await page.fill('#loginUsuario', dono.username);
    await page.fill('#loginSenha', 'SenhaErrada999!');
    await page.click('#btnEntrar');

    await page.waitForFunction(() => {
      const el = document.getElementById('statusLogin');
      return el && el.classList.contains('erro') && el.textContent.trim().length > 0;
    });
    assert.ok(page.url().includes('/login.html'));
    const token = await page.evaluate(() => sessionStorage.getItem('api_banco_sessao_token'));
    assert.equal(token, null);
  } finally {
    await ctx.close();
  }
});

test('AUTH-03: acesso sem token é bloqueado na API (401) e redireciona na UI', async () => {
  const semToken = await reqJson(srv.baseUrl, '/api/financeiro/contas-receber');
  assert.equal(semToken.resp.status, 401);
  assert.equal(semToken.data.contas, undefined);

  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(`${srv.baseUrl}${URL_CONTAS_RECEBER}`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login.html');
    assert.ok(page.url().includes('/login.html'));
  } finally {
    await ctx.close();
  }
});

test('AUTH-04: #botaoHardRefresh e #botaoSair funcionam em contas-receber.html e /menu.html com revogação', async () => {
  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  const errosPagina = [];
  const errosConsole = [];
  page.on('pageerror', (e) => errosPagina.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errosConsole.push(m.text()); });

  try {
    // 1) Verifica Hard Refresh e Logout diretamente em contas-receber.html (E2E-52-01)
    const loginCR = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: dono.username, senha: SENHA_E2E },
    });
    const tokenCR = loginCR.data.tokenSessao;
    await abrirContasReceberAutenticado(page, srv.baseUrl, tokenCR);

    const flagsVinculo = await page.evaluate(() => ({
      sairBound: Boolean(document.getElementById('botaoSair')?.__sairBound),
      hardBound: Boolean(document.getElementById('botaoHardRefresh')?.__hardRefreshBound),
    }));
    assert.equal(flagsVinculo.sairBound, true, '#botaoSair deve estar vinculado por menuNavegacao.js');
    assert.equal(flagsVinculo.hardBound, true, '#botaoHardRefresh deve estar vinculado por menuNavegacao.js');

    await Promise.all([
      page.waitForURL('**/*_hr=*'),
      page.click('#botaoHardRefresh'),
    ]);
    assert.ok(page.url().includes('_hr='), 'Hard Refresh deve recarregar URL com parâmetro _hr');
    await page.waitForSelector('#tbodyContasReceber tr');

    await Promise.all([
      page.waitForURL('**/login.html'),
      page.click('#botaoSair'),
    ]);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('api_banco_sessao_token')), null);
    const apiAposLogoutCR = await reqJson(srv.baseUrl, '/api/financeiro/contas-receber', { token: tokenCR });
    assert.equal(apiAposLogoutCR.resp.status, 401);

    // 2) Preservação do logout em /menu.html
    await page.fill('#loginUsuario', dono.username);
    await page.fill('#loginSenha', SENHA_E2E);
    await Promise.all([
      page.waitForURL('**/menu.html'),
      page.click('#btnEntrar'),
    ]);
    const tokenMenu = await page.evaluate(() => sessionStorage.getItem('api_banco_sessao_token'));
    assert.ok(tokenMenu);

    await page.waitForSelector('#botaoSair');
    await Promise.all([
      page.waitForURL('**/login.html'),
      page.click('#botaoSair'),
    ]);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('api_banco_sessao_token')), null);
    const apiAposLogoutMenu = await reqJson(srv.baseUrl, '/api/financeiro/contas-receber', { token: tokenMenu });
    assert.equal(apiAposLogoutMenu.resp.status, 401);

    assert.deepEqual(errosPagina, [], 'Não deve ocorrer erro JS na página');
    assert.deepEqual(errosConsole, [], 'Não deve ocorrer erro no console do navegador');
  } finally {
    await ctx.close();
  }
});

test('AUTH-05: RBAC oculta ações na UI e backend retorna 403 em chamada direta sem permissão', async () => {
  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, operadorConsulta.token);
    await page.waitForSelector('.btn-ver');
    await page.click('.btn-ver');
    await page.waitForSelector('#painelDetalheCR:not([hidden])');

    const botoesReceber = await page.locator('#tbodyParcelas .btn-baixar').count();
    assert.equal(botoesReceber, 0, 'Usuário sem permissão receber não deve ver botão Receber');

    const parcelaId = tituloTeste.parcelas[0].id;
    const direta = await reqJson(
      srv.baseUrl,
      `/api/financeiro/contas-receber/${tituloTeste.id}/parcelas/${parcelaId}/receber`,
      {
        method: 'POST',
        token: operadorConsulta.token,
        body: {
          operacaoId: 'e2e-rbac-block-1',
          valorCentavos: 1000,
          formaPagamento: 'PIX',
          dataRecebimento: new Date().toISOString().slice(0, 10),
        },
      }
    );
    assert.equal(direta.resp.status, 403);

    const recs = await db.all('SELECT id FROM contas_receber_recebimentos');
    assert.equal(recs.length, 0, 'Nenhum recebimento pode ser persistido após 403');
  } finally {
    await ctx.close();
  }
});

test('AUTH-06: expiração real do token rejeita API (401) e redireciona UI para login', async () => {
  const loginCurto = await reqJson(srv.baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username: dono.username, senha: SENHA_E2E },
  });
  const tokenCurto = loginCurto.data.tokenSessao;
  assert.ok(tokenCurto);

  // Ajusta validade real no SQLite temporário para expirar em 700ms (sem alterar auth.js)
  const novaExpiracao = new Date(Date.now() + 700).toISOString();
  await db.run(
    'UPDATE sessoes_autenticacao SET expira_em = ? WHERE id = (SELECT id FROM sessoes_autenticacao ORDER BY criado_em DESC LIMIT 1)',
    [novaExpiracao]
  );

  const antes = await reqJson(srv.baseUrl, '/api/auth/me', { token: tokenCurto });
  assert.equal(antes.resp.status, 200, 'Token deve funcionar antes de expirar');

  await new Promise((r) => setTimeout(r, 850));

  const depoisApi = await reqJson(srv.baseUrl, '/api/auth/me', { token: tokenCurto });
  assert.equal(depoisApi.resp.status, 401, 'Token expirado deve ser rejeitado com 401 na API');

  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(`${srv.baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((t) => sessionStorage.setItem('api_banco_sessao_token', t), tokenCurto);
    await page.goto(`${srv.baseUrl}${URL_CONTAS_RECEBER}`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login.html');
    assert.ok(page.url().includes('/login.html'), 'UI deve redirecionar para login após 401 de token expirado');
  } finally {
    await ctx.close();
  }
});
