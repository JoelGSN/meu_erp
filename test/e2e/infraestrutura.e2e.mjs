import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { resolverConfigNavegador } from './configNavegador.js';
import { prepararMassaMinimaE2E } from './massaTestes.js';
import { iniciarNavegadorE2E } from './navegadorHelper.js';
import { iniciarServidorIsolado, validarIsolamentoBanco } from './servidorIsolado.js';

test('Etapa 5.1: validação do navegador e proteção estrita contra banco de produção', () => {
  const config = resolverConfigNavegador();
  assert.ok(fs.existsSync(config.executablePath), `Executável deve existir: ${config.executablePath}`);
  assert.ok(['chrome', 'edge'].includes(config.navegador));

  assert.throws(
    () => resolverConfigNavegador({ ERP_E2E_BROWSER_PATH: path.join(os.tmpdir(), 'inexistente-browser.exe') }),
    /não encontrado/i
  );

  const bancoProd = path.resolve(process.cwd(), 'database', 'banco.sqlite');
  const storageTmp = path.join(os.tmpdir(), 'erp-e2e-check-storage');

  assert.throws(() => validarIsolamentoBanco('', storageTmp), /obrigatório/i);
  assert.throws(() => validarIsolamentoBanco(bancoProd, storageTmp), /produção/i);
  assert.throws(
    () => validarIsolamentoBanco(path.resolve(process.cwd(), 'database', 'outro.sqlite'), storageTmp),
    /não pode ficar dentro de/i
  );
  assert.throws(
    () => validarIsolamentoBanco(path.join(os.tmpdir(), 'ok.sqlite'), path.resolve(process.cwd(), 'database', 'st')),
    /não pode ficar dentro de/i
  );
});

test('Etapa 5.1: falha na inicialização remove diretórios temporários sem deixar órfãos', async () => {
  const antes = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('erp-e2e-')));
  await assert.rejects(
    () => iniciarServidorIsolado({ simularFalhaAposCriarTemp: true }),
    /Falha simulada/
  );
  const depois = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('erp-e2e-'));
  const novosOrfaos = depois.filter((n) => !antes.has(n));
  assert.equal(novosOrfaos.length, 0);
});

test('Etapa 5.1: servidor isolado, massa mínima, navegador real, acesso ao frontend e limpeza', async () => {
  const srv = await iniciarServidorIsolado();
  let nav = null;
  const prodDb = path.resolve(process.cwd(), 'database', 'banco.sqlite').toLowerCase();

  try {
    assert.ok(srv.porta > 0 && srv.porta !== 3001, `Porta efêmera esperada (recebida: ${srv.porta})`);
    assert.notEqual(srv.sqlitePath.toLowerCase(), prodDb);
    assert.ok(fs.existsSync(srv.sqlitePath), 'Banco SQLite temporário deve existir');

    const massa = await prepararMassaMinimaE2E(srv.baseUrl);
    assert.equal(massa.username, 'e2e_infra_user');
    assert.equal(massa.cadastrado, true, 'Usuário fictício criado no banco temporário');

    nav = await iniciarNavegadorE2E({ headless: true });
    assert.ok(nav.versao, 'Versão do navegador deve ser informada');

    await nav.page.goto(`${srv.baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
    const titulo = await nav.page.title();
    assert.ok(titulo.length > 0, 'Página de login carregada no navegador');

    const statusApi = await nav.page.evaluate(async () => {
      const r = await fetch('/api/auth/status');
      return { status: r.status, body: await r.json() };
    });
    assert.equal(statusApi.status, 200);
    assert.equal(statusApi.body.ok, true);
    assert.equal(statusApi.body.sessaoValida, false);

    console.log('[E2E Infra]', {
      navegador: nav.navegador,
      versao: nav.versao,
      executablePath: nav.executablePath,
      porta: srv.porta,
      tempDir: srv.tempDir,
      sqlitePath: srv.sqlitePath,
    });
  } finally {
    if (nav) await nav.encerrar();
    await srv.encerrar();
  }

  assert.equal(fs.existsSync(srv.tempDir), false, 'Diretório temporário deve ser removido após encerramento');
});
