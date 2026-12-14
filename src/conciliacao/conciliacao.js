/*
  Modulo de conciliacao (Extrato x Cobrancas Pix geradas).
  Mantem a logica isolada do cadastro/geracao de QR.
*/
import crypto from 'node:crypto';
import { all, get, run } from '../core/db.js';

function agoraIso() { return new Date().toISOString(); }

function normalizarDataFiltro(valor, fimDoDia = false) {
  const txt = String(valor || '').trim();
  if (!txt) return null;
  const m = txt.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const ano = Number(m[1]);
    const mes = Number(m[2]) - 1;
    const dia = Number(m[3]);
    const dt = fimDoDia
      ? new Date(ano, mes, dia, 23, 59, 59, 999)
      : new Date(ano, mes, dia, 0, 0, 0, 0);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toISOString();
  }
  const d = new Date(txt);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export async function listarConciliacao({
  limite = 200,
  itemId = null,
  dataInicial = null,
  dataFinal = null,
  pixDataInicial = null,
  pixDataFinal = null,
  pixDatasSeparadas = false,
} = {}) {
  const lim = Math.min(Math.max(Number(limite) || 200, 1), 500);
  const item = String(itemId || '').trim();
  const dtIni = normalizarDataFiltro(dataInicial, false);
  const dtFim = normalizarDataFiltro(dataFinal, true);
  const dtPixIni = pixDatasSeparadas ? normalizarDataFiltro(pixDataInicial, false) : dtIni;
  const dtPixFim = pixDatasSeparadas ? normalizarDataFiltro(pixDataFinal, true) : dtFim;

  const whereT = [];
  const paramsT = [];
  if (item) { whereT.push('c.item_id = ?'); paramsT.push(item); }
  if (dtIni) { whereT.push("datetime(t.data) >= datetime(?)"); paramsT.push(dtIni); }
  if (dtFim) { whereT.push("datetime(t.data) <= datetime(?)"); paramsT.push(dtFim); }
  const whereTSql = whereT.length ? ('WHERE ' + whereT.join(' AND ')) : '';

  const transacoes = await all(`
    SELECT t.id, t.account_id, t.tipo_conta, t.data, t.descricao, t.valor, t.categoria, t.metodo_pagamento,
           t.grupo_caixa_id, t.grupo_caixa_texto,
           c.nome as conta_nome, c.item_id as conta_item_id,
           b.nome_banco as banco_cadastrado_nome
    FROM transacoes t
    LEFT JOIN contas c ON c.id = t.account_id
    LEFT JOIN bancos_cadastrados b ON b.item_id = c.item_id
    ${whereTSql}
    ORDER BY datetime(t.data) DESC
    LIMIT ?
  `, [...paramsT, lim]);

  const whereC = ["COALESCE(UPPER(status),'') <> 'INUTILIZADA'"];
  const paramsC = [];
  if (dtPixIni) { whereC.push("datetime(criado_em) >= datetime(?)"); paramsC.push(dtPixIni); }
  if (dtPixFim) { whereC.push("datetime(criado_em) <= datetime(?)"); paramsC.push(dtPixFim); }
  const whereCSql = 'WHERE ' + whereC.join(' AND ');

  const cobrancas = await all(`
    SELECT id, valor, descricao, cobrar_de, status, criado_em, atualizado_em, concluido_em,
           status_confirmacao_financeira, banco_nome, chave_pix_apelido, chave_pix_tipo, origem_meio_pagamento
    FROM cobrancas_pix
    ${whereCSql}
    ORDER BY datetime(criado_em) DESC
    LIMIT ?
  `, [...paramsC, lim]);

  const vinculos = await all(`
    SELECT ci.id, ci.conciliacao_id, ci.lado, ci.referencia_id, ci.valor, ci.criado_em,
           c.grupo_numero, c.observacao
    FROM conciliacao_itens ci
    JOIN conciliacoes c ON c.id = ci.conciliacao_id
    ORDER BY c.grupo_numero ASC, ci.criado_em ASC
  `);

  const mapaTrans = new Map();
  for (const v of vinculos.filter(v => v.lado === 'EXTRATO')) {
    if (!mapaTrans.has(v.referencia_id)) mapaTrans.set(v.referencia_id, []);
    mapaTrans.get(v.referencia_id).push({ grupo: v.grupo_numero, conciliacaoId: v.conciliacao_id });
  }
  const mapaCob = new Map();
  for (const v of vinculos.filter(v => v.lado === 'COBRANCA')) {
    if (!mapaCob.has(v.referencia_id)) mapaCob.set(v.referencia_id, []);
    mapaCob.get(v.referencia_id).push({ grupo: v.grupo_numero, conciliacaoId: v.conciliacao_id });
  }

  const extrato = transacoes.map(t => ({
    id: t.id,
    data: t.data,
    conta: t.conta_nome || t.account_id,
    bancoNome: t.banco_cadastrado_nome || t.conta_nome || null,
    tipoConta: t.tipo_conta,
    descricao: t.descricao,
    categoria: t.categoria,
    metodo: t.metodo_pagamento,
    valor: Number(t.valor || 0),
    grupoCaixaId: t.grupo_caixa_id || null,
    grupoCaixaTexto: t.grupo_caixa_texto || '',
    conciliacoes: mapaTrans.get(t.id) || [],
  }));

  const pix = cobrancas.map(c => ({
    id: c.id,
    criadoEm: c.criado_em,
    concluidoEm: c.concluido_em,
    descricao: c.descricao,
    cobrarDe: c.cobrar_de || null,
    valor: Number(c.valor || 0),
    status: c.status,
    statusConfirmacao: c.status_confirmacao_financeira,
    bancoNome: c.banco_nome,
    chaveApelido: c.chave_pix_apelido,
    origem: c.origem_meio_pagamento,
    conciliacoes: mapaCob.get(c.id) || [],
  }));

  return { extrato, pix, vinculos };
}

function normalizarStatusConfirmado(c) {
  const s = String(c?.statusConfirmacao || c?.status_confirmacao_financeira || '').toUpperCase();
  const st = String(c?.status || '').toUpperCase();
  return s === 'CONFIRMADO' || st === 'COMPLETED' || st === 'PAID' || st === 'CONCLUIDA' || st === 'CONCLUIDO';
}

export async function obterResumoConciliacao() {
  const { extrato, pix } = await listarConciliacao({ limite: 500 });
  const totalCriados = pix.length;
  const conciliados = pix.filter(c => (c.conciliacoes || []).length > 0);
  const confirmadosRecebidos = pix.filter(c => normalizarStatusConfirmado(c));
  const pendentes = pix.filter(c => !normalizarStatusConfirmado(c) && (c.conciliacoes || []).length === 0);
  const semCorrespondencia = pix.filter(c => (c.conciliacoes || []).length === 0);
  const creditosSemVinculo = extrato.filter(t => Number(t.valor) > 0 && (t.conciliacoes || []).length === 0);

  const vinculos = await all(`
    SELECT c.id as conciliacao_id, c.grupo_numero, ci.lado, ci.referencia_id, ci.valor
    FROM conciliacoes c
    JOIN conciliacao_itens ci ON ci.conciliacao_id = c.id
    ORDER BY c.grupo_numero ASC
  `);
  const grupos = new Map();
  for (const v of vinculos) {
    if (!grupos.has(v.grupo_numero)) grupos.set(v.grupo_numero, { grupo: v.grupo_numero, totalExtrato: 0, totalPix: 0, itens: [] });
    const g = grupos.get(v.grupo_numero);
    const val = Number(v.valor || 0);
    if (v.lado === 'EXTRATO') g.totalExtrato += val;
    if (v.lado === 'COBRANCA') g.totalPix += val;
    g.itens.push(v);
  }
  const diferencasValor = [];
  for (const g of grupos.values()) {
    const diff = Math.round((g.totalExtrato - g.totalPix) * 100) / 100;
    if (Math.abs(diff) > 0.009) diferencasValor.push({ grupo: g.grupo, totalExtrato: g.totalExtrato, totalPix: g.totalPix, diferenca: diff });
  }

  return {
    totais: {
      pixCriados: totalCriados,
      pixConciliados: conciliados.length,
      pixConfirmadosRecebidos: confirmadosRecebidos.length,
      pixPendentes: pendentes.length,
      pixSemCorrespondencia: semCorrespondencia.length,
      creditosExtratoSemVinculo: creditosSemVinculo.length,
      gruposComDiferenca: diferencasValor.length,
    },
    pendentes: pendentes.map(p => ({ id: p.id, valor: p.valor, cobrarDe: p.cobrarDe, descricao: p.descricao, criadoEm: p.criadoEm, status: p.status })),
    semCorrespondencia: semCorrespondencia.map(p => ({ id: p.id, valor: p.valor, cobrarDe: p.cobrarDe, descricao: p.descricao, criadoEm: p.criadoEm, status: p.status })),
    creditosExtratoSemVinculo: creditosSemVinculo.slice(0, 200).map(t => ({ id: t.id, data: t.data, valor: t.valor, descricao: t.descricao, conta: t.conta })),
    diferencasValor,
  };
}

export async function conciliarGrupo({ grupoNumero, extratoIds = [], cobrancaIds = [], observacao = null, usuario = null }) {
  const grupo = Number(grupoNumero);
  if (!Number.isInteger(grupo) || grupo <= 0) { const e = new Error('Informe um numero de grupo valido (1, 2, 3...).'); e.status = 400; throw e; }
  const eIds = Array.isArray(extratoIds) ? [...new Set(extratoIds.map(String).filter(Boolean))] : [];
  const cIds = Array.isArray(cobrancaIds) ? [...new Set(cobrancaIds.map(String).filter(Boolean))] : [];
  if (eIds.length === 0 && cIds.length === 0) { const e = new Error('Selecione ao menos uma linha do extrato ou uma cobranca Pix.'); e.status = 400; throw e; }

  let totalExtrato = 0;
  for (const id of eIds) {
    const row = await get('SELECT id, valor FROM transacoes WHERE id = ? LIMIT 1', [id]);
    if (!row) { const e = new Error(`Transacao do extrato nao encontrada: ${id}`); e.status = 404; throw e; }
    totalExtrato += Number(row.valor || 0);
  }
  let totalPix = 0;
  for (const id of cIds) {
    const row = await get('SELECT id, valor FROM cobrancas_pix WHERE id = ? LIMIT 1', [id]);
    if (!row) { const e = new Error(`Cobranca Pix nao encontrada: ${id}`); e.status = 404; throw e; }
    totalPix += Number(row.valor || 0);
  }

  for (const id of eIds) {
    const dup = await get(`SELECT ci.id FROM conciliacao_itens ci JOIN conciliacoes c ON c.id=ci.conciliacao_id WHERE c.grupo_numero=? AND ci.lado='EXTRATO' AND ci.referencia_id=? LIMIT 1`, [grupo, id]);
    if (dup) { const e = new Error('Uma das transacoes selecionadas ja esta neste grupo.'); e.status = 409; throw e; }
  }
  for (const id of cIds) {
    const dup = await get(`SELECT ci.id FROM conciliacao_itens ci JOIN conciliacoes c ON c.id=ci.conciliacao_id WHERE c.grupo_numero=? AND ci.lado='COBRANCA' AND ci.referencia_id=? LIMIT 1`, [grupo, id]);
    if (dup) { const e = new Error('Uma das cobrancas selecionadas ja esta neste grupo.'); e.status = 409; throw e; }
  }

  const conciliacaoId = crypto.randomUUID();
  const ts = agoraIso();
  await run(`INSERT INTO conciliacoes (id, grupo_numero, tipo, observacao, criado_por, criado_em) VALUES (?, ?, 'MANUAL', ?, ?, ?)`,
    [conciliacaoId, grupo, observacao ? String(observacao).slice(0, 300) : null, usuario?.username || null, ts]);

  for (const id of eIds) {
    const row = await get('SELECT valor FROM transacoes WHERE id=?', [id]);
    await run(`INSERT INTO conciliacao_itens (id, conciliacao_id, lado, referencia_id, valor, criado_em) VALUES (?, ?, 'EXTRATO', ?, ?, ?)`,
      [crypto.randomUUID(), conciliacaoId, id, Number(row?.valor || 0), ts]);
  }
  for (const id of cIds) {
    const row = await get('SELECT valor FROM cobrancas_pix WHERE id=?', [id]);
    await run(`INSERT INTO conciliacao_itens (id, conciliacao_id, lado, referencia_id, valor, criado_em) VALUES (?, ?, 'COBRANCA', ?, ?, ?)`,
      [crypto.randomUUID(), conciliacaoId, id, Number(row?.valor || 0), ts]);
  }

  return {
    ok: true,
    conciliacaoId,
    grupoNumero: grupo,
    totalExtrato: Math.round(totalExtrato * 100) / 100,
    totalPix: Math.round(totalPix * 100) / 100,
    diferenca: Math.round((totalExtrato - totalPix) * 100) / 100,
  };
}

export async function desfazerConciliacaoGrupo(grupoNumero) {
  const grupo = Number(grupoNumero);
  if (!Number.isInteger(grupo) || grupo <= 0) { const e = new Error('Grupo invalido.'); e.status = 400; throw e; }
  const rows = await all('SELECT id FROM conciliacoes WHERE grupo_numero = ?', [grupo]);
  for (const r of rows) {
    await run('DELETE FROM conciliacao_itens WHERE conciliacao_id = ?', [r.id]);
    await run('DELETE FROM conciliacoes WHERE id = ?', [r.id]);
  }
  return { ok: true, removidos: rows.length };
}

export async function salvarGruposCaixaExtrato(itens = []) {
  const lista = Array.isArray(itens) ? itens : [];
  let atualizados = 0;
  await run('BEGIN IMMEDIATE');
  try {
    for (const item of lista) {
      const id = String(item?.transacaoId || '').trim();
      if (!id) continue;
      const grupoId = String(item?.grupoCaixaId || '').trim() || null;
      const grupoTexto = String(item?.grupoCaixaTexto || '').trim().slice(0, 160) || null;
      const r = await run(
        'UPDATE transacoes SET grupo_caixa_id = ?, grupo_caixa_texto = ? WHERE id = ?',
        [grupoId, grupoTexto, id]
      );
      atualizados += Number(r?.changes || 0);
    }
    await run('COMMIT');
  } catch (e) {
    try { await run('ROLLBACK'); } catch {}
    throw e;
  }
  return { atualizados };
}
