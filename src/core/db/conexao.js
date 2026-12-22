import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { createClient } from '@libsql/client';

const require = createRequire(import.meta.url);
let sqlite3Mod = null;
try {
  const loaded = require('sqlite3');
  sqlite3Mod = loaded?.default || loaded;
  sqlite3Mod?.verbose?.();
} catch {
  sqlite3Mod = null;
}

function abrirComNodeSqlite(caminho, criarSeNaoExistir) {
  const { DatabaseSync } = require('node:sqlite');
  if (!criarSeNaoExistir && !fs.existsSync(caminho)) {
    const err = new Error(`Banco de dados não encontrado em "${caminho}".`);
    err.code = 'DB_NAO_ENCONTRADO';
    throw err;
  }
  let nativeDb;
  try {
    nativeDb = new DatabaseSync(caminho, { enableDoubleQuotedStringLiterals: true });
  } catch {
    nativeDb = new DatabaseSync(caminho);
  }
  const norm = (p) => (Array.isArray(p) ? p : p === undefined ? [] : [p]).map((v) => (
    v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v
  ));
  return {
    run(sql, params, cb) {
      if (typeof params === 'function') { cb = params; params = []; }
      try {
        const res = nativeDb.prepare(sql).run(...norm(params));
        cb?.call({ changes: Number(res.changes || 0), lastID: Number(res.lastInsertRowid || 0) }, null);
      } catch (e) { cb?.(e); }
    },
    get(sql, params, cb) {
      if (typeof params === 'function') { cb = params; params = []; }
      try {
        const row = nativeDb.prepare(sql).get(...norm(params));
        cb?.(null, row);
      } catch (e) { cb?.(e); }
    },
    all(sql, params, cb) {
      if (typeof params === 'function') { cb = params; params = []; }
      try {
        const rows = nativeDb.prepare(sql).all(...norm(params));
        cb?.(null, rows);
      } catch (e) { cb?.(e); }
    },
    close(cb) {
      try { nativeDb.close(); cb?.(null); } catch (e) { cb?.(e); }
    },
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ehVercel = process.env.VERCEL === '1';
const tursoUrl = String(process.env.TURSO_DATABASE_URL || '').replace(/\s+/g, '').trim();
const tursoToken = String(process.env.TURSO_AUTH_TOKEN || '').replace(/\s+/g, '').trim();
export const usaTurso = Boolean(tursoUrl);

const dbPathConfigurado = process.env.API_BANCO_SQLITE_PATH
  ? path.resolve(process.env.API_BANCO_SQLITE_PATH)
  : '';
const dbDir = dbPathConfigurado
  ? path.dirname(dbPathConfigurado)
  : ehVercel
    ? path.join('/tmp', 'api_banco_db')
    : path.resolve(__dirname, '../../../database');

const dbPath = tursoUrl || dbPathConfigurado || path.join(dbDir, 'banco.sqlite');

if (ehVercel && !usaTurso) {
  console.warn('[db] VERCEL=1: usando SQLite efemero em /tmp. Migre para banco externo persistente.');
}

let raw = null;
let libsqlClient = null;
const contextoTransacao = new AsyncLocalStorage();
let filaOperacoesBanco = Promise.resolve();

function obterTursoClient() {
  if (!libsqlClient) {
    libsqlClient = createClient({
      url: tursoUrl,
      authToken: tursoToken || undefined,
    });
  }
  return libsqlClient;
}

function normArgs(params) {
  const arr = Array.isArray(params) ? params : params === undefined ? [] : [params];
  return arr.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
}

export function abrirConexao({ criarSeNaoExistir = false } = {}) {
  if (usaTurso) return obterTursoClient();
  if (raw) return raw;
  if (!criarSeNaoExistir && !fs.existsSync(dbPath)) {
    const err = new Error(
      `Banco de dados não encontrado em "${dbPath}". Execute "npm run migrate" para inicializar o banco antes de iniciar o servidor.`
    );
    err.code = 'DB_NAO_ENCONTRADO';
    throw err;
  }
  if (criarSeNaoExistir) {
    fs.mkdirSync(dbDir, { recursive: true });
  }
  if (sqlite3Mod) {
    try {
      const modo = criarSeNaoExistir
        ? (sqlite3Mod.OPEN_READWRITE | sqlite3Mod.OPEN_CREATE)
        : sqlite3Mod.OPEN_READWRITE;
      raw = new sqlite3Mod.Database(dbPath, modo);
      return raw;
    } catch {
      raw = null;
    }
  }
  raw = abrirComNodeSqlite(dbPath, criarSeNaoExistir);
  return raw;
}

function obterRaw() {
  return raw || abrirConexao({ criarSeNaoExistir: false });
}

function enfileirarOperacao(operacao) {
  const resultado = filaOperacoesBanco.then(operacao, operacao);
  filaOperacoesBanco = resultado.then(() => undefined, () => undefined);
  return resultado;
}

async function executarRun(sql, params = []) {
  if (usaTurso) {
    const target = contextoTransacao.getStore()?.tx || obterTursoClient();
    const res = await target.execute({ sql, args: normArgs(params) });
    return { changes: Number(res.rowsAffected || 0), lastID: Number(res.lastInsertRowid || 0) };
  }
  const conn = obterRaw();
  return new Promise((resolve, reject) => {
    conn.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

async function executarGet(sql, params = []) {
  if (usaTurso) {
    const target = contextoTransacao.getStore()?.tx || obterTursoClient();
    const res = await target.execute({ sql, args: normArgs(params) });
    return res.rows[0] ? { ...res.rows[0] } : undefined;
  }
  const conn = obterRaw();
  return new Promise((resolve, reject) => {
    conn.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

async function executarAll(sql, params = []) {
  if (usaTurso) {
    const target = contextoTransacao.getStore()?.tx || obterTursoClient();
    const res = await target.execute({ sql, args: normArgs(params) });
    return res.rows.map((r) => ({ ...r }));
  }
  const conn = obterRaw();
  return new Promise((resolve, reject) => {
    conn.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

export function run(sql, params = []) {
  if (usaTurso || contextoTransacao.getStore()) return executarRun(sql, params);
  return enfileirarOperacao(() => executarRun(sql, params));
}

export function get(sql, params = []) {
  if (usaTurso || contextoTransacao.getStore()) return executarGet(sql, params);
  return enfileirarOperacao(() => executarGet(sql, params));
}

export function all(sql, params = []) {
  if (usaTurso || contextoTransacao.getStore()) return executarAll(sql, params);
  return enfileirarOperacao(() => executarAll(sql, params));
}

export function withTransaction(callback) {
  if (contextoTransacao.getStore()) return Promise.resolve().then(callback);
  if (usaTurso) {
    return (async () => {
      const tx = await obterTursoClient().transaction('write');
      try {
        const resultado = await contextoTransacao.run({ ativa: true, tx }, callback);
        await tx.commit();
        return resultado;
      } catch (erro) {
        try { await tx.rollback(); } catch {}
        throw erro;
      }
    })();
  }
  return enfileirarOperacao(async () => {
    await executarRun('BEGIN IMMEDIATE');
    try {
      const resultado = await contextoTransacao.run({ ativa: true }, callback);
      await executarRun('COMMIT');
      return resultado;
    } catch (erro) {
      try { await executarRun('ROLLBACK'); } catch {}
      throw erro;
    }
  });
}

export async function configurarPragmasConexao() {
  if (usaTurso) {
    try { await run('PRAGMA foreign_keys = ON'); } catch {}
    return;
  }
  await run('PRAGMA busy_timeout = 10000');
  await run('PRAGMA synchronous = NORMAL');
  await run('PRAGMA foreign_keys = ON');
}

export async function garantirJournalModeWal() {
  if (usaTurso) return;
  await run('PRAGMA busy_timeout = 10000');
  await run('PRAGMA journal_mode = WAL');
}

export async function configurarPragmasSqlite() {
  await configurarPragmasConexao();
}

export async function closeDb() {
  if (libsqlClient) {
    try { libsqlClient.close(); } catch {}
    libsqlClient = null;
  }
  const conn = raw;
  raw = null;
  if (!conn) return;
  return new Promise((resolve, reject) => {
    conn.close((err) => (err ? reject(err) : resolve()));
  });
}

export { dbPath, dbDir };
