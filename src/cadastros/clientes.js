import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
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

function formatarCodigo(codigo) {
  return `CLI${String(Number(codigo || 0)).padStart(6, '0')}`;
}

function clientePublico(row) {
  if (!row) return null;
  return {
    id: row.id,
    codigo: row.codigo,
    codigoFormatado: formatarCodigo(row.codigo),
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
    observacoes: row.observacoes,
    criadoEm: row.criado_em,
    atualizadoEm: row.atualizado_em,
    ativo: Number(row.ativo ?? 1) === 1,
  };
}

function normalizarCliente(payload = {}) {
  const tipoPessoa = String(payload.tipoPessoa || '').trim().toUpperCase();
  if (!['F', 'J'].includes(tipoPessoa)) throw erro('Selecione Pessoa Física ou Pessoa Jurídica.');

  if (tipoPessoa === 'F' && payload.cnpj) {
    throw erro('Não informe CNPJ para cliente Pessoa Física.');
  }
  if (tipoPessoa === 'J' && payload.cpf) {
    throw erro('Não informe CPF para cliente Pessoa Jurídica.');
  }

  const documento = tipoPessoa === 'F'
    ? somenteDigitos(payload.documento || payload.cpf)
    : normalizarCnpj(payload.documento || payload.cnpj);
  if (tipoPessoa === 'F' && !validarCpf(documento)) throw erro('Informe um CPF válido.');
  if (tipoPessoa === 'J' && !validarCnpj(documento)) throw erro('Informe um CNPJ válido.');

  const nomeSistema = texto(payload.nomeSistema, 120);
  if (!nomeSistema) throw erro('Informe o Nome no Meu Sistema.');

  const cliente = {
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
    observacoes: texto(payload.observacoes, 500),
    ativo: payload.ativo === undefined ? 1 : (payload.ativo === true || payload.ativo === 1 || payload.ativo === '1' ? 1 : 0),
  };

  if (tipoPessoa === 'F' && !cliente.nome_completo) throw erro('Informe o nome completo do cliente.');
  if (cliente.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cliente.email)) throw erro('Informe um e-mail válido.');
  if (cliente.cep && cliente.cep.length !== 8) throw erro('Informe um CEP com 8 dígitos.');
  if (cliente.uf && !/^[A-Z]{2}$/.test(cliente.uf)) throw erro('Informe uma UF válida com 2 letras.');
  return cliente;
}

function queryDocumental(valor) {
  const busca = String(valor || '').trim();
  return /^[A-Z\d\s()./-]+$/i.test(busca) && /[A-Z\d]/i.test(busca)
    ? busca.toUpperCase().replace(/[.\-/\s]/g, '')
    : '';
}

export async function listarClientes({
  q = '',
  tipo = '',
  somenteAtivos = false,
  status = '',
  pagina = 1,
  limite = 200,
} = {}) {
  const busca = String(q || '').trim().slice(0, 120);
  const tipoLimpo = String(tipo || '').trim().toUpperCase();
  if (tipoLimpo && !['F', 'J'].includes(tipoLimpo)) throw erro('Filtro de tipo inválido.');

  const where = [];
  const parametros = [];
  if (tipoLimpo) {
    where.push('c.tipo_pessoa = ?');
    parametros.push(tipoLimpo);
  }

  const st = String(status || '').trim().toUpperCase();
  if (somenteAtivos || st === 'ATIVO') {
    where.push('c.ativo = 1');
  } else if (st === 'INATIVO') {
    where.push('c.ativo = 0');
  }

  if (busca) {
    const doc = queryDocumental(busca) || busca;
    const codNum = Number(String(busca).replace(/^CLI0*/i, ''));
    const conds = [
      'c.nome_sistema LIKE ? COLLATE NOCASE',
      'c.razao_social LIKE ? COLLATE NOCASE',
      'c.nome_completo LIKE ? COLLATE NOCASE',
      'c.cpf LIKE ?',
      'c.cnpj LIKE ?',
      "printf('CLI%06d', c.codigo) LIKE ? COLLATE NOCASE",
    ];
    parametros.push(`%${busca}%`, `%${busca}%`, `%${busca}%`, `%${doc}%`, `%${doc}%`, `%${busca}%`);
    if (Number.isInteger(codNum) && codNum > 0) {
      conds.push('c.codigo = ?');
      parametros.push(codNum);
    }
    where.push(`(${conds.join(' OR ')})`);
  }

  const lim = Math.min(Math.max(Number(limite) || 200, 1), 500);
  const pag = Math.max(Number(pagina) || 1, 1);
  const offset = (pag - 1) * lim;
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = await all(
    `SELECT c.*
     FROM clientes c
     ${whereSql}
     ORDER BY c.nome_sistema COLLATE NOCASE, c.codigo
     LIMIT ? OFFSET ?`,
    [...parametros, lim, offset]
  );
  return rows.map(clientePublico);
}

export async function obterCliente(id) {
  const idLimpo = String(id || '').trim();
  if (!idLimpo) throw erro('ID do cliente é obrigatório.');
  const row = await get('SELECT * FROM clientes WHERE id = ?', [idLimpo]);
  if (!row) throw erro('Cliente não encontrado.', 404);
  return clientePublico(row);
}

async function verificarDocumentoDuplicado(cliente, idAtual = '') {
  const campo = cliente.tipo_pessoa === 'F' ? 'cpf' : 'cnpj';
  const row = await get(`SELECT id FROM clientes WHERE ${campo} = ? AND id <> ? LIMIT 1`, [cliente[campo], idAtual]);
  if (row) throw erro(`Já existe um cliente cadastrado com este ${campo.toUpperCase()}.`, 409);
}

function traduzirErroUnicidade(err) {
  if (String(err?.code || '').startsWith('SQLITE_CONSTRAINT')) {
    return erro('Já existe um cliente cadastrado com este CPF ou CNPJ.', 409);
  }
  return err;
}

export async function criarCliente(payload = {}) {
  const cliente = normalizarCliente(payload);
  return withTransaction(async () => {
    await verificarDocumentoDuplicado(cliente);
    const id = crypto.randomUUID();
    const agora = new Date().toISOString();
    const codRes = await run('INSERT INTO clientes_codigos (reservado_em) VALUES (?)', [agora]);
    const codigo = codRes.lastID;
    const colunas = Object.keys(cliente);
    try {
      await run(
        `INSERT INTO clientes (id, codigo, ${colunas.join(', ')}, criado_em, atualizado_em)
         VALUES (${['?', '?'].concat(colunas.map(() => '?'), ['?', '?']).join(', ')})`,
        [id, codigo, ...colunas.map((col) => cliente[col]), agora, agora]
      );
    } catch (err) {
      throw traduzirErroUnicidade(err);
    }
    return clientePublico(await get('SELECT * FROM clientes WHERE id = ?', [id]));
  });
}

export async function atualizarCliente(id, payload = {}) {
  const idLimpo = String(id || '').trim();
  if (!idLimpo) throw erro('ID do cliente é obrigatório.');

  return withTransaction(async () => {
    const atual = await get('SELECT id, codigo FROM clientes WHERE id = ?', [idLimpo]);
    if (!atual) throw erro('Cliente não encontrado.', 404);

    const cliente = normalizarCliente(payload);
    await verificarDocumentoDuplicado(cliente, idLimpo);
    const agora = new Date().toISOString();
    const colunas = Object.keys(cliente);
    try {
      await run(
        `UPDATE clientes SET ${colunas.map((col) => `${col} = ?`).join(', ')}, atualizado_em = ? WHERE id = ?`,
        [...colunas.map((col) => cliente[col]), agora, idLimpo]
      );
    } catch (err) {
      throw traduzirErroUnicidade(err);
    }
    return clientePublico(await get('SELECT * FROM clientes WHERE id = ?', [idLimpo]));
  });
}
