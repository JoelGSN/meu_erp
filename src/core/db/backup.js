import fs from 'node:fs';
import path from 'node:path';
import { all, dbDir, get, run } from './conexao.js';

export async function verificarIntegridadeBanco() {
  const rows = await all('PRAGMA integrity_check');
  const mensagens = rows.map((r) => Object.values(r)[0]).filter(Boolean);
  const integro = mensagens.length === 1 && String(mensagens[0]).toLowerCase() === 'ok';
  return { integro, mensagens };
}

export async function gerarBackupBanco(destinoCustom = null, maxBackups = 10) {
  const pastaBackups = destinoCustom ? path.resolve(destinoCustom) : path.join(dbDir, 'backups');
  fs.mkdirSync(pastaBackups, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const arquivo = path.join(pastaBackups, `banco-${stamp}.sqlite`);
  const escaped = arquivo.replace(/'/g, "''");
  await run(`VACUUM INTO '${escaped}'`);

  const stats = fs.statSync(arquivo);
  const arquivos = fs.readdirSync(pastaBackups)
    .filter((n) => n.startsWith('banco-') && n.endsWith('.sqlite'))
    .sort()
    .reverse();

  for (const antigo of arquivos.slice(maxBackups)) {
    try { fs.unlinkSync(path.join(pastaBackups, antigo)); } catch {}
  }

  return { arquivo, tamanhoBytes: stats.size, criadoEm: new Date().toISOString() };
}

export async function obterEstatisticasBanco() {
  const pageCount = await get('PRAGMA page_count');
  const pageSize = await get('PRAGMA page_size');
  const journalMode = await get('PRAGMA journal_mode');
  return {
    journalMode: journalMode?.journal_mode || null,
    tamanhoEstimadoBytes: Number(pageCount?.page_count || 0) * Number(pageSize?.page_size || 0),
  };
}
