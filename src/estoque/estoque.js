import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { verificarPeriodoFiscalAberto } from '../fiscal/spedFiscal.js';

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

function quantidadeMicros(valor, { campo = 'a quantidade', permitirZero = false } = {}) {
  const entrada = String(valor ?? '').trim().replace(',', '.');
  const partes = entrada.match(/^(\d+)(?:\.(\d{1,6}))?$/);
  if (!partes) throw erro(`Informe ${campo} com até seis casas decimais.`);
  const micros = BigInt(partes[1]) * 1_000_000n + BigInt((partes[2] || '').padEnd(6, '0') || '0');
  if ((!permitirZero && micros <= 0n) || (permitirZero && micros < 0n)) {
    throw erro(permitirZero ? `${campo} não pode ser negativo.` : `${campo} deve ser maior que zero.`);
  }
  if (micros > BigInt(MAX_QUANTIDADE_MICROS)) throw erro(`${campo} excede o limite permitido.`);
  return Number(micros);
}

function operacaoIdValido(valor) {
  const id = String(valor || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw erro('Identificador da operação inválido. Atualize a tela e tente novamente.');
  }
  return id.toLowerCase();
}

function calcularHash(valor) {
  return crypto.createHash('sha256').update(JSON.stringify(valor)).digest('hex');
}

function decimal(micros) {
  return Number(micros || 0) / 1_000_000;
}

function normalizarDataFiltro(valor, fimDoDia = false) {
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

function normalizarDataMovimentacao(valor) {
  const entrada = String(valor || '').trim();
  if (!entrada) return null;
  const m = entrada.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const ano = Number(m[1]);
    const mes = Number(m[2]) - 1;
    const dia = Number(m[3]);
    const d = new Date(ano, mes, dia, 12, 0, 0, 0);
    if (d.getFullYear() !== ano || d.getMonth() !== mes || d.getDate() !== dia) throw erro('Informe uma data de movimentação válida.');
    return entrada;
  }
  const d = new Date(entrada);
  if (Number.isNaN(d.getTime())) throw erro('Informe uma data de movimentação válida.');
  return d.toISOString().slice(0, 10);
}

function nomeDeposito(valor) {
  const nome = texto(valor, 120, 'o nome do depósito', true);
  return { nome, normalizado: nome.normalize('NFC').toLocaleLowerCase('pt-BR') };
}

/* ==================== DEPÓSITOS ==================== */

export async function listarDepositos({ incluirInativos = true, q = '' } = {}) {
  const filtros = [];
  const params = [];
  if (!incluirInativos) filtros.push("status = 'ATIVO'");
  const busca = String(q || '').trim();
  if (busca) {
    filtros.push("(nome LIKE ? OR COALESCE(descricao, '') LIKE ? OR COALESCE(responsavel, '') LIKE ? OR printf('DEP%06d', codigo) LIKE ?)");
    params.push(`%${busca}%`, `%${busca}%`, `%${busca}%`, `%${busca.toUpperCase()}%`);
  }
  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const rows = await all(`SELECT id, codigo, nome, descricao, responsavel, observacoes, status, criado_em AS criadoEm, atualizado_em AS atualizadoEm
    FROM depositos ${where} ORDER BY status, nome COLLATE NOCASE`, params);
  return rows.map((row) => ({ ...row, codigo: `DEP${String(row.codigo).padStart(6, '0')}` }));
}

export async function criarDeposito(payload = {}, usuario = null) {
  const { nome, normalizado } = nomeDeposito(payload.nome);
  const descricao = texto(payload.descricao, 500, 'a descrição');
  const responsavel = texto(payload.responsavel, 120, 'o responsável');
  const observacoes = texto(payload.observacoes, 1000, 'as observações');
  const agora = new Date().toISOString();
  try {
    return await withTransaction(async () => {
      const codigo = await run('INSERT INTO depositos_codigos (reservado_em) VALUES (?)', [agora]);
      const id = crypto.randomUUID();
      await run(`INSERT INTO depositos (id, codigo, nome, nome_normalizado, descricao, responsavel, observacoes, status, criado_por, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'ATIVO', ?, ?, ?)`,
      [id, codigo.lastID, nome, normalizado, descricao, responsavel, observacoes, usuario?.id || null, agora, agora]);
      return (await listarDepositos()).find((deposito) => deposito.id === id);
    });
  } catch (e) {
    if (String(e?.code || '').startsWith('SQLITE_CONSTRAINT')) throw erro('Já existe um depósito com esse nome.', 409);
    throw e;
  }
}

export async function atualizarDeposito(idDeposito, payload = {}) {
  const id = String(idDeposito || '').trim();
  const atual = await get('SELECT id FROM depositos WHERE id = ?', [id]);
  if (!atual) throw erro('Depósito não encontrado.', 404);
  const { nome, normalizado } = nomeDeposito(payload.nome);
  const descricao = texto(payload.descricao, 500, 'a descrição');
  const responsavel = texto(payload.responsavel, 120, 'o responsável');
  const observacoes = texto(payload.observacoes, 1000, 'as observações');
  const status = String(payload.status || 'ATIVO').trim().toUpperCase();
  if (!['ATIVO', 'INATIVO'].includes(status)) throw erro('Status de depósito inválido.');
  try {
    await run(`UPDATE depositos SET nome=?, nome_normalizado=?, descricao=?, responsavel=?, observacoes=?, status=?, atualizado_em=? WHERE id=?`,
      [nome, normalizado, descricao, responsavel, observacoes, status, new Date().toISOString(), id]);
  } catch (e) {
    if (String(e?.code || '').startsWith('SQLITE_CONSTRAINT')) throw erro('Já existe um depósito com esse nome.', 409);
    throw e;
  }
  return (await listarDepositos()).find((deposito) => deposito.id === id);
}

export async function excluirDeposito(idDeposito) {
  const id = String(idDeposito || '').trim();
  const atual = await get('SELECT id FROM depositos WHERE id = ?', [id]);
  if (!atual) throw erro('Depósito não encontrado.', 404);
  const [mov, transf, param, inv, rec] = await Promise.all([
    get('SELECT 1 AS ok FROM movimentacoes_estoque WHERE deposito_id = ? LIMIT 1', [id]),
    get('SELECT 1 AS ok FROM estoque_transferencias WHERE deposito_origem_id = ? OR deposito_destino_id = ? LIMIT 1', [id, id]),
    get('SELECT 1 AS ok FROM estoque_parametros WHERE deposito_id = ? LIMIT 1', [id]),
    get('SELECT 1 AS ok FROM estoque_inventarios WHERE deposito_id = ? LIMIT 1', [id]),
    get('SELECT 1 AS ok FROM recebimentos_compra WHERE deposito_id = ? LIMIT 1', [id]),
  ]);
  if (mov || transf || param || inv || rec) {
    throw erro('Não é possível excluir um depósito que possui movimentações ou vínculos no sistema. Utilize a opção Inativar.', 409);
  }
  await run('DELETE FROM depositos WHERE id = ?', [id]);
  return { excluido: true, id };
}

/* ==================== MOTIVOS DE MOVIMENTAÇÃO ==================== */

export async function listarMotivosMovimentacao({ tipo = '', incluirInativos = true, q = '' } = {}) {
  const filtros = [];
  const params = [];
  const tipoFiltro = String(tipo || '').trim().toUpperCase();
  if (tipoFiltro && tipoFiltro !== 'TODOS') {
    if (!['ENTRADA', 'SAIDA', 'AJUSTE'].includes(tipoFiltro)) throw erro('Tipo de motivo inválido.');
    filtros.push('tipo = ?');
    params.push(tipoFiltro);
  }
  if (!incluirInativos) filtros.push("status = 'ATIVO'");
  const busca = String(q || '').trim();
  if (busca) {
    filtros.push("(descricao LIKE ? OR printf('MOT%06d', codigo) LIKE ?)");
    params.push(`%${busca}%`, `%${busca.toUpperCase()}%`);
  }
  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const rows = await all(
    `SELECT id, codigo, descricao, tipo, status, criado_em AS criadoEm, atualizado_em AS atualizadoEm
     FROM motivos_movimentacao ${where} ORDER BY status, tipo, descricao COLLATE NOCASE`,
    params
  );
  return rows.map((row) => ({ ...row, codigo: `MOT${String(row.codigo).padStart(6, '0')}` }));
}

export async function criarMotivoMovimentacao(payload = {}) {
  const descricao = texto(payload.descricao, 160, 'a descrição do motivo', true);
  const normalizada = descricao.normalize('NFC').toLocaleLowerCase('pt-BR');
  const tipo = String(payload.tipo || '').trim().toUpperCase();
  if (!['ENTRADA', 'SAIDA', 'AJUSTE'].includes(tipo)) throw erro('Selecione um tipo válido (Entrada, Saída ou Ajuste).');
  const status = String(payload.status || 'ATIVO').trim().toUpperCase();
  if (!['ATIVO', 'INATIVO'].includes(status)) throw erro('Status de motivo inválido.');
  const agora = new Date().toISOString();
  try {
    return await withTransaction(async () => {
      const cod = await run('INSERT INTO motivos_movimentacao_codigos (reservado_em) VALUES (?)', [agora]);
      const id = crypto.randomUUID();
      await run(
        `INSERT INTO motivos_movimentacao (id, codigo, descricao, descricao_normalizada, tipo, status, criado_em, atualizado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, cod.lastID, descricao, normalizada, tipo, status, agora, agora]
      );
      return (await listarMotivosMovimentacao()).find((m) => m.id === id);
    });
  } catch (e) {
    if (String(e?.code || '').startsWith('SQLITE_CONSTRAINT')) throw erro('Já existe um motivo com essa descrição para este tipo.', 409);
    throw e;
  }
}

export async function atualizarMotivoMovimentacao(idMotivo, payload = {}) {
  const id = String(idMotivo || '').trim();
  const atual = await get('SELECT * FROM motivos_movimentacao WHERE id = ?', [id]);
  if (!atual) throw erro('Motivo não encontrado.', 404);
  const descricao = texto(payload.descricao, 160, 'a descrição do motivo', true);
  const normalizada = descricao.normalize('NFC').toLocaleLowerCase('pt-BR');
  const tipo = String(payload.tipo || atual.tipo).trim().toUpperCase();
  if (!['ENTRADA', 'SAIDA', 'AJUSTE'].includes(tipo)) throw erro('Tipo de motivo inválido.');
  const status = String(payload.status || atual.status).trim().toUpperCase();
  if (!['ATIVO', 'INATIVO'].includes(status)) throw erro('Status de motivo inválido.');
  try {
    await run(
      `UPDATE motivos_movimentacao SET descricao=?, descricao_normalizada=?, tipo=?, status=?, atualizado_em=? WHERE id=?`,
      [descricao, normalizada, tipo, status, new Date().toISOString(), id]
    );
  } catch (e) {
    if (String(e?.code || '').startsWith('SQLITE_CONSTRAINT')) throw erro('Já existe um motivo com essa descrição para este tipo.', 409);
    throw e;
  }
  return (await listarMotivosMovimentacao()).find((m) => m.id === id);
}

/* ==================== PARÂMETROS DE ESTOQUE (PRODUTO + DEPÓSITO) ==================== */

function validarValoresParametro(payload) {
  const estoqueMinimo = quantidadeMicros(payload.estoqueMinimo ?? 0, { campo: 'o estoque mínimo', permitirZero: true });
  const pontoReposicao = quantidadeMicros(payload.pontoReposicao ?? 0, { campo: 'o ponto de reposição', permitirZero: true });
  const estoqueMaximoBruto = payload.estoqueMaximo === '' || payload.estoqueMaximo === null || payload.estoqueMaximo === undefined
    ? null
    : quantidadeMicros(payload.estoqueMaximo, { campo: 'o estoque máximo', permitirZero: true });
  if (pontoReposicao < estoqueMinimo) {
    throw erro('O ponto de reposição não pode ser menor que o estoque mínimo.');
  }
  if (estoqueMaximoBruto !== null && estoqueMaximoBruto < estoqueMinimo) {
    throw erro('O estoque máximo não pode ser menor que o estoque mínimo.');
  }
  if (estoqueMaximoBruto !== null && estoqueMaximoBruto < pontoReposicao) {
    throw erro('O estoque máximo não pode ser menor que o ponto de reposição.');
  }
  return { estoqueMinimo, pontoReposicao, estoqueMaximo: estoqueMaximoBruto };
}

export async function listarParametrosEstoque({ q = '', depositoId = '', status = 'TODOS' } = {}) {
  const filtros = [];
  const params = [];
  const busca = String(q || '').trim();
  if (busca) {
    filtros.push("(p.nome LIKE ? OR COALESCE(p.marca,'') LIKE ? OR COALESCE(p.modelo,'') LIKE ? OR printf('PROD%06d', p.codigo) LIKE ?)");
    params.push(`%${busca}%`, `%${busca}%`, `%${busca}%`, `%${busca.toUpperCase()}%`);
  }
  const dep = String(depositoId || '').trim();
  if (dep) {
    filtros.push('ep.deposito_id = ?');
    params.push(dep);
  }
  const st = String(status || 'TODOS').trim().toUpperCase();
  if (!['TODOS', 'ATIVO', 'INATIVO'].includes(st)) throw erro('Status de parâmetro inválido.');
  if (st !== 'TODOS') {
    filtros.push('ep.status = ?');
    params.push(st);
  }
  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const rows = await all(
    `SELECT ep.id, ep.produto_id AS produtoId, printf('PROD%06d', p.codigo) AS produtoCodigo,
       p.nome AS produtoNome, p.marca, p.modelo, p.unidade_medida AS unidadeMedida,
       ep.deposito_id AS depositoId, printf('DEP%06d', d.codigo) AS depositoCodigo, d.nome AS depositoNome,
       ep.estoque_minimo_micros AS estoqueMinimoMicros, ep.ponto_reposicao_micros AS pontoReposicaoMicros,
       ep.estoque_maximo_micros AS estoqueMaximoMicros, ep.status, ep.criado_em AS criadoEm, ep.atualizado_em AS atualizadoEm
     FROM estoque_parametros ep
     JOIN produtos p ON p.id = ep.produto_id
     JOIN depositos d ON d.id = ep.deposito_id
     ${where}
     ORDER BY p.nome COLLATE NOCASE, d.nome COLLATE NOCASE`,
    params
  );
  return rows.map((r) => ({
    ...r,
    estoqueMinimo: decimal(r.estoqueMinimoMicros),
    pontoReposicao: decimal(r.pontoReposicaoMicros),
    estoqueMaximo: r.estoqueMaximoMicros === null ? null : decimal(r.estoqueMaximoMicros),
  }));
}

export async function criarParametroEstoque(payload = {}) {
  const produtoId = String(payload.produtoId || '').trim();
  const depositoId = String(payload.depositoId || '').trim();
  if (!produtoId) throw erro('Selecione um produto.');
  if (!depositoId) throw erro('Selecione um depósito.');
  const produto = await get('SELECT id, status FROM produtos WHERE id = ? LIMIT 1', [produtoId]);
  if (!produto) throw erro('Produto não encontrado.', 404);
  if (produto.status !== 'ATIVO') throw erro('Selecione um produto ativo.', 409);
  const deposito = await get('SELECT id, status FROM depositos WHERE id = ? LIMIT 1', [depositoId]);
  if (!deposito) throw erro('Depósito não encontrado.', 404);
  if (deposito.status !== 'ATIVO') throw erro('Selecione um depósito ativo.', 409);
  const { estoqueMinimo, pontoReposicao, estoqueMaximo } = validarValoresParametro(payload);
  const status = String(payload.status || 'ATIVO').trim().toUpperCase();
  if (!['ATIVO', 'INATIVO'].includes(status)) throw erro('Status de parâmetro inválido.');
  const id = crypto.randomUUID();
  const agora = new Date().toISOString();
  try {
    await run(
      `INSERT INTO estoque_parametros
       (id, produto_id, deposito_id, estoque_minimo_micros, ponto_reposicao_micros, estoque_maximo_micros, status, criado_em, atualizado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, produtoId, depositoId, estoqueMinimo, pontoReposicao, estoqueMaximo, status, agora, agora]
    );
  } catch (e) {
    if (String(e?.code || '').startsWith('SQLITE_CONSTRAINT')) throw erro('Já existe um parâmetro cadastrado para este produto neste depósito.', 409);
    throw e;
  }
  return (await listarParametrosEstoque()).find((item) => item.id === id);
}

export async function atualizarParametroEstoque(idParametro, payload = {}) {
  const id = String(idParametro || '').trim();
  const atual = await get('SELECT * FROM estoque_parametros WHERE id = ? LIMIT 1', [id]);
  if (!atual) throw erro('Parâmetro de estoque não encontrado.', 404);
  const { estoqueMinimo, pontoReposicao, estoqueMaximo } = validarValoresParametro(payload);
  const status = String(payload.status || atual.status).trim().toUpperCase();
  if (!['ATIVO', 'INATIVO'].includes(status)) throw erro('Status de parâmetro inválido.');
  await run(
    `UPDATE estoque_parametros
     SET estoque_minimo_micros = ?, ponto_reposicao_micros = ?, estoque_maximo_micros = ?, status = ?, atualizado_em = ?
     WHERE id = ?`,
    [estoqueMinimo, pontoReposicao, estoqueMaximo, status, new Date().toISOString(), id]
  );
  return (await listarParametrosEstoque()).find((item) => item.id === id);
}

export async function excluirParametroEstoque(idParametro) {
  const id = String(idParametro || '').trim();
  const atual = await get('SELECT id FROM estoque_parametros WHERE id = ? LIMIT 1', [id]);
  if (!atual) throw erro('Parâmetro de estoque não encontrado.', 404);
  await run('DELETE FROM estoque_parametros WHERE id = ?', [id]);
  return { excluido: true, id };
}

/* ==================== SALDOS E MOVIMENTAÇÕES ==================== */

export async function saldoProdutoTotal(produtoId, unidade) {
  const row = await get(
    `SELECT COALESCE(SUM(quantidade_micros * efeito), 0) AS saldo
     FROM movimentacoes_estoque WHERE produto_id = ? AND unidade_medida = ?`,
    [produtoId, unidade]
  );
  const saldo = Number(row?.saldo || 0);
  if (!Number.isSafeInteger(saldo) || saldo < 0) {
    throw erro('O saldo armazenado do produto está inconsistente. Verifique o histórico antes de movimentar.', 409);
  }
  return saldo;
}

export async function saldoNoLocal(produtoId, unidade, depositoId = null) {
  const filtroMov = depositoId ? 'deposito_id = ?' : 'deposito_id IS NULL';
  const filtroDestino = depositoId ? 'deposito_destino_id = ?' : 'deposito_destino_id IS NULL';
  const filtroOrigem = depositoId ? 'deposito_origem_id = ?' : 'deposito_origem_id IS NULL';
  const params = [produtoId, unidade, ...(depositoId ? [depositoId] : [])];
  const mov = await get(`SELECT COALESCE(SUM(quantidade_micros * efeito), 0) AS saldo FROM movimentacoes_estoque WHERE produto_id = ? AND unidade_medida = ? AND ${filtroMov}`, params);
  const entradas = await get(`SELECT COALESCE(SUM(quantidade_micros), 0) AS saldo FROM estoque_transferencias WHERE produto_id = ? AND unidade_medida = ? AND ${filtroDestino}`, params);
  const saidas = await get(`SELECT COALESCE(SUM(quantidade_micros), 0) AS saldo FROM estoque_transferencias WHERE produto_id = ? AND unidade_medida = ? AND ${filtroOrigem}`, params);
  const saldo = Number(mov?.saldo || 0) + Number(entradas?.saldo || 0) - Number(saidas?.saldo || 0);
  if (!Number.isSafeInteger(saldo) || saldo < 0) {
    throw erro('O saldo armazenado do produto está inconsistente. Verifique o histórico antes de movimentar.', 409);
  }
  return saldo;
}

export async function reservasAtivasProdutoTotal(produtoId, unidade) {
  const row = await get(
    `SELECT COALESCE(SUM(quantidade_micros), 0) AS reservado
     FROM estoque_reservas
     WHERE produto_id = ? AND unidade_medida = ? AND status = 'ATIVA'`,
    [produtoId, unidade]
  );
  return Number(row?.reservado || 0);
}

export async function reservasAtivasNoLocal(produtoId, unidade, depositoId = null) {
  if (!depositoId) return 0;
  const row = await get(
    `SELECT COALESCE(SUM(quantidade_micros), 0) AS reservado
     FROM estoque_reservas
     WHERE produto_id = ? AND unidade_medida = ? AND deposito_id = ? AND status = 'ATIVA'`,
    [produtoId, unidade, depositoId]
  );
  return Number(row?.reservado || 0);
}

export async function saldoDisponivelTotal(produtoId, unidade) {
  const fisico = await saldoProdutoTotal(produtoId, unidade);
  const reservado = await reservasAtivasProdutoTotal(produtoId, unidade);
  return Math.max(0, fisico - reservado);
}

export async function saldoDisponivelNoLocal(produtoId, unidade, depositoId = null) {
  const fisico = await saldoNoLocal(produtoId, unidade, depositoId);
  const reservado = await reservasAtivasNoLocal(produtoId, unidade, depositoId);
  return Math.max(0, fisico - reservado);
}

export async function registrarMovimentacaoEstoque(idProduto, payload = {}, usuario = null, opcoesInternas = {}) {
  const id = String(idProduto || '').trim();
  const tipo = String(payload.tipo || '').trim().toUpperCase();
  if (!['ENTRADA', 'SAIDA', 'AJUSTE'].includes(tipo)) throw erro('Selecione Entrada, Saída ou Ajuste.');

  const motivoId = String(payload.motivoId || '').trim() || null;
  let motivo = texto(payload.motivo, 500, 'o motivo da movimentação', !motivoId);
  if (motivoId) {
    const motRow = await get('SELECT id, descricao, tipo, status FROM motivos_movimentacao WHERE id = ? LIMIT 1', [motivoId]);
    if (!motRow) throw erro('Motivo de movimentação não encontrado.', 404);
    if (motRow.status !== 'ATIVO') throw erro('Selecione um motivo de movimentação ativo.', 409);
    if (motRow.tipo !== tipo) throw erro('O motivo selecionado não corresponde ao tipo de movimentação.', 409);
    motivo = motivo || motRow.descricao;
  }

  const referencia = texto(payload.referencia, 120, 'a referência');
  const observacoes = texto(payload.observacoes, 1000, 'as observações');
  const dataMovimentacao = normalizarDataMovimentacao(payload.dataMovimentacao);
  await verificarPeriodoFiscalAberto(dataMovimentacao);
  const origem = String(payload.origem || 'MANUAL').trim().toUpperCase().slice(0, 40) || 'MANUAL';
  const opId = operacaoIdValido(payload.operacaoId);
  const depositoId = String(payload.depositoId || '').trim() || null;
  const valorInformado = tipo === 'AJUSTE'
    ? quantidadeMicros(payload.saldoDesejado, { campo: 'o saldo desejado', permitirZero: true })
    : quantidadeMicros(payload.quantidade, { campo: 'a quantidade' });

  const hashPayload = depositoId
    ? { produtoId: id, tipo, valorInformado, motivo, referencia, depositoId }
    : { produtoId: id, tipo, valorInformado, motivo, referencia };
  if (motivoId) hashPayload.motivoId = motivoId;
  if (observacoes) hashPayload.observacoes = observacoes;
  if (dataMovimentacao) hashPayload.dataMovimentacao = dataMovimentacao;
  const hash = calcularHash(hashPayload);

  const executar = async () => {
    const existente = await get('SELECT * FROM movimentacoes_estoque WHERE operacao_id = ?', [opId]);
    if (existente) {
      if (existente.payload_hash !== hash || existente.produto_id !== id) {
        throw erro('Este identificador de operação já foi usado com outros dados.', 409);
      }
      const atual = await get(
        `SELECT p.id, printf('PROD%06d', p.codigo) AS codigo, p.nome, p.unidade_medida AS unidadeMedida, p.status,
           COALESCE((SELECT SUM(m.quantidade_micros * m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id = p.id AND m.unidade_medida = p.unidade_medida), 0) AS estoqueMicros
         FROM produtos p WHERE p.id = ? LIMIT 1`,
        [id]
      );
      if (!atual) throw erro('Produto não encontrado.', 404);
      return {
        movimentacao: {
          id: existente.id, produtoId: id, tipo: existente.tipo, quantidade: decimal(existente.quantidade_micros),
          unidadeMedida: existente.unidade_medida, efeito: existente.efeito, saldoResultante: decimal(existente.saldo_resultante_micros),
          motivo: existente.motivo, motivoId: existente.motivo_id || null, referencia: existente.referencia,
          observacoes: existente.observacoes || null, dataMovimentacao: existente.data_movimentacao || existente.criado_em.slice(0, 10),
          origem: existente.origem || 'MANUAL', depositoId: existente.deposito_id || null,
          usuario: existente.usuario_nome, criadoEm: existente.criado_em,
        },
        produto: { ...atual, estoqueAtual: decimal(atual.estoqueMicros) },
        repetida: true,
      };
    }

    const produto = await get('SELECT id, codigo, nome, unidade_medida AS unidadeMedida, status FROM produtos WHERE id = ? LIMIT 1', [id]);
    if (!produto) throw erro('Produto não encontrado.', 404);
    if (produto.status !== 'ATIVO') throw erro('Não é possível movimentar estoque de um produto inativo.', 409);
    if (depositoId) {
      const deposito = await get('SELECT id, status FROM depositos WHERE id = ? LIMIT 1', [depositoId]);
      if (!deposito) throw erro('Depósito não encontrado.', 404);
      if (deposito.status !== 'ATIVO') throw erro('Selecione um depósito ativo.', 409);
    }

    const saldoAtual = await saldoProdutoTotal(id, produto.unidadeMedida);
    const saldoLocal = await saldoNoLocal(id, produto.unidadeMedida, depositoId);
    const reservasTotal = await reservasAtivasProdutoTotal(id, produto.unidadeMedida);
    const reservasLocal = await reservasAtivasNoLocal(id, produto.unidadeMedida, depositoId);
    const consumirReserva = opcoesInternas?.consumirReserva === true;
    let quantidade = valorInformado;
    let efeito = tipo === 'SAIDA' ? -1 : 1;
    let saldoNovo;

    if (tipo === 'AJUSTE' && depositoId) {
      const diferenca = valorInformado - saldoLocal;
      if (diferenca === 0) throw erro('O saldo desejado já é igual ao saldo deste depósito; nenhum ajuste é necessário.');
      if (valorInformado < reservasLocal) {
        throw erro('Este ajuste deixaria o saldo do depósito menor que a quantidade reservada para pedidos.', 409);
      }
      quantidade = Math.abs(diferenca);
      efeito = diferenca > 0 ? 1 : -1;
      saldoNovo = saldoAtual + efeito * quantidade;
      if (saldoNovo < reservasTotal) {
        throw erro('Este ajuste deixaria o estoque total menor que a quantidade reservada para pedidos.', 409);
      }
    } else if (tipo === 'AJUSTE') {
      const diferenca = valorInformado - saldoAtual;
      if (diferenca === 0) throw erro('O saldo desejado já é igual ao saldo atual; nenhum ajuste é necessário.');
      if (saldoLocal + diferenca < 0) throw erro('Este ajuste deixaria o saldo sem depósito negativo. Ajuste o depósito correspondente no módulo de estoque.', 409);
      if (valorInformado < reservasTotal) {
        throw erro('Este ajuste deixaria o estoque total menor que a quantidade reservada para pedidos.', 409);
      }
      quantidade = Math.abs(diferenca);
      efeito = diferenca > 0 ? 1 : -1;
      saldoNovo = valorInformado;
    } else {
      if (tipo === 'SAIDA' && depositoId && quantidade > saldoLocal) throw erro('A saída não pode ser maior que o saldo deste depósito.');
      if (tipo === 'SAIDA' && !depositoId && quantidade > saldoLocal) throw erro('A saída sem depósito não pode ser maior que o saldo que ainda não está em um depósito.');
      if (tipo === 'SAIDA' && quantidade > saldoAtual) throw erro('A saída não pode ser maior que o estoque disponível.');
      if (tipo === 'SAIDA' && !consumirReserva) {
        const disponivelLocal = saldoLocal - reservasLocal;
        const disponivelTotal = saldoAtual - reservasTotal;
        if (quantidade > disponivelLocal) {
          throw erro('A saída excede o saldo disponível neste depósito (parte do estoque está reservada).', 409);
        }
        if (quantidade > disponivelTotal) {
          throw erro('A saída excede o saldo disponível total (parte do estoque está reservada).', 409);
        }
      }
      saldoNovo = saldoAtual + efeito * quantidade;
    }

    if (!Number.isSafeInteger(saldoNovo) || saldoNovo < 0 || saldoNovo > MAX_QUANTIDADE_MICROS) {
      throw erro('A movimentação excede o limite de estoque permitido.');
    }

    const movId = crypto.randomUUID();
    const criadoEm = new Date().toISOString();
    const dataFinal = dataMovimentacao || criadoEm.slice(0, 10);
    const usuarioNome = usuario?.nomeExibicao || usuario?.username || null;
    await run(
      `INSERT INTO movimentacoes_estoque
       (id, produto_id, tipo, quantidade_micros, unidade_medida, efeito, saldo_resultante_micros,
        motivo, referencia, usuario_id, usuario_nome, operacao_id, payload_hash, criado_em,
        deposito_id, data_movimentacao, motivo_id, observacoes, origem)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        movId, id, tipo, quantidade, produto.unidadeMedida, efeito, saldoNovo,
        motivo, referencia, usuario?.id || null, usuarioNome, opId, hash, criadoEm,
        depositoId, dataFinal, motivoId, observacoes, origem,
      ]
    );

    return {
      movimentacao: {
        id: movId, produtoId: id, tipo, quantidade: decimal(quantidade), unidadeMedida: produto.unidadeMedida,
        efeito, saldoResultante: decimal(saldoNovo), motivo, motivoId, referencia, observacoes,
        dataMovimentacao: dataFinal, origem, depositoId, usuario: usuarioNome, criadoEm,
      },
      produto: {
        id: produto.id, codigo: `PROD${String(produto.codigo).padStart(6, '0')}`,
        nome: produto.nome, unidadeMedida: produto.unidadeMedida, status: produto.status,
        estoqueAtual: decimal(saldoNovo),
      },
      repetida: false,
    };
  };

  return withTransaction(executar);
}

/* ==================== POSIÇÃO E INDICADORES ==================== */

function calcularSituacaoEstoque(saldoMicros, minMicros, pontoMicros, maxMicros, temParametro) {
  if (saldoMicros <= 0) return 'SEM_SALDO';
  if (!temParametro) return 'NORMAL';
  if (minMicros > 0 && saldoMicros < minMicros) return 'ABAIXO_MINIMO';
  if (pontoMicros > 0 && saldoMicros <= pontoMicros) return 'PONTO_REPOSICAO';
  if (maxMicros !== null && maxMicros > 0 && saldoMicros > maxMicros) return 'ACIMA_MAXIMO';
  return 'NORMAL';
}

export async function listarPosicaoEstoque({
  q = '', marca = '', modelo = '', depositoId = '', status = 'ATIVO',
  situacao = 'TODAS', saldoFiltro = 'TODOS', pagina = 1, limite = 100,
} = {}) {
  const page = Math.min(Math.max(Number.parseInt(pagina, 10) || 1, 1), 1000000);
  const perPage = Math.min(Math.max(Number.parseInt(limite, 10) || 100, 1), 200);
  const deposito = String(depositoId || '').trim();
  if (deposito && deposito !== 'SEM_DEPOSITO' && !await get('SELECT id FROM depositos WHERE id = ?', [deposito])) {
    throw erro('Depósito não encontrado.', 404);
  }

  const filtros = [];
  const params = [];
  const busca = String(q || '').trim();
  if (busca) {
    filtros.push("(p.nome LIKE ? OR p.marca LIKE ? OR p.modelo LIKE ? OR p.codigo_barras LIKE ? OR printf('PROD%06d', p.codigo) LIKE ?)");
    params.push(...Array(4).fill(`%${busca}%`), `%${busca.toUpperCase()}%`);
  }
  const marcaFiltro = String(marca || '').trim();
  if (marcaFiltro) {
    filtros.push("COALESCE(p.marca, '') LIKE ?");
    params.push(`%${marcaFiltro}%`);
  }
  const modeloFiltro = String(modelo || '').trim();
  if (modeloFiltro) {
    filtros.push("COALESCE(p.modelo, '') LIKE ?");
    params.push(`%${modeloFiltro}%`);
  }
  const statusFiltro = String(status || 'ATIVO').trim().toUpperCase();
  if (!['TODOS', 'ATIVO', 'INATIVO'].includes(statusFiltro)) throw erro('Filtro de status inválido.');
  if (statusFiltro !== 'TODOS') { filtros.push('p.status = ?'); params.push(statusFiltro); }

  const situacaoFiltro = String(situacao || 'TODAS').trim().toUpperCase();
  if (!['TODAS', 'NORMAL', 'ABAIXO_MINIMO', 'PONTO_REPOSICAO', 'ACIMA_MAXIMO', 'SEM_SALDO'].includes(situacaoFiltro)) {
    throw erro('Filtro de situação do estoque inválido.');
  }
  const saldoTipo = String(saldoFiltro || 'TODOS').trim().toUpperCase();
  if (!['TODOS', 'POSITIVO', 'ZERADO', 'SEM_DEPOSITO'].includes(saldoTipo)) {
    throw erro('Filtro de saldo inválido.');
  }

  const sqlSemDeposito = `COALESCE((SELECT SUM(m.quantidade_micros * m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida AND m.deposito_id IS NULL),0)
     - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=p.id AND t.unidade_medida=p.unidade_medida AND t.deposito_origem_id IS NULL),0)`;

  const saldoDeposito = deposito === 'SEM_DEPOSITO'
    ? sqlSemDeposito
    : deposito
      ? `COALESCE((SELECT SUM(m.quantidade_micros * m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida AND m.deposito_id=?),0)
         + COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=p.id AND t.unidade_medida=p.unidade_medida AND t.deposito_destino_id=?),0)
         - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=p.id AND t.unidade_medida=p.unidade_medida AND t.deposito_origem_id=?),0)`
      : null;
  const saldoParams = deposito && deposito !== 'SEM_DEPOSITO' ? [deposito, deposito, deposito] : [];
  const selectSaldo = saldoDeposito
    ? `(${saldoDeposito}) AS saldoSelecionado`
    : `COALESCE((SELECT SUM(m.quantidade_micros * m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida),0) AS saldoSelecionado`;

  const filtroSaldoDeposito = deposito === 'SEM_DEPOSITO' || deposito ? `(${saldoDeposito}) > 0` : '';
  const filtrosBase = [...filtros, ...(filtroSaldoDeposito ? [filtroSaldoDeposito] : [])];
  const whereBase = filtrosBase.length ? `WHERE ${filtrosBase.join(' AND ')}` : '';

  const paramSelect = deposito && deposito !== 'SEM_DEPOSITO'
    ? `(SELECT ep.estoque_minimo_micros FROM estoque_parametros ep WHERE ep.produto_id=p.id AND ep.deposito_id=? AND ep.status='ATIVO' LIMIT 1) AS estoqueMinimoMicros,
       (SELECT ep.ponto_reposicao_micros FROM estoque_parametros ep WHERE ep.produto_id=p.id AND ep.deposito_id=? AND ep.status='ATIVO' LIMIT 1) AS pontoReposicaoMicros,
       (SELECT ep.estoque_maximo_micros FROM estoque_parametros ep WHERE ep.produto_id=p.id AND ep.deposito_id=? AND ep.status='ATIVO' LIMIT 1) AS estoqueMaximoMicros`
    : deposito === 'SEM_DEPOSITO'
      ? `NULL AS estoqueMinimoMicros, NULL AS pontoReposicaoMicros, NULL AS estoqueMaximoMicros`
      : `(SELECT SUM(ep.estoque_minimo_micros) FROM estoque_parametros ep WHERE ep.produto_id=p.id AND ep.status='ATIVO') AS estoqueMinimoMicros,
         (SELECT SUM(ep.ponto_reposicao_micros) FROM estoque_parametros ep WHERE ep.produto_id=p.id AND ep.status='ATIVO') AS pontoReposicaoMicros,
         (SELECT SUM(ep.estoque_maximo_micros) FROM estoque_parametros ep WHERE ep.produto_id=p.id AND ep.status='ATIVO' AND ep.estoque_maximo_micros IS NOT NULL) AS estoqueMaximoMicros`;
  const paramSelectArgs = deposito && deposito !== 'SEM_DEPOSITO' ? [deposito, deposito, deposito] : [];

  const allRows = await all(
    `SELECT p.id, printf('PROD%06d',p.codigo) AS codigo, p.nome, p.marca, p.modelo, p.codigo_barras AS codigoBarras,
       cp.nome AS categoria, p.unidade_medida AS unidadeMedida, p.status,
       COALESCE((SELECT SUM(m.quantidade_micros * m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida),0) AS estoqueTotal,
       ${selectSaldo},
       (${sqlSemDeposito}) AS semDeposito,
       ${paramSelect}
     FROM produtos p LEFT JOIN categorias_produtos cp ON cp.id=p.categoria_id
     ${whereBase}
     ORDER BY p.nome COLLATE NOCASE, p.codigo`,
    [...saldoParams, ...paramSelectArgs, ...params, ...saldoParams]
  );

  const enriquecidos = allRows.map((row) => {
    const temParam = row.estoqueMinimoMicros !== null || row.pontoReposicaoMicros !== null || row.estoqueMaximoMicros !== null;
    const minM = Number(row.estoqueMinimoMicros || 0);
    const pontoM = Number(row.pontoReposicaoMicros || 0);
    const maxM = row.estoqueMaximoMicros === null || row.estoqueMaximoMicros === undefined ? null : Number(row.estoqueMaximoMicros);
    const sit = calcularSituacaoEstoque(Number(row.saldoSelecionado || 0), minM, pontoM, maxM, temParam);
    return {
      id: row.id,
      codigo: row.codigo,
      nome: row.nome,
      marca: row.marca || null,
      modelo: row.modelo || null,
      codigoBarras: row.codigoBarras || null,
      categoria: row.categoria || null,
      unidadeMedida: row.unidadeMedida,
      status: row.status,
      estoqueTotal: decimal(row.estoqueTotal),
      estoque: decimal(row.saldoSelecionado),
      semDeposito: decimal(row.semDeposito),
      estoqueMinimo: temParam ? decimal(minM) : null,
      pontoReposicao: temParam ? decimal(pontoM) : null,
      estoqueMaximo: maxM === null ? null : decimal(maxM),
      situacaoEstoque: sit,
      _saldoMicros: Number(row.saldoSelecionado || 0),
      _semDepositoMicros: Number(row.semDeposito || 0),
    };
  });

  const filtrados = enriquecidos.filter((item) => {
    if (saldoTipo === 'POSITIVO' && item._saldoMicros <= 0) return false;
    if (saldoTipo === 'ZERADO' && item._saldoMicros !== 0) return false;
    if (saldoTipo === 'SEM_DEPOSITO' && item._semDepositoMicros <= 0) return false;
    if (situacaoFiltro !== 'TODAS' && item.situacaoEstoque !== situacaoFiltro) return false;
    return true;
  });

  const total = filtrados.length;
  const paginados = filtrados.slice((page - 1) * perPage, page * perPage).map(({ _saldoMicros, _semDepositoMicros, ...rest }) => rest);

  const resumo = await get(
    `SELECT COUNT(*) AS produtos, SUM(CASE WHEN p.status='ATIVO' THEN 1 ELSE 0 END) AS ativos,
       SUM(CASE WHEN COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida),0)=0 THEN 1 ELSE 0 END) AS semSaldo
     FROM produtos p`
  );

  return {
    produtos: paginados,
    depositos: await listarDepositos({ incluirInativos: false }),
    paginacao: { pagina: page, limite: perPage, total, paginas: Math.max(1, Math.ceil(total / perPage)) },
    resumo: { produtos: Number(resumo?.produtos || 0), ativos: Number(resumo?.ativos || 0), semSaldo: Number(resumo?.semSaldo || 0) },
  };
}

export async function obterIndicadoresEstoque() {
  const [resumoBase, paramRows, movRecentes] = await Promise.all([
    get(`SELECT
      SUM(CASE WHEN p.status='ATIVO' THEN 1 ELSE 0 END) AS produtosAtivos,
      SUM(CASE WHEN p.status='ATIVO' AND COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida),0)=0 THEN 1 ELSE 0 END) AS semSaldo,
      SUM(CASE WHEN p.status='ATIVO' AND (
        COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida AND m.deposito_id IS NULL),0)
        - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=p.id AND t.unidade_medida=p.unidade_medida AND t.deposito_origem_id IS NULL),0)
      ) > 0 THEN 1 ELSE 0 END) AS comSemDeposito
      FROM produtos p`),
    all(`SELECT ep.produto_id AS produtoId, ep.deposito_id AS depositoId, p.unidade_medida AS unidadeMedida,
        ep.estoque_minimo_micros AS minM, ep.ponto_reposicao_micros AS pontoM, ep.estoque_maximo_micros AS maxM,
        (
          COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=ep.produto_id AND m.unidade_medida=p.unidade_medida AND m.deposito_id=ep.deposito_id),0)
          + COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=ep.produto_id AND t.unidade_medida=p.unidade_medida AND t.deposito_destino_id=ep.deposito_id),0)
          - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=ep.produto_id AND t.unidade_medida=p.unidade_medida AND t.deposito_origem_id=ep.deposito_id),0)
        ) AS saldoM
      FROM estoque_parametros ep
      JOIN produtos p ON p.id = ep.produto_id
      JOIN depositos d ON d.id = ep.deposito_id
      WHERE ep.status='ATIVO' AND p.status='ATIVO' AND d.status='ATIVO'`),
    get(`SELECT
      (SELECT COUNT(*) FROM movimentacoes_estoque WHERE datetime(criado_em) >= datetime('now', '-7 days'))
      + (SELECT COUNT(*) FROM estoque_transferencias WHERE datetime(criado_em) >= datetime('now', '-7 days')) AS recentes7d`),
  ]);

  let abaixoMinimo = 0;
  let pontoReposicao = 0;
  let acimaMaximo = 0;
  for (const row of paramRows) {
    const saldo = Number(row.saldoM || 0);
    const minM = Number(row.minM || 0);
    const pontoM = Number(row.pontoM || 0);
    const maxM = row.maxM === null ? null : Number(row.maxM);
    if (minM > 0 && saldo < minM) abaixoMinimo += 1;
    else if (pontoM > 0 && saldo <= pontoM) pontoReposicao += 1;
    if (maxM !== null && maxM > 0 && saldo > maxM) acimaMaximo += 1;
  }

  return {
    produtosAtivos: Number(resumoBase?.produtosAtivos || 0),
    semSaldo: Number(resumoBase?.semSaldo || 0),
    comSemDeposito: Number(resumoBase?.comSemDeposito || 0),
    abaixoMinimo,
    pontoReposicao,
    acimaMaximo,
    movimentacoesRecentes7d: Number(movRecentes?.recentes7d || 0),
  };
}

export async function listarMovimentacoesEstoqueGeral({
  pagina = 1, limite = 100, dataInicial = '', dataFinal = '',
  produtoId = '', tipo = 'TODOS', depositoId = '', usuarioId = '', motivo = '', origem = 'TODAS',
} = {}) {
  const page = Math.min(Math.max(Number.parseInt(pagina, 10) || 1, 1), 1000000);
  const perPage = Math.min(Math.max(Number.parseInt(limite, 10) || 100, 1), 200);

  const filtros = [];
  const params = [];
  const dtIni = normalizarDataFiltro(dataInicial, false);
  const dtFim = normalizarDataFiltro(dataFinal, true);
  if (dtIni) { filtros.push('datetime(criado_em) >= datetime(?)'); params.push(dtIni); }
  if (dtFim) { filtros.push('datetime(criado_em) <= datetime(?)'); params.push(dtFim); }
  const prod = String(produtoId || '').trim();
  if (prod) { filtros.push('produto_id = ?'); params.push(prod); }
  const tipoFiltro = String(tipo || 'TODOS').trim().toUpperCase();
  if (!['TODOS', 'SALDO_INICIAL', 'ENTRADA', 'SAIDA', 'AJUSTE', 'TRANSFERENCIA'].includes(tipoFiltro)) {
    throw erro('Filtro de tipo de movimentação inválido.');
  }
  if (tipoFiltro !== 'TODOS') { filtros.push('tipo = ?'); params.push(tipoFiltro); }

  const dep = String(depositoId || '').trim();
  if (dep === 'SEM_DEPOSITO') {
    filtros.push('(deposito_id IS NULL OR deposito_origem_id IS NULL)');
  } else if (dep) {
    filtros.push('(deposito_id = ? OR deposito_origem_id = ? OR deposito_destino_id = ?)');
    params.push(dep, dep, dep);
  }

  const usr = String(usuarioId || '').trim();
  if (usr) { filtros.push('usuario_id = ?'); params.push(usr); }
  const mot = String(motivo || '').trim();
  if (mot) { filtros.push("motivo LIKE ?"); params.push(`%${mot}%`); }
  const orig = String(origem || 'TODAS').trim().toUpperCase();
  if (orig !== 'TODAS') { filtros.push('origem = ?'); params.push(orig); }

  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const unionSql = `SELECT * FROM (
      SELECT m.id, m.produto_id, m.tipo, m.quantidade_micros, m.unidade_medida, m.efeito, m.saldo_resultante_micros,
        m.motivo, m.referencia, m.observacoes, COALESCE(m.origem, CASE WHEN m.tipo='SALDO_INICIAL' THEN 'SALDO_INICIAL' ELSE 'MANUAL' END) AS origem,
        COALESCE(m.data_movimentacao, substr(m.criado_em, 1, 10)) AS data_movimentacao,
        m.usuario_id, m.usuario_nome, m.criado_em,
        printf('PROD%06d', p.codigo) AS codigo_produto, p.nome AS produto, p.marca, p.modelo,
        m.deposito_id, NULL AS deposito_origem_id, m.deposito_id AS deposito_destino_id,
        d.nome AS deposito, NULL AS depositoOrigem, d.nome AS depositoDestino
      FROM movimentacoes_estoque m JOIN produtos p ON p.id=m.produto_id
      LEFT JOIN depositos d ON d.id=m.deposito_id
      UNION ALL
      SELECT t.id, t.produto_id, 'TRANSFERENCIA' AS tipo, t.quantidade_micros, t.unidade_medida, 0 AS efeito, 0 AS saldo_resultante_micros,
        t.motivo, t.referencia, t.observacoes, 'TRANSFERENCIA' AS origem,
        COALESCE(t.data_movimentacao, substr(t.criado_em, 1, 10)) AS data_movimentacao,
        t.usuario_id, t.usuario_nome, t.criado_em,
        printf('PROD%06d', p.codigo) AS codigo_produto, p.nome AS produto, p.marca, p.modelo,
        NULL AS deposito_id, t.deposito_origem_id, t.deposito_destino_id,
        NULL AS deposito, origem.nome AS depositoOrigem, destino.nome AS depositoDestino
      FROM estoque_transferencias t JOIN produtos p ON p.id=t.produto_id
      LEFT JOIN depositos origem ON origem.id=t.deposito_origem_id
      LEFT JOIN depositos destino ON destino.id=t.deposito_destino_id
    ) ${where}`;

  const [rows, total] = await Promise.all([
    all(`${unionSql} ORDER BY datetime(criado_em) DESC, id DESC LIMIT ? OFFSET ?`, [...params, perPage, (page - 1) * perPage]),
    get(`SELECT COUNT(*) AS total FROM (${unionSql})`, params),
  ]);

  return {
    movimentacoes: rows.map((row) => ({
      id: row.id,
      produtoId: row.produto_id,
      codigoProduto: row.codigo_produto,
      produto: row.produto,
      marca: row.marca || null,
      modelo: row.modelo || null,
      tipo: row.tipo,
      origem: row.origem,
      dataMovimentacao: row.data_movimentacao,
      quantidade: decimal(row.quantidade_micros),
      unidadeMedida: row.unidade_medida,
      efeito: row.efeito,
      saldoResultante: row.tipo === 'TRANSFERENCIA' ? null : decimal(row.saldo_resultante_micros),
      motivo: row.motivo,
      referencia: row.referencia,
      observacoes: row.observacoes || null,
      deposito: row.deposito,
      depositoOrigem: row.depositoOrigem || 'Sem depósito',
      depositoDestino: row.depositoDestino,
      usuarioId: row.usuario_id || null,
      usuario: row.usuario_nome,
      criadoEm: row.criado_em,
    })),
    paginacao: { pagina: page, limite: perPage, total: Number(total?.total || 0), paginas: Math.max(1, Math.ceil(Number(total?.total || 0) / perPage)) },
  };
}

export async function transferirEstoque(payload = {}, usuario = null) {
  const produtoId = String(payload.produtoId || '').trim();
  const origemId = String(payload.depositoOrigemId || '').trim() || null;
  const destinoId = String(payload.depositoDestinoId || '').trim();
  if (!produtoId) throw erro('Selecione um produto.');
  if (!destinoId) throw erro('Selecione o depósito de destino.');
  if (origemId === destinoId) throw erro('Os depósitos de origem e destino devem ser diferentes.');
  const quantidade = quantidadeMicros(payload.quantidade);
  const motivo = texto(payload.motivo, 500, 'o motivo da transferência', true);
  const referencia = texto(payload.referencia, 120, 'a referência');
  const observacoes = texto(payload.observacoes, 1000, 'as observações');
  const dataMovimentacao = normalizarDataMovimentacao(payload.dataMovimentacao);
  const opId = operacaoIdValido(payload.operacaoId);
  const hashObj = { produtoId, origemId, destinoId, quantidade, motivo, referencia };
  if (observacoes) hashObj.observacoes = observacoes;
  if (dataMovimentacao) hashObj.dataMovimentacao = dataMovimentacao;
  const hash = calcularHash(hashObj);

  return withTransaction(async () => {
    const repetida = await get('SELECT * FROM estoque_transferencias WHERE operacao_id=?', [opId]);
    if (repetida) {
      if (repetida.payload_hash !== hash) throw erro('Este identificador de operação já foi usado com outros dados.', 409);
      return { repetida: true, transferenciaId: repetida.id };
    }
    const produto = await get('SELECT id, unidade_medida AS unidadeMedida, status FROM produtos WHERE id=?', [produtoId]);
    if (!produto) throw erro('Produto não encontrado.', 404);
    if (produto.status !== 'ATIVO') throw erro('Não é possível transferir estoque de um produto inativo.', 409);
    const destino = await get("SELECT id FROM depositos WHERE id=? AND status='ATIVO'", [destinoId]);
    if (!destino) throw erro('Selecione um depósito de destino ativo.', 409);
    if (origemId && !await get("SELECT id FROM depositos WHERE id=? AND status='ATIVO'", [origemId])) throw erro('Selecione um depósito de origem ativo.', 409);
    const saldoOrigem = await saldoNoLocal(produtoId, produto.unidadeMedida, origemId);
    if (saldoOrigem < quantidade) throw erro('A transferência excede o saldo disponível no depósito de origem.', 409);
    const saldoDisponivelOrigem = await saldoDisponivelNoLocal(produtoId, produto.unidadeMedida, origemId);
    if (saldoDisponivelOrigem < quantidade) {
      throw erro('A transferência excede o saldo disponível no depósito de origem (parte do estoque está reservada).', 409);
    }
    const criadoEm = new Date().toISOString();
    const id = crypto.randomUUID();
    await run(`INSERT INTO estoque_transferencias
      (id, produto_id, deposito_origem_id, deposito_destino_id, quantidade_micros, unidade_medida, motivo, referencia,
       observacoes, data_movimentacao, usuario_id, usuario_nome, operacao_id, payload_hash, criado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, produtoId, origemId, destinoId, quantidade, produto.unidadeMedida, motivo, referencia,
      observacoes, dataMovimentacao || criadoEm.slice(0, 10),
      usuario?.id || null, usuario?.nomeExibicao || usuario?.username || null, opId, hash, criadoEm]);
    return { repetida: false, transferenciaId: id, quantidade: decimal(quantidade), unidadeMedida: produto.unidadeMedida };
  });
}

export {
  gerarUuidV4Deterministico,
  listarReservasEstoque,
  criarReservaEstoque,
  liberarReservaEstoque,
  consumirReservaEstoque,
} from './reservas.js';
