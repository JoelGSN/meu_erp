import crypto from 'node:crypto';
import { all, get, run } from '../core/db.js';

function criarErro(mensagem, status = 400) {
  const err = new Error(mensagem);
  err.status = status;
  return err;
}

function normalizarTipo(tipo) {
  const t = String(tipo || '').trim().toUpperCase();
  if (t === 'CREDITO' || t === 'CRÉDITO') return 'CREDITO';
  if (t === 'DEBITO' || t === 'DÉBITO') return 'DEBITO';
  throw criarErro('Tipo inválido. Selecione CREDITO ou DEBITO.', 400);
}

function normalizarNome(nome) {
  const n = String(nome || '').trim().slice(0, 120);
  if (!n) throw criarErro('Informe o nome do grupo de caixa.', 400);
  return n;
}

export async function listarGruposCaixa() {
  const rows = await all(
    `SELECT id, nome, tipo, criado_em, atualizado_em
     FROM grupos_caixa
     ORDER BY tipo ASC, nome COLLATE NOCASE ASC`
  );
  return rows.map((r) => ({
    id: r.id,
    nome: r.nome,
    tipo: r.tipo,
    criadoEm: r.criado_em,
    atualizadoEm: r.atualizado_em,
  }));
}

export async function criarGrupoCaixa({ nome, tipo } = {}) {
  const nomeLimpo = normalizarNome(nome);
  const tipoLimpo = normalizarTipo(tipo);
  const id = crypto.randomUUID();
  const agora = new Date().toISOString();

  await run(
    `INSERT INTO grupos_caixa (id, nome, tipo, criado_em, atualizado_em)
     VALUES (?, ?, ?, ?, ?)`,
    [id, nomeLimpo, tipoLimpo, agora, agora]
  );

  return { id, nome: nomeLimpo, tipo: tipoLimpo, criadoEm: agora, atualizadoEm: agora };
}

export async function atualizarGrupoCaixa(id, { nome, tipo } = {}) {
  const idLimpo = String(id || '').trim();
  if (!idLimpo) throw criarErro('ID do grupo de caixa é obrigatório.', 400);

  const existente = await get('SELECT id FROM grupos_caixa WHERE id = ?', [idLimpo]);
  if (!existente) throw criarErro('Grupo de caixa não encontrado.', 404);

  const nomeLimpo = normalizarNome(nome);
  const tipoLimpo = normalizarTipo(tipo);
  const agora = new Date().toISOString();

  await run(
    `UPDATE grupos_caixa SET nome = ?, tipo = ?, atualizado_em = ? WHERE id = ?`,
    [nomeLimpo, tipoLimpo, agora, idLimpo]
  );

  return { id: idLimpo, nome: nomeLimpo, tipo: tipoLimpo, atualizadoEm: agora };
}

export async function removerGrupoCaixa(id) {
  const idLimpo = String(id || '').trim();
  if (!idLimpo) throw criarErro('ID do grupo de caixa é obrigatório.', 400);

  const r = await run('DELETE FROM grupos_caixa WHERE id = ?', [idLimpo]);
  if (!r.changes) throw criarErro('Grupo de caixa não encontrado.', 404);
  return { ok: true };
}
