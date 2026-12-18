import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, get, run, withTransaction } from './db.js';
import { AppError } from './erros.js';
import { usuarioTemPermissaoEspecial } from '../auth/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ehVercel = process.env.VERCEL === '1';

export const PASTA_STORAGE_DOCUMENTOS = process.env.API_BANCO_STORAGE_DIR
  ? path.resolve(process.env.API_BANCO_STORAGE_DIR, 'documentos')
  : ehVercel
    ? path.join('/tmp', 'api_banco_storage', 'documentos')
    : path.resolve(__dirname, '../../storage/documentos');

fs.mkdirSync(PASTA_STORAGE_DOCUMENTOS, { recursive: true });

export const LIMITE_BYTES_DOCUMENTO = 10 * 1024 * 1024; // 10 MB

const downloadsAtivosPorId = new Map();

export function reservarDownload(documentoId) {
  const id = String(documentoId || '').trim();
  if (!id) return;
  downloadsAtivosPorId.set(id, (downloadsAtivosPorId.get(id) || 0) + 1);
}

export function liberarDownload(documentoId) {
  const id = String(documentoId || '').trim();
  if (!id) return;
  const atual = downloadsAtivosPorId.get(id) || 0;
  if (atual <= 1) downloadsAtivosPorId.delete(id);
  else downloadsAtivosPorId.set(id, atual - 1);
}

export function possuiDownloadAtivo(documentoId) {
  return (downloadsAtivosPorId.get(String(documentoId || '').trim()) || 0) > 0;
}

export function obterContagemDownloadsAtivos(documentoId) {
  return downloadsAtivosPorId.get(String(documentoId || '').trim()) || 0;
}

export const ENTIDADES_DOCUMENTO = {
  NOTA_FISCAL: {
    tabela: 'contas_pagar',
    whereExtra: "origem = 'ORDEM_DE_COMPRA'",
    leitura: ['fiscal.nf.lancar', 'financeiro.contas_pagar.visualizar'],
    upload: ['fiscal.nf.lancar', 'financeiro.contas_pagar.conferir', 'financeiro.contas_pagar.editar'],
    exclusao: ['financeiro.contas_pagar.editar', 'financeiro.contas_pagar.cancelar'],
  },
  CONTA_PAGAR: {
    tabela: 'contas_pagar',
    whereExtra: '',
    leitura: ['financeiro.contas_pagar.visualizar'],
    upload: ['financeiro.contas_pagar.criar', 'financeiro.contas_pagar.editar'],
    exclusao: ['financeiro.contas_pagar.editar', 'financeiro.contas_pagar.cancelar'],
  },
  PAGAMENTO_CONTA_PAGAR: {
    tabela: 'contas_pagar_pagamentos',
    whereExtra: '',
    leitura: ['financeiro.contas_pagar.visualizar'],
    upload: ['financeiro.contas_pagar.pagar'],
    exclusao: ['financeiro.contas_pagar.estornar'],
  },
  ORDEM_COMPRA: {
    tabela: 'ordens_compra',
    whereExtra: '',
    leitura: ['compras.ordem.visualizar', 'compras.ordem.criar'],
    upload: ['compras.ordem.criar'],
    exclusao: ['compras.ordem.criar'],
  },
  RECEBIMENTO_COMPRA: {
    tabela: 'recebimentos_compra',
    whereExtra: '',
    leitura: ['compras.ordem.visualizar', 'compras.ordem.criar', 'fiscal.nf.lancar', 'financeiro.contas_pagar.visualizar'],
    upload: ['compras.ordem.criar'],
    exclusao: ['compras.ordem.criar'],
  },
  FORNECEDOR: {
    tabela: 'fornecedores',
    whereExtra: '',
    leitura: ['cadastros.fornecedores.acessar', 'compras.ordem.visualizar', 'financeiro.contas_pagar.visualizar'],
    upload: ['cadastros.fornecedores.acessar'],
    exclusao: ['cadastros.fornecedores.acessar'],
  },
  PRODUTO: {
    tabela: 'produtos',
    whereExtra: '',
    leitura: ['cadastros.produtos.acessar', 'estoque.posicao.visualizar'],
    upload: ['cadastros.produtos.acessar'],
    exclusao: ['cadastros.produtos.acessar'],
  },
  INVENTARIO: {
    tabela: 'estoque_inventarios',
    whereExtra: '',
    leitura: ['estoque.inventario.visualizar', 'estoque.inventario.realizar', 'estoque.inventario.gerenciar'],
    upload: ['estoque.inventario.realizar', 'estoque.inventario.gerenciar'],
    exclusao: ['estoque.inventario.excluir', 'estoque.inventario.gerenciar'],
  },
};

const EXTENSOES_PERMITIDAS = new Map([
  ['.pdf', { mime: 'application/pdf', validar: (buf) => buf.subarray(0, 5).toString('ascii') === '%PDF-' }],
  ['.png', { mime: 'image/png', validar: (buf) => buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 }],
  ['.jpg', { mime: 'image/jpeg', validar: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff }],
  ['.jpeg', { mime: 'image/jpeg', validar: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff }],
  ['.xml', {
    mime: 'application/xml',
    validar: (buf) => {
      const head = buf.subarray(0, 256).toString('utf8').replace(/^\uFEFF/, '').trimStart();
      return head.startsWith('<');
    },
  }],
  ['.csv', { mime: 'text/csv', validar: (buf) => !buf.includes(0) }],
  ['.txt', { mime: 'text/plain', validar: (buf) => !buf.includes(0) }],
]);

function sanitizarToken(v, fallback = 'geral') {
  const limpo = String(v || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_').slice(0, 60);
  return limpo || fallback;
}

export function listarTiposDocumentoPermitidos(usuario, operacao = 'leitura') {
  if (!usuario) return [];
  return Object.entries(ENTIDADES_DOCUMENTO)
    .filter(([, cfg]) => (cfg[operacao] || []).some((p) => usuarioTemPermissaoEspecial(usuario, p)))
    .map(([tipo]) => tipo);
}

export function exigirPermissaoDocumento(usuario, entidadeTipo, operacao = 'leitura') {
  const tipo = sanitizarToken(entidadeTipo, '');
  const cfg = ENTIDADES_DOCUMENTO[tipo];
  if (!cfg) throw new AppError('Tipo de entidade documental não suportado.', 400);
  const perms = cfg[operacao] || [];
  const autorizado = perms.some((p) => usuarioTemPermissaoEspecial(usuario, p));
  if (!autorizado) throw new AppError('Acesso negado para documentos deste módulo.', 403);
  return tipo;
}

export async function verificarVinculoEntidadeDocumento(entidadeTipo, entidadeId) {
  const tipo = sanitizarToken(entidadeTipo, '');
  const cfg = ENTIDADES_DOCUMENTO[tipo];
  if (!cfg) throw new AppError('Tipo de entidade documental não suportado.', 400);
  const entId = String(entidadeId || '').trim();
  if (!entId) throw new AppError('Informe entidadeId do documento.', 400);
  const sqlWhere = cfg.whereExtra ? `id = ? AND ${cfg.whereExtra}` : 'id = ?';
  const row = await get(`SELECT id FROM ${cfg.tabela} WHERE ${sqlWhere} LIMIT 1`, [entId]);
  if (!row) throw new AppError('Registro vinculado ao documento não foi encontrado.', 404);
  return true;
}

export async function salvarDocumentoAnexo({
  entidadeTipo,
  entidadeId,
  categoria = 'GERAL',
  nomeOriginal,
  buffer,
  usuario = null,
}) {
  const tipo = exigirPermissaoDocumento(usuario, entidadeTipo, 'upload');
  const entId = String(entidadeId || '').trim();
  if (!entId) throw new AppError('Informe entidadeTipo e entidadeId do documento.', 400);
  await verificarVinculoEntidadeDocumento(tipo, entId);

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new AppError('Arquivo vazio ou inválido.', 400);
  if (buffer.length > LIMITE_BYTES_DOCUMENTO) throw new AppError('Arquivo excede o limite de 10 MB.', 400);

  const nomeLimpo = path.basename(String(nomeOriginal || 'documento')).slice(0, 180);
  const ext = path.extname(nomeLimpo).toLowerCase();
  const regra = EXTENSOES_PERMITIDAS.get(ext);
  if (!regra) throw new AppError('Tipo de arquivo não permitido. Use PDF, XML, PNG, JPG, CSV ou TXT.', 400);
  if (!regra.validar(buffer)) throw new AppError('O conteúdo real do arquivo não corresponde à extensão informada.', 400);

  const id = crypto.randomUUID();
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const subpasta = tipo.toLowerCase();
  const pastaDestino = path.join(PASTA_STORAGE_DOCUMENTOS, subpasta);
  await fsPromises.mkdir(pastaDestino, { recursive: true });

  const nomeArmazenado = `${id}${ext}`;
  const caminhoRelativo = `${subpasta}/${nomeArmazenado}`;
  const caminhoAbsoluto = path.join(PASTA_STORAGE_DOCUMENTOS, caminhoRelativo);
  await fsPromises.writeFile(caminhoAbsoluto, buffer);

  const criadoEm = new Date().toISOString();
  try {
    await run(
      `INSERT INTO documentos_anexos
       (id, entidade_tipo, entidade_id, categoria, nome_original, nome_armazenado, caminho_relativo, mime_type, tamanho_bytes, sha256, status, criado_por, criado_por_nome, criado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ATIVO', ?, ?, ?)`,
      [
        id, tipo, entId, sanitizarToken(categoria, 'GERAL'),
        nomeLimpo, nomeArmazenado, caminhoRelativo, regra.mime, buffer.length, sha256,
        usuario?.id || null, usuario?.nomeExibicao || usuario?.username || null, criadoEm,
      ]
    );
  } catch (e) {
    try { await fsPromises.unlink(caminhoAbsoluto); } catch {}
    throw e;
  }

  return obterDocumentoAnexoPorId(id);
}

export async function listarDocumentosAnexos({
  usuario,
  entidadeTipo = '',
  entidadeId = '',
  pagina = 1,
  limite = 100,
} = {}) {
  const tiposPermitidos = listarTiposDocumentoPermitidos(usuario, 'leitura');
  if (!tiposPermitidos.length) {
    throw new AppError('Acesso negado para consultar documentos.', 403);
  }

  const where = ["status = 'ATIVO'"];
  const params = [];

  const tipoInformado = String(entidadeTipo || '').trim();
  if (tipoInformado) {
    const tipo = exigirPermissaoDocumento(usuario, tipoInformado, 'leitura');
    where.push('entidade_tipo = ?');
    params.push(tipo);
  } else {
    where.push(`entidade_tipo IN (${tiposPermitidos.map(() => '?').join(',')})`);
    params.push(...tiposPermitidos);
  }

  const entId = String(entidadeId || '').trim();
  if (entId) {
    where.push('entidade_id = ?');
    params.push(entId);
  }

  const page = Math.min(Math.max(Number.parseInt(pagina, 10) || 1, 1), 1000000);
  const perPage = Math.min(Math.max(Number.parseInt(limite, 10) || 100, 1), 200);
  const offset = (page - 1) * perPage;
  const sqlWhere = `WHERE ${where.join(' AND ')}`;

  const [countRow, documentos] = await Promise.all([
    get(`SELECT COUNT(*) AS total FROM documentos_anexos ${sqlWhere}`, params),
    all(
      `SELECT id, entidade_tipo, entidade_id, categoria, nome_original, mime_type, tamanho_bytes, sha256, criado_por, criado_por_nome, criado_em
       FROM documentos_anexos
       ${sqlWhere}
       ORDER BY criado_em DESC
       LIMIT ? OFFSET ?`,
      [...params, perPage, offset]
    ),
  ]);

  return {
    documentos,
    paginacao: {
      total: Number(countRow?.total || 0),
      pagina: page,
      limite: perPage,
    },
  };
}

export async function obterDocumentoAnexoPorId(id) {
  const row = await get("SELECT * FROM documentos_anexos WHERE id = ? AND status = 'ATIVO'", [String(id || '').trim()]);
  if (!row) throw new AppError('Documento não encontrado.', 404);
  return row;
}

export async function verificarDocumentoAtivo(id) {
  const row = await get("SELECT id FROM documentos_anexos WHERE id = ? AND status = 'ATIVO'", [String(id || '').trim()]);
  return Boolean(row);
}

export async function validarCaminhoSeguroDocumento(doc, { exigirExistencia = true } = {}) {
  const rel = String(doc?.caminho_relativo || '').trim();
  if (!rel || rel.includes('\0') || rel.includes('..')) {
    throw new AppError('Caminho de documento inválido.', 400);
  }
  const base = path.resolve(PASTA_STORAGE_DOCUMENTOS);
  const abs = path.resolve(base, rel);
  if (!abs.startsWith(base + path.sep)) {
    throw new AppError('Caminho de documento inválido.', 400);
  }

  const dirReal = await fsPromises.realpath(base);
  let st;
  try {
    st = await fsPromises.lstat(abs);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      if (!exigirExistencia) return { abs, arqReal: null, ausente: true };
      throw new AppError('Arquivo físico não encontrado no storage.', 404);
    }
    throw err;
  }

  if (st.isSymbolicLink() || !st.isFile()) {
    throw new AppError('Caminho de documento inválido (symlink ou não-arquivo).', 400);
  }

  const arqReal = await fsPromises.realpath(abs);
  if (!arqReal.startsWith(dirReal + path.sep)) {
    throw new AppError('Caminho de documento fora do diretório autorizado.', 400);
  }
  return { abs, arqReal, ausente: false };
}

export async function resolverCaminhoAbsolutoDocumento(doc) {
  const res = await validarCaminhoSeguroDocumento(doc, { exigirExistencia: true });
  return res.arqReal;
}

export async function tentarExcluirArquivoDocumento(doc, { unlinkImpl = null } = {}) {
  if (!doc?.id) return { removido: false, adiado: false };
  if (possuiDownloadAtivo(doc.id)) {
    return { removido: false, adiado: true };
  }

  let caminhoValidado;
  try {
    caminhoValidado = await validarCaminhoSeguroDocumento(doc, { exigirExistencia: false });
  } catch (err) {
    await run(
      "UPDATE documentos_anexos SET status = 'ERRO_EXCLUSAO', erro_exclusao = ? WHERE id = ? AND status IN ('PENDENTE_EXCLUSAO', 'ERRO_EXCLUSAO')",
      [String(err?.message || err).slice(0, 500), doc.id]
    );
    return { removido: false, adiado: false, erro: err?.message || String(err) };
  }

  if (!caminhoValidado.ausente && caminhoValidado.arqReal) {
    try {
      const doUnlink = unlinkImpl || ((p) => fsPromises.unlink(p));
      await doUnlink(caminhoValidado.arqReal);
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        await run(
          "UPDATE documentos_anexos SET status = 'ERRO_EXCLUSAO', erro_exclusao = ? WHERE id = ? AND status IN ('PENDENTE_EXCLUSAO', 'ERRO_EXCLUSAO')",
          [String(err?.message || err).slice(0, 500), doc.id]
        );
        return { removido: false, adiado: false, erro: err?.message || String(err) };
      }
    }
  }

  await run(
    "DELETE FROM documentos_anexos WHERE id = ? AND status IN ('PENDENTE_EXCLUSAO', 'ERRO_EXCLUSAO')",
    [doc.id]
  );
  return { removido: true, adiado: false };
}

export async function removerDocumentoAnexo(id, usuario = null, { unlinkImpl = null } = {}) {
  const doc = await obterDocumentoAnexoPorId(id);
  exigirPermissaoDocumento(usuario, doc.entidade_tipo, 'exclusao');

  const excluidoEm = new Date().toISOString();
  await withTransaction(async () => {
    const upd = await run(
      "UPDATE documentos_anexos SET status = 'PENDENTE_EXCLUSAO', excluido_em = ?, excluido_por = ?, erro_exclusao = NULL WHERE id = ? AND status = 'ATIVO'",
      [excluidoEm, usuario?.id || null, doc.id]
    );
    if (Number(upd.changes || 0) === 0) {
      throw new AppError('Documento não encontrado.', 404);
    }
  });

  const docPendente = await get('SELECT * FROM documentos_anexos WHERE id = ?', [doc.id]);
  const resFisico = docPendente ? await tentarExcluirArquivoDocumento(docPendente, { unlinkImpl }) : { removido: true, adiado: false };
  return { ok: true, id: doc.id, ...resFisico };
}

export async function limparDocumentosPendentesExclusao({ limite = 50, unlinkImpl = null } = {}) {
  const lim = Math.min(Math.max(Number.parseInt(limite, 10) || 50, 1), 200);
  const pendentes = await all(
    "SELECT * FROM documentos_anexos WHERE status IN ('PENDENTE_EXCLUSAO', 'ERRO_EXCLUSAO') ORDER BY excluido_em ASC LIMIT ?",
    [lim]
  );

  const resumo = { analisados: pendentes.length, removidos: 0, adiados: 0, erros: 0 };
  for (const doc of pendentes) {
    try {
      const r = await tentarExcluirArquivoDocumento(doc, { unlinkImpl });
      if (r.adiado) resumo.adiados += 1;
      else if (r.removido) resumo.removidos += 1;
      else resumo.erros += 1;
    } catch {
      resumo.erros += 1;
    }
  }
  return resumo;
}
