import crypto from 'node:crypto';
import { all, get, run } from '../core/db.js';
import { AppError } from '../core/erros.js';
import { registrarMovimentacaoBancariaInterna } from './bancosMovimentacoes.js';

function hojeIso() {
  return new Date().toISOString().slice(0, 10);
}

function dataValida(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim());
}

function inicioMesAtual() {
  const h = hojeIso();
  return `${h.slice(0, 7)}-01`;
}

export async function processarEventoTituloPago(payload) {
  const {
    pagamentoId, numeroTitulo, valorCentavos, dataPagamento,
    formaPagamento, contaBancariaId, documento, grupoCaixaId,
    centroCustoId, descricao, usuarioId, usuarioNome,
  } = payload || {};

  if (!pagamentoId || !Number.isSafeInteger(Number(valorCentavos)) || Number(valorCentavos) <= 0) {
    throw new AppError('Payload inválido para evento TITULO_PAGO.', 400);
  }

  const chaveFluxo = `TITULO_PAGO:${pagamentoId}`;
  await run(
    `INSERT OR IGNORE INTO fluxo_caixa_lancamentos
     (id, origem_evento_chave, tipo, data_movimento, valor_centavos, descricao, conta_bancaria_id,
      grupo_caixa_id, centro_custo_id, origem_modulo, origem_id, eh_estorno, usuario_id, usuario_nome, criado_em)
     VALUES (?, ?, 'SAIDA', ?, ?, ?, ?, ?, ?, 'CONTAS_PAGAR', ?, 0, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      chaveFluxo,
      dataPagamento || hojeIso(),
      Number(valorCentavos),
      descricao || `Pagamento ${numeroTitulo || ''}`.trim(),
      contaBancariaId || null,
      grupoCaixaId || null,
      centroCustoId || null,
      pagamentoId,
      usuarioId || null,
      usuarioNome || 'sistema',
      new Date().toISOString(),
    ]
  );

  if (contaBancariaId) {
    await registrarMovimentacaoBancariaInterna({
      bancoId: contaBancariaId,
      tipo: 'SAIDA',
      valorCentavos: Number(valorCentavos),
      dataMovimentacao: dataPagamento || hojeIso(),
      descricao: descricao || `Pagamento ${numeroTitulo || ''}`.trim(),
      formaPagamento,
      documento,
      grupoCaixaId,
      ehTransferenciaInterna: 0,
      origemModulo: 'CONTAS_PAGAR',
      origemId: pagamentoId,
      operacaoId: `OUTBOX_CP_PAG:${pagamentoId}`,
      usuario: { id: usuarioId, username: usuarioNome },
    });
  }
}

export async function processarEventoTituloEstornado(payload) {
  const {
    estornoId, valorCentavos, dataEstorno, formaPagamento,
    contaBancariaId, documento, grupoCaixaId, centroCustoId,
    descricao, numeroTitulo, usuarioId, usuarioNome,
  } = payload || {};

  if (!estornoId || !Number.isSafeInteger(Number(valorCentavos)) || Number(valorCentavos) <= 0) {
    throw new AppError('Payload inválido para evento TITULO_ESTORNADO.', 400);
  }

  const chaveFluxo = `TITULO_ESTORNADO:${estornoId}`;
  await run(
    `INSERT OR IGNORE INTO fluxo_caixa_lancamentos
     (id, origem_evento_chave, tipo, data_movimento, valor_centavos, descricao, conta_bancaria_id,
      grupo_caixa_id, centro_custo_id, origem_modulo, origem_id, eh_estorno, usuario_id, usuario_nome, criado_em)
     VALUES (?, ?, 'ENTRADA', ?, ?, ?, ?, ?, ?, 'CONTAS_PAGAR_ESTORNO', ?, 1, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      chaveFluxo,
      dataEstorno || hojeIso(),
      Number(valorCentavos),
      descricao || `Estorno pagamento ${numeroTitulo || ''}`.trim(),
      contaBancariaId || null,
      grupoCaixaId || null,
      centroCustoId || null,
      estornoId,
      usuarioId || null,
      usuarioNome || 'sistema',
      new Date().toISOString(),
    ]
  );

  if (contaBancariaId) {
    await registrarMovimentacaoBancariaInterna({
      bancoId: contaBancariaId,
      tipo: 'ESTORNO_ENTRADA',
      valorCentavos: Number(valorCentavos),
      dataMovimentacao: dataEstorno || hojeIso(),
      descricao: descricao || `Estorno pagamento ${numeroTitulo || ''}`.trim(),
      formaPagamento,
      documento,
      grupoCaixaId,
      ehTransferenciaInterna: 0,
      origemModulo: 'CONTAS_PAGAR_ESTORNO',
      origemId: estornoId,
      operacaoId: `OUTBOX_CP_EST:${estornoId}`,
      usuario: { id: usuarioId, username: usuarioNome },
    });
  }
}

export async function processarEventoRecebimentoEfetivado(payload) {
  const {
    recebimentoId, numeroTitulo, valorCentavos, dataRecebimento,
    formaPagamento, contaBancariaId, documento, grupoCaixaId,
    centroCustoId, descricao, usuarioId, usuarioNome,
  } = payload || {};

  if (!recebimentoId || !Number.isSafeInteger(Number(valorCentavos)) || Number(valorCentavos) <= 0) {
    throw new AppError('Payload inválido para evento RECEBIMENTO_EFETIVADO.', 400);
  }

  const chaveFluxo = `RECEBIMENTO_EFETIVADO:${recebimentoId}`;
  await run(
    `INSERT OR IGNORE INTO fluxo_caixa_lancamentos
     (id, origem_evento_chave, tipo, data_movimento, valor_centavos, descricao, conta_bancaria_id,
      grupo_caixa_id, centro_custo_id, origem_modulo, origem_id, eh_estorno, usuario_id, usuario_nome, criado_em)
     VALUES (?, ?, 'ENTRADA', ?, ?, ?, ?, ?, ?, 'CONTAS_RECEBER', ?, 0, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      chaveFluxo,
      dataRecebimento || hojeIso(),
      Number(valorCentavos),
      descricao || `Recebimento ${numeroTitulo || ''}`.trim(),
      contaBancariaId || null,
      grupoCaixaId || null,
      centroCustoId || null,
      recebimentoId,
      usuarioId || null,
      usuarioNome || 'sistema',
      new Date().toISOString(),
    ]
  );

  if (contaBancariaId) {
    await registrarMovimentacaoBancariaInterna({
      bancoId: contaBancariaId,
      tipo: 'ENTRADA',
      valorCentavos: Number(valorCentavos),
      dataMovimentacao: dataRecebimento || hojeIso(),
      descricao: descricao || `Recebimento ${numeroTitulo || ''}`.trim(),
      formaPagamento,
      documento,
      grupoCaixaId,
      ehTransferenciaInterna: 0,
      origemModulo: 'CONTAS_RECEBER',
      origemId: recebimentoId,
      operacaoId: `OUTBOX_CR_REC:${recebimentoId}`,
      usuario: { id: usuarioId, username: usuarioNome },
    });
  }
}

export async function processarEventoRecebimentoEstornado(payload) {
  const {
    estornoId, valorCentavos, dataEstorno, formaPagamento,
    contaBancariaId, grupoCaixaId, centroCustoId,
    descricao, numeroTitulo, usuarioId, usuarioNome,
  } = payload || {};

  if (!estornoId || !Number.isSafeInteger(Number(valorCentavos)) || Number(valorCentavos) <= 0) {
    throw new AppError('Payload inválido para evento RECEBIMENTO_ESTORNADO.', 400);
  }

  const chaveFluxo = `RECEBIMENTO_ESTORNADO:${estornoId}`;
  await run(
    `INSERT OR IGNORE INTO fluxo_caixa_lancamentos
     (id, origem_evento_chave, tipo, data_movimento, valor_centavos, descricao, conta_bancaria_id,
      grupo_caixa_id, centro_custo_id, origem_modulo, origem_id, eh_estorno, usuario_id, usuario_nome, criado_em)
     VALUES (?, ?, 'SAIDA', ?, ?, ?, ?, ?, ?, 'CONTAS_RECEBER_ESTORNO', ?, 1, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      chaveFluxo,
      dataEstorno || hojeIso(),
      Number(valorCentavos),
      descricao || `Estorno recebimento ${numeroTitulo || ''}`.trim(),
      contaBancariaId || null,
      grupoCaixaId || null,
      centroCustoId || null,
      estornoId,
      usuarioId || null,
      usuarioNome || 'sistema',
      new Date().toISOString(),
    ]
  );

  if (contaBancariaId) {
    await registrarMovimentacaoBancariaInterna({
      bancoId: contaBancariaId,
      tipo: 'ESTORNO_SAIDA',
      valorCentavos: Number(valorCentavos),
      dataMovimentacao: dataEstorno || hojeIso(),
      descricao: descricao || `Estorno recebimento ${numeroTitulo || ''}`.trim(),
      formaPagamento,
      grupoCaixaId,
      ehTransferenciaInterna: 0,
      origemModulo: 'CONTAS_RECEBER_ESTORNO',
      origemId: estornoId,
      operacaoId: `OUTBOX_CR_EST:${estornoId}`,
      usuario: { id: usuarioId, username: usuarioNome },
    });
  }
}

export async function processarEventoPedidoVendaFaturado(payload) {
  const { pedidoId, contaReceberId, valorTotalCentavos } = payload || {};
  const pedId = String(pedidoId || '').trim();
  const crId = String(contaReceberId || '').trim();
  const valor = Number(valorTotalCentavos);

  if (!pedId || !crId || !Number.isSafeInteger(valor) || valor <= 0) {
    throw new AppError('Payload inválido para evento PEDIDO_VENDA_FATURADO.', 400);
  }

  const pedido = await get(
    'SELECT id, status, conta_receber_id, valor_total_centavos FROM pedidos_venda WHERE id = ?',
    [pedId]
  );
  if (!pedido) {
    throw new AppError('Pedido de venda do evento PEDIDO_VENDA_FATURADO não encontrado.', 404);
  }
  if (pedido.status !== 'FATURADO') {
    throw new AppError(`Pedido de venda ${pedId} não está FATURADO (atual: ${pedido.status}).`, 409);
  }

  const conta = await get(
    'SELECT id, origem, pedido_venda_id, valor_reconhecido_centavos, status FROM contas_receber WHERE id = ?',
    [crId]
  );
  if (!conta) {
    throw new AppError('Conta a Receber do evento PEDIDO_VENDA_FATURADO não encontrada.', 404);
  }
  if (String(conta.origem || '').toUpperCase() !== 'PEDIDO_VENDA') {
    throw new AppError('Origem da Conta a Receber incompatível com PEDIDO_VENDA.', 409);
  }
  if (conta.pedido_venda_id !== pedido.id || pedido.conta_receber_id !== conta.id) {
    throw new AppError('Vínculo bidirecional divergente entre pedido de venda e Conta a Receber.', 409);
  }
  if (Number(pedido.valor_total_centavos) !== valor || Number(conta.valor_reconhecido_centavos) !== valor) {
    throw new AppError('Divergência de valor entre evento, pedido de venda e Conta a Receber.', 409);
  }

  // Não insere em fluxo_caixa_lancamentos: fluxo previsto é lido das parcelas de contas_receber
  // e o fluxo realizado será alimentado pelo evento RECEBIMENTO_EFETIVADO.
  return {
    ok: true,
    idempotente: true,
    pedidoId: pedido.id,
    contaReceberId: conta.id,
    valorTotalCentavos: valor,
  };
}

export async function obterFluxoCaixa(filtros = {}) {
  const dataInicial = dataValida(filtros.dataInicial) ? filtros.dataInicial : inicioMesAtual();
  const dataFinal = dataValida(filtros.dataFinal) ? filtros.dataFinal : hojeIso();
  const bancoId = String(filtros.bancoId || '').trim() || null;
  const agrupamento = String(filtros.agrupamento || 'DIARIO').toUpperCase() === 'MENSAL' ? 'MENSAL' : 'DIARIO';

  const whereBanco = bancoId ? 'WHERE id = ?' : '';
  const paramsBanco = bancoId ? [bancoId] : [];
  const saldoInicialBancosRow = await get(
    `SELECT COALESCE(SUM(saldo_inicial_centavos), 0) AS total FROM bancos_cadastrados ${whereBanco}`,
    paramsBanco
  );

  const whereMovAnt = ['data_movimento < ?'];
  const paramsMovAnt = [dataInicial];
  if (bancoId) {
    whereMovAnt.push('conta_bancaria_id = ?');
    paramsMovAnt.push(bancoId);
  }
  const movAnteriorRow = await get(
    `SELECT COALESCE(SUM(CASE WHEN tipo='ENTRADA' THEN valor_centavos ELSE -valor_centavos END), 0) AS liquido
     FROM fluxo_caixa_lancamentos
     WHERE ${whereMovAnt.join(' AND ')}`,
    paramsMovAnt
  );

  let ajusteTransferenciaAntes = 0;
  if (bancoId) {
    const tRow = await get(
      `SELECT COALESCE(SUM(efeito * valor_centavos), 0) AS liquido
       FROM bancos_movimentacoes
       WHERE eh_transferencia_interna = 1 AND banco_id = ? AND data_movimentacao < ?`,
      [bancoId, dataInicial]
    );
    ajusteTransferenciaAntes = Number(tRow?.liquido || 0);
  }

  const saldoInicialCentavos = Number(saldoInicialBancosRow?.total || 0)
    + Number(movAnteriorRow?.liquido || 0)
    + ajusteTransferenciaAntes;

  const whereReal = ['f.data_movimento >= ?', 'f.data_movimento <= ?'];
  const paramsReal = [dataInicial, dataFinal];
  if (bancoId) {
    whereReal.push('f.conta_bancaria_id = ?');
    paramsReal.push(bancoId);
  }

  const lancamentos = await all(
    `SELECT f.*,
       COALESCE(NULLIF(TRIM(b.nome_identificacao), ''), b.nome_banco) AS banco_nome,
       gc.nome AS grupo_caixa_nome
     FROM fluxo_caixa_lancamentos f
     LEFT JOIN bancos_cadastrados b ON b.id = f.conta_bancaria_id
     LEFT JOIN grupos_caixa gc ON gc.id = f.grupo_caixa_id
     WHERE ${whereReal.join(' AND ')}
     ORDER BY f.data_movimento ASC, f.criado_em ASC`,
    paramsReal
  );

  const recebimentosPrevistos = await all(
    `SELECT p.id AS parcela_id, p.vencimento AS data_prevista,
       printf('CR%06d', c.codigo) AS titulo, c.sacado AS contraparte, c.descricao,
       (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos -
        COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                  FROM contas_receber_recebimentos r WHERE r.parcela_id=p.id), 0)) AS saldo_centavos
     FROM contas_receber_parcelas p
     JOIN contas_receber c ON c.id = p.conta_id
     WHERE c.status <> 'CANCELADO'
       AND p.status IN ('EM_ABERTO', 'PARCIALMENTE_RECEBIDO')
       AND p.vencimento >= ? AND p.vencimento <= ?
     ORDER BY p.vencimento ASC`,
    [dataInicial, dataFinal]
  );

  const pagamentosPrevistos = await all(
    `SELECT p.id AS parcela_id, p.vencimento AS data_prevista,
       printf('CP%06d', c.codigo) AS titulo, COALESCE(f.nome_sistema, c.favorecido, '—') AS contraparte, c.descricao,
       (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos -
        COALESCE((SELECT SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END)
                  FROM contas_pagar_pagamentos pg WHERE pg.parcela_id=p.id), 0)) AS saldo_centavos
     FROM contas_pagar_parcelas p
     JOIN contas_pagar c ON c.id = p.conta_id
     LEFT JOIN fornecedores f ON f.id = c.fornecedor_id
     WHERE c.status <> 'CANCELADO'
       AND p.status IN ('EM_ABERTO', 'PARCIALMENTE_PAGO')
       AND p.vencimento >= ? AND p.vencimento <= ?
     ORDER BY p.vencimento ASC`,
    [dataInicial, dataFinal]
  );

  let entradasRealizadasCentavos = 0;
  let saidasRealizadasCentavos = 0;
  const mapaPeriodos = new Map();
  const chavePeriodo = (data) => (agrupamento === 'MENSAL' ? String(data).slice(0, 7) : String(data).slice(0, 10));
  const garantirPeriodo = (chave) => {
    if (!mapaPeriodos.has(chave)) {
      mapaPeriodos.set(chave, {
        periodo: chave,
        entradasRealizadasCentavos: 0,
        saidasRealizadasCentavos: 0,
        recebimentosPrevistosCentavos: 0,
        pagamentosPrevistosCentavos: 0,
      });
    }
    return mapaPeriodos.get(chave);
  };

  for (const l of lancamentos) {
    const val = Number(l.valor_centavos || 0);
    const p = garantirPeriodo(chavePeriodo(l.data_movimento));
    if (l.tipo === 'ENTRADA') {
      entradasRealizadasCentavos += val;
      p.entradasRealizadasCentavos += val;
    } else {
      saidasRealizadasCentavos += val;
      p.saidasRealizadasCentavos += val;
    }
  }

  let recebimentosPrevistosCentavos = 0;
  for (const r of recebimentosPrevistos) {
    const val = Math.max(0, Number(r.saldo_centavos || 0));
    recebimentosPrevistosCentavos += val;
    garantirPeriodo(chavePeriodo(r.data_prevista)).recebimentosPrevistosCentavos += val;
  }

  let pagamentosPrevistosCentavos = 0;
  for (const pg of pagamentosPrevistos) {
    const val = Math.max(0, Number(pg.saldo_centavos || 0));
    pagamentosPrevistosCentavos += val;
    garantirPeriodo(chavePeriodo(pg.data_prevista)).pagamentosPrevistosCentavos += val;
  }

  const periodosOrdenados = [...mapaPeriodos.values()].sort((a, b) => a.periodo.localeCompare(b.periodo));
  let saldoAcumuladoReal = saldoInicialCentavos;
  let saldoAcumuladoProj = saldoInicialCentavos;
  const serie = periodosOrdenados.map((item) => {
    const resultadoReal = item.entradasRealizadasCentavos - item.saidasRealizadasCentavos;
    const resultadoProj = resultadoReal + item.recebimentosPrevistosCentavos - item.pagamentosPrevistosCentavos;
    saldoAcumuladoReal += resultadoReal;
    saldoAcumuladoProj += resultadoProj;
    return {
      ...item,
      entradasRealizadas: item.entradasRealizadasCentavos / 100,
      saidasRealizadas: item.saidasRealizadasCentavos / 100,
      recebimentosPrevistos: item.recebimentosPrevistosCentavos / 100,
      pagamentosPrevistos: item.pagamentosPrevistosCentavos / 100,
      saldoRealizadoAcumuladoCentavos: saldoAcumuladoReal,
      saldoRealizadoAcumulado: saldoAcumuladoReal / 100,
      saldoProjetadoAcumuladoCentavos: saldoAcumuladoProj,
      saldoProjetadoAcumulado: saldoAcumuladoProj / 100,
    };
  });

  const saldoRealizadoFinalCentavos = saldoInicialCentavos + entradasRealizadasCentavos - saidasRealizadasCentavos;
  const saldoProjetadoFinalCentavos = saldoRealizadoFinalCentavos + recebimentosPrevistosCentavos - pagamentosPrevistosCentavos;

  return {
    filtros: { dataInicial, dataFinal, bancoId, agrupamento },
    resumo: {
      saldoInicialCentavos,
      entradasRealizadasCentavos,
      saidasRealizadasCentavos,
      saldoFinalCentavos: saldoRealizadoFinalCentavos,
      recebimentosPrevistosCentavos,
      pagamentosPrevistosCentavos,
      saldoProjetadoCentavos: saldoProjetadoFinalCentavos,
      saldoInicial: saldoInicialCentavos / 100,
      entradasRealizadas: entradasRealizadasCentavos / 100,
      saidasRealizadas: saidasRealizadasCentavos / 100,
      saldoFinal: saldoRealizadoFinalCentavos / 100,
      recebimentosPrevistos: recebimentosPrevistosCentavos / 100,
      pagamentosPrevistos: pagamentosPrevistosCentavos / 100,
      saldoProjetado: saldoProjetadoFinalCentavos / 100,
    },
    serie,
    lancamentosRealizados: lancamentos.map((l) => ({ ...l, valor: Number(l.valor_centavos || 0) / 100 })),
    previstos: {
      receber: recebimentosPrevistos.map((r) => ({ ...r, saldo: Number(r.saldo_centavos || 0) / 100 })),
      pagar: pagamentosPrevistos.map((p) => ({ ...p, saldo: Number(p.saldo_centavos || 0) / 100 })),
    },
  };
}
