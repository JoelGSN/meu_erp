import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { AppError } from '../core/erros.js';
import { usuarioTemPermissaoEspecial, verificarTokenOperadorPdv } from '../auth/auth.js';
import { registrarEventoOutbox } from '../core/outbox.js';
import { verificarPeriodoFiscalAberto } from '../fiscal/spedFiscal.js';
import {
  consumirReservaEstoque,
  criarReservaEstoque,
  gerarUuidV4Deterministico,
  liberarReservaEstoque,
  listarReservasEstoque,
} from '../estoque/reservas.js';
import { cancelarContaReceber, criarContaReceber, estornarRecebimento, obterContaReceber, registrarRecebimento } from '../financeiro/contasReceber.js';
import { obterPrecoTabeladoProduto } from '../cadastros/margensLucro.js';
import { registrarMovimentacaoEstoque, saldoDisponivelTotal } from '../estoque/estoque.js';

const MAX_QUANTIDADE_MICROS = 1_000_000_000_000;
const MAX_VALOR_CENTAVOS = 1_000_000_000_00;

function erro(mensagem, status = 400) {
  return new AppError(mensagem, status);
}

function agoraIso() {
  return new Date().toISOString();
}

function hojeIsoLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function textoLimpo(valor, limite = 500) {
  const s = String(valor ?? '').trim().replace(/\s+/g, ' ').slice(0, limite);
  return s || null;
}

function dataOpcional(valor, campo = 'a data') {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw erro(`Informe ${campo} no formato AAAA-MM-DD.`);
  const dt = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== s) {
    throw erro(`${campo} é inválida.`);
  }
  return s;
}

function centavosNaoNegativos(valor, campo = 'o valor') {
  if (valor === undefined || valor === null || valor === '') return 0;
  const n = Number(valor);
  if (!Number.isInteger(n) || n < 0 || n > MAX_VALOR_CENTAVOS) {
    throw erro(`${campo} deve ser um valor inteiro em centavos válido.`);
  }
  return n;
}

function quantidadeMicrosPositiva(valor) {
  if (valor !== undefined && valor !== null && typeof valor === 'number' && Number.isInteger(valor)) {
    // Se veio explicitamente em micros via campo quantidadeMicros
    if (valor <= 0 || valor > MAX_QUANTIDADE_MICROS) throw erro('Quantidade deve ser maior que zero.');
    return valor;
  }
  const entrada = String(valor ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d{1,6})?$/.test(entrada)) {
    throw erro('Informe uma quantidade válida (até 6 casas decimais).');
  }
  const [inteiro, dec = ''] = entrada.split('.');
  const micros = Number(inteiro) * 1_000_000 + Number(dec.padEnd(6, '0'));
  if (!Number.isSafeInteger(micros) || micros <= 0 || micros > MAX_QUANTIDADE_MICROS) {
    throw erro('Quantidade fora do limite permitido.');
  }
  return micros;
}

function somarDiasIso(iso, dias) {
  const [a, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d + Number(dias || 0)));
  return dt.toISOString().slice(0, 10);
}

function formatarCodigo(prefixo, codigo) {
  return `${prefixo}${String(codigo).padStart(6, '0')}`;
}

async function registrarHistoricoVendas({
  entidade,
  entidadeId,
  evento,
  dados = null,
  usuario,
  permissaoUtilizada = null,
}) {
  await run(
    `INSERT INTO vendas_historico
     (id, entidade, entidade_id, evento, dados_json, usuario_id, usuario_nome, permissao_utilizada, criado_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      entidade,
      entidadeId,
      evento,
      dados ? JSON.stringify(dados) : null,
      usuario?.id || null,
      usuario?.nomeExibicao || usuario?.username || null,
      permissaoUtilizada,
      agoraIso(),
    ]
  );
}

async function validarClienteAtivo(clienteId) {
  const id = String(clienteId || '').trim();
  if (!id) throw erro('Selecione um cliente.');
  const cli = await get('SELECT id, codigo, tipo_pessoa, nome_sistema, ativo FROM clientes WHERE id = ?', [id]);
  if (!cli) throw erro('Cliente não encontrado.', 404);
  if (Number(cli.ativo) !== 1) throw erro('Selecione um cliente ativo.', 409);
  return cli;
}

async function validarCondicaoPagamentoAtiva(condicaoId) {
  const id = String(condicaoId || '').trim();
  if (!id) throw erro('Selecione uma condição de pagamento.');
  const cond = await get('SELECT id, codigo, nome, status FROM condicoes_pagamento WHERE id = ?', [id]);
  if (!cond) throw erro('Condição de pagamento não encontrada.', 404);
  if (String(cond.status).toUpperCase() !== 'ATIVA') {
    throw erro('Selecione uma condição de pagamento ativa.', 409);
  }
  return cond;
}

async function prepararItensVenda(itensInput) {
  if (!Array.isArray(itensInput) || itensInput.length === 0) {
    throw erro('Adicione pelo menos um produto.');
  }
  const itens = [];
  let subtotalCentavos = 0;

  for (const raw of itensInput) {
    const produtoId = String(raw?.produtoId || raw?.produto_id || '').trim();
    if (!produtoId) throw erro('Informe o produto de todos os itens.');
    const prod = await get(
      'SELECT id, codigo, nome, unidade_medida, status FROM produtos WHERE id = ?',
      [produtoId]
    );
    if (!prod) throw erro('Produto informado não encontrado.', 404);
    if (String(prod.status).toUpperCase() !== 'ATIVO') {
      throw erro(`O produto "${prod.nome}" está inativo e não pode ser incluído.`, 409);
    }

    const qtdMicros = raw?.quantidadeMicros !== undefined
      ? quantidadeMicrosPositiva(Number(raw.quantidadeMicros))
      : quantidadeMicrosPositiva(raw?.quantidade);

    const tabelado = await obterPrecoTabeladoProduto(prod.id);
    if (!tabelado.possuiMargem || !tabelado.precoVendaCentavos) {
      throw erro(`O produto "${prod.nome}" não possui margem de lucro/preço tabelado cadastrado. Cadastre na Tabela de Margem de Lucro antes de incluir.`, 409);
    }
    const unitCentavos = Number(tabelado.precoVendaCentavos);

    const descItemCentavos = centavosNaoNegativos(
      raw?.descontoCentavos ?? raw?.desconto_centavos ?? 0,
      'O desconto do item'
    );
    const bruto = Math.round((qtdMicros / 1_000_000) * unitCentavos);
    if (descItemCentavos > bruto) {
      throw erro(`Desconto do item "${prod.nome}" não pode superar o valor bruto do item.`);
    }
    const totalItem = bruto - descItemCentavos;
    subtotalCentavos += totalItem;

    itens.push({
      produto_id: prod.id,
      codigo_produto: formatarCodigo('PROD', prod.codigo),
      nome_produto: prod.nome,
      unidade_medida: prod.unidade_medida,
      quantidade_micros: qtdMicros,
      valor_unitario_centavos: unitCentavos,
      desconto_centavos: descItemCentavos,
      total_centavos: totalItem,
      observacoes: textoLimpo(raw?.observacoes, 250),
    });
  }

  return { itens, subtotalCentavos };
}

function mapearItem(row) {
  return {
    id: row.id,
    produtoId: row.produto_id,
    codigoProduto: row.codigo_produto,
    nomeProduto: row.nome_produto,
    unidadeMedida: row.unidade_medida,
    quantidadeMicros: Number(row.quantidade_micros),
    quantidade: Number(row.quantidade_micros) / 1_000_000,
    valorUnitarioCentavos: Number(row.valor_unitario_centavos),
    descontoCentavos: Number(row.desconto_centavos),
    totalCentavos: Number(row.total_centavos),
    observacoes: row.observacoes || null,
  };
}

function mapearOrcamento(row, itens = null) {
  if (!row) return null;
  const obj = {
    id: row.id,
    codigo: Number(row.codigo),
    codigoFormatado: formatarCodigo('ORC', row.codigo),
    operacaoId: row.operacao_id,
    clienteId: row.cliente_id,
    clienteCodigo: row.cliente_codigo ? formatarCodigo('CLI', row.cliente_codigo) : null,
    clienteNome: row.cliente_nome || null,
    status: row.status,
    validadeEm: row.validade_em || null,
    subtotalCentavos: Number(row.subtotal_centavos),
    descontoCentavos: Number(row.desconto_centavos),
    valorTotalCentavos: Number(row.valor_total_centavos),
    observacoes: row.observacoes || null,
    pedidoVendaId: row.pedido_venda_id || null,
    pedidoCodigoFormatado: row.pedido_codigo ? formatarCodigo('PV', row.pedido_codigo) : null,
    aprovadoPor: row.aprovado_por || null,
    aprovadoEm: row.aprovado_em || null,
    convertidoPor: row.convertido_por || null,
    convertidoEm: row.convertido_em || null,
    canceladoPor: row.cancelado_por || null,
    canceladoEm: row.cancelado_em || null,
    cancelamentoJustificativa: row.cancelamento_justificativa || null,
    criadoPor: row.criado_por,
    criadoPorNome: row.criado_por_nome,
    criadoEm: row.criado_em,
    atualizadoEm: row.atualizado_em,
  };
  if (itens) obj.itens = itens.map(mapearItem);
  return obj;
}

function mapearPedido(row, itens = null) {
  if (!row) return null;
  const obj = {
    id: row.id,
    codigo: Number(row.codigo),
    codigoFormatado: formatarCodigo('PV', row.codigo),
    operacaoId: row.operacao_id,
    orcamentoId: row.orcamento_id || null,
    orcamentoCodigoFormatado: row.orcamento_codigo ? formatarCodigo('ORC', row.orcamento_codigo) : null,
    orcamentoCriadoPorNome: row.orcamento_criado_por_nome || null,
    clienteId: row.cliente_id,
    clienteCodigo: row.cliente_codigo ? formatarCodigo('CLI', row.cliente_codigo) : null,
    clienteNome: row.cliente_nome || null,
    condicaoPagamentoId: row.condicao_pagamento_id,
    condicaoPagamentoNome: row.condicao_pagamento_nome || null,
    condicaoQuantidadeParcelas: row.condicao_quantidade_parcelas !== undefined && row.condicao_quantidade_parcelas !== null
      ? Number(row.condicao_quantidade_parcelas)
      : null,
    depositoId: row.deposito_id || null,
    status: row.status,
    previsaoEntregaEm: row.previsao_entrega_em || null,
    subtotalCentavos: Number(row.subtotal_centavos),
    descontoCentavos: Number(row.desconto_centavos),
    valorTotalCentavos: Number(row.valor_total_centavos),
    observacoes: row.observacoes || null,
    confirmadoPor: row.confirmado_por || null,
    confirmadoEm: row.confirmado_em || null,
    faturadoPor: row.faturado_por || null,
    faturadoEm: row.faturado_em || null,
    contaReceberId: row.conta_receber_id || null,
    canceladoPor: row.cancelado_por || null,
    canceladoEm: row.cancelado_em || null,
    cancelamentoJustificativa: row.cancelamento_justificativa || null,
    criadoPor: row.criado_por,
    criadoPorNome: row.criado_por_nome,
    criadoEm: row.criado_em,
    atualizadoEm: row.atualizado_em,
  };
  if (itens) obj.itens = itens.map(mapearItem);
  return obj;
}

// ===== ORÇAMENTOS DE VENDA =====

export async function listarOrcamentos({ q = '', status = '', limite = 200 } = {}) {
  const where = [];
  const params = [];
  const st = String(status || '').trim().toUpperCase();
  if (st) {
    if (!['ABERTO', 'APROVADO', 'CONVERTIDO', 'CANCELADO'].includes(st)) {
      throw erro('Filtro de status de orçamento inválido.');
    }
    where.push('o.status = ?');
    params.push(st);
  }
  const busca = String(q || '').trim().slice(0, 120);
  if (busca) {
    const codNum = Number(busca.replace(/^ORC0*/i, ''));
    const conds = [
      'c.nome_sistema LIKE ? COLLATE NOCASE',
      "printf('ORC%06d', o.codigo) LIKE ? COLLATE NOCASE",
    ];
    params.push(`%${busca}%`, `%${busca}%`);
    if (Number.isInteger(codNum) && codNum > 0) {
      conds.push('o.codigo = ?');
      params.push(codNum);
    }
    where.push(`(${conds.join(' OR ')})`);
  }
  const lim = Math.min(Math.max(Number(limite) || 200, 1), 500);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await all(
    `SELECT o.*, c.codigo AS cliente_codigo, c.nome_sistema AS cliente_nome, p.codigo AS pedido_codigo
     FROM orcamentos_venda o
     JOIN clientes c ON c.id = o.cliente_id
     LEFT JOIN pedidos_venda p ON p.id = o.pedido_venda_id
     ${whereSql}
     ORDER BY o.codigo DESC
     LIMIT ?`,
    [...params, lim]
  );
  if (!rows.length) return [];

  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(', ');
  const itensRows = await all(
    `SELECT orcamento_id, codigo_produto, nome_produto, unidade_medida, quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos
     FROM orcamentos_venda_itens
     WHERE orcamento_id IN (${placeholders})
     ORDER BY criado_em, id`,
    ids
  );
  const itensPorOrc = new Map();
  for (const it of itensRows) {
    if (!itensPorOrc.has(it.orcamento_id)) itensPorOrc.set(it.orcamento_id, []);
    itensPorOrc.get(it.orcamento_id).push(it);
  }

  return rows.map((r) => {
    const lista = itensPorOrc.get(r.id) || [];
    let brutoCentavos = 0;
    let descItensCentavos = 0;
    const partesProdutos = [];
    const itensResumo = [];
    for (const it of lista) {
      const qtd = Number(it.quantidade_micros || 0) / 1_000_000;
      const unit = Number(it.valor_unitario_centavos || 0);
      const descIt = Number(it.desconto_centavos || 0);
      brutoCentavos += Math.round(qtd * unit);
      descItensCentavos += descIt;
      const qtdFmt = Number.isInteger(qtd) ? String(qtd) : qtd.toFixed(2).replace('.', ',');
      partesProdutos.push(`${qtdFmt}x ${it.nome_produto}`);
      itensResumo.push({
        codigoProduto: it.codigo_produto || null,
        nomeProduto: it.nome_produto,
        unidadeMedida: it.unidade_medida || 'UN',
        quantidadeFormatada: qtdFmt,
        valorUnitarioCentavos: unit,
        descontoCentavos: descIt,
        totalCentavos: Number(it.total_centavos || 0),
      });
    }
    const descontoTotalCentavos = descItensCentavos + Number(r.desconto_centavos || 0);
    const descontoMedioPercentual = brutoCentavos > 0
      ? Math.round((descontoTotalCentavos / brutoCentavos) * 10000) / 100
      : 0;
    return {
      ...mapearOrcamento(r),
      resumoProdutos: partesProdutos.join(', ') || '—',
      itensResumo,
      descontoTotalCentavos,
      descontoMedioPercentual,
    };
  });
}

export async function obterOrcamento(id) {
  const row = await get(
    `SELECT o.*, c.codigo AS cliente_codigo, c.nome_sistema AS cliente_nome, p.codigo AS pedido_codigo
     FROM orcamentos_venda o
     JOIN clientes c ON c.id = o.cliente_id
     LEFT JOIN pedidos_venda p ON p.id = o.pedido_venda_id
     WHERE o.id = ?`,
    [String(id || '').trim()]
  );
  if (!row) throw erro('Orçamento não encontrado.', 404);
  const itens = await all('SELECT * FROM orcamentos_venda_itens WHERE orcamento_id = ? ORDER BY criado_em, id', [row.id]);
  const historico = await all(
    "SELECT * FROM vendas_historico WHERE entidade = 'ORCAMENTO_VENDA' AND entidade_id = ? ORDER BY criado_em DESC",
    [row.id]
  );
  return { ...mapearOrcamento(row, itens), historico };
}

export async function listarHistoricoOrcamentos({ orcamentoId = '', busca = '', tipoBusca = '' } = {}) {
  const where = ["h.entidade = 'ORCAMENTO_VENDA'"];
  const params = [];
  const oid = String(orcamentoId || '').trim();
  const q = String(busca || '').trim();
  const tipo = String(tipoBusca || '').trim().toLowerCase();
  if (oid) {
    where.push('h.entidade_id = ?');
    params.push(oid);
  }
  if (q) {
    const like = `%${q}%`;
    if (tipo === 'cliente') {
      where.push("(printf('CLI%06d', c.codigo) LIKE ? OR CAST(c.codigo AS TEXT) LIKE ? OR c.nome_sistema LIKE ?)");
      params.push(like, like, like);
    } else if (tipo === 'orcamento') {
      where.push("(printf('OR%06d', o.codigo) LIKE ? OR CAST(o.codigo AS TEXT) LIKE ?)");
      params.push(like, like);
    } else {
      where.push("(printf('OR%06d', o.codigo) LIKE ? OR CAST(o.codigo AS TEXT) LIKE ? OR printf('CLI%06d', c.codigo) LIKE ? OR CAST(c.codigo AS TEXT) LIKE ? OR c.nome_sistema LIKE ? OR h.evento LIKE ? OR h.usuario_nome LIKE ?)");
      params.push(like, like, like, like, like, like, like);
    }
  }
  const rows = await all(
    `SELECT h.*, o.codigo AS orcamento_codigo, c.codigo AS cliente_codigo, c.nome_sistema AS cliente_nome
     FROM vendas_historico h
     LEFT JOIN orcamentos_venda o ON o.id = h.entidade_id
     LEFT JOIN clientes c ON c.id = o.cliente_id
     WHERE ${where.join(' AND ')}
     ORDER BY h.criado_em DESC, h.rowid DESC
     LIMIT 150`,
    params
  );
  return rows.map((r) => ({
    ...r,
    codigoFormatado: r.orcamento_codigo ? formatarCodigo('OR', r.orcamento_codigo) : '—',
    clienteCodigoFormatado: r.cliente_codigo ? formatarCodigo('CLI', r.cliente_codigo) : '—',
  }));
}

export async function listarHistoricoPedidos({ pedidoId = '', busca = '', tipoBusca = '' } = {}) {
  const where = ["h.entidade = 'PEDIDO_VENDA'"];
  const params = [];
  const pid = String(pedidoId || '').trim();
  const q = String(busca || '').trim();
  const tipo = String(tipoBusca || '').trim().toLowerCase();
  if (pid) {
    where.push('h.entidade_id = ?');
    params.push(pid);
  }
  if (q) {
    const like = `%${q}%`;
    if (tipo === 'cliente') {
      where.push("(printf('CLI%06d', c.codigo) LIKE ? OR CAST(c.codigo AS TEXT) LIKE ? OR c.nome_sistema LIKE ?)");
      params.push(like, like, like);
    } else if (tipo === 'pedido') {
      where.push("(printf('PV%06d', p.codigo) LIKE ? OR CAST(p.codigo AS TEXT) LIKE ?)");
      params.push(like, like);
    } else {
      where.push("(printf('PV%06d', p.codigo) LIKE ? OR CAST(p.codigo AS TEXT) LIKE ? OR printf('CLI%06d', c.codigo) LIKE ? OR CAST(c.codigo AS TEXT) LIKE ? OR c.nome_sistema LIKE ? OR h.evento LIKE ? OR h.usuario_nome LIKE ?)");
      params.push(like, like, like, like, like, like, like);
    }
  }
  const rows = await all(
    `SELECT h.*, p.codigo AS pedido_codigo, c.codigo AS cliente_codigo, c.nome_sistema AS cliente_nome
     FROM vendas_historico h
     LEFT JOIN pedidos_venda p ON p.id = h.entidade_id
     LEFT JOIN clientes c ON c.id = p.cliente_id
     WHERE ${where.join(' AND ')}
     ORDER BY h.criado_em DESC, h.rowid DESC
     LIMIT 150`,
    params
  );
  return rows.map((r) => ({
    ...r,
    codigoFormatado: r.pedido_codigo ? formatarCodigo('PV', r.pedido_codigo) : '—',
    clienteCodigoFormatado: r.cliente_codigo ? formatarCodigo('CLI', r.cliente_codigo) : '—',
  }));
}

export async function criarOrcamento(payload, usuario) {
  const operacaoId = String(payload?.operacaoId || payload?.operacao_id || crypto.randomUUID()).trim();
  const existente = await get('SELECT id FROM orcamentos_venda WHERE operacao_id = ?', [operacaoId]);
  if (existente) return obterOrcamento(existente.id);

  const cliente = await validarClienteAtivo(payload?.clienteId || payload?.cliente_id);
  const validadeEm = dataOpcional(payload?.validadeEm ?? payload?.validade_em, 'a validade');
  const observacoes = textoLimpo(payload?.observacoes, 1000);
  const descontoCentavos = centavosNaoNegativos(
    payload?.descontoCentavos ?? payload?.desconto_centavos ?? 0,
    'O desconto'
  );
  const { itens, subtotalCentavos } = await prepararItensVenda(payload?.itens);
  if (descontoCentavos > subtotalCentavos) {
    throw erro('O desconto do orçamento não pode ser maior que o subtotal.');
  }
  const valorTotalCentavos = subtotalCentavos - descontoCentavos;

  const id = crypto.randomUUID();
  const agora = agoraIso();

  await withTransaction(async () => {
    const dup = await get('SELECT id FROM orcamentos_venda WHERE operacao_id = ?', [operacaoId]);
    if (dup) return;

    const cod = await run('INSERT INTO orcamentos_venda_codigos (reservado_em) VALUES (?)', [agora]);
    await run(
      `INSERT INTO orcamentos_venda
       (id, codigo, operacao_id, cliente_id, status, validade_em, subtotal_centavos, desconto_centavos,
        valor_total_centavos, observacoes, criado_por, criado_por_nome, criado_em, atualizado_em)
       VALUES (?, ?, ?, ?, 'ABERTO', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, cod.lastID, operacaoId, cliente.id, validadeEm,
        subtotalCentavos, descontoCentavos, valorTotalCentavos, observacoes,
        usuario.id, usuario.nomeExibicao || usuario.username, agora, agora,
      ]
    );
    for (const it of itens) {
      await run(
        `INSERT INTO orcamentos_venda_itens
         (id, orcamento_id, produto_id, codigo_produto, nome_produto, unidade_medida,
          quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos, observacoes, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(), id, it.produto_id, it.codigo_produto, it.nome_produto, it.unidade_medida,
          it.quantidade_micros, it.valor_unitario_centavos, it.desconto_centavos, it.total_centavos, it.observacoes, agora,
        ]
      );
    }
    await registrarHistoricoVendas({
      entidade: 'ORCAMENTO_VENDA',
      entidadeId: id,
      evento: 'ORCAMENTO_CRIADO',
      dados: { codigo: cod.lastID, clienteId: cliente.id, valorTotalCentavos, itens: itens.length },
      usuario,
      permissaoUtilizada: 'vendas.orcamento.criar',
    });
  });

  const criado = await get('SELECT id FROM orcamentos_venda WHERE operacao_id = ?', [operacaoId]);
  return obterOrcamento(criado.id);
}

export async function atualizarOrcamento(id, payload, usuario) {
  const atual = await get('SELECT * FROM orcamentos_venda WHERE id = ?', [String(id || '').trim()]);
  if (!atual) throw erro('Orçamento não encontrado.', 404);
  if (atual.status !== 'ABERTO') {
    throw erro(`Orçamento com status ${atual.status} não pode ser editado diretamente.`, 409);
  }

  const cliente = await validarClienteAtivo(payload?.clienteId || payload?.cliente_id || atual.cliente_id);
  const validadeEm = dataOpcional(payload?.validadeEm ?? payload?.validade_em, 'a validade');
  const observacoes = textoLimpo(payload?.observacoes, 1000);
  const descontoCentavos = centavosNaoNegativos(
    payload?.descontoCentavos ?? payload?.desconto_centavos ?? 0,
    'O desconto'
  );
  const { itens, subtotalCentavos } = await prepararItensVenda(payload?.itens);
  if (descontoCentavos > subtotalCentavos) {
    throw erro('O desconto do orçamento não pode ser maior que o subtotal.');
  }
  const valorTotalCentavos = subtotalCentavos - descontoCentavos;
  const agora = agoraIso();

  await withTransaction(async () => {
    const check = await get('SELECT status FROM orcamentos_venda WHERE id = ?', [atual.id]);
    if (!check || check.status !== 'ABERTO') {
      throw erro('Orçamento não está mais em aberto para edição.', 409);
    }
    await run(
      `UPDATE orcamentos_venda
       SET cliente_id = ?, validade_em = ?, subtotal_centavos = ?, desconto_centavos = ?,
           valor_total_centavos = ?, observacoes = ?, atualizado_em = ?
       WHERE id = ?`,
      [cliente.id, validadeEm, subtotalCentavos, descontoCentavos, valorTotalCentavos, observacoes, agora, atual.id]
    );
    await run('DELETE FROM orcamentos_venda_itens WHERE orcamento_id = ?', [atual.id]);
    for (const it of itens) {
      await run(
        `INSERT INTO orcamentos_venda_itens
         (id, orcamento_id, produto_id, codigo_produto, nome_produto, unidade_medida,
          quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos, observacoes, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(), atual.id, it.produto_id, it.codigo_produto, it.nome_produto, it.unidade_medida,
          it.quantidade_micros, it.valor_unitario_centavos, it.desconto_centavos, it.total_centavos, it.observacoes, agora,
        ]
      );
    }
    await registrarHistoricoVendas({
      entidade: 'ORCAMENTO_VENDA',
      entidadeId: atual.id,
      evento: 'ORCAMENTO_ATUALIZADO',
      dados: { clienteId: cliente.id, valorTotalCentavos, itens: itens.length },
      usuario,
      permissaoUtilizada: 'vendas.orcamento.criar',
    });
  });

  return obterOrcamento(atual.id);
}

export async function aprovarOrcamento(id, usuario) {
  const atual = await get('SELECT * FROM orcamentos_venda WHERE id = ?', [String(id || '').trim()]);
  if (!atual) throw erro('Orçamento não encontrado.', 404);
  if (atual.status !== 'ABERTO') {
    throw erro(`Somente orçamentos em ABERTO podem ser aprovados (atual: ${atual.status}).`, 409);
  }
  const agora = agoraIso();
  await withTransaction(async () => {
    const res = await run(
      `UPDATE orcamentos_venda
       SET status = 'APROVADO', aprovado_por = ?, aprovado_em = ?, atualizado_em = ?
       WHERE id = ? AND status = 'ABERTO'`,
      [usuario.id, agora, agora, atual.id]
    );
    if (!res.changes) throw erro('Orçamento não pôde ser aprovado.', 409);
    await registrarHistoricoVendas({
      entidade: 'ORCAMENTO_VENDA',
      entidadeId: atual.id,
      evento: 'ORCAMENTO_APROVADO',
      usuario,
      permissaoUtilizada: 'vendas.orcamento.aprovar',
    });
  });
  return obterOrcamento(atual.id);
}

export async function reabrirOrcamento(id, usuario) {
  if (!usuarioTemPermissaoEspecial(usuario, 'vendas.orcamento.reabrir')) {
    throw erro('Acesso negado: permissão vendas.orcamento.reabrir necessária.', 403);
  }
  const atual = await get('SELECT * FROM orcamentos_venda WHERE id = ?', [String(id || '').trim()]);
  if (!atual) throw erro('Orçamento não encontrado.', 404);
  if (atual.status !== 'APROVADO') {
    throw erro(`Somente orçamentos em APROVADO podem ser reabertos (atual: ${atual.status}).`, 409);
  }
  const agora = agoraIso();
  await withTransaction(async () => {
    const res = await run(
      `UPDATE orcamentos_venda
       SET status = 'ABERTO', aprovado_por = NULL, aprovado_em = NULL, atualizado_em = ?
       WHERE id = ? AND status = 'APROVADO' AND pedido_venda_id IS NULL`,
      [agora, atual.id]
    );
    if (!res.changes) throw erro('Orçamento não pôde ser reaberto.', 409);
    await registrarHistoricoVendas({
      entidade: 'ORCAMENTO_VENDA',
      entidadeId: atual.id,
      evento: 'ORCAMENTO_REABERTO',
      usuario,
      permissaoUtilizada: 'vendas.orcamento.reabrir',
    });
  });
  return obterOrcamento(atual.id);
}

export async function cancelarOrcamento(id, justificativa, usuario) {
  const motivo = textoLimpo(justificativa, 400);
  if (!motivo || motivo.length < 5) {
    throw erro('Informe uma justificativa para cancelar o orçamento (mínimo 5 caracteres).');
  }
  const atual = await get('SELECT * FROM orcamentos_venda WHERE id = ?', [String(id || '').trim()]);
  if (!atual) throw erro('Orçamento não encontrado.', 404);
  if (!['ABERTO', 'APROVADO'].includes(atual.status)) {
    throw erro(`Orçamento com status ${atual.status} não pode ser cancelado.`, 409);
  }
  const agora = agoraIso();
  await withTransaction(async () => {
    const res = await run(
      `UPDATE orcamentos_venda
       SET status = 'CANCELADO', cancelado_por = ?, cancelado_em = ?, cancelamento_justificativa = ?, atualizado_em = ?
       WHERE id = ? AND status IN ('ABERTO', 'APROVADO')`,
      [usuario.id, agora, motivo, agora, atual.id]
    );
    if (!res.changes) throw erro('Orçamento não pôde ser cancelado.', 409);
    await registrarHistoricoVendas({
      entidade: 'ORCAMENTO_VENDA',
      entidadeId: atual.id,
      evento: 'ORCAMENTO_CANCELADO',
      dados: { justificativa: motivo },
      usuario,
      permissaoUtilizada: 'vendas.orcamento.cancelar',
    });
  });
  return obterOrcamento(atual.id);
}

export async function converterOrcamentoEmPedido(id, payload, usuario) {
  const orcId = String(id || '').trim();
  const condicao = await validarCondicaoPagamentoAtiva(payload?.condicaoPagamentoId || payload?.condicao_pagamento_id);
  const previsaoEntregaEm = dataOpcional(
    payload?.previsaoEntregaEm ?? payload?.previsao_entrega_em,
    'a previsão de entrega'
  );
  const operacaoId = String(payload?.operacaoId || payload?.operacao_id || crypto.randomUUID()).trim();

  let pedidoIdCriado = null;

  await withTransaction(async () => {
    const orc = await get('SELECT * FROM orcamentos_venda WHERE id = ?', [orcId]);
    if (!orc) throw erro('Orçamento não encontrado.', 404);
    if (orc.status === 'CONVERTIDO' || orc.pedido_venda_id) {
      throw erro('Este orçamento já foi convertido em pedido de venda.', 409);
    }
    if (orc.status !== 'APROVADO') {
      throw erro('Somente orçamentos aprovados podem ser convertidos em pedido.', 409);
    }
    if (orc.validade_em && orc.validade_em < hojeIsoLocal()) {
      throw erro('Orçamento vencido. Edite a validade e aprove novamente antes de converter.', 409);
    }

    await validarClienteAtivo(orc.cliente_id);
    const itensOrc = await all('SELECT * FROM orcamentos_venda_itens WHERE orcamento_id = ? ORDER BY criado_em, id', [orc.id]);
    if (itensOrc.length === 0) throw erro('Orçamento sem itens não pode ser convertido.', 409);

    for (const it of itensOrc) {
      const prod = await get('SELECT id, nome, status FROM produtos WHERE id = ?', [it.produto_id]);
      if (!prod || String(prod.status).toUpperCase() !== 'ATIVO') {
        throw erro(`O produto "${it.nome_produto}" está inativo e impede a conversão.`, 409);
      }
    }

    const agora = agoraIso();
    const cod = await run('INSERT INTO pedidos_venda_codigos (reservado_em) VALUES (?)', [agora]);
    pedidoIdCriado = crypto.randomUUID();
    const observacoes = textoLimpo(payload?.observacoes, 1000) || orc.observacoes;

    try {
      await run(
        `INSERT INTO pedidos_venda
         (id, codigo, operacao_id, orcamento_id, cliente_id, condicao_pagamento_id, status,
          previsao_entrega_em, subtotal_centavos, desconto_centavos, valor_total_centavos, observacoes,
          criado_por, criado_por_nome, criado_em, atualizado_em)
         VALUES (?, ?, ?, ?, ?, ?, 'ABERTO', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          pedidoIdCriado, cod.lastID, operacaoId, orc.id, orc.cliente_id, condicao.id,
          previsaoEntregaEm, orc.subtotal_centavos, orc.desconto_centavos, orc.valor_total_centavos,
          observacoes, usuario.id, usuario.nomeExibicao || usuario.username, agora, agora,
        ]
      );
    } catch (e) {
      if (/UNIQUE|CONSTRAINT/i.test(String(e?.message || ''))) {
        throw erro('Este orçamento já foi convertido em pedido de venda.', 409);
      }
      throw e;
    }

    for (const it of itensOrc) {
      await run(
        `INSERT INTO pedidos_venda_itens
         (id, pedido_id, produto_id, codigo_produto, nome_produto, unidade_medida,
          quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos, observacoes, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(), pedidoIdCriado, it.produto_id, it.codigo_produto, it.nome_produto,
          it.unidade_medida, it.quantidade_micros, it.valor_unitario_centavos, it.desconto_centavos,
          it.total_centavos, it.observacoes, agora,
        ]
      );
    }

    const updOrc = await run(
      `UPDATE orcamentos_venda
       SET status = 'CONVERTIDO', pedido_venda_id = ?, convertido_por = ?, convertido_em = ?, atualizado_em = ?
       WHERE id = ? AND status = 'APROVADO' AND pedido_venda_id IS NULL`,
      [pedidoIdCriado, usuario.id, agora, agora, orc.id]
    );
    if (!updOrc.changes) {
      throw erro('Este orçamento já foi convertido em pedido de venda.', 409);
    }

    await registrarHistoricoVendas({
      entidade: 'ORCAMENTO_VENDA',
      entidadeId: orc.id,
      evento: 'ORCAMENTO_CONVERTIDO',
      dados: { pedidoVendaId: pedidoIdCriado, pedidoCodigo: cod.lastID },
      usuario,
      permissaoUtilizada: 'vendas.pedido.criar',
    });
    await registrarHistoricoVendas({
      entidade: 'PEDIDO_VENDA',
      entidadeId: pedidoIdCriado,
      evento: 'PEDIDO_CRIADO_DE_ORCAMENTO',
      dados: { orcamentoId: orc.id, orcamentoCodigo: orc.codigo, valorTotalCentavos: orc.valor_total_centavos },
      usuario,
      permissaoUtilizada: 'vendas.pedido.criar',
    });
  });

  return obterPedidoVenda(pedidoIdCriado);
}

// ===== PEDIDOS DE VENDA =====

export async function listarPedidosVenda({ q = '', status = '', limite = 200 } = {}) {
  const where = [];
  const params = [];
  const st = String(status || '').trim().toUpperCase();
  if (st) {
    if (!['ABERTO', 'CONFIRMADO', 'FATURADO', 'CANCELADO'].includes(st)) {
      throw erro('Filtro de status de pedido inválido.');
    }
    where.push('p.status = ?');
    params.push(st);
  }
  const busca = String(q || '').trim().slice(0, 120);
  if (busca) {
    const codNum = Number(busca.replace(/^PV0*/i, ''));
    const conds = [
      'c.nome_sistema LIKE ? COLLATE NOCASE',
      "printf('PV%06d', p.codigo) LIKE ? COLLATE NOCASE",
    ];
    params.push(`%${busca}%`, `%${busca}%`);
    if (Number.isInteger(codNum) && codNum > 0) {
      conds.push('p.codigo = ?');
      params.push(codNum);
    }
    where.push(`(${conds.join(' OR ')})`);
  }
  const lim = Math.min(Math.max(Number(limite) || 200, 1), 500);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await all(
    `SELECT p.*, c.codigo AS cliente_codigo, c.nome_sistema AS cliente_nome,
            cp.nome AS condicao_pagamento_nome, cp.quantidade_parcelas AS condicao_quantidade_parcelas,
            o.codigo AS orcamento_codigo, o.criado_por_nome AS orcamento_criado_por_nome
     FROM pedidos_venda p
     JOIN clientes c ON c.id = p.cliente_id
     JOIN condicoes_pagamento cp ON cp.id = p.condicao_pagamento_id
     LEFT JOIN orcamentos_venda o ON o.id = p.orcamento_id
     ${whereSql}
     ORDER BY p.codigo DESC
     LIMIT ?`,
    [...params, lim]
  );
  if (!rows.length) return [];

  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(', ');
  const itensRows = await all(
    `SELECT id, pedido_id, produto_id, codigo_produto, nome_produto, unidade_medida, quantidade_micros
     FROM pedidos_venda_itens
     WHERE pedido_id IN (${placeholders})
     ORDER BY criado_em, id`,
    ids
  );

  const disponivelCache = new Map();
  for (const it of itensRows) {
    const un = it.unidade_medida || 'UN';
    const chave = `${it.produto_id}|${un}`;
    if (!disponivelCache.has(chave)) {
      disponivelCache.set(chave, await saldoDisponivelTotal(it.produto_id, un));
    }
  }

  const itensPorPed = new Map();
  for (const it of itensRows) {
    if (!itensPorPed.has(it.pedido_id)) itensPorPed.set(it.pedido_id, []);
    const un = it.unidade_medida || 'UN';
    const chave = `${it.produto_id}|${un}`;
    itensPorPed.get(it.pedido_id).push({
      id: it.id,
      produtoId: it.produto_id,
      codigoProduto: it.codigo_produto || null,
      nomeProduto: it.nome_produto,
      unidadeMedida: un,
      quantidadeMicros: Number(it.quantidade_micros || 0),
      estoqueDisponivelMicros: Number(disponivelCache.get(chave) || 0),
    });
  }

  const crIds = [...new Set(rows.map((r) => r.conta_receber_id).filter(Boolean))];
  const resumoFinPorCr = new Map();
  if (crIds.length) {
    const crPlaceholders = crIds.map(() => '?').join(', ');
    const parcelasRows = await all(
      `SELECT p.conta_id, p.vencimento, p.status,
              (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos -
               COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                         FROM contas_receber_recebimentos r WHERE r.parcela_id = p.id), 0)) AS saldo_centavos
       FROM contas_receber_parcelas p
       WHERE p.conta_id IN (${crPlaceholders})
       ORDER BY p.vencimento ASC, p.numero ASC`,
      crIds
    );
    const hojeIso = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    for (const pr of parcelasRows) {
      if (!resumoFinPorCr.has(pr.conta_id)) {
        resumoFinPorCr.set(pr.conta_id, {
          proximoVencimento: null,
          possuiVencido: false,
          valorVencidoCentavos: 0,
        });
      }
      const saldo = Math.max(0, Number(pr.saldo_centavos || 0));
      const aberta = saldo > 0 && pr.status !== 'QUITADA' && pr.status !== 'CANCELADA';
      if (!aberta) continue;
      const info = resumoFinPorCr.get(pr.conta_id);
      if (!info.proximoVencimento || (pr.vencimento && pr.vencimento < info.proximoVencimento)) {
        info.proximoVencimento = pr.vencimento;
      }
      if ((pr.vencimento && pr.vencimento < hojeIso) || pr.status === 'VENCIDA') {
        info.possuiVencido = true;
        info.valorVencidoCentavos += saldo;
      }
    }
  }

  return rows.map((r) => {
    const ped = mapearPedido(r);
    ped.itensResumo = itensPorPed.get(r.id) || [];
    const fin = r.conta_receber_id ? resumoFinPorCr.get(r.conta_receber_id) : null;
    ped.proximoVencimento = fin?.proximoVencimento || null;
    ped.possuiVencido = Boolean(fin?.possuiVencido);
    ped.valorVencidoCentavos = Number(fin?.valorVencidoCentavos || 0);
    return ped;
  });
}

export async function obterPedidoVenda(id) {
  const row = await get(
    `SELECT p.*, c.codigo AS cliente_codigo, c.nome_sistema AS cliente_nome,
            cp.nome AS condicao_pagamento_nome, cp.quantidade_parcelas AS condicao_quantidade_parcelas,
            o.codigo AS orcamento_codigo, o.criado_por_nome AS orcamento_criado_por_nome
     FROM pedidos_venda p
     JOIN clientes c ON c.id = p.cliente_id
     JOIN condicoes_pagamento cp ON cp.id = p.condicao_pagamento_id
     LEFT JOIN orcamentos_venda o ON o.id = p.orcamento_id
     WHERE p.id = ?`,
    [String(id || '').trim()]
  );
  if (!row) throw erro('Pedido de venda não encontrado.', 404);
  const itens = await all('SELECT * FROM pedidos_venda_itens WHERE pedido_id = ? ORDER BY criado_em, id', [row.id]);
  const reservas = await listarReservasEstoque({ pedidoId: row.id });
  let contaReceber = null;
  if (row.conta_receber_id) {
    const cr = await get(
      'SELECT id, codigo, status, valor_original_centavos, valor_reconhecido_centavos, data_emissao FROM contas_receber WHERE id = ?',
      [row.conta_receber_id]
    );
    if (cr) {
      const parcelasRows = await all(
        `SELECT p.id, p.numero, p.total_parcelas, p.vencimento,
                p.valor_original_centavos, p.juros_centavos, p.multa_centavos, p.desconto_centavos, p.status,
                COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                          FROM contas_receber_recebimentos r WHERE r.parcela_id = p.id), 0) AS recebido_centavos,
                (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos -
                 COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                           FROM contas_receber_recebimentos r WHERE r.parcela_id = p.id), 0)) AS saldo_centavos
         FROM contas_receber_parcelas p
         WHERE p.conta_id = ?
         ORDER BY p.numero ASC`,
        [cr.id]
      );
      contaReceber = {
        id: cr.id,
        numero: formatarCodigo('CR', cr.codigo),
        status: cr.status,
        valorOriginalCentavos: Number(cr.valor_original_centavos),
        valorReconhecidoCentavos: Number(cr.valor_reconhecido_centavos),
        dataEmissao: cr.data_emissao,
        parcelas: parcelasRows.map((p) => ({
          id: p.id,
          numero: Number(p.numero),
          totalParcelas: Number(p.total_parcelas),
          vencimento: p.vencimento,
          valorOriginalCentavos: Number(p.valor_original_centavos),
          recebidoCentavos: Number(p.recebido_centavos || 0),
          saldoCentavos: Math.max(0, Number(p.saldo_centavos || 0)),
          status: p.status,
        })),
      };
    }
  }
  const historico = await all(
    "SELECT * FROM vendas_historico WHERE entidade = 'PEDIDO_VENDA' AND entidade_id = ? ORDER BY criado_em DESC",
    [row.id]
  );
  return {
    ...mapearPedido(row, itens),
    reservas,
    ...(contaReceber ? { contaReceber } : {}),
    historico,
  };
}

export async function criarPedidoVenda(payload, usuario) {
  const operacaoId = String(payload?.operacaoId || payload?.operacao_id || crypto.randomUUID()).trim();
  const existente = await get('SELECT id FROM pedidos_venda WHERE operacao_id = ?', [operacaoId]);
  if (existente) return obterPedidoVenda(existente.id);

  const cliente = await validarClienteAtivo(payload?.clienteId || payload?.cliente_id);
  const condicao = await validarCondicaoPagamentoAtiva(payload?.condicaoPagamentoId || payload?.condicao_pagamento_id);
  const previsaoEntregaEm = dataOpcional(
    payload?.previsaoEntregaEm ?? payload?.previsao_entrega_em,
    'a previsão de entrega'
  );
  const observacoes = textoLimpo(payload?.observacoes, 1000);
  const descontoCentavos = centavosNaoNegativos(
    payload?.descontoCentavos ?? payload?.desconto_centavos ?? 0,
    'O desconto'
  );
  const { itens, subtotalCentavos } = await prepararItensVenda(payload?.itens);
  if (descontoCentavos > subtotalCentavos) {
    throw erro('O desconto do pedido não pode ser maior que o subtotal.');
  }
  const valorTotalCentavos = subtotalCentavos - descontoCentavos;
  const id = crypto.randomUUID();
  const agora = agoraIso();

  await withTransaction(async () => {
    const dup = await get('SELECT id FROM pedidos_venda WHERE operacao_id = ?', [operacaoId]);
    if (dup) return;

    const cod = await run('INSERT INTO pedidos_venda_codigos (reservado_em) VALUES (?)', [agora]);
    await run(
      `INSERT INTO pedidos_venda
       (id, codigo, operacao_id, orcamento_id, cliente_id, condicao_pagamento_id, status,
        previsao_entrega_em, subtotal_centavos, desconto_centavos, valor_total_centavos, observacoes,
        criado_por, criado_por_nome, criado_em, atualizado_em)
       VALUES (?, ?, ?, NULL, ?, ?, 'ABERTO', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, cod.lastID, operacaoId, cliente.id, condicao.id, previsaoEntregaEm,
        subtotalCentavos, descontoCentavos, valorTotalCentavos, observacoes,
        usuario.id, usuario.nomeExibicao || usuario.username, agora, agora,
      ]
    );
    for (const it of itens) {
      await run(
        `INSERT INTO pedidos_venda_itens
         (id, pedido_id, produto_id, codigo_produto, nome_produto, unidade_medida,
          quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos, observacoes, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(), id, it.produto_id, it.codigo_produto, it.nome_produto, it.unidade_medida,
          it.quantidade_micros, it.valor_unitario_centavos, it.desconto_centavos, it.total_centavos, it.observacoes, agora,
        ]
      );
    }
    await registrarHistoricoVendas({
      entidade: 'PEDIDO_VENDA',
      entidadeId: id,
      evento: 'PEDIDO_CRIADO_DIRETO',
      dados: { codigo: cod.lastID, clienteId: cliente.id, valorTotalCentavos, itens: itens.length },
      usuario,
      permissaoUtilizada: 'vendas.pedido.criar',
    });
  });

  const criado = await get('SELECT id FROM pedidos_venda WHERE operacao_id = ?', [operacaoId]);
  return obterPedidoVenda(criado.id);
}

export async function atualizarPedidoVenda(id, payload, usuario) {
  const atual = await get('SELECT * FROM pedidos_venda WHERE id = ?', [String(id || '').trim()]);
  if (!atual) throw erro('Pedido de venda não encontrado.', 404);
  if (!['ABERTO', 'CONFIRMADO'].includes(atual.status)) {
    throw erro(`Pedido com status ${atual.status} não pode ser editado.`, 409);
  }
  if (atual.status === 'CONFIRMADO') {
    const resAtiva = await get(
      "SELECT id FROM estoque_reservas WHERE pedido_id = ? AND status IN ('ATIVA', 'CONSUMIDA') LIMIT 1",
      [atual.id]
    );
    if (resAtiva) {
      throw erro('Libere as reservas de estoque do pedido antes de editar seus itens.', 409);
    }
  }

  const cliente = await validarClienteAtivo(payload?.clienteId || payload?.cliente_id || atual.cliente_id);
  const condicao = await validarCondicaoPagamentoAtiva(
    payload?.condicaoPagamentoId || payload?.condicao_pagamento_id || atual.condicao_pagamento_id
  );
  const previsaoEntregaEm = dataOpcional(
    payload?.previsaoEntregaEm ?? payload?.previsao_entrega_em,
    'a previsão de entrega'
  );
  const observacoes = textoLimpo(payload?.observacoes, 1000);
  const descontoCentavos = centavosNaoNegativos(
    payload?.descontoCentavos ?? payload?.desconto_centavos ?? 0,
    'O desconto'
  );
  const { itens, subtotalCentavos } = await prepararItensVenda(payload?.itens);
  if (descontoCentavos > subtotalCentavos) {
    throw erro('O desconto do pedido não pode ser maior que o subtotal.');
  }
  const valorTotalCentavos = subtotalCentavos - descontoCentavos;
  const agora = agoraIso();

  await withTransaction(async () => {
    const check = await get('SELECT status FROM pedidos_venda WHERE id = ?', [atual.id]);
    if (!check || !['ABERTO', 'CONFIRMADO'].includes(check.status)) {
      throw erro('Pedido não está mais aberto ou confirmado para edição.', 409);
    }
    await run(
      `UPDATE pedidos_venda
       SET cliente_id = ?, condicao_pagamento_id = ?, previsao_entrega_em = ?,
           subtotal_centavos = ?, desconto_centavos = ?, valor_total_centavos = ?,
           observacoes = ?, atualizado_em = ?
       WHERE id = ?`,
      [
        cliente.id, condicao.id, previsaoEntregaEm, subtotalCentavos,
        descontoCentavos, valorTotalCentavos, observacoes, agora, atual.id,
      ]
    );
    await run('DELETE FROM pedidos_venda_itens WHERE pedido_id = ?', [atual.id]);
    for (const it of itens) {
      await run(
        `INSERT INTO pedidos_venda_itens
         (id, pedido_id, produto_id, codigo_produto, nome_produto, unidade_medida,
          quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos, observacoes, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(), atual.id, it.produto_id, it.codigo_produto, it.nome_produto, it.unidade_medida,
          it.quantidade_micros, it.valor_unitario_centavos, it.desconto_centavos, it.total_centavos, it.observacoes, agora,
        ]
      );
    }
    await registrarHistoricoVendas({
      entidade: 'PEDIDO_VENDA',
      entidadeId: atual.id,
      evento: 'PEDIDO_ATUALIZADO',
      dados: { clienteId: cliente.id, valorTotalCentavos, itens: itens.length },
      usuario,
      permissaoUtilizada: 'vendas.pedido.criar',
    });
  });

  return obterPedidoVenda(atual.id);
}

export async function confirmarPedidoVenda(id, usuario) {
  if (!usuarioTemPermissaoEspecial(usuario, 'vendas.pedido.confirmar')) {
    throw erro('Acesso negado: permissão vendas.pedido.confirmar necessária.', 403);
  }
  const atual = await get('SELECT * FROM pedidos_venda WHERE id = ?', [String(id || '').trim()]);
  if (!atual) throw erro('Pedido de venda não encontrado.', 404);
  if (atual.status !== 'ABERTO') {
    throw erro(`Somente pedidos em ABERTO podem ser confirmados (atual: ${atual.status}).`, 409);
  }
  const agora = agoraIso();
  await withTransaction(async () => {
    const res = await run(
      `UPDATE pedidos_venda
       SET status = 'CONFIRMADO', confirmado_por = ?, confirmado_em = ?, atualizado_em = ?
       WHERE id = ? AND status = 'ABERTO'`,
      [usuario.id, agora, agora, atual.id]
    );
    if (!res.changes) throw erro('Pedido não pôde ser confirmado.', 409);
    await registrarHistoricoVendas({
      entidade: 'PEDIDO_VENDA',
      entidadeId: atual.id,
      evento: 'PEDIDO_CONFIRMADO',
      usuario,
      permissaoUtilizada: 'vendas.pedido.confirmar',
    });
  });
  return obterPedidoVenda(atual.id);
}

function resolverPrazosCondicaoPagamento(cond) {
  const qtdParcelas = Number(cond?.quantidade_parcelas);
  if (!Number.isInteger(qtdParcelas) || qtdParcelas < 1 || qtdParcelas > 120) {
    throw erro('A quantidade de parcelas da condição de pagamento deve ser entre 1 e 120.', 409);
  }
  const jsonBruto = String(cond?.vencimentos_json || '').trim();
  if (jsonBruto) {
    let parsed;
    try {
      parsed = JSON.parse(jsonBruto);
    } catch {
      throw erro('Configuração de vencimentos da condição de pagamento é inválida.', 409);
    }
    if (!Array.isArray(parsed)) {
      throw erro('Configuração de vencimentos da condição de pagamento é inválida.', 409);
    }
    if (parsed.length > 0) {
      if (parsed.length !== qtdParcelas) {
        throw erro('Os prazos personalizados da condição de pagamento divergem da quantidade de parcelas.', 409);
      }
      const prazos = parsed.map(Number);
      for (let i = 0; i < prazos.length; i += 1) {
        if (!Number.isInteger(prazos[i]) || prazos[i] < 0) {
          throw erro('Os prazos personalizados da condição de pagamento contêm dias inválidos.', 409);
        }
        if (i > 0 && prazos[i] < prazos[i - 1]) {
          throw erro('Os prazos personalizados da condição de pagamento devem estar em ordem crescente.', 409);
        }
      }
      return prazos;
    }
  }

  const primeiro = Number(cond?.primeiro_vencimento_dias ?? 0);
  const intervalo = Number(cond?.intervalo_dias ?? 0);
  if (!Number.isInteger(primeiro) || primeiro < 0 || !Number.isInteger(intervalo) || intervalo < 0 || intervalo > 365) {
    throw erro('Prazos ou intervalos da condição de pagamento são inválidos.', 409);
  }
  return Array.from({ length: qtdParcelas }, (_, i) => primeiro + i * intervalo);
}

export async function faturarPedidoVenda(id, payload = {}, usuario) {
  if (!usuarioTemPermissaoEspecial(usuario, 'vendas.pedido.faturar')) {
    throw erro('Acesso negado: permissão vendas.pedido.faturar necessária.', 403);
  }
  const pedidoId = String(id || '').trim();
  if (!pedidoId) throw erro('Informe o identificador do pedido de venda.');
  await verificarPeriodoFiscalAberto(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }));

  const opBruto = String(payload?.operacaoId || payload?.operacao_id || '').trim();
  if (opBruto && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(opBruto)) {
    throw erro('Identificador de operação inválido.');
  }
  const opIdInformado = opBruto ? opBruto.toLowerCase() : null;

  return withTransaction(async () => {
    const atual = await get('SELECT * FROM pedidos_venda WHERE id = ?', [pedidoId]);
    if (!atual) throw erro('Pedido de venda não encontrado.', 404);

    if (atual.status === 'FATURADO') {
      if (!atual.conta_receber_id) {
        throw erro('Pedido faturado sem vínculo financeiro consistente.', 409);
      }
      const cr = await get('SELECT * FROM contas_receber WHERE id = ?', [atual.conta_receber_id]);
      if (!cr) throw erro('Título financeiro vinculado ao pedido não encontrado.', 409);
      if (cr.status === 'CANCELADO') {
        throw erro('Título financeiro vinculado ao pedido está cancelado.', 409);
      }
      if (cr.pedido_venda_id !== atual.id) {
        throw erro('Divergência no vínculo bidirecional entre pedido e título financeiro.', 409);
      }
      if (opIdInformado && opIdInformado !== cr.operacao_criacao_id) {
        throw erro('Identificador de operação divergente para pedido já faturado.', 409);
      }
      return {
        repetida: true,
        pedido: await obterPedidoVenda(atual.id),
        contaReceber: await obterContaReceber(cr.id),
      };
    }

    if (atual.status !== 'CONFIRMADO') {
      throw erro(`Somente pedidos CONFIRMADO podem ser faturados (atual: ${atual.status}).`, 409);
    }
    if (atual.conta_receber_id) {
      throw erro('O pedido já possui vínculo financeiro registrado.', 409);
    }

    const cli = await get(
      'SELECT id, codigo, tipo_pessoa, nome_completo, nome_sistema, ativo FROM clientes WHERE id = ?',
      [atual.cliente_id]
    );
    if (!cli || Number(cli.ativo) !== 1) {
      throw erro('Cliente do pedido inexistente ou inativo para faturamento.', 409);
    }

    const valorTotal = Number(atual.valor_total_centavos);
    if (!Number.isInteger(valorTotal) || valorTotal <= 0) {
      throw erro('Somente pedidos com valor total positivo podem ser faturados.', 409);
    }

    const cond = await get(
      'SELECT id, codigo, nome, status, quantidade_parcelas, intervalo_dias, primeiro_vencimento_dias, vencimentos_json FROM condicoes_pagamento WHERE id = ?',
      [atual.condicao_pagamento_id]
    );
    if (!cond) throw erro('Condição de pagamento do pedido não encontrada.', 409);
    if (String(cond.status).toUpperCase() !== 'ATIVA') {
      throw erro('A condição de pagamento do pedido está inativa.', 409);
    }
    const prazosParcelas = resolverPrazosCondicaoPagamento(cond);

    const itens = await all('SELECT * FROM pedidos_venda_itens WHERE pedido_id = ? ORDER BY criado_em, id', [atual.id]);
    if (!itens.length) {
      throw erro('Pedido sem itens não pode ser faturado.', 409);
    }

    for (const it of itens) {
      const compRow = await get(
        "SELECT COALESCE(SUM(quantidade_micros), 0) AS comprometido FROM estoque_reservas WHERE pedido_id = ? AND pedido_item_id = ? AND status IN ('ATIVA', 'CONSUMIDA')",
        [atual.id, it.id]
      );
      const comprometido = Number(compRow?.comprometido || 0);
      const requerido = Number(it.quantidade_micros);
      if (comprometido < requerido) {
        throw erro(`Reserva insuficiente para faturar o item "${it.nome_produto}".`, 409);
      }
      if (comprometido > requerido) {
        throw erro(`Reservas inconsistentes para o item "${it.nome_produto}".`, 409);
      }
    }

    const reservasAtivas = await all(
      "SELECT * FROM estoque_reservas WHERE pedido_id = ? AND status = 'ATIVA' ORDER BY criado_em, id",
      [atual.id]
    );
    for (const r of reservasAtivas) {
      await consumirReservaEstoque(r.id, {}, usuario);
    }

    if (typeof payload?.aposConsumoTeste === 'function') {
      await payload.aposConsumoTeste();
    }

    const agora = agoraIso();
    const dataEmissao = agora.slice(0, 10);
    const qtdParcelas = prazosParcelas.length;
    const valorBaseParcela = Math.floor(valorTotal / qtdParcelas);
    const restoParcelas = valorTotal - valorBaseParcela * qtdParcelas;
    const parcelasGeradas = prazosParcelas.map((dias, idx) => ({
      vencimento: somarDiasIso(dataEmissao, dias),
      valorCentavos: valorBaseParcela + (idx === qtdParcelas - 1 ? restoParcelas : 0),
    }));
    const primeiroVencimento = parcelasGeradas[0].vencimento;
    const codigoFormatado = formatarCodigo('PV', atual.codigo);
    const opIdFinal = opIdInformado || gerarUuidV4Deterministico('FATURAMENTO_PEDIDO_CR', atual.id);

    const contaReceber = await criarContaReceber(
      {
        operacaoId: opIdFinal,
        origem: 'PEDIDO_VENDA',
        clienteId: cli.id,
        sacado: cli.nome_sistema || cli.nome_completo,
        pedidoVendaId: atual.id,
        documentoOrigem: 'PEDIDO_VENDA',
        numeroDocumento: codigoFormatado,
        condicaoPagamentoId: cond.id,
        condicaoPagamentoNome: cond.nome,
        descricao: `Faturamento do Pedido ${codigoFormatado}`,
        dataEmissao,
        dataCompetencia: `${dataEmissao.slice(0, 7)}-01`,
        valorOriginalCentavos: valorTotal,
        descontoCentavos: 0,
        acrescimoCentavos: 0,
        quantidadeParcelas: qtdParcelas,
        primeiroVencimento,
        intervaloDias: Number(cond.intervalo_dias ?? 0),
        parcelas: parcelasGeradas,
        observacoes: atual.observacoes || null,
      },
      usuario
    );

    if (typeof payload?.aposTituloTeste === 'function') {
      await payload.aposTituloTeste();
    }

    const upd = await run(
      `UPDATE pedidos_venda
       SET status = 'FATURADO', faturado_por = ?, faturado_em = ?, conta_receber_id = ?, atualizado_em = ?
       WHERE id = ? AND status = 'CONFIRMADO' AND conta_receber_id IS NULL`,
      [usuario.id, agora, contaReceber.id, agora, atual.id]
    );
    if (upd.changes !== 1) {
      throw erro('Não foi possível concluir o faturamento do pedido.', 409);
    }

    if (typeof payload?.aposAtualizacaoPedidoTeste === 'function') {
      await payload.aposAtualizacaoPedidoTeste();
    }

    await registrarHistoricoVendas({
      entidade: 'PEDIDO_VENDA',
      entidadeId: atual.id,
      evento: 'PEDIDO_FATURADO',
      dados: {
        contaReceberId: contaReceber.id,
        contaReceberNumero: contaReceber.numero,
        valorTotalCentavos: valorTotal,
      },
      usuario,
      permissaoUtilizada: 'vendas.pedido.faturar',
    });

    if (typeof payload?.aposHistoricoTeste === 'function') {
      await payload.aposHistoricoTeste();
    }

    const payloadOutbox = {
      pedidoId: atual.id,
      codigoPedido: codigoFormatado,
      contaReceberId: contaReceber.id,
      numeroTitulo: contaReceber.numero,
      clienteId: cli.id,
      valorTotalCentavos: valorTotal,
      dataEmissao,
      primeiroVencimento,
      usuarioId: usuario.id,
      usuarioNome: usuario.nomeExibicao || usuario.username,
    };
    const outboxRes = await registrarEventoOutbox({
      chaveIdempotencia: `PEDIDO_VENDA_FATURADO:${atual.id}`,
      tipo: 'PEDIDO_VENDA_FATURADO',
      entidadeTipo: 'PEDIDO_VENDA',
      entidadeId: atual.id,
      payload: payloadOutbox,
    });
    if (outboxRes?.duplicado) {
      let evPayload = {};
      try { evPayload = JSON.parse(outboxRes.evento?.payload_json || '{}'); } catch {}
      if (
        outboxRes.evento?.tipo !== 'PEDIDO_VENDA_FATURADO'
        || outboxRes.evento?.entidade_tipo !== 'PEDIDO_VENDA'
        || outboxRes.evento?.entidade_id !== atual.id
        || evPayload.pedidoId !== atual.id
        || evPayload.contaReceberId !== contaReceber.id
        || Number(evPayload.valorTotalCentavos) !== valorTotal
      ) {
        throw erro('Evento Outbox preexistente incompatível para este faturamento.', 409);
      }
    }

    if (typeof payload?.aposOutboxTeste === 'function') {
      await payload.aposOutboxTeste();
    }

    return {
      repetida: false,
      pedido: await obterPedidoVenda(atual.id),
      contaReceber,
    };
  });
}

export async function listarReservasDoPedido(pedidoId, usuario) {
  if (!usuarioTemPermissaoEspecial(usuario, 'vendas.reserva.consultar')) {
    throw erro('Acesso negado: permissão vendas.reserva.consultar necessária.', 403);
  }
  const id = String(pedidoId || '').trim();
  const ped = await get('SELECT id FROM pedidos_venda WHERE id = ?', [id]);
  if (!ped) throw erro('Pedido de venda não encontrado.', 404);
  return listarReservasEstoque({ pedidoId: ped.id });
}

export async function criarReservaDoPedido(pedidoId, payload = {}, usuario) {
  if (!usuarioTemPermissaoEspecial(usuario, 'vendas.reserva.criar')) {
    throw erro('Acesso negado: permissão vendas.reserva.criar necessária.', 403);
  }
  const id = String(pedidoId || '').trim();
  return criarReservaEstoque({ ...payload, pedidoId: id });
}

export async function liberarReservaDoPedido(pedidoId, reservaId, usuario) {
  if (!usuarioTemPermissaoEspecial(usuario, 'vendas.reserva.liberar')) {
    throw erro('Acesso negado: permissão vendas.reserva.liberar necessária.', 403);
  }
  const pedId = String(pedidoId || '').trim();
  const resId = String(reservaId || '').trim();
  const ped = await get('SELECT id FROM pedidos_venda WHERE id = ?', [pedId]);
  if (!ped) throw erro('Pedido de venda não encontrado.', 404);
  const resRow = await get('SELECT id, pedido_id FROM estoque_reservas WHERE id = ?', [resId]);
  if (!resRow) throw erro('Reserva de estoque não encontrada.', 404);
  if (resRow.pedido_id !== ped.id) {
    throw erro('A reserva informada não pertence ao pedido especificado.', 409);
  }
  return liberarReservaEstoque(resRow.id);
}

export async function cancelarPedidoVenda(id, justificativa, usuario, opcoes = {}) {
  const motivo = textoLimpo(justificativa, 400);
  if (!motivo || motivo.length < 5) {
    throw erro('Informe uma justificativa para cancelar o pedido (mínimo 5 caracteres).');
  }
  const pedId = String(id || '').trim();
  const agora = agoraIso();
  await withTransaction(async () => {
    const atual = await get('SELECT * FROM pedidos_venda WHERE id = ?', [pedId]);
    if (!atual) throw erro('Pedido de venda não encontrado.', 404);
    if (!['ABERTO', 'CONFIRMADO'].includes(atual.status)) {
      throw erro(`Pedido com status ${atual.status} não pode ser cancelado.`, 409);
    }

    const reservasPedido = await all(
      'SELECT id, status FROM estoque_reservas WHERE pedido_id = ? ORDER BY criado_em, id',
      [atual.id]
    );
    if (reservasPedido.some((r) => r.status === 'CONSUMIDA')) {
      throw erro('Pedido possui reservas já consumidas no estoque; estorne a baixa física antes de cancelar.', 409);
    }

    let reservasLiberadas = 0;
    for (const r of reservasPedido) {
      if (r.status === 'ATIVA') {
        await liberarReservaEstoque(r.id);
        reservasLiberadas += 1;
        if (typeof opcoes?.aposLiberacaoTeste === 'function') {
          await opcoes.aposLiberacaoTeste(r, reservasLiberadas);
        }
      }
    }

    const res = await run(
      `UPDATE pedidos_venda
       SET status = 'CANCELADO', orcamento_id = NULL, cancelado_por = ?, cancelado_em = ?, cancelamento_justificativa = ?, atualizado_em = ?
       WHERE id = ? AND status IN ('ABERTO', 'CONFIRMADO')`,
      [usuario.id, agora, motivo, agora, atual.id]
    );
    if (!res.changes) throw erro('Pedido não pôde ser cancelado.', 409);

    if (atual.orcamento_id) {
      await run(
        `UPDATE orcamentos_venda
         SET status = 'APROVADO', pedido_venda_id = NULL, convertido_por = NULL, convertido_em = NULL, atualizado_em = ?
         WHERE id = ? AND status = 'CONVERTIDO'`,
        [agora, atual.orcamento_id]
      );
      await registrarHistoricoVendas({
        entidade: 'ORCAMENTO_VENDA',
        entidadeId: atual.orcamento_id,
        evento: 'ORCAMENTO_RETORNADO_APROVADO',
        dados: { pedidoIdCancelado: atual.id, justificativa: motivo },
        usuario,
        permissaoUtilizada: 'vendas.pedido.cancelar',
      });
    }

    await registrarHistoricoVendas({
      entidade: 'PEDIDO_VENDA',
      entidadeId: atual.id,
      evento: 'PEDIDO_CANCELADO',
      dados: { justificativa: motivo, reservasLiberadas, orcamentoIdAnterior: atual.orcamento_id || null },
      usuario,
      permissaoUtilizada: 'vendas.pedido.cancelar',
    });
  });
  return obterPedidoVenda(pedId);
}

export async function excluirPedidoVenda(id) {
  const pedId = String(id || '').trim();
  if (!pedId) throw erro('Pedido de venda não informado.');

  return withTransaction(async () => {
    const ped = await get(
      'SELECT id, codigo, status, conta_receber_id, orcamento_id FROM pedidos_venda WHERE id = ?',
      [pedId]
    );
    if (!ped) throw erro('Pedido de venda não encontrado.', 404);

    if (ped.status === 'FATURADO' || ped.conta_receber_id) {
      throw erro('Não é possível excluir um pedido faturado ou vinculado a Contas a Receber.', 409);
    }
    if (ped.status === 'CONFIRMADO') {
      throw erro('Cancele o pedido antes de excluí-lo.', 409);
    }

    const reservaAtivaOuConsumida = await get(
      "SELECT id FROM estoque_reservas WHERE pedido_id = ? AND status IN ('ATIVA', 'CONSUMIDA') LIMIT 1",
      [pedId]
    );
    if (reservaAtivaOuConsumida) {
      throw erro('Este pedido possui reservas ativas ou consumidas no estoque e não pode ser excluído.', 409);
    }

    await run("DELETE FROM estoque_reservas WHERE pedido_id = ? AND status = 'LIBERADA'", [pedId]);
    await run('DELETE FROM pedidos_venda WHERE id = ?', [pedId]);
    if (ped.orcamento_id) {
      await run(
        `UPDATE orcamentos_venda
         SET status = 'APROVADO', pedido_venda_id = NULL, convertido_por = NULL, convertido_em = NULL, atualizado_em = ?
         WHERE id = ? AND status = 'CONVERTIDO'`,
        [agoraIso(), ped.orcamento_id]
      );
    }
    return {
      id: ped.id,
      codigoFormatado: formatarCodigo('PV', ped.codigo),
      status: ped.status,
    };
  });
}

// ===== RELATÓRIOS E EXPORTAÇÃO CSV DE VENDAS =====

function dataFiltroValida(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim());
}

export function sanitizarCelulaCsv(valor) {
  const bruto = String(valor ?? '');
  const protegido = /^(?:[\s\u0000-\u001F\u007F]*[=+\-@]|[\t\r])/.test(bruto) ? `'${bruto}` : bruto;
  return `"${protegido.replace(/"/g, '""')}"`;
}

export function formatarCelulaNumericaCsv(valor) {
  const bruto = String(valor ?? '').trim();
  if (/^-?\d+(?:[.,]\d+)?$/.test(bruto)) {
    return `"${bruto}"`;
  }
  return sanitizarCelulaCsv(bruto);
}

export async function gerarRelatorioVendas(filtros = {}) {
  const where = ['1=1'];
  const params = [];

  const dataInicial = String(filtros.dataInicial || '').trim();
  const dataFinal = String(filtros.dataFinal || '').trim();
  if (dataInicial) {
    if (!dataFiltroValida(dataInicial)) throw erro('Data inicial inválida. Use o formato YYYY-MM-DD.');
    where.push("date(p.criado_em, '-3 hours') >= date(?)");
    params.push(dataInicial);
  }
  if (dataFinal) {
    if (!dataFiltroValida(dataFinal)) throw erro('Data final inválida. Use o formato YYYY-MM-DD.');
    where.push("date(p.criado_em, '-3 hours') <= date(?)");
    params.push(dataFinal);
  }

  const clienteId = String(filtros.clienteId || '').trim();
  if (clienteId) {
    where.push('p.cliente_id = ?');
    params.push(clienteId);
  }
  const clienteTexto = String(filtros.cliente || '').trim().slice(0, 120);
  if (clienteTexto) {
    where.push('(c.nome_sistema LIKE ? COLLATE NOCASE OR c.nome_completo LIKE ? COLLATE NOCASE)');
    params.push(`%${clienteTexto}%`, `%${clienteTexto}%`);
  }

  const statusPed = String(filtros.status || '').trim().toUpperCase();
  if (statusPed && statusPed !== 'TODOS') {
    if (!['ABERTO', 'CONFIRMADO', 'FATURADO', 'CANCELADO'].includes(statusPed)) {
      throw erro('Filtro de situação do pedido inválido.');
    }
    where.push('p.status = ?');
    params.push(statusPed);
  }

  const sitFat = String(filtros.situacaoFaturamento || '').trim().toUpperCase();
  if (sitFat && sitFat !== 'TODOS') {
    if (sitFat === 'FATURADO') {
      where.push("p.status = 'FATURADO' AND p.conta_receber_id IS NOT NULL");
    } else if (sitFat === 'NAO_FATURADO') {
      where.push("(p.status <> 'FATURADO' OR p.conta_receber_id IS NULL)");
    } else {
      throw erro('Filtro de situação do faturamento inválido.');
    }
  }

  const origemVenda = String(filtros.origemVenda || '').trim().toUpperCase();
  const condicaoPdvSql = "(p.codigo_pdv_numero IS NOT NULL OR COALESCE(p.observacoes, '') LIKE 'Venda PDV%' OR EXISTS (SELECT 1 FROM pdv_caixa_vendas pv WHERE pv.pedido_id = p.id))";
  if (origemVenda && origemVenda !== 'TODOS') {
    if (origemVenda === 'PDV') {
      where.push(condicaoPdvSql);
    } else if (origemVenda === 'PEDIDO') {
      where.push(`NOT ${condicaoPdvSql}`);
    } else {
      throw erro('Filtro de origem da venda inválido.');
    }
  }

  const limite = Math.min(Math.max(Number(filtros.limite) || 500, 1), 2000);
  const whereSql = where.join(' AND ');
  const [rows, resumoRow, origemRow, abcRows] = await Promise.all([
    all(
      `SELECT p.id, p.codigo, p.codigo_pdv_formatado, p.observacoes, p.status, p.valor_total_centavos, p.criado_em, p.faturado_em, p.conta_receber_id,
              date(p.criado_em, '-3 hours') AS data_pedido,
              CASE WHEN p.faturado_em IS NOT NULL THEN date(p.faturado_em, '-3 hours') ELSE NULL END AS data_faturamento,
              c.id AS cliente_id, c.codigo AS cliente_codigo, c.nome_sistema AS cliente_nome,
              cr.codigo AS conta_receber_codigo,
              CASE WHEN ${condicaoPdvSql} THEN 'PDV' ELSE 'PEDIDO' END AS origem_venda
       FROM pedidos_venda p
       JOIN clientes c ON c.id = p.cliente_id
       LEFT JOIN contas_receber cr ON cr.id = p.conta_receber_id
       WHERE ${whereSql}
       ORDER BY p.codigo DESC
       LIMIT ?`,
      [...params, limite]
    ),
    get(
      `SELECT
         COUNT(*) AS quantidadePedidos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' THEN p.valor_total_centavos ELSE 0 END), 0) AS valorTotalCentavos,
         COALESCE(SUM(CASE WHEN p.status = 'FATURADO' AND p.conta_receber_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS quantidadeFaturados,
         COALESCE(SUM(CASE WHEN p.status = 'FATURADO' AND p.conta_receber_id IS NOT NULL THEN p.valor_total_centavos ELSE 0 END), 0) AS valorFaturadosCentavos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND NOT (p.status = 'FATURADO' AND p.conta_receber_id IS NOT NULL) THEN 1 ELSE 0 END), 0) AS quantidadeNaoFaturados,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND NOT (p.status = 'FATURADO' AND p.conta_receber_id IS NOT NULL) THEN p.valor_total_centavos ELSE 0 END), 0) AS valorNaoFaturadosCentavos,
         COALESCE(SUM(CASE WHEN p.status = 'CANCELADO' THEN 1 ELSE 0 END), 0) AS quantidadeCancelados
       FROM pedidos_venda p
       JOIN clientes c ON c.id = p.cliente_id
       WHERE ${whereSql}`,
      params
    ),
    get(
      `SELECT
         COALESCE(SUM(CASE WHEN NOT ${condicaoPdvSql} THEN 1 ELSE 0 END), 0) AS qtdPedidos,
         COALESCE(SUM(CASE WHEN NOT ${condicaoPdvSql} AND p.status <> 'CANCELADO' THEN p.valor_total_centavos ELSE 0 END), 0) AS valPedidosCentavos,
         COALESCE(SUM(CASE WHEN ${condicaoPdvSql} THEN 1 ELSE 0 END), 0) AS qtdPdv,
         COALESCE(SUM(CASE WHEN ${condicaoPdvSql} AND p.status <> 'CANCELADO' THEN p.valor_total_centavos ELSE 0 END), 0) AS valPdvCentavos
       FROM pedidos_venda p
       JOIN clientes c ON c.id = p.cliente_id
       WHERE ${whereSql}`,
      params
    ),
    all(
      `SELECT pr.id AS produto_id, pr.codigo AS produto_codigo, pr.nome AS produto_nome, pr.unidade_medida,
              SUM(i.quantidade_micros) AS quantidade_micros,
              SUM(i.total_centavos) AS valor_total_centavos
       FROM pedidos_venda_itens i
       JOIN pedidos_venda p ON p.id = i.pedido_id
       JOIN clientes c ON c.id = p.cliente_id
       JOIN produtos pr ON pr.id = i.produto_id
       WHERE ${whereSql} AND p.status <> 'CANCELADO'
       GROUP BY pr.id, pr.codigo, pr.nome, pr.unidade_medida
       ORDER BY valor_total_centavos DESC, quantidade_micros DESC
       LIMIT 20`,
      params
    ),
  ]);

  const linhas = rows.map((r) => {
    const faturado = r.status === 'FATURADO' && Boolean(r.conta_receber_id);
    const valorTotalCentavos = Number(r.valor_total_centavos || 0);
    const semCliente = String(r.observacoes || '').includes('[SEM_CLIENTE]');
    return {
      id: r.id,
      numeroPedido: formatarCodigo('PV', r.codigo),
      codigoPdvFormatado: r.codigo_pdv_formatado || null,
      origemVenda: r.origem_venda || 'PEDIDO',
      clienteId: semCliente ? null : r.cliente_id,
      clienteCodigo: semCliente ? null : (r.cliente_codigo ? formatarCodigo('CLI', r.cliente_codigo) : null),
      clienteNome: semCliente ? 'Sem cliente' : r.cliente_nome,
      dataPedido: r.data_pedido,
      statusPedido: r.status,
      valorTotalCentavos,
      valorTotal: valorTotalCentavos / 100,
      dataFaturamento: faturado ? r.data_faturamento : null,
      situacaoFaturamento: faturado ? 'FATURADO' : 'NAO_FATURADO',
      contaReceberNumero: r.conta_receber_codigo ? formatarCodigo('CR', r.conta_receber_codigo) : null,
    };
  });

  const quantidadePedidos = Number(resumoRow?.quantidadePedidos || 0);
  const valorTotalCentavos = Number(resumoRow?.valorTotalCentavos || 0);
  const quantidadeFaturados = Number(resumoRow?.quantidadeFaturados || 0);
  const valorFaturadosCentavos = Number(resumoRow?.valorFaturadosCentavos || 0);
  const quantidadeNaoFaturados = Number(resumoRow?.quantidadeNaoFaturados || 0);
  const valorNaoFaturadosCentavos = Number(resumoRow?.valorNaoFaturadosCentavos || 0);
  const quantidadeCancelados = Number(resumoRow?.quantidadeCancelados || 0);

  const totalAbcCentavos = (abcRows || []).reduce((s, r) => s + Number(r.valor_total_centavos || 0), 0);
  const curvaAbcProdutos = (abcRows || []).map((r) => {
    const val = Number(r.valor_total_centavos || 0);
    return {
      produtoId: r.produto_id,
      codigo: r.produto_codigo ? formatarCodigo('PROD', r.produto_codigo) : null,
      nome: r.produto_nome,
      unidadeMedida: r.unidade_medida,
      quantidadeTotal: Number(r.quantidade_micros || 0) / 1_000_000,
      valorTotalCentavos: val,
      percentualParticipacao: totalAbcCentavos > 0 ? Number(((val * 100) / totalAbcCentavos).toFixed(2)) : 0,
    };
  });

  return {
    filtros: {
      dataInicial: dataInicial || null,
      dataFinal: dataFinal || null,
      clienteId: clienteId || null,
      cliente: clienteTexto || null,
      status: statusPed || 'TODOS',
      situacaoFaturamento: sitFat || 'TODOS',
      origemVenda: origemVenda || 'TODOS',
    },
    linhas,
    comparativoOrigem: {
      pedidos: {
        quantidade: Number(origemRow?.qtdPedidos || 0),
        valorTotalCentavos: Number(origemRow?.valPedidosCentavos || 0),
      },
      pdv: {
        quantidade: Number(origemRow?.qtdPdv || 0),
        valorTotalCentavos: Number(origemRow?.valPdvCentavos || 0),
      },
    },
    curvaAbcProdutos,
    resumo: {
      quantidadePedidos,
      valorTotalCentavos,
      valorTotal: valorTotalCentavos / 100,
      quantidadeFaturados,
      valorFaturadosCentavos,
      valorFaturados: valorFaturadosCentavos / 100,
      quantidadeNaoFaturados,
      valorNaoFaturadosCentavos,
      valorNaoFaturados: valorNaoFaturadosCentavos / 100,
      quantidadeCancelados,
      limitado: linhas.length < quantidadePedidos,
    },
  };
}

export function exportarRelatorioVendasCsv(relatorio) {
  const cabecalho = [
    'Pedido',
    'Cód. Cliente',
    'Cliente',
    'Data do Pedido',
    'Situação do Pedido',
    'Valor Total (R$)',
    'Data do Faturamento',
    'Situação do Faturamento',
    'Título CR',
  ].map(sanitizarCelulaCsv).join(';');

  const linhas = (relatorio?.linhas || []).map((l) => [
    sanitizarCelulaCsv(l.numeroPedido),
    sanitizarCelulaCsv(l.clienteCodigo || ''),
    sanitizarCelulaCsv(l.clienteNome),
    sanitizarCelulaCsv(l.dataPedido || ''),
    sanitizarCelulaCsv(l.statusPedido),
    formatarCelulaNumericaCsv((Number(l.valorTotalCentavos || 0) / 100).toFixed(2).replace('.', ',')),
    sanitizarCelulaCsv(l.dataFaturamento || ''),
    sanitizarCelulaCsv(l.situacaoFaturamento === 'FATURADO' ? 'Faturado' : 'Não faturado'),
    sanitizarCelulaCsv(l.contaReceberNumero || ''),
  ].join(';'));

  return `\uFEFF${[cabecalho, ...linhas].join('\r\n')}\r\n`;
}

export async function finalizarVendaPdv(payload = {}, usuario) {
  const temPermPdv = usuarioTemPermissaoEspecial(usuario, 'vendas.pdv.operar');
  if (!temPermPdv && !usuarioTemPermissaoEspecial(usuario, 'vendas.pedido.criar')) {
    throw erro('Acesso negado: permissão vendas.pdv.operar necessária.', 403);
  }
  if (!temPermPdv && !usuarioTemPermissaoEspecial(usuario, 'vendas.pedido.faturar')) {
    throw erro('Acesso negado: permissão vendas.pedido.faturar necessária.', 403);
  }
  const opBruto = String(payload?.operacaoId || payload?.operacao_id || '').trim();
  if (opBruto && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(opBruto)) {
    throw erro('Identificador de operação inválido.');
  }
  const opId = opBruto ? opBruto.toLowerCase() : crypto.randomUUID();
  const caixaAberto = await get(`SELECT id FROM pdv_caixas WHERE status = 'ABERTO' LIMIT 1`);
  if (!caixaAberto) {
    throw erro('É necessário abrir o caixa antes de finalizar vendas no PDV.', 409);
  }
  const depositoId = String(payload?.depositoId || payload?.deposito_id || '').trim();
  if (!depositoId) throw erro('Selecione o depósito para baixa de estoque.');

  const receberAgora = Boolean(payload?.receberAgora);
  const contaBancariaId = String(payload?.contaBancariaId || payload?.conta_bancaria_id || '').trim();
  const formaPagamento = String(payload?.formaPagamento || payload?.forma_pagamento || 'DINHEIRO').trim().toUpperCase();
  const pagamentosMistoRaw = Array.isArray(payload?.pagamentos) ? payload.pagamentos : [];
  const pagamentosMisto = pagamentosMistoRaw
    .map((pg) => ({
      formaPagamento: String(pg?.formaPagamento || pg?.forma_pagamento || '').trim().toUpperCase(),
      contaBancariaId: String(pg?.contaBancariaId || pg?.conta_bancaria_id || '').trim(),
      valorCentavos: Number(pg?.valorCentavos ?? pg?.valor_centavos ?? 0),
    }))
    .filter((pg) => pg.valorCentavos > 0);

  if (receberAgora) {
    if (!temPermPdv && !usuarioTemPermissaoEspecial(usuario, 'financeiro.contas_receber.receber')) {
      throw erro('Acesso negado: permissão financeiro.contas_receber.receber necessária para baixar no ato.', 403);
    }
    if (pagamentosMisto.length > 0) {
      for (const pg of pagamentosMisto) {
        if (!pg.formaPagamento) throw erro('Informe a forma de pagamento de todas as parcelas do pagamento misto.');
        if (!pg.contaBancariaId) throw erro('Selecione a conta bancária de todas as formas do pagamento misto.');
        if (!Number.isInteger(pg.valorCentavos) || pg.valorCentavos <= 0) {
          throw erro('Informe valores válidos em centavos no pagamento misto.');
        }
      }
    } else if (!contaBancariaId) {
      throw erro('Selecione a conta bancária para recebimento no PDV.');
    }
  }

  const semIdentificacaoCliente = !String(payload?.clienteId || payload?.cliente_id || '').trim();
  let clienteIdFinal = String(payload?.clienteId || payload?.cliente_id || '').trim();
  if (!clienteIdFinal) {
    const cliConsumidor = await get(
      `SELECT id FROM clientes
       WHERE ativo = 1
       ORDER BY CASE WHEN LOWER(nome_sistema) LIKE '%consumidor%' THEN 0 ELSE 1 END, codigo ASC
       LIMIT 1`
    );
    if (!cliConsumidor?.id) {
      throw erro('Nenhum cliente ativo cadastrado para venda sem identificação no PDV.', 409);
    }
    clienteIdFinal = cliConsumidor.id;
  }

  const opToken = String(payload?.operadorToken || '').trim();
  let usuarioVenda = usuario;
  if (opToken) {
    const opDados = verificarTokenOperadorPdv(opToken);
    if (!opDados) {
      throw erro('Sublogin do operador PDV inválido ou expirado. Faça o sublogin novamente.', 401);
    }
    usuarioVenda = {
      ...usuario,
      id: opDados.id,
      username: opDados.username,
      nomeExibicao: opDados.nomeExibicao,
      nome: opDados.nomeExibicao,
    };
  }
  usuarioVenda = {
    ...usuarioVenda,
    flags: {
      ...(usuarioVenda?.flags || {}),
      ...(temPermPdv ? {
        'vendas.pedido.criar': true,
        'vendas.pedido.confirmar': true,
        'vendas.reserva.criar': true,
        'vendas.pedido.faturar': true,
        ...(receberAgora ? { 'financeiro.contas_receber.receber': true } : {}),
      } : {}),
    },
  };

  const hojeLocal = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

  return withTransaction(async () => {
    let pedido = await criarPedidoVenda(
      {
        operacaoId: opId,
        clienteId: clienteIdFinal,
        condicaoPagamentoId: payload?.condicaoPagamentoId || payload?.condicao_pagamento_id,
        previsaoEntregaEm: hojeLocal,
        descontoCentavos: payload?.descontoCentavos ?? payload?.desconto_centavos ?? 0,
        observacoes: textoLimpo(payload?.observacoes, 1000)
          || `Venda PDV${semIdentificacaoCliente ? ' [SEM_CLIENTE]' : ''} (${usuarioVenda.nomeExibicao || usuarioVenda.username})`,
        itens: payload?.itens,
      },
      usuarioVenda
    );

    if (pedido.status === 'FATURADO') {
      const cr = pedido.contaReceberId ? await obterContaReceber(pedido.contaReceberId) : null;
      return { repetida: true, pedido, contaReceber: cr, recebimentoRealizado: false };
    }

    if (pedido.status === 'ABERTO') {
      pedido = await confirmarPedidoVenda(pedido.id, usuarioVenda);
    }

    for (const it of pedido.itens || []) {
      await criarReservaDoPedido(
        pedido.id,
        {
          pedidoItemId: it.id,
          depositoId,
          quantidade: String(it.quantidade),
        },
        usuarioVenda
      );
    }

    const opFat = gerarUuidV4Deterministico('PDV_FATURAMENTO', opId);
    const fat = await faturarPedidoVenda(pedido.id, { operacaoId: opFat }, usuarioVenda);
    let recebimentoRealizado = false;
    let contaReceber = fat.contaReceber;

    if (receberAgora && contaReceber?.id && Array.isArray(contaReceber.parcelas) && contaReceber.parcelas.length === 1) {
      const parc = contaReceber.parcelas[0];
      const valorRec = Number(parc.saldo_centavos ?? parc.saldoCentavos ?? parc.valor_original_centavos ?? parc.valorOriginalCentavos ?? 0);
      if (valorRec > 0) {
        if (pagamentosMisto.length > 0) {
          const somaMisto = pagamentosMisto.reduce((acc, pg) => acc + pg.valorCentavos, 0);
          if (somaMisto !== valorRec) {
            throw erro(`A soma do pagamento misto (${(somaMisto / 100).toFixed(2)}) deve ser igual ao total da venda (${(valorRec / 100).toFixed(2)}).`);
          }
          for (let i = 0; i < pagamentosMisto.length; i += 1) {
            const pg = pagamentosMisto[i];
            const opRec = gerarUuidV4Deterministico('PDV_RECEBIMENTO', `${opId}_${i}`);
            const recRes = await registrarRecebimento(
              contaReceber.id,
              parc.id,
              {
                operacaoId: opRec,
                contaBancariaId: pg.contaBancariaId,
                formaPagamento: pg.formaPagamento,
                valorCentavos: pg.valorCentavos,
                dataRecebimento: hojeLocal,
                observacoes: `Recebimento misto PDV (${pedido.codigoFormatado}) - ${pg.formaPagamento}`,
              },
              usuarioVenda
            );
            contaReceber = recRes.conta || contaReceber;
          }
          recebimentoRealizado = true;
        } else {
          const opRec = gerarUuidV4Deterministico('PDV_RECEBIMENTO', opId);
          const recRes = await registrarRecebimento(
            contaReceber.id,
            parc.id,
            {
              operacaoId: opRec,
              contaBancariaId,
              formaPagamento,
              valorCentavos: valorRec,
              dataRecebimento: hojeLocal,
              observacoes: `Recebimento automático PDV (${pedido.codigoFormatado})`,
            },
            usuarioVenda
          );
          contaReceber = recRes.conta || contaReceber;
          recebimentoRealizado = true;
        }
      }
    }

    await run(`INSERT OR IGNORE INTO pdv_venda_codigos (chave, ultimo_codigo) VALUES ('PDV', 0)`);
    await run(`UPDATE pdv_venda_codigos SET ultimo_codigo = ultimo_codigo + 1 WHERE chave = 'PDV'`);
    const seqPdv = await get(`SELECT ultimo_codigo FROM pdv_venda_codigos WHERE chave = 'PDV'`);
    const numeroPdv = Number(seqPdv?.ultimo_codigo || 1);
    const codigoPdvFormatado = `PDV${String(numeroPdv).padStart(6, '0')}`;
    await run(
      `UPDATE pedidos_venda SET codigo_pdv_numero = ?, codigo_pdv_formatado = ? WHERE id = ?`,
      [numeroPdv, codigoPdvFormatado, pedido.id]
    );

    const pedidoFinal = await obterPedidoVenda(pedido.id);
    if (pedidoFinal) {
      pedidoFinal.codigoPdvNumero = numeroPdv;
      pedidoFinal.codigoPdvFormatado = codigoPdvFormatado;
    }
    const caixaAberto = await get(
      `SELECT id FROM pdv_caixas WHERE status = 'ABERTO' ORDER BY datetime(aberto_em) DESC LIMIT 1`
    );
    if (caixaAberto?.id) {
      if (receberAgora && pagamentosMisto.length > 0) {
        for (const pg of pagamentosMisto) {
          await run(
            `INSERT INTO pdv_caixa_vendas (id, caixa_id, pedido_id, forma_pagamento, valor_centavos, criado_em)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), caixaAberto.id, pedidoFinal.id, pg.formaPagamento, pg.valorCentavos, agoraIso()]
          );
        }
      } else {
        const formaVenda = receberAgora ? formaPagamento : 'A_PRAZO';
        await run(
          `INSERT INTO pdv_caixa_vendas (id, caixa_id, pedido_id, forma_pagamento, valor_centavos, criado_em)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            caixaAberto.id,
            pedidoFinal.id,
            formaVenda,
            Number(pedidoFinal.valorTotalCentavos || 0),
            agoraIso(),
          ]
        );
      }
    }

    return {
      repetida: false,
      pedido: pedidoFinal,
      contaReceber,
      recebimentoRealizado,
    };
  });
}

function resolverOperadorCaixa(payload, usuario) {
  const opToken = String(payload?.operadorToken || '').trim();
  if (opToken) {
    const opDados = verificarTokenOperadorPdv(opToken);
    if (!opDados) {
      throw erro('Sublogin do operador PDV inválido ou expirado. Faça o sublogin novamente.', 401);
    }
    return {
      id: opDados.id,
      username: opDados.username,
      nome: opDados.nomeExibicao || opDados.username,
    };
  }
  return {
    id: usuario?.id || null,
    username: usuario?.username || null,
    nome: usuario?.nomeExibicao || usuario?.nome || usuario?.username || 'Operador',
  };
}

async function calcularResumoCaixaPdv(caixa) {
  if (!caixa) return null;
  const vendas = await all(
    `SELECT forma_pagamento, COALESCE(SUM(valor_centavos), 0) AS total_centavos, COUNT(*) AS qtd
     FROM pdv_caixa_vendas
     WHERE caixa_id = ?
     GROUP BY forma_pagamento`,
    [caixa.id]
  );
  let totalVendasDinheiroCentavos = 0;
  let totalVendasOutrosCentavos = 0;
  let quantidadeVendas = 0;
  for (const v of vendas) {
    const val = Number(v.total_centavos || 0);
    quantidadeVendas += Number(v.qtd || 0);
    if (String(v.forma_pagamento || '').toUpperCase() === 'DINHEIRO') {
      totalVendasDinheiroCentavos += val;
    } else {
      totalVendasOutrosCentavos += val;
    }
  }
  const valorAberturaCentavos = Number(caixa.valor_abertura_centavos || 0);
  const totalVendasCentavos = totalVendasDinheiroCentavos + totalVendasOutrosCentavos;
  const saldoEsperadoDinheiroCentavos = valorAberturaCentavos + totalVendasDinheiroCentavos;
  const saldoEsperadoTotalCentavos = valorAberturaCentavos + totalVendasCentavos;
  return {
    id: caixa.id,
    status: caixa.status,
    operadorId: caixa.operador_id,
    operadorUsername: caixa.operador_username,
    operadorNome: caixa.operador_nome,
    contaBancariaId: caixa.conta_bancaria_id || null,
    valorAberturaCentavos,
    totalVendasDinheiroCentavos,
    totalVendasOutrosCentavos,
    totalVendasCentavos,
    saldoEsperadoDinheiroCentavos,
    saldoEsperadoTotalCentavos,
    valorInformadoDinheiroCentavos: caixa.valor_informado_dinheiro_centavos === null || caixa.valor_informado_dinheiro_centavos === undefined
      ? null
      : Number(caixa.valor_informado_dinheiro_centavos),
    diferencaCentavos: caixa.diferenca_centavos === null || caixa.diferenca_centavos === undefined
      ? null
      : Number(caixa.diferenca_centavos),
    quantidadeVendas,
    observacoesAbertura: caixa.observacoes_abertura || null,
    observacoesFechamento: caixa.observacoes_fechamento || null,
    abertoEm: caixa.aberto_em,
    fechadoEm: caixa.fechado_em || null,
  };
}

export async function obterCaixaPdvAtual() {
  const aberto = await get(
    `SELECT * FROM pdv_caixas WHERE status = 'ABERTO' ORDER BY datetime(aberto_em) DESC LIMIT 1`
  );
  const historicoRows = await all(
    `SELECT * FROM pdv_caixas WHERE status = 'FECHADO' ORDER BY datetime(fechado_em) DESC LIMIT 10`
  );
  const seqRow = await get(`SELECT ultimo_codigo FROM pdv_venda_codigos WHERE chave = 'PDV'`);
  const proximoNumeroPdv = Number(seqRow?.ultimo_codigo || 0) + 1;
  const proximoCodigoPdv = `PDV${String(proximoNumeroPdv).padStart(6, '0')}`;
  const caixaAtual = aberto ? await calcularResumoCaixaPdv(aberto) : null;
  const historico = await Promise.all(historicoRows.map((c) => calcularResumoCaixaPdv(c)));
  return { caixaAtual, historico, proximoNumeroPdv, proximoCodigoPdv };
}

export async function abrirCaixaPdv(payload = {}, usuario) {
  if (!usuarioTemPermissaoEspecial(usuario, 'vendas.pdv.operar') && !usuarioTemPermissaoEspecial(usuario, 'vendas.pedido.criar')) {
    throw erro('Acesso negado: permissão vendas.pdv.operar necessária.', 403);
  }
  const jaAberto = await get(`SELECT id FROM pdv_caixas WHERE status = 'ABERTO' LIMIT 1`);
  if (jaAberto) {
    throw erro('Já existe um caixa aberto no PDV. Feche o caixa atual antes de abrir outro.', 409);
  }
  const valorAberturaCentavos = centavosNaoNegativos(
    payload?.valorAberturaCentavos ?? payload?.valor_abertura_centavos ?? 0,
    'O valor de abertura (troco)'
  );
  const op = resolverOperadorCaixa(payload, usuario);
  const id = crypto.randomUUID();
  const agora = agoraIso();
  await run(
    `INSERT INTO pdv_caixas (
       id, operador_id, operador_username, operador_nome, conta_bancaria_id,
       valor_abertura_centavos, observacoes_abertura, status, aberto_em
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ABERTO', ?)`,
    [
      id,
      op.id,
      op.username,
      op.nome,
      textoLimpo(payload?.contaBancariaId ?? payload?.conta_bancaria_id, 80),
      valorAberturaCentavos,
      textoLimpo(payload?.observacoes, 500),
      agora,
    ]
  );
  const criado = await get('SELECT * FROM pdv_caixas WHERE id = ?', [id]);
  return calcularResumoCaixaPdv(criado);
}

export async function fecharCaixaPdv(payload = {}, usuario) {
  if (!usuarioTemPermissaoEspecial(usuario, 'vendas.pdv.operar') && !usuarioTemPermissaoEspecial(usuario, 'vendas.pedido.criar')) {
    throw erro('Acesso negado: permissão vendas.pdv.operar necessária.', 403);
  }
  const caixaId = String(payload?.caixaId || payload?.caixa_id || '').trim();
  const aberto = caixaId
    ? await get(`SELECT * FROM pdv_caixas WHERE id = ? AND status = 'ABERTO'`, [caixaId])
    : await get(`SELECT * FROM pdv_caixas WHERE status = 'ABERTO' ORDER BY datetime(aberto_em) DESC LIMIT 1`);
  if (!aberto) {
    throw erro('Nenhum caixa aberto encontrado para fechamento.', 409);
  }
  const valorInformadoDinheiroCentavos = centavosNaoNegativos(
    payload?.valorInformadoDinheiroCentavos ?? payload?.valor_informado_dinheiro_centavos,
    'O valor em dinheiro contado no fechamento'
  );
  resolverOperadorCaixa(payload, usuario);
  const resumo = await calcularResumoCaixaPdv(aberto);
  const diferencaCentavos = valorInformadoDinheiroCentavos - resumo.saldoEsperadoDinheiroCentavos;
  const agora = agoraIso();
  await run(
    `UPDATE pdv_caixas
     SET total_vendas_centavos = ?,
         total_vendas_dinheiro_centavos = ?,
         total_vendas_outros_centavos = ?,
         saldo_esperado_dinheiro_centavos = ?,
         saldo_esperado_total_centavos = ?,
         valor_informado_dinheiro_centavos = ?,
         diferenca_centavos = ?,
         observacoes_fechamento = ?,
         status = 'FECHADO',
         fechado_em = ?
     WHERE id = ?`,
    [
      resumo.totalVendasCentavos,
      resumo.totalVendasDinheiroCentavos,
      resumo.totalVendasOutrosCentavos,
      resumo.saldoEsperadoDinheiroCentavos,
      resumo.saldoEsperadoTotalCentavos,
      valorInformadoDinheiroCentavos,
      diferencaCentavos,
      textoLimpo(payload?.observacoes, 500),
      agora,
      aberto.id,
    ]
  );
  const fechado = await get('SELECT * FROM pdv_caixas WHERE id = ?', [aberto.id]);
  return calcularResumoCaixaPdv(fechado);
}

function codigoPdvExibicao(pedido) {
  return pedido?.codigo_pdv_formatado || `PV${String(pedido?.codigo || 0).padStart(6, '0')}`;
}

export async function estornarVendaPdv(pedidoId, payload = {}, usuario) {
  const temPermEstorno = usuarioTemPermissaoEspecial(usuario, 'vendas.pdv.estornar');
  if (!temPermEstorno && !usuarioTemPermissaoEspecial(usuario, 'vendas.pedido.cancelar')) {
    throw erro('Acesso negado: permissão vendas.pdv.estornar necessária.', 403);
  }
  const pedId = String(pedidoId || '').trim();
  if (!pedId) throw erro('Informe o pedido para estorno.');
  const motivo = textoLimpo(payload?.justificativa, 400) || 'Estorno de venda no PDV';
  if (motivo.length < 5) {
    throw erro('Informe uma justificativa para o estorno (mínimo 5 caracteres).');
  }
  const op = resolverOperadorCaixa(payload, usuario);
  const usuarioAcao = {
    ...usuario,
    id: op.id || usuario?.id,
    username: op.username || usuario?.username,
    nomeExibicao: op.nome || usuario?.nomeExibicao,
    nome: op.nome || usuario?.nome,
    flags: {
      ...(usuario?.flags || {}),
      'estoque.entrada.registrar': true,
      'financeiro.contas_receber.estornar': true,
      'financeiro.contas_receber.cancelar': true,
    },
  };

  return withTransaction(async () => {
    const atual = await get('SELECT * FROM pedidos_venda WHERE id = ?', [pedId]);
    if (!atual) throw erro('Pedido de venda não encontrado.', 404);
    if (atual.status !== 'FATURADO') {
      throw erro(`Somente vendas faturadas podem ser estornadas no PDV (status atual: ${atual.status}).`, 409);
    }

    const agora = agoraIso();
    await run(
      `UPDATE pedidos_venda
       SET status = 'CANCELADO', cancelado_por = ?, cancelado_em = ?, cancelamento_justificativa = ?, atualizado_em = ?
       WHERE id = ? AND status = 'FATURADO'`,
      [usuarioAcao.id, agora, motivo, agora, atual.id]
    );

    if (atual.conta_receber_id) {
      const recebimentosAtivos = await all(
        `SELECT r.id
         FROM contas_receber_recebimentos r
         JOIN contas_receber_parcelas p ON p.id = r.parcela_id
         WHERE p.conta_id = ? AND r.tipo = 'RECEBIMENTO'
           AND NOT EXISTS (
             SELECT 1 FROM contas_receber_recebimentos e
             WHERE e.recebimento_original_id = r.id AND e.tipo = 'ESTORNO'
           )
         ORDER BY r.criado_em ASC, r.id ASC`,
        [atual.conta_receber_id]
      );
      for (const rec of recebimentosAtivos) {
        await estornarRecebimento(
          atual.conta_receber_id,
          rec.id,
          {
            operacaoId: gerarUuidV4Deterministico('PDV_ESTORNO_REC', rec.id),
            justificativa: motivo,
          },
          usuarioAcao
        );
      }
      const cr = await get('SELECT id, status FROM contas_receber WHERE id = ?', [atual.conta_receber_id]);
      if (cr && cr.status !== 'CANCELADO') {
        await cancelarContaReceber(atual.conta_receber_id, motivo, usuarioAcao);
      }
    }

    const reservasConsumidas = await all(
      `SELECT id, produto_id, deposito_id, quantidade_micros
       FROM estoque_reservas
       WHERE pedido_id = ? AND status = 'CONSUMIDA'
       ORDER BY criado_em ASC, id ASC`,
      [atual.id]
    );
    for (const r of reservasConsumidas) {
      const qtdDecimal = (Number(r.quantidade_micros || 0) / 1_000_000).toString();
      await registrarMovimentacaoEstoque(
        r.produto_id,
        {
          tipo: 'ENTRADA',
          operacaoId: gerarUuidV4Deterministico('PDV_ESTORNO_EST', r.id),
          depositoId: r.deposito_id,
          quantidade: qtdDecimal,
          motivo: `Estorno de venda PDV ${codigoPdvExibicao(atual)}`,
          referencia: codigoPdvExibicao(atual),
          origem: 'ESTORNO_PDV',
        },
        usuarioAcao
      );
      await run(
        `UPDATE estoque_reservas SET status = 'LIBERADA', atualizado_em = ? WHERE id = ?`,
        [agora, r.id]
      );
    }

    await run('DELETE FROM pdv_caixa_vendas WHERE pedido_id = ?', [atual.id]);
    await registrarHistoricoVendas({
      entidade: 'PEDIDO_VENDA',
      entidadeId: atual.id,
      evento: 'ESTORNADO_PDV',
      dados: { codigo: codigoPdvExibicao(atual), motivo },
      usuario: usuarioAcao,
      permissaoUtilizada: 'vendas.pdv.estornar',
    });
    return { pedido: await obterPedidoVenda(atual.id) };
  });
}

export async function listarVendasPdv({ limite = 50 } = {}) {
  const lim = Math.min(Math.max(Number(limite) || 50, 1), 200);
  const rows = await all(
    `SELECT p.*,
            c.nome_sistema AS cliente_nome,
            cp.nome AS condicao_pagamento_nome,
            COALESCE(u.nome_exibicao, u.username) AS criado_por_nome
     FROM pedidos_venda p
     LEFT JOIN clientes c ON c.id = p.cliente_id
     LEFT JOIN condicoes_pagamento cp ON cp.id = p.condicao_pagamento_id
     LEFT JOIN usuarios u ON u.id = p.criado_por
     WHERE p.status = 'FATURADO'
       AND (
         p.observacoes LIKE 'Venda PDV%'
         OR EXISTS (SELECT 1 FROM pdv_caixa_vendas pv WHERE pv.pedido_id = p.id)
       )
     ORDER BY datetime(COALESCE(p.faturado_em, p.criado_em)) DESC, p.codigo DESC
     LIMIT ?`,
    [lim]
  );
  return rows.map((r) => ({
    id: r.id,
    codigo: r.codigo,
    codigoFormatado: `PV${String(r.codigo || 0).padStart(6, '0')}`,
    codigoPdvNumero: r.codigo_pdv_numero || null,
    codigoPdvFormatado: r.codigo_pdv_formatado || null,
    clienteId: String(r.observacoes || '').includes('[SEM_CLIENTE]') ? null : r.cliente_id,
    clienteNome: String(r.observacoes || '').includes('[SEM_CLIENTE]') ? 'Sem cliente' : r.cliente_nome,
    condicaoPagamentoId: r.condicao_pagamento_id,
    condicaoPagamentoNome: r.condicao_pagamento_nome,
    valorTotalCentavos: Number(r.valor_total_centavos || 0),
    status: r.status,
    criadoPorNome: r.criado_por_nome || null,
    faturadoEm: r.faturado_em || null,
    criadoEm: r.criado_em,
  }));
}
