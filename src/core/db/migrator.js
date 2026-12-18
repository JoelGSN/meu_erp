import { all, get, run, withTransaction } from './conexao.js';

function esperarMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function comRetrySqliteBusy(fn, { maxTentativas = 5, atrasoBaseMs = 150 } = {}) {
  let ultimaFalha;
  for (let tentativa = 1; tentativa <= maxTentativas; tentativa += 1) {
    try {
      return await fn();
    } catch (erro) {
      const ehBusy = erro?.code === 'SQLITE_BUSY' || /SQLITE_BUSY/i.test(String(erro?.message || ''));
      if (!ehBusy || tentativa >= maxTentativas) throw erro;
      ultimaFalha = erro;
      await esperarMs(atrasoBaseMs * tentativa);
    }
  }
  throw ultimaFalha;
}

function validarCatalogoMigracoes(migracoes = []) {
  const vistas = new Set();
  const ordenadas = [...migracoes].sort((a, b) => Number(a.versao) - Number(b.versao));
  for (const m of ordenadas) {
    const v = Number(m.versao);
    if (!Number.isInteger(v) || v <= 0) {
      throw new Error(`Versão de migração inválida: ${m.versao}`);
    }
    if (vistas.has(v)) {
      throw new Error(`Versão de migração duplicada no catálogo: ${v}`);
    }
    vistas.add(v);
    if (!String(m.nome || '').trim()) {
      throw new Error(`Migração ${v} sem nome definido.`);
    }
  }
  return ordenadas;
}

function validarConsistenciaHistorico(aplicadasRows, ordenadas, { validarCatalogoCompleto = false } = {}) {
  const porVersao = new Map(ordenadas.map((m) => [Number(m.versao), m]));
  const vistas = new Set();
  for (const r of aplicadasRows) {
    const v = Number(r.versao);
    if (vistas.has(v)) {
      throw new Error(`Histórico inconsistente: versão ${v} duplicada em schema_migrations.`);
    }
    vistas.add(v);
    const esperada = porVersao.get(v);
    if (!esperada) {
      if (validarCatalogoCompleto) {
        throw new Error(
          `Histórico inconsistente: versão ${v} (${r.nome}) registrada no banco não existe no código.`
        );
      }
      continue;
    }
    if (String(r.nome || '') !== String(esperada.nome || '')) {
      throw new Error(
        `Histórico inconsistente na versão ${v}: banco registra "${r.nome}", código espera "${esperada.nome}".`
      );
    }
  }
  // Verificar lacunas no histórico aplicado (ex: versão 3 aplicada sem versão 2)
  const versoesOrdenadas = [...vistas].sort((a, b) => a - b);
  for (let i = 0; i < versoesOrdenadas.length; i += 1) {
    if (versoesOrdenadas[i] !== i + 1) {
      throw new Error(
        `Histórico inconsistente: lacuna detectada em schema_migrations (versões: ${versoesOrdenadas.join(', ')}).`
      );
    }
  }
}

export async function verificarMigracoesPendentes(migracoes = []) {
  const ordenadas = validarCatalogoMigracoes(migracoes);
  const tabelaHist = await get(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
  );
  if (!tabelaHist) {
    const tabelasApp = await all(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    );
    return {
      inicializado: false,
      parcial: tabelasApp.length > 0,
      tabelasExistentes: tabelasApp.length,
      aplicadas: [],
      pendentes: ordenadas.map((m) => ({ versao: Number(m.versao), nome: m.nome })),
    };
  }

  const aplicadasRows = await all('SELECT versao, nome, aplicada_em FROM schema_migrations ORDER BY versao');
  validarConsistenciaHistorico(aplicadasRows, ordenadas, { validarCatalogoCompleto: true });
  const aplicadasSet = new Set(aplicadasRows.map((r) => Number(r.versao)));
  const pendentes = ordenadas
    .filter((m) => !aplicadasSet.has(Number(m.versao)))
    .map((m) => ({ versao: Number(m.versao), nome: m.nome }));

  return {
    inicializado: true,
    parcial: false,
    tabelasExistentes: null,
    aplicadas: aplicadasRows.map((r) => ({ versao: Number(r.versao), nome: r.nome, aplicadaEm: r.aplicada_em })),
    pendentes,
  };
}

export async function executarMigracoes(migracoes = [], { validarCatalogoCompleto = false } = {}) {
  const ordenadas = validarCatalogoMigracoes(migracoes);
  const aplicadasAgora = [];

  await comRetrySqliteBusy(() =>
    withTransaction(async () => {
      const tabelaHist = await get(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
      );
      if (!tabelaHist) {
        const tabelasApp = await all(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        );
        if (tabelasApp.length > 0) {
          throw new Error(
            `Banco parcialmente inicializado (${tabelasApp.length} tabela(s) sem schema_migrations). Interrompido sem reparo automático.`
          );
        }
        await run(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            versao INTEGER PRIMARY KEY,
            nome TEXT NOT NULL,
            aplicada_em TEXT NOT NULL
          )
        `);
      }

      const aplicadasRows = await all('SELECT versao, nome, aplicada_em FROM schema_migrations ORDER BY versao');
      validarConsistenciaHistorico(aplicadasRows, ordenadas, { validarCatalogoCompleto });
    })
  );

  for (const m of ordenadas) {
    const v = Number(m.versao);
    if (m.semForeignKeys) await run('PRAGMA foreign_keys = OFF');
    try {
      await comRetrySqliteBusy(() =>
        withTransaction(async () => {
          const jaAplicada = await get('SELECT versao, nome FROM schema_migrations WHERE versao = ?', [v]);
          if (jaAplicada) {
            if (String(jaAplicada.nome || '') !== String(m.nome || '')) {
              throw new Error(
                `Histórico inconsistente na versão ${v}: banco registra "${jaAplicada.nome}", código espera "${m.nome}".`
              );
            }
            return;
          }
          try {
            await m.up({ run, get, all, withTransaction });
          } catch (erro) {
            throw new Error(
              `Falha ao executar migração ${v} (${m.nome}): ${erro?.message || String(erro)}`,
              { cause: erro }
            );
          }
          await run(
            'INSERT INTO schema_migrations (versao, nome, aplicada_em) VALUES (?, ?, ?)',
            [v, String(m.nome), new Date().toISOString()]
          );
          aplicadasAgora.push({ versao: v, nome: m.nome });
        })
      );
    } finally {
      if (m.semForeignKeys) await run('PRAGMA foreign_keys = ON');
    }
  }

  return { aplicadas: aplicadasAgora };
}

export async function listarMigracoesAplicadas() {
  const tabelaHist = await get(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
  );
  if (!tabelaHist) return [];
  return all('SELECT versao, nome, aplicada_em FROM schema_migrations ORDER BY versao');
}
