import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
export { registrarMovimentacaoEstoque, saldoNoLocal } from '../estoque/estoque.js';

const UNIDADES = new Set(['UN', 'KG', 'G', 'LT', 'ML', 'MT', 'M2', 'M3', 'CX', 'PCT', 'FD', 'PAR', 'RL', 'SC']);
const MAX_QUANTIDADE_MICROS = 1_000_000_000_000;

function erro(mensagem, status = 400) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

function texto(valor, limite, campo, obrigatorio = false) {
  const resultado = String(valor ?? '').trim().replace(/\s+/g, ' ').slice(0, limite);
  if (obrigatorio && !resultado) throw erro(`Informe ${campo}.`);
  return resultado || null;
}

function nomeCategoria(valor) {
  const nome = texto(valor, 120, 'o nome da categoria', true);
  const normalizado = nome.normalize('NFC').toLocaleLowerCase('pt-BR');
  return { nome, normalizado };
}

function normalizarStatusCategoria(valor) {
  const status = String(valor || 'ATIVA').trim().toUpperCase();
  if (!['ATIVA', 'INATIVA'].includes(status)) throw erro('Status de categoria inválido.');
  return status;
}

function normalizarStatusProduto(valor) {
  const status = String(valor || 'ATIVO').trim().toUpperCase();
  if (!['ATIVO', 'INATIVO'].includes(status)) throw erro('Status de produto inválido.');
  return status;
}

function normalizarUnidade(valor) {
  const unidade = String(valor || '').trim().toUpperCase();
  if (!UNIDADES.has(unidade)) throw erro('Selecione uma unidade de medida válida.');
  return unidade;
}

function quantidadeMicros(valor, { campo = 'a quantidade', permitirZero = false } = {}) {
  const entrada = String(valor ?? '').trim().replace(',', '.');
  const partes = entrada.match(/^(\d+)(?:\.(\d{1,6}))?$/);
  if (!partes) throw erro(`Informe ${campo} com até seis casas decimais.`);
  const inteiro = BigInt(partes[1]);
  const fracao = BigInt((partes[2] || '').padEnd(6, '0') || '0');
  const micros = inteiro * 1_000_000n + fracao;
  if ((!permitirZero && micros <= 0n) || (permitirZero && micros < 0n)) {
    throw erro(permitirZero ? `${campo} não pode ser negativo.` : `${campo} deve ser maior que zero.`);
  }
  if (micros > BigInt(MAX_QUANTIDADE_MICROS)) throw erro(`${campo} excede o limite permitido.`);
  return Number(micros);
}

function decimal(micros) {
  return Number(micros || 0) / 1_000_000;
}

function formatarCodigo(prefixo, codigo) {
  return `${prefixo}${String(codigo).padStart(6, '0')}`;
}

function traduzirErroUnicidade(e, mensagem) {
  if (String(e?.code || '').startsWith('SQLITE_CONSTRAINT')) throw erro(mensagem, 409);
  throw e;
}

function normalizarBarcode(valor) {
  const codigo = texto(valor, 64, 'o código de barras');
  if (codigo && !/^\d+$/.test(codigo)) throw erro('O código de barras deve conter apenas números.');
  return codigo;
}

function normalizarData(valor, fimDoDia = false) {
  const entrada = String(valor || '').trim();
  if (!entrada) return null;
  const m = entrada.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const ano = Number(m[1]);
    const mes = Number(m[2]) - 1;
    const dia = Number(m[3]);
    const d = fimDoDia ? new Date(ano, mes, dia, 23, 59, 59, 999) : new Date(ano, mes, dia, 0, 0, 0, 0);
    if (d.getFullYear() !== ano || d.getMonth() !== mes || d.getDate() !== dia) throw erro('Informe uma data válida.');
    return d.toISOString();
  }
  const d = new Date(entrada);
  if (Number.isNaN(d.getTime())) throw erro('Informe uma data válida.');
  return d.toISOString();
}

const SQL_SALDO = `COALESCE((SELECT SUM(m.quantidade_micros * m.efeito)
  FROM movimentacoes_estoque m
  WHERE m.produto_id = p.id AND m.unidade_medida = p.unidade_medida), 0)`;

const SQL_PRODUTO = `SELECT p.id, p.codigo AS codigoNumero, printf('PROD%06d', p.codigo) AS codigo,
  p.nome, p.descricao, p.categoria_id AS categoriaId, cp.nome AS categoria,
  p.unidade_medida AS unidadeMedida, p.marca, p.modelo, p.codigo_barras AS codigoBarras,
  p.status, p.criado_em AS criadoEm, p.atualizado_em AS atualizadoEm,
  ${SQL_SALDO} AS estoqueMicros,
  (SELECT COUNT(*) FROM movimentacoes_estoque mc WHERE mc.produto_id = p.id) AS movimentacoesCount
  FROM produtos p LEFT JOIN categorias_produtos cp ON cp.id = p.categoria_id`;

function produtoPublico(row) {
  if (!row) return null;
  return {
    id: row.id,
    codigo: row.codigo,
    nome: row.nome,
    descricao: row.descricao,
    categoriaId: row.categoriaId,
    categoria: row.categoria,
    unidadeMedida: row.unidadeMedida,
    marca: row.marca,
    modelo: row.modelo,
    codigoBarras: row.codigoBarras,
    status: row.status,
    estoqueAtual: decimal(row.estoqueMicros),
    movimentacoesCount: Number(row.movimentacoesCount || 0),
    criadoEm: row.criadoEm,
    atualizadoEm: row.atualizadoEm,
  };
}

async function obterProdutoLinha(id) {
  return get(`${SQL_PRODUTO} WHERE p.id = ? LIMIT 1`, [id]);
}

async function saldoProduto(produtoId, unidade) {
  const row = await get(`SELECT COALESCE(SUM(quantidade_micros * efeito), 0) AS saldo
    FROM movimentacoes_estoque WHERE produto_id = ? AND unidade_medida = ?`, [produtoId, unidade]);
  const saldo = Number(row?.saldo || 0);
  if (!Number.isSafeInteger(saldo) || saldo < 0) throw erro('O saldo armazenado do produto está inconsistente. Verifique o histórico antes de movimentar.', 409);
  return saldo;
}

async function validarCategoria(categoriaId, { aceitarInativa = false } = {}) {
  const id = String(categoriaId || '').trim();
  if (!id) return null;
  const categoria = await get('SELECT id, status FROM categorias_produtos WHERE id = ? LIMIT 1', [id]);
  if (!categoria) throw erro('Categoria não encontrada.', 404);
  if (!aceitarInativa && categoria.status !== 'ATIVA') throw erro('Selecione uma categoria ativa.', 409);
  return id;
}

function calcularHash(valor) {
  return crypto.createHash('sha256').update(JSON.stringify(valor)).digest('hex');
}

function normalizarOperacaoId(valor) {
  const id = String(valor || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw erro('Identificador da operação inválido. Atualize a tela e tente novamente.');
  }
  return id.toLowerCase();
}

async function saldoNoLocalInterno(produtoId, unidade, depositoId = null) {
  const filtroMov = depositoId ? 'deposito_id = ?' : 'deposito_id IS NULL';
  const filtroDestino = depositoId ? 'deposito_destino_id = ?' : 'deposito_destino_id IS NULL';
  const filtroOrigem = depositoId ? 'deposito_origem_id = ?' : 'deposito_origem_id IS NULL';
  const params = [produtoId, unidade, ...(depositoId ? [depositoId] : [])];
  const mov = await get(`SELECT COALESCE(SUM(quantidade_micros * efeito), 0) AS saldo FROM movimentacoes_estoque WHERE produto_id = ? AND unidade_medida = ? AND ${filtroMov}`, params);
  const entradas = await get(`SELECT COALESCE(SUM(quantidade_micros), 0) AS saldo FROM estoque_transferencias WHERE produto_id = ? AND unidade_medida = ? AND ${filtroDestino}`, params);
  const saidas = await get(`SELECT COALESCE(SUM(quantidade_micros), 0) AS saldo FROM estoque_transferencias WHERE produto_id = ? AND unidade_medida = ? AND ${filtroOrigem}`, params);
  const saldo = Number(mov?.saldo || 0) + Number(entradas?.saldo || 0) - Number(saidas?.saldo || 0);
  if (!Number.isSafeInteger(saldo) || saldo < 0) throw erro('O saldo armazenado do produto está inconsistente. Verifique o histórico antes de movimentar.', 409);
  return saldo;
}

async function inserirMovimentacao({ produtoId, tipo, quantidade, unidade, efeito, saldo, motivo, referencia, usuario, operacaoId, hash, depositoId = null }) {
  const id = crypto.randomUUID();
  const criadoEm = new Date().toISOString();
  await run(`INSERT INTO movimentacoes_estoque
    (id, produto_id, tipo, quantidade_micros, unidade_medida, efeito, saldo_resultante_micros,
     motivo, referencia, usuario_id, usuario_nome, operacao_id, payload_hash, criado_em, deposito_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
    id, produtoId, tipo, quantidade, unidade, efeito, saldo, motivo, referencia || null,
    usuario?.id || null, usuario?.nomeExibicao || usuario?.username || null,
    operacaoId || crypto.randomUUID(), hash || calcularHash({ produtoId, tipo, quantidade, unidade, efeito, saldo, motivo, referencia }), criadoEm,
    depositoId,
  ]);
  return { id, produtoId, tipo, quantidade: decimal(quantidade), unidadeMedida: unidade, efeito, saldoResultante: decimal(saldo), motivo, referencia: referencia || null, depositoId, usuario: usuario?.nomeExibicao || usuario?.username || null, criadoEm };
}

export async function listarCategoriasProdutos({ q = '', incluirInativas = true } = {}) {
  const filtros = [];
  const params = [];
  const busca = String(q || '').trim();
  if (busca) {
    filtros.push('(cp.nome LIKE ? OR cp.descricao LIKE ? OR printf(\'CAT%06d\', cp.codigo) LIKE ?)');
    params.push(`%${busca}%`, `%${busca}%`, `%${busca.toUpperCase()}%`);
  }
  if (!incluirInativas) filtros.push("cp.status = 'ATIVA'");
  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const rows = await all(`SELECT cp.id, cp.codigo, printf('CAT%06d', cp.codigo) AS codigoExibicao,
    cp.nome, cp.descricao, cp.centro_custo_id AS centroCustoId, cc.nome AS centroCustoNome,
    cp.status, cp.criado_em AS criadoEm, cp.atualizado_em AS atualizadoEm
    FROM categorias_produtos cp
    LEFT JOIN centros_custo cc ON cc.id = cp.centro_custo_id
    ${where} ORDER BY cp.nome COLLATE NOCASE ASC`, params);
  return rows.map((r) => ({
    id: r.id,
    codigo: r.codigoExibicao,
    codigoNumero: r.codigo,
    nome: r.nome,
    descricao: r.descricao,
    centroCustoId: r.centroCustoId || null,
    centroCustoNome: r.centroCustoNome || null,
    status: r.status,
    criadoEm: r.criadoEm,
    atualizadoEm: r.atualizadoEm,
  }));
}

async function validarCentroCustoCategoria(centroCustoId) {
  const cid = String(centroCustoId || '').trim() || null;
  if (!cid) return null;
  const cc = await get("SELECT id, nome, status FROM centros_custo WHERE id = ? LIMIT 1", [cid]);
  if (!cc) throw erro('Centro de custo não encontrado.', 404);
  if (cc.status !== 'ATIVO') throw erro('Selecione um centro de custo ativo.', 409);
  return cc;
}

export async function criarCategoriaProduto(payload = {}) {
  const { nome, normalizado } = nomeCategoria(payload.nome);
  const descricao = texto(payload.descricao, 500, 'a descrição');
  const status = normalizarStatusCategoria(payload.status);
  const cc = await validarCentroCustoCategoria(payload.centroCustoId);
  const codigoRaw = String(payload.codigo ?? '').trim().replace(/^CAT0*/i, '');
  let codigoManual = null;
  if (codigoRaw && !/gerado automaticamente/i.test(codigoRaw)) {
    const n = Number(codigoRaw);
    if (!Number.isInteger(n) || n <= 0 || n > 99999999) {
      throw new AppError('Código da categoria inválido. Informe um número inteiro positivo ou deixe vazio para gerar automaticamente.', 400);
    }
    codigoManual = n;
  }
  const id = crypto.randomUUID();
  const agora = new Date().toISOString();
  try {
    return await withTransaction(async () => {
      let codigoNum = codigoManual;
      if (codigoNum !== null) {
        const dupCod = await get('SELECT id FROM categorias_produtos WHERE codigo = ?', [codigoNum]);
        if (dupCod) throw new AppError(`Já existe uma categoria com o código ${formatarCodigo('CAT', codigoNum)}.`, 409);
        await run('INSERT OR IGNORE INTO categorias_produtos_codigos (id, reservado_em) VALUES (?, ?)', [codigoNum, agora]);
      } else {
        const sequencia = await run('INSERT INTO categorias_produtos_codigos (reservado_em) VALUES (?)', [agora]);
        codigoNum = sequencia.lastID;
      }
      await run(`INSERT INTO categorias_produtos (id, codigo, nome, nome_normalizado, descricao, centro_custo_id, status, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, codigoNum, nome, normalizado, descricao, cc?.id || null, status, agora, agora]);
      return {
        id,
        codigo: formatarCodigo('CAT', codigoNum),
        nome,
        descricao,
        centroCustoId: cc?.id || null,
        centroCustoNome: cc?.nome || null,
        status,
        criadoEm: agora,
        atualizadoEm: agora,
      };
    });
  } catch (e) {
    traduzirErroUnicidade(e, 'Já existe uma categoria com esse nome.');
  }
}

export async function atualizarCategoriaProduto(idCategoria, payload = {}) {
  const id = String(idCategoria || '').trim();
  if (!id) throw erro('ID da categoria é obrigatório.');
  const { nome, normalizado } = nomeCategoria(payload.nome);
  const descricao = texto(payload.descricao, 500, 'a descrição');
  const status = normalizarStatusCategoria(payload.status);
  const atual = await get('SELECT id, centro_custo_id FROM categorias_produtos WHERE id = ?', [id]);
  if (!atual) throw erro('Categoria não encontrada.', 404);
  const centroIdInput = payload.centroCustoId !== undefined ? payload.centroCustoId : atual.centro_custo_id;
  const cc = await validarCentroCustoCategoria(centroIdInput);
  try {
    const agora = new Date().toISOString();
    await run(`UPDATE categorias_produtos SET nome = ?, nome_normalizado = ?, descricao = ?, centro_custo_id = ?, status = ?, atualizado_em = ? WHERE id = ?`, [
      nome, normalizado, descricao, cc?.id || null, status, agora, id,
    ]);
    return {
      id,
      nome,
      descricao,
      centroCustoId: cc?.id || null,
      centroCustoNome: cc?.nome || null,
      status,
      atualizadoEm: agora,
    };
  } catch (e) {
    traduzirErroUnicidade(e, 'Já existe outra categoria com esse nome.');
  }
}

function dadosProduto(payload = {}) {
  const nome = texto(payload.nome, 180, 'o nome do produto', true);
  const descricao = texto(payload.descricao, 1000, 'a descrição');
  const categoriaId = String(payload.categoriaId || '').trim() || null;
  const unidadeMedida = normalizarUnidade(payload.unidadeMedida);
  const marca = texto(payload.marca, 120, 'a marca');
  const modelo = texto(payload.modelo, 120, 'o modelo ou referência');
  const codigoBarras = normalizarBarcode(payload.codigoBarras);
  const status = normalizarStatusProduto(payload.status);
  return { nome, descricao, categoriaId, unidadeMedida, marca, modelo, codigoBarras, status };
}

export async function criarProduto(payload = {}, usuario = null) {
  const dados = dadosProduto(payload);
  const operacaoId = normalizarOperacaoId(payload.operacaoId);
  const saldoInicial = quantidadeMicros(payload.saldoInicial ?? '0', { campo: 'o saldo inicial', permitirZero: true });
  if (dados.status === 'INATIVO' && saldoInicial > 0) throw erro('Produto inativo não pode receber saldo inicial. Ative o produto para cadastrar o estoque.');
  const hash = calcularHash({ ...dados, saldoInicial });
  const id = crypto.randomUUID();
  const agora = new Date().toISOString();
  try {
    return await withTransaction(async () => {
      const repeticao = await get('SELECT id, payload_hash FROM produtos WHERE operacao_criacao_id = ?', [operacaoId]);
      if (repeticao) {
        if (repeticao.payload_hash !== hash) throw erro('Este identificador já foi usado em outro cadastro.', 409);
        return produtoPublico(await obterProdutoLinha(repeticao.id));
      }
      await validarCategoria(dados.categoriaId);
      const sequencia = await run('INSERT INTO produtos_codigos (reservado_em) VALUES (?)', [agora]);
      await run(`INSERT INTO produtos
        (id, codigo, nome, descricao, categoria_id, unidade_medida, marca, modelo, codigo_barras, status,
         operacao_criacao_id, payload_hash, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        id, sequencia.lastID, dados.nome, dados.descricao, dados.categoriaId, dados.unidadeMedida,
        dados.marca, dados.modelo, dados.codigoBarras, dados.status, operacaoId, hash, agora, agora,
      ]);
      if (saldoInicial > 0) {
        await inserirMovimentacao({ produtoId: id, tipo: 'SALDO_INICIAL', quantidade: saldoInicial, unidade: dados.unidadeMedida, efeito: 1, saldo: saldoInicial, motivo: 'Saldo inicial informado no cadastro do produto.', usuario, operacaoId, hash });
      }
      return produtoPublico(await obterProdutoLinha(id));
    });
  } catch (e) {
    traduzirErroUnicidade(e, 'Código de barras já utilizado por outro produto ativo ou cadastro duplicado.');
  }
}

export async function listarProdutos({ q = '', categoriaId = '', status = 'TODOS', estoqueZero = false, pagina = 1, limite = 20 } = {}) {
  const page = Math.min(Math.max(Number.parseInt(pagina, 10) || 1, 1), 1000000);
  const perPage = Math.min(Math.max(Number.parseInt(limite, 10) || 20, 1), 100);
  const filtros = [];
  const params = [];
  const busca = String(q || '').trim();
  if (busca) {
    filtros.push(`(p.nome LIKE ? OR p.descricao LIKE ? OR p.marca LIKE ? OR p.modelo LIKE ? OR p.codigo_barras LIKE ? OR printf('PROD%06d', p.codigo) LIKE ?)`);
    params.push(...Array(5).fill(`%${busca}%`), `%${busca.toUpperCase()}%`);
  }
  const categoria = String(categoriaId || '').trim();
  if (categoria) { filtros.push('p.categoria_id = ?'); params.push(categoria); }
  const statusFiltro = String(status || 'TODOS').trim().toUpperCase();
  if (!['TODOS', 'ATIVO', 'INATIVO'].includes(statusFiltro)) throw erro('Filtro de status inválido.');
  if (statusFiltro !== 'TODOS') { filtros.push('p.status = ?'); params.push(statusFiltro); }
  if (estoqueZero === true || String(estoqueZero).toLowerCase() === 'true' || String(estoqueZero) === '1') filtros.push(`${SQL_SALDO} = 0`);
  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const [rows, totalRow, resumoRow] = await Promise.all([
    all(`${SQL_PRODUTO} ${where} ORDER BY p.codigo DESC LIMIT ? OFFSET ?`, [...params, perPage, (page - 1) * perPage]),
    get(`SELECT COUNT(*) AS total FROM produtos p ${where}`, params),
    get(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN p.status = 'ATIVO' THEN 1 ELSE 0 END) AS ativos,
      SUM(CASE WHEN p.status = 'INATIVO' THEN 1 ELSE 0 END) AS inativos,
      SUM(CASE WHEN ${SQL_SALDO} = 0 THEN 1 ELSE 0 END) AS estoqueZero
      FROM produtos p`),
  ]);
  const total = Number(totalRow?.total || 0);
  return {
    produtos: rows.map(produtoPublico),
    paginacao: { pagina: page, limite: perPage, total, paginas: Math.max(1, Math.ceil(total / perPage)) },
    resumo: { total: Number(resumoRow?.total || 0), ativos: Number(resumoRow?.ativos || 0), inativos: Number(resumoRow?.inativos || 0), estoqueZero: Number(resumoRow?.estoqueZero || 0) },
  };
}

export async function obterProduto(idProduto) {
  const row = await obterProdutoLinha(String(idProduto || '').trim());
  if (!row) throw erro('Produto não encontrado.', 404);
  return produtoPublico(row);
}

export async function atualizarProduto(idProduto, payload = {}, usuario = null) {
  const id = String(idProduto || '').trim();
  if (!id) throw erro('ID do produto é obrigatório.');
  const dados = dadosProduto(payload);
  const agora = new Date().toISOString();
  try {
    return await withTransaction(async () => {
      const atual = await obterProdutoLinha(id);
      if (!atual) throw erro('Produto não encontrado.', 404);
      const categoriaMudou = dados.categoriaId !== atual.categoriaId;
      if (categoriaMudou && dados.categoriaId) await validarCategoria(dados.categoriaId);
      const unidadeMudou = dados.unidadeMedida !== atual.unidadeMedida;
      if (unidadeMudou && Number(atual.movimentacoesCount) > 0) {
        if (atual.status !== 'ATIVO') throw erro('Ative o produto antes de ajustar seu estoque e trocar a unidade.', 409);
        if (payload.confirmarAjusteUnidade !== true) throw erro('O produto tem histórico de estoque. Confirme o ajuste controlado para trocar a unidade.', 409);
        const motivoUnidade = texto(payload.motivoAlteracaoUnidade, 500, 'o motivo da alteração de unidade', true);
        const saldoNovo = quantidadeMicros(payload.saldoNovaUnidade ?? '0', { campo: 'o saldo desejado na nova unidade', permitirZero: true });
        const saldoAntigo = await saldoProduto(id, atual.unidadeMedida);
        const referencia = `ALTERACAO_UNIDADE:${atual.unidadeMedida}->${dados.unidadeMedida}`;
        if (saldoAntigo > 0) {
          await inserirMovimentacao({ produtoId: id, tipo: 'AJUSTE', quantidade: saldoAntigo, unidade: atual.unidadeMedida, efeito: -1, saldo: 0, motivo: `Zeragem da unidade anterior. ${motivoUnidade}`, referencia, usuario });
        }
        await run(`UPDATE produtos SET nome=?, descricao=?, categoria_id=?, unidade_medida=?, marca=?, modelo=?, codigo_barras=?, status=?, atualizado_em=? WHERE id=?`, [
          dados.nome, dados.descricao, dados.categoriaId, dados.unidadeMedida, dados.marca, dados.modelo, dados.codigoBarras, dados.status, agora, id,
        ]);
        if (saldoNovo > 0) {
          await inserirMovimentacao({ produtoId: id, tipo: 'AJUSTE', quantidade: saldoNovo, unidade: dados.unidadeMedida, efeito: 1, saldo: saldoNovo, motivo: `Saldo definido na nova unidade. ${motivoUnidade}`, referencia, usuario });
        }
        await run(`INSERT INTO produtos_historico_unidade
          (id, produto_id, unidade_anterior, unidade_nova, saldo_anterior_micros, saldo_novo_micros,
           motivo, usuario_id, usuario_nome, operacao_id, criado_em)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          crypto.randomUUID(), id, atual.unidadeMedida, dados.unidadeMedida, saldoAntigo, saldoNovo,
          motivoUnidade, usuario?.id || null, usuario?.nomeExibicao || usuario?.username || null,
          crypto.randomUUID(), agora,
        ]);
      } else {
        await run(`UPDATE produtos SET nome=?, descricao=?, categoria_id=?, unidade_medida=?, marca=?, modelo=?, codigo_barras=?, status=?, atualizado_em=? WHERE id=?`, [
          dados.nome, dados.descricao, dados.categoriaId, dados.unidadeMedida, dados.marca, dados.modelo, dados.codigoBarras, dados.status, agora, id,
        ]);
      }
      return produtoPublico(await obterProdutoLinha(id));
    });
  } catch (e) {
    traduzirErroUnicidade(e, 'Código de barras já utilizado por outro produto ativo.');
  }
}

export async function listarMovimentacoesEstoque(idProduto, { dataInicial = '', dataFinal = '', tipo = 'TODOS', pagina = 1, limite = 50 } = {}) {
  const id = String(idProduto || '').trim();
  if (!await get('SELECT id FROM produtos WHERE id = ?', [id])) throw erro('Produto não encontrado.', 404);
  const page = Math.min(Math.max(Number.parseInt(pagina, 10) || 1, 1), 1000000);
  const perPage = Math.min(Math.max(Number.parseInt(limite, 10) || 50, 1), 200);
  const filtros = ['produto_id = ?'];
  const params = [id];
  const dtIni = normalizarData(dataInicial, false);
  const dtFim = normalizarData(dataFinal, true);
  if (dtIni) { filtros.push('datetime(criado_em) >= datetime(?)'); params.push(dtIni); }
  if (dtFim) { filtros.push('datetime(criado_em) <= datetime(?)'); params.push(dtFim); }
  const tipoFiltro = String(tipo || 'TODOS').trim().toUpperCase();
  if (!['TODOS', 'SALDO_INICIAL', 'ENTRADA', 'SAIDA', 'AJUSTE', 'ALTERACAO_UNIDADE'].includes(tipoFiltro)) throw erro('Filtro de tipo de movimentação inválido.');
  const whereMov = [...filtros];
  const paramsMov = [...params];
  if (tipoFiltro === 'ALTERACAO_UNIDADE') whereMov.push('1 = 0');
  else if (tipoFiltro !== 'TODOS') { whereMov.push('tipo = ?'); paramsMov.push(tipoFiltro); }
  const whereUnidade = [...filtros];
  const paramsUnidade = [...params];
  if (!['TODOS', 'ALTERACAO_UNIDADE'].includes(tipoFiltro)) whereUnidade.push('1 = 0');
  const whereMovSql = `WHERE ${whereMov.join(' AND ')}`;
  const whereUnidadeSql = `WHERE ${whereUnidade.join(' AND ')}`;
  const [rows, totalRow] = await Promise.all([
    all(`SELECT * FROM (
      SELECT id, tipo, quantidade_micros, unidade_medida, efeito, saldo_resultante_micros,
        motivo, referencia, usuario_nome, criado_em FROM movimentacoes_estoque ${whereMovSql}
      UNION ALL
      SELECT id, 'ALTERACAO_UNIDADE' AS tipo, NULL AS quantidade_micros, unidade_nova AS unidade_medida,
        1 AS efeito, saldo_novo_micros AS saldo_resultante_micros, motivo,
        unidade_anterior || ' -> ' || unidade_nova AS referencia, usuario_nome, criado_em
        FROM produtos_historico_unidade ${whereUnidadeSql}
    ) ORDER BY datetime(criado_em) DESC, id DESC LIMIT ? OFFSET ?`, [...paramsMov, ...paramsUnidade, perPage, (page - 1) * perPage]),
    get(`SELECT SUM(total) AS total FROM (
      SELECT COUNT(*) AS total FROM movimentacoes_estoque ${whereMovSql}
      UNION ALL
      SELECT COUNT(*) AS total FROM produtos_historico_unidade ${whereUnidadeSql}
    )`, [...paramsMov, ...paramsUnidade]),
  ]);
  const total = Number(totalRow?.total || 0);
  return {
    movimentacoes: rows.map((r) => ({
      id: r.id, tipo: r.tipo, quantidade: r.quantidade_micros === null ? null : decimal(r.quantidade_micros), unidadeMedida: r.unidade_medida,
      efeito: Number(r.efeito), saldoResultante: decimal(r.saldo_resultante_micros), motivo: r.motivo,
      referencia: r.referencia, usuario: r.usuario_nome, criadoEm: r.criado_em,
    })),
    paginacao: { pagina: page, limite: perPage, total, paginas: Math.max(1, Math.ceil(total / perPage)) },
  };
}
