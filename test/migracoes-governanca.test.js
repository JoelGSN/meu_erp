import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import sqlite3 from 'sqlite3';

const execFileAsync = promisify(execFile);
const raizTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-gov-mig-'));
const RAIZ_PROJETO = process.cwd();

function abrirSqliteRo(arquivo) {
  return new sqlite3.Database(arquivo, sqlite3.OPEN_READONLY);
}

function allSql(db, sql, params = []) {
  return new Promise((res, rej) => db.all(sql, params, (e, r) => (e ? rej(e) : res(r))));
}

function runSql(db, sql, params = []) {
  return new Promise((res, rej) => db.run(sql, params, (e) => (e ? rej(e) : res())));
}

function closeSqlite(db) {
  return new Promise((res, rej) => db.close((e) => (e ? rej(e) : res())));
}

async function rodarCli(scriptRel, { dbPath, args = [] } = {}) {
  return execFileAsync(process.execPath, [path.resolve(RAIZ_PROJETO, scriptRel), ...args], {
    cwd: RAIZ_PROJETO,
    env: { ...process.env, API_BANCO_SQLITE_PATH: dbPath, PORT: '0' },
  });
}

after(() => {
  fs.rmSync(raizTemp, { recursive: true, force: true });
});

test('Governança Migrações A & B: banco novo via migrate.js e idempotência em banco 1..8', async () => {
  const dbPath = path.join(raizTemp, 'cenario-ab.sqlite');
  assert.equal(fs.existsSync(dbPath), false);

  const res1 = await rodarCli('src/core/db/migrate.js', { dbPath });
  const json1 = JSON.parse(res1.stdout);
  assert.equal(json1.ok, true);
  assert.equal(json1.totalRegistradas, 17);
  assert.deepEqual(json1.integrityCheck, ['ok']);
  assert.equal(json1.foreignKeyErrors, 0);

  const db = abrirSqliteRo(dbPath);
  try {
    const migs = await allSql(db, 'SELECT versao, nome FROM schema_migrations ORDER BY versao');
    assert.equal(migs.length, 17);
    assert.deepEqual(migs[0], { versao: 1, nome: 'schema_base_erp' });
    assert.deepEqual(migs[16], { versao: 17, nome: 'nota_fiscal_titulos' });
  } finally {
    await closeSqlite(db);
  }

  // Cenário B: nova execução não reaplica nenhuma migração
  const res2 = await rodarCli('src/core/db/migrate.js', { dbPath });
  const json2 = JSON.parse(res2.stdout);
  assert.equal(json2.ok, true);
  assert.equal(json2.aplicadas, 'nenhuma (banco já atualizado)');
  assert.equal(json2.totalRegistradas, 17);
});

test('Governança Migrações C & E: banco 1..10 bloqueia startup e migrate aplica versões 11 e 12', async () => {
  const dbPath = path.join(raizTemp, 'cenario-ce.sqlite');
  await rodarCli('src/core/db/migrate.js', { dbPath });

  // Simular banco na versão 1..10 removendo tabelas das migrações 11/12 e registros >= 11
  const rw = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE);
  try {
    await runSql(rw, 'DROP TABLE IF EXISTS produtos_margens_historico');
    await runSql(rw, 'DROP TABLE IF EXISTS produtos_margens_lucro');
    await runSql(rw, 'DELETE FROM schema_migrations WHERE versao >= 11');
  } finally {
    await closeSqlite(rw);
  }

  // Cenário E: startup com migração pendente deve falhar antes de abrir HTTP e sem alterar schema_migrations
  await assert.rejects(
    () => rodarCli('src/core/server.js', { dbPath }),
    (err) => {
      assert.match(String(err.stderr || err.message), /migrações pendentes.*11 \(tabela_margem_lucro\), 12 \(margem_lucro_vigencia\)/i);
      assert.match(String(err.stderr || err.message), /npm run migrate/i);
      return true;
    }
  );

  const roAntes = abrirSqliteRo(dbPath);
  try {
    const migsAntes = await allSql(roAntes, 'SELECT versao FROM schema_migrations ORDER BY versao');
    assert.deepEqual(migsAntes.map((r) => r.versao), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  } finally {
    await closeSqlite(roAntes);
  }

  // Cenário C: migrate aplica as versões 11, 12, 13, 14 e 15
  const resMig = await rodarCli('src/core/db/migrate.js', { dbPath });
  const jsonMig = JSON.parse(resMig.stdout);
  assert.equal(jsonMig.aplicadas, '11 (tabela_margem_lucro), 12 (margem_lucro_vigencia), 13 (bancos_provedor_caixa), 14 (pdv_caixa_sessoes), 15 (pdv_venda_numero), 16 (fiscal_fechamentos), 17 (nota_fiscal_titulos)');
  assert.equal(jsonMig.totalRegistradas, 17);
});

test('Governança Migrações D & F: startup não cria banco inexistente e aborta em banco parcial', async () => {
  const dirInexistente = path.join(raizTemp, 'dir-nao-criado');
  const dbInexistente = path.join(dirInexistente, 'ausente.sqlite');

  // Cenário F: banco inexistente não cria arquivo nem diretório
  await assert.rejects(
    () => rodarCli('src/core/server.js', { dbPath: dbInexistente }),
    (err) => {
      assert.match(String(err.stderr || err.message), /Banco de dados não encontrado/i);
      assert.match(String(err.stderr || err.message), /npm run migrate/i);
      return true;
    }
  );
  assert.equal(fs.existsSync(dbInexistente), false);
  assert.equal(fs.existsSync(dirInexistente), false);

  // Cenário D: banco parcialmente inicializado (tabela sem schema_migrations)
  const dbParcial = path.join(raizTemp, 'parcial.sqlite');
  const rw = new sqlite3.Database(dbParcial, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);
  try {
    await runSql(rw, 'CREATE TABLE tabela_avulsa (id TEXT PRIMARY KEY)');
  } finally {
    await closeSqlite(rw);
  }

  await assert.rejects(
    () => rodarCli('src/core/server.js', { dbPath: dbParcial }),
    (err) => {
      assert.match(String(err.stderr || err.message), /parcialmente inicializado/i);
      return true;
    }
  );
  await assert.rejects(
    () => rodarCli('src/core/db/migrate.js', { dbPath: dbParcial }),
    (err) => {
      assert.match(String(err.stderr || err.message), /parcialmente inicializado/i);
      return true;
    }
  );
});

test('Governança Migrações G: bootstrap concorrente em dois processos simultâneos sem duplicidade', async () => {
  const dbPath = path.join(raizTemp, 'concorrente.sqlite');
  const [p1, p2] = await Promise.all([
    rodarCli('src/core/db/migrate.js', { dbPath }),
    rodarCli('src/core/db/migrate.js', { dbPath }),
  ]);
  const j1 = JSON.parse(p1.stdout);
  const j2 = JSON.parse(p2.stdout);
  assert.equal(j1.ok, true);
  assert.equal(j2.ok, true);
  assert.equal(j1.totalRegistradas, 17);
  assert.equal(j2.totalRegistradas, 17);
  assert.notEqual(j1.aplicadas, j2.aplicadas);
});

test('Governança Migrações H & I: proteção de produção/backups/symlink e rollback transacional', async () => {
  // Cenário H: produção sem --confirmar-producao e backups bloqueados
  const prodPath = path.resolve(RAIZ_PROJETO, 'database', 'banco.sqlite');
  await assert.rejects(
    () => rodarCli('src/core/db/migrate.js', { dbPath: prodPath }),
    (err) => /--confirmar-producao/i.test(String(err.stderr || err.message))
  );

  const backupPath = path.resolve(RAIZ_PROJETO, 'backups', 'fase3_1_pre_migracao_008', 'teste-bloqueado.sqlite');
  await assert.rejects(
    () => rodarCli('src/core/db/migrate.js', { dbPath: backupPath, args: ['--confirmar-producao'] }),
    (err) => /proibido executar migrações em backups/i.test(String(err.stderr || err.message))
  );

  // Cenário I: rollback transacional via subprocesso isolado usando migrator.js
  const dbRollback = path.join(raizTemp, 'rollback.sqlite');
  await rodarCli('src/core/db/migrate.js', { dbPath: dbRollback });
  const scriptRollback = `
    import assert from 'node:assert/strict';
    const { abrirConexao, closeDb, get } = await import('./src/core/db/conexao.js');
    const { executarMigracoes } = await import('./src/core/db/migrator.js');
    abrirConexao({ criarSeNaoExistir: false });
    await assert.rejects(() => executarMigracoes([{
      versao: 99,
      nome: 'falha_simulada',
      async up({ run }) {
        await run('CREATE TABLE tabela_nao_deve_existir (id TEXT PRIMARY KEY)');
        throw new Error('erro proposital');
      }
    }]), /erro proposital/);
    assert.equal(await get("SELECT name FROM sqlite_master WHERE type='table' AND name='tabela_nao_deve_existir'"), undefined);
    assert.equal(await get('SELECT versao FROM schema_migrations WHERE versao = 99'), undefined);
    await closeDb();
  `;
  await execFileAsync(process.execPath, ['--input-type=module', '-e', scriptRollback], {
    cwd: RAIZ_PROJETO,
    env: { ...process.env, API_BANCO_SQLITE_PATH: dbRollback },
  });
});
