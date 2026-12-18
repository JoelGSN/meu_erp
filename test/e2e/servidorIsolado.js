import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function normalizarWindows(caminho) {
  return path.resolve(caminho).replace(/\//g, '\\').toLowerCase();
}

/**
 * Garante que o banco SQLite e o storage de testes nunca apontem para produção
 * nem residam dentro do diretório database/.
 */
export function validarIsolamentoBanco(sqlitePath, storageDir, raizProjeto = process.cwd()) {
  if (!sqlitePath || !String(sqlitePath).trim()) {
    throw new Error('API_BANCO_SQLITE_PATH obrigatório para testes E2E isolados.');
  }
  if (!storageDir || !String(storageDir).trim()) {
    throw new Error('API_BANCO_STORAGE_DIR obrigatório para testes E2E isolados.');
  }

  const sqliteResolvido = normalizarWindows(sqlitePath);
  const storageResolvido = normalizarWindows(storageDir);
  const dirProducao = normalizarWindows(path.join(raizProjeto, 'database'));
  const bancoProducao = normalizarWindows(path.join(raizProjeto, 'database', 'banco.sqlite'));

  if (sqliteResolvido === bancoProducao) {
    throw new Error(`Violação de isolamento: caminho aponta para o banco de produção (${bancoProducao}).`);
  }
  if (sqliteResolvido === dirProducao || sqliteResolvido.startsWith(`${dirProducao}\\`)) {
    throw new Error(`Violação de isolamento: banco de teste não pode ficar dentro de ${dirProducao}.`);
  }
  if (storageResolvido === dirProducao || storageResolvido.startsWith(`${dirProducao}\\`)) {
    throw new Error(`Violação de isolamento: storage de teste não pode ficar dentro de ${dirProducao}.`);
  }

  return {
    sqlitePath: path.resolve(sqlitePath),
    storageDir: path.resolve(storageDir),
    bancoProducao: path.resolve(raizProjeto, 'database', 'banco.sqlite'),
  };
}

/**
 * Inicializa o servidor Express em porta efêmera (127.0.0.1:0) com banco SQLite
 * temporário exclusivo e garante limpeza completa no encerramento ou em falha.
 */
export async function iniciarServidorIsolado({ simularFalhaAposCriarTemp = false } = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-e2e-'));
  const sqlitePath = path.join(tempDir, 'teste.sqlite');
  const storageDir = path.join(tempDir, 'storage');

  validarIsolamentoBanco(sqlitePath, storageDir);
  process.env.API_BANCO_SQLITE_PATH = sqlitePath;
  process.env.API_BANCO_STORAGE_DIR = storageDir;

  let server = null;
  let db = null;
  let outbox = null;

  async function encerrar() {
    if (outbox?.pararWorkerOutbox) {
      await outbox.pararWorkerOutbox().catch(() => {});
    }
    if (server) {
      await new Promise((resolve) => server.close(() => resolve())).catch(() => {});
      server = null;
    }
    if (db?.closeDb) {
      await db.closeDb().catch(() => {});
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  try {
    if (simularFalhaAposCriarTemp) {
      throw new Error('Falha simulada durante inicialização da infraestrutura E2E.');
    }

    db = await import('../../src/core/db.js');
    await db.aplicarMigracoesTeste();

    outbox = await import('../../src/core/outbox.js');
    const modServer = await import('../../src/core/server.js');
    await outbox.pararWorkerOutbox();

    server = modServer.default.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });

    const { port } = server.address();
    return {
      tempDir,
      sqlitePath,
      storageDir,
      porta: port,
      baseUrl: `http://127.0.0.1:${port}`,
      encerrar,
    };
  } catch (err) {
    await encerrar();
    throw err;
  }
}
