import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { AppError } from '../core/erros.js';
import { usuarioTemPermissaoEspecial } from '../auth/auth.js';
import { registrarEventoOutbox } from '../core/outbox.js';
import {
  consumirReservaEstoque,
  criarReservaEstoque,
  gerarUuidV4Deterministico,
  liberarReservaEstoque,
  listarReservasEstoque,
} from '../estoque/reservas.js';
import { criarContaReceber, obterContaReceber } from '../financeiro/contasReceber.js';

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
    const unitCentavos = centavosNaoNegativos(
      raw?.valorUnitarioCentavos ?? raw?.valor_unitario_centavos ?? 0,
      'O valor unitário'
    );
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
  return rows.map((r) => mapearOrcamento(r));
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
            o.codigo AS orcamento_codigo
     FROM pedidos_venda p
     JOIN clientes c ON c.id = p.cliente_id
     JOIN condicoes_pagamento cp ON cp.id = p.condicao_pagamento_id
     LEFT JOIN orcamentos_venda o ON o.id = p.orcamento_id
     ${whereSql}
     ORDER BY p.codigo DESC
     LIMIT ?`,
    [...params, lim]
  );
  return rows.map((r) => mapearPedido(r));
}

export async function obterPedidoVenda(id) {
  const row = await get(
    `SELECT p.*, c.codigo AS cliente_codigo, c.nome_sistema AS cliente_nome,
            cp.nome AS condicao_pagamento_nome, cp.quantidade_parcelas AS condicao_quantidade_parcelas,
            o.codigo AS orcamento_codigo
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
  if (atual.status !== 'ABERTO') {
    throw erro(`Pedido com status ${atual.status} não pode ser editado.`, 409);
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
    if (!check || check.status !== 'ABERTO') {
      throw erro('Pedido não está mais em aberto para edição.', 409);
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
       SET status = 'CANCELADO', cancelado_por = ?, cancelado_em = ?, cancelamento_justificativa = ?, atualizado_em = ?
       WHERE id = ? AND status IN ('ABERTO', 'CONFIRMADO')`,
      [usuario.id, agora, motivo, agora, atual.id]
    );
    if (!res.changes) throw erro('Pedido não pôde ser cancelado.', 409);
    await registrarHistoricoVendas({
      entidade: 'PEDIDO_VENDA',
      entidadeId: atual.id,
      evento: 'PEDIDO_CANCELADO',
      dados: { justificativa: motivo, reservasLiberadas },
      usuario,
      permissaoUtilizada: 'vendas.pedido.cancelar',
    });
  });
  return obterPedidoVenda(pedId);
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

  const limite = Math.min(Math.max(Number(filtros.limite) || 500, 1), 2000);
  const whereSql = where.join(' AND ');
  const [rows, resumoRow] = await Promise.all([
    all(
      `SELECT p.id, p.codigo, p.status, p.valor_total_centavos, p.criado_em, p.faturado_em, p.conta_receber_id,
              date(p.criado_em, '-3 hours') AS data_pedido,
              CASE WHEN p.faturado_em IS NOT NULL THEN date(p.faturado_em, '-3 hours') ELSE NULL END AS data_faturamento,
              c.id AS cliente_id, c.nome_sistema AS cliente_nome,
              cr.codigo AS conta_receber_codigo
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
  ]);

  const linhas = rows.map((r) => {
    const faturado = r.status === 'FATURADO' && Boolean(r.conta_receber_id);
    const valorTotalCentavos = Number(r.valor_total_centavos || 0);
    return {
      id: r.id,
      numeroPedido: formatarCodigo('PV', r.codigo),
      clienteId: r.cliente_id,
      clienteNome: r.cliente_nome,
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

  return {
    filtros: {
      dataInicial: dataInicial || null,
      dataFinal: dataFinal || null,
      clienteId: clienteId || null,
      cliente: clienteTexto || null,
      status: statusPed || 'TODOS',
      situacaoFaturamento: sitFat || 'TODOS',
    },
    linhas,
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
