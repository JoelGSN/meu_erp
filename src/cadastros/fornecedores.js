import crypto from 'node:crypto';
import { all, get, run } from '../core/db.js';
import {
  consultarCnpj,
  normalizarCnpj,
  somenteDigitos,
  validarCnpj,
  validarCpf,
} from './documentoPessoa.js';

export { consultarCnpj, validarCnpj, validarCpf };

function erro(mensagem, status = 400) {
  return Object.assign(new Error(mensagem), { status, ...(status === 503 ? { mensagemPublica: mensagem } : {}) });
}

function texto(valor, max = 180) {
  const resultado = String(valor ?? '').trim().slice(0, max);
  return resultado || null;
}

function normalizarFornecedor(payload = {}) {
  const tipoPessoa = String(payload.tipoPessoa || '').trim().toUpperCase();
  if (!['F', 'J'].includes(tipoPessoa)) throw erro('Selecione Pessoa Física ou Pessoa Jurídica.');

  const documento = tipoPessoa === 'F'
    ? somenteDigitos(payload.documento || payload.cpf)
    : normalizarCnpj(payload.documento || payload.cnpj);
  if (tipoPessoa === 'F' && !validarCpf(documento)) throw erro('Informe um CPF válido.');
  if (tipoPessoa === 'J' && !validarCnpj(documento)) throw erro('Informe um CNPJ válido.');

  const nomeSistema = texto(payload.nomeSistema, 120);
  if (!nomeSistema) throw erro('Informe o Nome no Meu Sistema.');

  const fornecedor = {
    tipo_pessoa: tipoPessoa,
    cpf: tipoPessoa === 'F' ? documento : null,
    cnpj: tipoPessoa === 'J' ? documento : null,
    razao_social: tipoPessoa === 'J' ? texto(payload.razaoSocial) : null,
    nome_fantasia: tipoPessoa === 'J' ? texto(payload.nomeFantasia) : null,
    nome_completo: tipoPessoa === 'F' ? texto(payload.nomeCompleto) : null,
    nome_sistema: nomeSistema,
    situacao_cadastral: tipoPessoa === 'J' ? texto(payload.situacaoCadastral, 80) : null,
    inscricao_estadual: tipoPessoa === 'J' ? texto(payload.inscricaoEstadual, 30) : null,
    telefone: texto(payload.telefone, 30),
    email: texto(payload.email, 160),
    cep: somenteDigitos(payload.cep) || null,
    logradouro: texto(payload.logradouro),
    numero: texto(payload.numero, 30),
    complemento: texto(payload.complemento, 120),
    bairro: texto(payload.bairro, 120),
    municipio: texto(payload.municipio, 120),
    uf: texto(payload.uf, 2)?.toUpperCase() || null,
    ativo: payload.ativo === undefined ? 1 : (payload.ativo === true || payload.ativo === 1 || payload.ativo === '1' ? 1 : 0),
  };

  if (tipoPessoa === 'F' && !fornecedor.nome_completo) throw erro('Informe o nome completo do fornecedor.');
  if (fornecedor.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fornecedor.email)) throw erro('Informe um e-mail válido.');
  if (fornecedor.cep && fornecedor.cep.length !== 8) throw erro('Informe um CEP com 8 dígitos.');
  if (fornecedor.uf && !/^[A-Z]{2}$/.test(fornecedor.uf)) throw erro('Informe uma UF válida com 2 letras.');
  return fornecedor;
}

function fornecedorPublico(row) {
  if (!row) return null;
  return {
    id: row.id,
    codigo: row.codigo,
    tipoPessoa: row.tipo_pessoa,
    cpf: row.cpf,
    cnpj: row.cnpj,
    razaoSocial: row.razao_social,
    nomeFantasia: row.nome_fantasia,
    nomeCompleto: row.nome_completo,
    nomeSistema: row.nome_sistema,
    situacaoCadastral: row.situacao_cadastral,
    inscricaoEstadual: row.inscricao_estadual,
    telefone: row.telefone,
    email: row.email,
    cep: row.cep,
    logradouro: row.logradouro,
    numero: row.numero,
    complemento: row.complemento,
    bairro: row.bairro,
    municipio: row.municipio,
    uf: row.uf,
    criadoEm: row.criado_em,
    atualizadoEm: row.atualizado_em,
    ativo: Number(row.ativo ?? 1) === 1,
  };
}

function queryDocumental(valor) {
  const busca = String(valor || '').trim();
  return /^[A-Z\d\s()./-]+$/i.test(busca) && /[A-Z\d]/i.test(busca)
    ? busca.toUpperCase().replace(/[.\-/\s]/g, '')
    : '';
}

export async function listarFornecedores({ q = '', tipo = '', somenteAtivos = false } = {}) {
  const busca = String(q || '').trim().slice(0, 120);
  const tipoLimpo = String(tipo || '').trim().toUpperCase();
  if (tipoLimpo && !['F', 'J'].includes(tipoLimpo)) throw erro('Filtro de tipo inválido.');
  const parametros = [];
  let where = '';
  if (tipoLimpo) {
    where += 'tipo_pessoa = ?';
    parametros.push(tipoLimpo);
  }
  if (busca) {
    where += `${where ? ' AND ' : ''}(nome_sistema LIKE ? COLLATE NOCASE OR razao_social LIKE ? COLLATE NOCASE OR nome_completo LIKE ? COLLATE NOCASE OR cpf LIKE ? OR cnpj LIKE ?)`;
    const termo = `%${busca}%`;
    const doc = queryDocumental(busca) || busca;
    parametros.push(termo, termo, termo, `%${doc}%`, `%${doc}%`);
  }
  const rows = await all(
    `SELECT fc.codigo, f.id, f.tipo_pessoa, f.cpf, f.cnpj, f.razao_social, f.nome_completo, f.nome_sistema, f.situacao_cadastral, f.ativo
     FROM fornecedores f
     JOIN fornecedores_codigos fc ON fc.fornecedor_id = f.id
     ${where ? `WHERE ${where}${somenteAtivos ? ' AND f.ativo=1' : ''}` : somenteAtivos ? 'WHERE f.ativo=1' : ''}
     ORDER BY f.nome_sistema COLLATE NOCASE, fc.codigo`,
    parametros
  );
  return rows.map(fornecedorPublico);
}

export async function obterFornecedor(id) {
  const idLimpo = String(id || '').trim();
  if (!idLimpo) throw erro('ID do fornecedor é obrigatório.');
  const row = await get(
    `SELECT f.*, fc.codigo FROM fornecedores f
     JOIN fornecedores_codigos fc ON fc.fornecedor_id = f.id
     WHERE f.id = ?`,
    [idLimpo]
  );
  if (!row) throw erro('Fornecedor não encontrado.', 404);
  return fornecedorPublico(row);
}

async function verificarDocumentoDuplicado(fornecedor, idAtual = '') {
  const campo = fornecedor.tipo_pessoa === 'F' ? 'cpf' : 'cnpj';
  const row = await get(`SELECT id FROM fornecedores WHERE ${campo} = ? AND id <> ? LIMIT 1`, [fornecedor[campo], idAtual]);
  if (row) throw erro(`Já existe um fornecedor cadastrado com este ${campo.toUpperCase()}.`, 409);
}

function traduzirErroUnicidade(err) {
  if (String(err?.code || '').startsWith('SQLITE_CONSTRAINT')) {
    return erro('Já existe um fornecedor cadastrado com este CPF ou CNPJ.', 409);
  }
  return err;
}

export async function criarFornecedor(payload = {}) {
  const fornecedor = normalizarFornecedor(payload);
  await verificarDocumentoDuplicado(fornecedor);
  const id = crypto.randomUUID();
  const agora = new Date().toISOString();
  const colunas = Object.keys(fornecedor);
  try {
    await run(
      `INSERT INTO fornecedores (id, ${colunas.join(', ')}, criado_em, atualizado_em) VALUES (${['?'].concat(colunas.map(() => '?'), ['?', '?']).join(', ')})`,
      [id, ...colunas.map((coluna) => fornecedor[coluna]), agora, agora]
    );
  } catch (err) { throw traduzirErroUnicidade(err); }
  try {
    const codigo = await run('INSERT INTO fornecedores_codigos (fornecedor_id) VALUES (?)', [id]);
    return fornecedorPublico({ id, codigo: codigo.lastID, ...fornecedor, criado_em: agora, atualizado_em: agora });
  } catch (err) {
    await run('DELETE FROM fornecedores WHERE id = ?', [id]).catch(() => {});
    throw err;
  }
}

export async function atualizarFornecedor(id, payload = {}) {
  const idLimpo = String(id || '').trim();
  if (!idLimpo) throw erro('ID do fornecedor é obrigatório.');
  if (!await get('SELECT id FROM fornecedores WHERE id = ?', [idLimpo])) throw erro('Fornecedor não encontrado.', 404);
  const fornecedor = normalizarFornecedor(payload);
  await verificarDocumentoDuplicado(fornecedor, idLimpo);
  const agora = new Date().toISOString();
  const colunas = Object.keys(fornecedor);
  try {
    await run(
      `UPDATE fornecedores SET ${colunas.map((coluna) => `${coluna} = ?`).join(', ')}, atualizado_em = ? WHERE id = ?`,
      [...colunas.map((coluna) => fornecedor[coluna]), agora, idLimpo]
    );
  } catch (err) { throw traduzirErroUnicidade(err); }
  return fornecedorPublico(await get(
    `SELECT f.*, fc.codigo FROM fornecedores f
     JOIN fornecedores_codigos fc ON fc.fornecedor_id = f.id
     WHERE f.id = ?`,
    [idLimpo]
  ));
}
