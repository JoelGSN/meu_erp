import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';

const CATEGORIAS_VALIDAS = new Set(['FISCAL', 'TRIBUTARIO', 'FINANCEIRO', 'COMERCIAL', 'OUTRO']);

function texto(v, max = 200) {
  return String(v ?? '').trim().slice(0, max);
}

function normalizar(v) {
  return texto(v, 80).normalize('NFC').toLocaleLowerCase('pt-BR');
}

function erro(msg, status = 400) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

function formatarTipoDocumento(r) {
  if (!r) return null;
  return {
    id: r.id,
    codigo: Number(r.codigo),
    codigoFormatado: `TD${String(r.codigo).padStart(4, '0')}`,
    sigla: r.sigla,
    nome: r.nome,
    categoria: r.categoria,
    modeloFiscal: r.modelo_fiscal || null,
    exigeChaveAcesso: Number(r.exige_chave_acesso) === 1,
    exigeNumero: Number(r.exige_numero) === 1,
    descricao: r.descricao || null,
    status: r.status,
    criadoEm: r.criado_em,
    atualizadoEm: r.atualizado_em,
  };
}

export async function listarTiposDocumento({ q = '', categoria = 'TODOS', ativos = false } = {}) {
  const filtros = [];
  const params = [];
  const busca = texto(q, 80);
  if (busca) {
    const like = `%${busca}%`;
    filtros.push('(sigla LIKE ? COLLATE NOCASE OR nome LIKE ? COLLATE NOCASE OR COALESCE(modelo_fiscal,\'\') LIKE ? COLLATE NOCASE OR CAST(codigo AS TEXT) LIKE ?)');
    params.push(like, like, like, like);
  }
  const cat = texto(categoria, 20).toUpperCase();
  if (cat && cat !== 'TODOS' && CATEGORIAS_VALIDAS.has(cat)) {
    filtros.push('categoria = ?');
    params.push(cat);
  }
  if (ativos) {
    filtros.push("status = 'ATIVO'");
  }
  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const rows = await all(
    `SELECT * FROM tipos_documento ${where} ORDER BY CASE status WHEN 'ATIVO' THEN 0 ELSE 1 END, categoria ASC, sigla COLLATE NOCASE ASC`,
    params
  );
  return rows.map(formatarTipoDocumento);
}

export async function criarTipoDocumento(payload) {
  const sigla = texto(payload?.sigla, 40);
  const nome = texto(payload?.nome, 140);
  const categoria = texto(payload?.categoria || 'FISCAL', 20).toUpperCase();
  const modeloFiscal = texto(payload?.modeloFiscal, 20) || null;
  const exigeChaveAcesso = payload?.exigeChaveAcesso ? 1 : 0;
  const exigeNumero = payload?.exigeNumero === false || payload?.exigeNumero === 0 || payload?.exigeNumero === '0' ? 0 : 1;
  const descricao = texto(payload?.descricao, 300) || null;
  const status = String(payload?.status || 'ATIVO').toUpperCase() === 'INATIVO' ? 'INATIVO' : 'ATIVO';

  if (!sigla) throw erro('Informe a sigla do tipo de documento (ex.: NF-e, NFS-e).');
  if (!nome) throw erro('Informe o nome completo do tipo de documento.');
  if (!CATEGORIAS_VALIDAS.has(categoria)) throw erro('Categoria inválida.');

  const norm = normalizar(sigla);
  if (await get('SELECT id FROM tipos_documento WHERE sigla_normalizada=?', [norm])) {
    throw erro('Já existe um tipo de documento cadastrado com esta sigla.', 409);
  }

  const ts = new Date().toISOString();
  const id = crypto.randomUUID();
  await withTransaction(async () => {
    const codRes = await run('INSERT INTO tipos_documento_codigos (reservado_em) VALUES (?)', [ts]);
    await run(
      `INSERT INTO tipos_documento
       (id, codigo, sigla, sigla_normalizada, nome, categoria, modelo_fiscal, exige_chave_acesso, exige_numero, descricao, status, criado_em, atualizado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, codRes.lastID, sigla, norm, nome, categoria, modeloFiscal, exigeChaveAcesso, exigeNumero, descricao, status, ts, ts]
    );
  });

  return formatarTipoDocumento(await get('SELECT * FROM tipos_documento WHERE id=?', [id]));
}

export async function atualizarTipoDocumento(id, payload) {
  const atual = await get('SELECT * FROM tipos_documento WHERE id=?', [texto(id, 80)]);
  if (!atual) throw erro('Tipo de documento não encontrado.', 404);

  const sigla = texto(payload?.sigla ?? atual.sigla, 40);
  const nome = texto(payload?.nome ?? atual.nome, 140);
  const categoria = texto(payload?.categoria ?? atual.categoria, 20).toUpperCase();
  const modeloFiscal = payload?.modeloFiscal !== undefined ? (texto(payload.modeloFiscal, 20) || null) : atual.modelo_fiscal;
  const exigeChaveAcesso = payload?.exigeChaveAcesso !== undefined ? (payload.exigeChaveAcesso ? 1 : 0) : atual.exige_chave_acesso;
  const exigeNumero = payload?.exigeNumero !== undefined
    ? (payload.exigeNumero === false || payload.exigeNumero === 0 || payload.exigeNumero === '0' ? 0 : 1)
    : atual.exige_numero;
  const descricao = payload?.descricao !== undefined ? (texto(payload.descricao, 300) || null) : atual.descricao;
  const status = payload?.status ? (String(payload.status).toUpperCase() === 'INATIVO' ? 'INATIVO' : 'ATIVO') : atual.status;

  if (!sigla) throw erro('Informe a sigla do tipo de documento.');
  if (!nome) throw erro('Informe o nome completo do tipo de documento.');
  if (!CATEGORIAS_VALIDAS.has(categoria)) throw erro('Categoria inválida.');

  const norm = normalizar(sigla);
  const dup = await get('SELECT id FROM tipos_documento WHERE sigla_normalizada=? AND id<>?', [norm, atual.id]);
  if (dup) throw erro('Já existe outro tipo de documento com esta sigla.', 409);

  await run(
    `UPDATE tipos_documento
     SET sigla=?, sigla_normalizada=?, nome=?, categoria=?, modelo_fiscal=?, exige_chave_acesso=?, exige_numero=?, descricao=?, status=?, atualizado_em=?
     WHERE id=?`,
    [sigla, norm, nome, categoria, modeloFiscal, exigeChaveAcesso, exigeNumero, descricao, status, new Date().toISOString(), atual.id]
  );

  return formatarTipoDocumento(await get('SELECT * FROM tipos_documento WHERE id=?', [atual.id]));
}
