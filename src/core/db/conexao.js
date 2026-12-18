import sqlite3 from 'sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ehVercel = process.env.VERCEL === '1';
const dbPathConfigurado = process.env.API_BANCO_SQLITE_PATH
  ? path.resolve(process.env.API_BANCO_SQLITE_PATH)
  : '';
const dbDir = dbPathConfigurado
  ? path.dirname(dbPathConfigurado)
  : ehVercel
    ? path.join('/tmp', 'api_banco_db')
    : path.resolve(__dirname, '../../../database');

const dbPath = dbPathConfigurado || path.join(dbDir, 'banco.sqlite');

if (ehVercel) {
  console.warn('[db] VERCEL=1: usando SQLite efemero em /tmp. Migre para banco externo persistente.');
}

sqlite3.verbose();
let raw = null;
const contextoTransacao = new AsyncLocalStorage();
let filaOperacoesBanco = Promise.resolve();

export function abrirConexao({ criarSeNaoExistir = false } = {}) {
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
  const modo = criarSeNaoExistir
    ? (sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE)
    : sqlite3.OPEN_READWRITE;
  raw = new sqlite3.Database(dbPath, modo);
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

function executarRun(sql, params = []) {
  const conn = obterRaw();
  return new Promise((resolve, reject) => {
    conn.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

function executarGet(sql, params = []) {
  const conn = obterRaw();
  return new Promise((resolve, reject) => {
    conn.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function executarAll(sql, params = []) {
  const conn = obterRaw();
  return new Promise((resolve, reject) => {
    conn.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

export function run(sql, params = []) {
  if (contextoTransacao.getStore()) return executarRun(sql, params);
  return enfileirarOperacao(() => executarRun(sql, params));
}

export function get(sql, params = []) {
  if (contextoTransacao.getStore()) return executarGet(sql, params);
  return enfileirarOperacao(() => executarGet(sql, params));
}

export function all(sql, params = []) {
  if (contextoTransacao.getStore()) return executarAll(sql, params);
  return enfileirarOperacao(() => executarAll(sql, params));
}

export function withTransaction(callback) {
  if (contextoTransacao.getStore()) return Promise.resolve().then(callback);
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
  await run('PRAGMA busy_timeout = 10000');
  await run('PRAGMA synchronous = NORMAL');
  await run('PRAGMA foreign_keys = ON');
}

export async function garantirJournalModeWal() {
  await run('PRAGMA busy_timeout = 10000');
  await run('PRAGMA journal_mode = WAL');
}

export async function configurarPragmasSqlite() {
  await configurarPragmasConexao();
}

export async function closeDb() {
  const conn = raw;
  raw = null;
  if (!conn) return;
  return new Promise((resolve, reject) => {
    conn.close((err) => (err ? reject(err) : resolve()));
  });
}

export { dbPath, dbDir };
