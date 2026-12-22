import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';

const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });

function hojeBrasiliaIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function extrairCompetencia(dataOuCompetencia) {
  const s = String(dataOuCompetencia || '').trim();
  const m = s.match(/^(\d{4}-\d{2})/);
  return m ? m[1] : null;
}

function ultimoDiaMes(competencia) {
  const [ano, mes] = competencia.split('-').map(Number);
  const d = new Date(Date.UTC(ano, mes, 0));
  return d.toISOString().slice(0, 10);
}

export async function verificarPeriodoFiscalAberto(dataOuCompetencia) {
  const comp = extrairCompetencia(dataOuCompetencia || hojeBrasiliaIso());
  if (!comp) return;
  const row = await get(
    `SELECT competencia, status FROM fiscal_fechamentos WHERE competencia = ? AND status = 'FECHADO' LIMIT 1`,
    [comp]
  ).catch(() => null);
  if (row) {
    throw erro(`Período fiscal ${comp} está fechado e bloqueado para alterações. Reabra o período no módulo Fiscal caso necessário.`, 409);
  }
}

export async function listarFechamentosFiscais() {
  const fechamentos = await all(
    `SELECT competencia, status, fechado_por_nome, fechado_em, reaberto_por_nome, reaberto_em, observacoes, resumo_json, atualizado_em
     FROM fiscal_fechamentos
     ORDER BY competencia DESC`
  );
  const historico = await all(
    `SELECT id, competencia, evento, justificativa, usuario_nome, criado_em
     FROM fiscal_fechamentos_historico
     ORDER BY datetime(criado_em) DESC
     LIMIT 30`
  );
  return {
    fechamentos: fechamentos.map((f) => ({
      ...f,
      resumo: f.resumo_json ? (() => { try { return JSON.parse(f.resumo_json); } catch { return null; } })() : null,
    })),
    historico,
  };
}

export async function gerarSpedGerencial(filtros = {}) {
  const hoje = hojeBrasiliaIso();
  let competencia = extrairCompetencia(filtros.competencia);
  let dataInicial = String(filtros.dataInicial || '').trim().slice(0, 10);
  let dataFinal = String(filtros.dataFinal || '').trim().slice(0, 10);

  if (competencia && !dataInicial && !dataFinal) {
    dataInicial = `${competencia}-01`;
    dataFinal = ultimoDiaMes(competencia);
  } else {
    if (!dataInicial) dataInicial = `${hoje.slice(0, 7)}-01`;
    if (!dataFinal) dataFinal = hoje;
    if (!competencia) competencia = dataInicial.slice(0, 7);
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataInicial) || !/^\d{4}-\d{2}-\d{2}$/.test(dataFinal)) {
    throw erro('Período inválido. Use datas no formato YYYY-MM-DD ou competência YYYY-MM.');
  }
  if (dataInicial > dataFinal) {
    throw erro('A data inicial não pode ser maior que a data final.');
  }

  const condPdvSql = "(p.codigo_pdv_numero IS NOT NULL OR COALESCE(p.observacoes, '') LIKE 'Venda PDV%' OR EXISTS (SELECT 1 FROM pdv_caixa_vendas pv WHERE pv.pedido_id = p.id))";

  const [
    fechamentoRow,
    vendasResumo,
    vendasLista,
    produtosVendidos,
    entradasNfPorTipo,
    entradasNfLista,
    recebimentosFisicosPorTipo,
    recebimentosFinLista,
    recebimentosFinResumo,
    pagamentosFinLista,
    pagamentosFinResumo,
    estoqueMovPorTipo,
    pixResumo,
    estoqueValorRows,
    cpAbertoRow,
    crAbertoRow,
  ] = await Promise.all([
    get(`SELECT * FROM fiscal_fechamentos WHERE competencia = ?`, [competencia]).catch(() => null),
    get(
      `SELECT
         COUNT(*) AS totalVendas,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' THEN p.valor_total_centavos ELSE 0 END), 0) AS valorVendidoCentavos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND NOT ${condPdvSql} THEN p.valor_total_centavos ELSE 0 END), 0) AS valorPedidosCentavos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND NOT ${condPdvSql} THEN 1 ELSE 0 END), 0) AS qtdPedidos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND ${condPdvSql} THEN p.valor_total_centavos ELSE 0 END), 0) AS valorPdvCentavos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND ${condPdvSql} THEN 1 ELSE 0 END), 0) AS qtdPdv,
         COALESCE(SUM(CASE WHEN p.status = 'CANCELADO' THEN 1 ELSE 0 END), 0) AS qtdCanceladas
       FROM pedidos_venda p
       WHERE date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') BETWEEN date(?) AND date(?)`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT printf('PV%06d', p.codigo) AS numeroPedido, p.codigo_pdv_formatado, p.status, p.valor_total_centavos,
              date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') AS dataVenda,
              CASE WHEN ${condPdvSql} THEN 'PDV' ELSE 'PEDIDO' END AS origem,
              CASE WHEN COALESCE(p.observacoes, '') LIKE '%[SEM_CLIENTE]%' THEN 'Sem cliente' ELSE c.nome_sistema END AS cliente
       FROM pedidos_venda p
       LEFT JOIN clientes c ON c.id = p.cliente_id
       WHERE date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') BETWEEN date(?) AND date(?)
       ORDER BY p.codigo DESC
       LIMIT 300`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT printf('PROD%06d', pr.codigo) AS codigoProduto, pr.nome AS nomeProduto, pr.unidade_medida AS unidade,
              SUM(i.quantidade_micros) / 1000000.0 AS quantidade,
              SUM(i.total_centavos) AS totalCentavos
       FROM pedidos_venda_itens i
       JOIN pedidos_venda p ON p.id = i.pedido_id
       JOIN produtos pr ON pr.id = i.produto_id
       WHERE p.status <> 'CANCELADO'
         AND date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') BETWEEN date(?) AND date(?)
       GROUP BY pr.id, pr.codigo, pr.nome, pr.unidade_medida
       ORDER BY totalCentavos DESC
       LIMIT 100`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT COALESCE(NULLIF(TRIM(c.documento_origem), ''), 'SEM_TIPO') AS tipoDocumento,
              COUNT(*) AS quantidade,
              COALESCE(SUM(c.valor_reconhecido_centavos), 0) AS totalCentavos
       FROM contas_pagar c
       WHERE c.status <> 'CANCELADO'
         AND date(COALESCE(c.data_emissao, c.data_lancamento)) BETWEEN date(?) AND date(?)
       GROUP BY tipoDocumento
       ORDER BY totalCentavos DESC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT printf('CP%06d', c.codigo) AS titulo,
              COALESCE(NULLIF(TRIM(c.documento_origem), ''), 'SEM_TIPO') AS tipoDocumento,
              COALESCE(c.documento_numero, '—') AS numeroDocumento,
              COALESCE(f.nome_sistema, c.favorecido, '—') AS fornecedor,
              COALESCE(c.data_emissao, c.data_lancamento) AS dataEmissao,
              c.situacao_conferencia AS conferencia,
              c.valor_reconhecido_centavos AS valorCentavos
       FROM contas_pagar c
       LEFT JOIN fornecedores f ON f.id = c.fornecedor_id
       WHERE c.status <> 'CANCELADO'
         AND date(COALESCE(c.data_emissao, c.data_lancamento)) BETWEEN date(?) AND date(?)
       ORDER BY dataEmissao DESC, c.codigo DESC
       LIMIT 300`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT COALESCE(NULLIF(TRIM(r.documento_tipo), ''), 'SEM_TIPO') AS tipoDocumento,
              COUNT(*) AS quantidade
       FROM recebimentos_compra r
       WHERE r.estornado_em IS NULL
         AND date(r.recebido_em, '-3 hours') BETWEEN date(?) AND date(?)
       GROUP BY tipoDocumento
       ORDER BY quantidade DESC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT printf('CR%06d', cr.codigo) AS titulo,
              COALESCE(c.nome_sistema, 'Cliente') AS cliente,
              r.forma_pagamento AS forma,
              r.data_recebimento AS dataRecebimento,
              r.valor_centavos AS valorCentavos
       FROM contas_receber_recebimentos r
       JOIN contas_receber_parcelas p ON p.id = r.parcela_id
       JOIN contas_receber cr ON cr.id = p.conta_id
       LEFT JOIN clientes c ON c.id = cr.cliente_id
       WHERE r.tipo = 'RECEBIMENTO'
         AND NOT EXISTS (
           SELECT 1 FROM contas_receber_recebimentos e
           WHERE e.recebimento_original_id = r.id AND e.tipo = 'ESTORNO'
         )
         AND date(r.data_recebimento) BETWEEN date(?) AND date(?)
       ORDER BY r.data_recebimento DESC
       LIMIT 300`,
      [dataInicial, dataFinal]
    ),
    get(
      `SELECT COUNT(*) AS quantidade, COALESCE(SUM(r.valor_centavos), 0) AS totalCentavos
       FROM contas_receber_recebimentos r
       WHERE r.tipo = 'RECEBIMENTO'
         AND NOT EXISTS (
           SELECT 1 FROM contas_receber_recebimentos e
           WHERE e.recebimento_original_id = r.id AND e.tipo = 'ESTORNO'
         )
         AND date(r.data_recebimento) BETWEEN date(?) AND date(?)`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT printf('CP%06d', c.codigo) AS titulo,
              COALESCE(f.nome_sistema, c.favorecido, '—') AS fornecedor,
              pg.forma_pagamento AS forma,
              pg.data_pagamento AS dataPagamento,
              pg.valor_centavos AS valorCentavos
       FROM contas_pagar_pagamentos pg
       JOIN contas_pagar_parcelas p ON p.id = pg.parcela_id
       JOIN contas_pagar c ON c.id = p.conta_id
       LEFT JOIN fornecedores f ON f.id = c.fornecedor_id
       WHERE pg.tipo = 'PAGAMENTO'
         AND NOT EXISTS (
           SELECT 1 FROM contas_pagar_pagamentos e
           WHERE e.pagamento_original_id = pg.id AND e.tipo = 'ESTORNO'
         )
         AND date(pg.data_pagamento) BETWEEN date(?) AND date(?)
       ORDER BY pg.data_pagamento DESC
       LIMIT 300`,
      [dataInicial, dataFinal]
    ),
    get(
      `SELECT COUNT(*) AS quantidade, COALESCE(SUM(pg.valor_centavos), 0) AS totalCentavos
       FROM contas_pagar_pagamentos pg
       WHERE pg.tipo = 'PAGAMENTO'
         AND NOT EXISTS (
           SELECT 1 FROM contas_pagar_pagamentos e
           WHERE e.pagamento_original_id = pg.id AND e.tipo = 'ESTORNO'
         )
         AND date(pg.data_pagamento) BETWEEN date(?) AND date(?)`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT CASE WHEN m.efeito = 1 THEN 'ENTRADA' ELSE 'SAIDA' END AS direcao,
              COALESCE(NULLIF(TRIM(m.origem), ''), 'MANUAL') AS origem,
              COALESCE(NULLIF(TRIM(m.motivo), ''), 'Sem motivo') AS motivo,
              COUNT(*) AS movimentos,
              SUM(m.quantidade_micros) / 1000000.0 AS quantidadeTotal
       FROM movimentacoes_estoque m
       WHERE date(m.criado_em, '-3 hours') BETWEEN date(?) AND date(?)
       GROUP BY direcao, origem, motivo
       ORDER BY direcao ASC, movimentos DESC`,
      [dataInicial, dataFinal]
    ),
    get(
      `SELECT COUNT(*) AS qtd,
              COALESCE(SUM(valor_centavos), 0) AS valorCentavos
       FROM cobrancas_pix
       WHERE status IN ('PAGO', 'RECEBIDO', 'CONCILIADO', 'CONCLUIDO')
         AND date(criado_em, '-3 hours') BETWEEN date(?) AND date(?)`,
      [dataInicial, dataFinal]
    ).catch(() => ({ qtd: 0, valorCentavos: 0 })),
    all(
      `SELECT p.id, printf('PROD%06d', p.codigo) AS codigoProduto, p.nome AS nomeProduto, p.unidade_medida AS unidade,
              COALESCE((SELECT SUM(m.quantidade_micros * m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id = p.id AND m.unidade_medida = p.unidade_medida), 0) AS saldoM,
              COALESCE(
                (SELECT oi.valor_unitario_centavos FROM recebimentos_compra_itens ri
                 JOIN recebimentos_compra rc ON rc.id = ri.recebimento_id
                 JOIN ordens_compra_itens oi ON oi.id = ri.ordem_item_id
                 WHERE ri.produto_id = p.id AND rc.estornado_em IS NULL
                 ORDER BY rc.recebido_em DESC LIMIT 1),
                (SELECT oi.valor_unitario_centavos FROM ordens_compra_itens oi
                 JOIN ordens_compra o ON o.id = oi.ordem_id
                 WHERE oi.produto_id = p.id AND o.status <> 'CANCELADA'
                 ORDER BY o.criado_em DESC LIMIT 1),
                0
              ) AS custoUnitCentavos
       FROM produtos p
       WHERE p.status = 'ATIVO'
       ORDER BY p.codigo ASC`
    ),
    get(
      `SELECT COALESCE(SUM(MAX(0, (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos) - COALESCE((SELECT SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END) FROM contas_pagar_pagamentos pg WHERE pg.parcela_id=p.id), 0))), 0) AS saldoCentavos
       FROM contas_pagar_parcelas p
       JOIN contas_pagar c ON c.id = p.conta_id
       WHERE c.status <> 'CANCELADO'`
    ),
    get(
      `SELECT COALESCE(SUM(MAX(0, p.valor_original_centavos - COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END) FROM contas_receber_recebimentos r WHERE r.parcela_id=p.id), 0))), 0) AS saldoCentavos
       FROM contas_receber_parcelas p
       JOIN contas_receber c ON c.id = p.conta_id
       WHERE c.status <> 'CANCELADO'`
    ),
  ]);

  const totalVendidoCentavos = Number(vendasResumo?.valorVendidoCentavos || 0);
  const totalRecebidoCentavos = Number(recebimentosFinResumo?.totalCentavos || 0);
  const totalNotasEntradaCentavos = (entradasNfPorTipo || []).reduce((s, r) => s + Number(r.totalCentavos || 0), 0);
  const totalPagoCentavos = Number(pagamentosFinResumo?.totalCentavos || 0);

  const estoqueValorizadoLista = [];
  let valorEstoqueAtualCentavos = 0;
  for (const er of estoqueValorRows || []) {
    const saldoM = Number(er.saldoM || 0);
    if (saldoM <= 0) continue;
    const qtd = saldoM / 1_000_000;
    const custoUnitCent = Number(er.custoUnitCentavos || 0);
    const totalItemCent = Math.round(qtd * custoUnitCent);
    valorEstoqueAtualCentavos += totalItemCent;
    estoqueValorizadoLista.push({
      codigoProduto: er.codigoProduto,
      nomeProduto: er.nomeProduto,
      unidade: er.unidade,
      quantidade: qtd,
      custoUnitario: custoUnitCent / 100,
      valorTotal: totalItemCent / 100,
    });
  }

  return {
    periodo: {
      competencia,
      dataInicial,
      dataFinal,
      statusFechamento: fechamentoRow?.status || 'ABERTO',
      fechadoPor: fechamentoRow?.fechado_por_nome || null,
      fechadoEm: fechamentoRow?.fechado_em || null,
    },
    resumo: {
      totalVendido: totalVendidoCentavos / 100,
      totalPedidosQtd: Number(vendasResumo?.qtdPedidos || 0),
      totalPedidosValor: Number(vendasResumo?.valorPedidosCentavos || 0) / 100,
      totalPdvQtd: Number(vendasResumo?.qtdPdv || 0),
      totalPdvValor: Number(vendasResumo?.valorPdvCentavos || 0) / 100,
      vendasCanceladasQtd: Number(vendasResumo?.qtdCanceladas || 0),
      totalRecebido: totalRecebidoCentavos / 100,
      recebimentosQtd: Number(recebimentosFinResumo?.quantidade || 0),
      pixConfirmadosQtd: Number(pixResumo?.qtd || 0),
      pixConfirmadosValor: Number(pixResumo?.valorCentavos || 0) / 100,
      totalNotasEntrada: totalNotasEntradaCentavos / 100,
      notasEntradaQtd: (entradasNfLista || []).length,
      totalPago: totalPagoCentavos / 100,
      pagamentosQtd: Number(pagamentosFinResumo?.quantidade || 0),
      resultadoCaixaPeriodo: (totalRecebidoCentavos - totalPagoCentavos) / 100,
      saldoOperacionalVendasEntradas: (totalVendidoCentavos - totalNotasEntradaCentavos) / 100,
      valorEstoqueAtual: valorEstoqueAtualCentavos / 100,
      quantidadeProdutosComSaldo: estoqueValorizadoLista.length,
      contasPagarEmAberto: Number(cpAbertoRow?.saldoCentavos || 0) / 100,
      contasReceberEmAberto: Number(crAbertoRow?.saldoCentavos || 0) / 100,
    },
    estoqueValorizadoLista,
    entradasNfPorTipo: (entradasNfPorTipo || []).map((r) => ({
      tipoDocumento: r.tipoDocumento,
      quantidade: Number(r.quantidade || 0),
      total: Number(r.totalCentavos || 0) / 100,
    })),
    recebimentosFisicosPorTipo: (recebimentosFisicosPorTipo || []).map((r) => ({
      tipoDocumento: r.tipoDocumento,
      quantidade: Number(r.quantidade || 0),
    })),
    entradasNfLista: (entradasNfLista || []).map((r) => ({
      ...r,
      valor: Number(r.valorCentavos || 0) / 100,
    })),
    vendasLista: (vendasLista || []).map((v) => ({
      ...v,
      valorTotal: Number(v.valor_total_centavos || 0) / 100,
    })),
    produtosVendidos: (produtosVendidos || []).map((p) => ({
      ...p,
      quantidade: Number(p.quantidade || 0),
      total: Number(p.totalCentavos || 0) / 100,
    })),
    recebimentosLista: (recebimentosFinLista || []).map((r) => ({
      ...r,
      valor: Number(r.valorCentavos || 0) / 100,
    })),
    pagamentosLista: (pagamentosFinLista || []).map((p) => ({
      ...p,
      valor: Number(p.valorCentavos || 0) / 100,
    })),
    estoqueMovPorTipo: (estoqueMovPorTipo || []).map((m) => ({
      ...m,
      movimentos: Number(m.movimentos || 0),
      quantidadeTotal: Number(m.quantidadeTotal || 0),
    })),
  };
}

export async function fecharPeriodoFiscal(payload = {}, usuario) {
  const competencia = extrairCompetencia(payload?.competencia);
  if (!competencia) throw erro('Informe a competência no formato YYYY-MM.');
  const obs = String(payload?.observacoes || '').trim().slice(0, 500) || null;
  const relatorio = await gerarSpedGerencial({ competencia });
  const agora = new Date().toISOString();
  const nomeUser = usuario?.nomeExibicao || usuario?.username || 'Usuário';
  const resumoJson = JSON.stringify(relatorio.resumo);

  await withTransaction(async () => {
    const atual = await get(`SELECT competencia, status FROM fiscal_fechamentos WHERE competencia = ?`, [competencia]);
    if (atual?.status === 'FECHADO') {
      throw erro(`O período fiscal ${competencia} já está fechado.`, 409);
    }
    await run(
      `INSERT INTO fiscal_fechamentos (competencia, status, fechado_por, fechado_por_nome, fechado_em, observacoes, resumo_json, atualizado_em)
       VALUES (?, 'FECHADO', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(competencia) DO UPDATE SET
         status = 'FECHADO',
         fechado_por = excluded.fechado_por,
         fechado_por_nome = excluded.fechado_por_nome,
         fechado_em = excluded.fechado_em,
         observacoes = excluded.observacoes,
         resumo_json = excluded.resumo_json,
         atualizado_em = excluded.atualizado_em`,
      [competencia, usuario?.id || null, nomeUser, agora, obs, resumoJson, agora]
    );
    await run(
      `INSERT INTO fiscal_fechamentos_historico (id, competencia, evento, justificativa, resumo_json, usuario_id, usuario_nome, criado_em)
       VALUES (?, ?, 'FECHADO', ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), competencia, obs, resumoJson, usuario?.id || null, nomeUser, agora]
    );
  });

  return { competencia, status: 'FECHADO', fechadoEm: agora, fechadoPor: nomeUser, resumo: relatorio.resumo };
}

export async function reabrirPeriodoFiscal(payload = {}, usuario) {
  const competencia = extrairCompetencia(payload?.competencia);
  if (!competencia) throw erro('Informe a competência no formato YYYY-MM.');
  const justificativa = String(payload?.justificativa || '').trim().slice(0, 500);
  if (justificativa.length < 5) {
    throw erro('Informe uma justificativa para reabrir o período fiscal (mínimo 5 caracteres).');
  }
  const agora = new Date().toISOString();
  const nomeUser = usuario?.nomeExibicao || usuario?.username || 'Usuário';

  await withTransaction(async () => {
    const atual = await get(`SELECT competencia, status FROM fiscal_fechamentos WHERE competencia = ?`, [competencia]);
    if (!atual || atual.status !== 'FECHADO') {
      throw erro(`O período fiscal ${competencia} não está fechado.`, 409);
    }
    await run(
      `UPDATE fiscal_fechamentos
       SET status = 'ABERTO', reaberto_por = ?, reaberto_por_nome = ?, reaberto_em = ?, atualizado_em = ?
       WHERE competencia = ?`,
      [usuario?.id || null, nomeUser, agora, agora, competencia]
    );
    await run(
      `INSERT INTO fiscal_fechamentos_historico (id, competencia, evento, justificativa, resumo_json, usuario_id, usuario_nome, criado_em)
       VALUES (?, ?, 'REABERTO', ?, NULL, ?, ?, ?)`,
      [crypto.randomUUID(), competencia, justificativa, usuario?.id || null, nomeUser, agora]
    );
  });

  return { competencia, status: 'ABERTO', reabertoEm: agora, reabertoPor: nomeUser };
}

export function exportarSpedGerencialTxt(rel) {
  const linhas = [];
  const p = rel.periodo || {};
  const r = rel.resumo || {};
  const dt = (s) => String(s || '').replace(/-/g, '');
  const val = (n) => Number(n || 0).toFixed(2).replace('.', ',');

  linhas.push(`|0000|SPED_GERENCIAL|${p.competencia || ''}|${dt(p.dataInicial)}|${dt(p.dataFinal)}|${p.statusFechamento || 'ABERTO'}|`);
  linhas.push(`|0001|RESUMO|VENDIDO=${val(r.totalVendido)}|RECEBIDO=${val(r.totalRecebido)}|ENTRADAS_NF=${val(r.totalNotasEntrada)}|PAGO=${val(r.totalPago)}|CAIXA=${val(r.resultadoCaixaPeriodo)}|`);

  for (const t of rel.entradasNfPorTipo || []) {
    linhas.push(`|C100_RES|${t.tipoDocumento}|${t.quantidade}|${val(t.total)}|`);
  }
  for (const nf of rel.entradasNfLista || []) {
    linhas.push(`|C100|${nf.titulo}|${nf.tipoDocumento}|${nf.numeroDocumento}|${nf.fornecedor}|${dt(nf.dataEmissao)}|${val(nf.valor)}|${nf.conferencia}|`);
  }
  for (const v of rel.vendasLista || []) {
    linhas.push(`|C200|${v.codigo_pdv_formatado || v.numeroPedido}|${v.origem}|${v.cliente}|${dt(v.dataVenda)}|${v.status}|${val(v.valorTotal)}|`);
  }
  for (const rec of rel.recebimentosLista || []) {
    linhas.push(`|E100|${rec.titulo}|${rec.cliente}|${rec.forma}|${dt(rec.dataRecebimento)}|${val(rec.valor)}|`);
  }
  for (const pag of rel.pagamentosLista || []) {
    linhas.push(`|E200|${pag.titulo}|${pag.fornecedor}|${pag.forma}|${dt(pag.dataPagamento)}|${val(pag.valor)}|`);
  }
  for (const m of rel.estoqueMovPorTipo || []) {
    linhas.push(`|H010|${m.direcao}|${m.origem}|${m.motivo}|${m.movimentos}|${Number(m.quantidadeTotal || 0).toFixed(3).replace('.', ',')}|`);
  }
  linhas.push(`|H005|${dt(p.dataFinal)}|${val(r.valorEstoqueAtual)}|`);
  for (const ev of rel.estoqueValorizadoLista || []) {
    linhas.push(`|H010_VAL|${ev.codigoProduto}|${ev.nomeProduto}|${ev.unidade}|${Number(ev.quantidade || 0).toFixed(3).replace('.', ',')}|${val(ev.custoUnitario)}|${val(ev.valorTotal)}|`);
  }
  linhas.push(`|9999|${linhas.length + 1}|`);
  return `${linhas.join('\r\n')}\r\n`;
}

export function exportarSpedGerencialCsv(rel) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const dataBr = (s) => {
    const t = String(s || '').trim();
    const m3 = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m3) return `${m3[3]}/${m3[2]}/${m3[1]}`;
    const m2 = t.match(/^(\d{4})-(\d{2})$/);
    if (m2) return `${m2[2]}/${m2[1]}`;
    return t;
  };
  const valorBr = (n) => Number(n || 0).toFixed(2).replace('.', ',');
  const valorAssinadoBr = (n, sinal) => (sinal * Number(n || 0)).toFixed(2).replace('.', ',');
  const qtdBr = (n) => Number(n || 0).toFixed(3).replace('.', ',');
  const comp = rel.periodo?.competencia || '';
  const dataRefEstoque = dataBr(rel.periodo?.dataFinal || rel.periodo?.competencia);

  const lines = [
    [
      'Competencia',
      'Natureza',
      'Bloco',
      'Doc_Cod',
      'Doc_Num',
      'Tipo_Doc',
      'Fornecedor',
      'Motivo_Descricao',
      'Data',
      'Status',
      'Qtd_Movimentos',
      'Quantidade',
      'Valor_BRL',
      'Valor_Assinado_BRL',
    ].map(esc).join(';'),
  ];

  for (const nf of rel.entradasNfLista || []) {
    lines.push([
      comp, 'Débito', 'ENTRADA_NF', nf.titulo, nf.numeroDocumento === '—' ? '' : nf.numeroDocumento,
      nf.tipoDocumento, nf.fornecedor === '—' ? '' : nf.fornecedor, '',
      dataBr(nf.dataEmissao), nf.conferencia, '1', '', valorBr(nf.valor), valorAssinadoBr(nf.valor, -1),
    ].map(esc).join(';'));
  }
  for (const v of rel.vendasLista || []) {
    lines.push([
      comp, 'Crédito', 'SAIDA_VENDA', v.codigo_pdv_formatado || v.numeroPedido, v.numeroPedido,
      v.origem, v.cliente || '', '',
      dataBr(v.dataVenda), v.status, '1', '', valorBr(v.valorTotal), valorAssinadoBr(v.valorTotal, 1),
    ].map(esc).join(';'));
  }
  for (const rec of rel.recebimentosLista || []) {
    lines.push([
      comp, 'Crédito', 'RECEBIMENTO', rec.titulo, '',
      rec.forma || '', rec.cliente || '', '',
      dataBr(rec.dataRecebimento), 'RECEBIDO', '1', '', valorBr(rec.valor), valorAssinadoBr(rec.valor, 1),
    ].map(esc).join(';'));
  }
  for (const pag of rel.pagamentosLista || []) {
    lines.push([
      comp, 'Débito', 'PAGAMENTO', pag.titulo, '',
      pag.forma || '', pag.fornecedor || '', '',
      dataBr(pag.dataPagamento), 'PAGO', '1', '', valorBr(pag.valor), valorAssinadoBr(pag.valor, -1),
    ].map(esc).join(';'));
  }
  for (const m of rel.estoqueMovPorTipo || []) {
    lines.push([
      comp, 'Físico (Estoque)', `ESTOQUE_${m.direcao}`, '', '',
      m.origem, '', m.motivo,
      dataRefEstoque, m.direcao, String(m.movimentos || 0), qtdBr(m.quantidadeTotal), '', '',
    ].map(esc).join(';'));
  }
  for (const ev of rel.estoqueValorizadoLista || []) {
    lines.push([
      comp, 'Patrimônio (Estoque)', 'ESTOQUE_SALDO_VALOR', ev.codigoProduto, '',
      ev.unidade, ev.nomeProduto, 'Saldo valorizado em estoque (Bloco H)',
      dataRefEstoque, 'EM_ESTOQUE', '1', qtdBr(ev.quantidade), valorBr(ev.valorTotal), '',
    ].map(esc).join(';'));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export async function consultarDocumentoFiscal(termoRaw) {
  const bruto = String(termoRaw || '').trim();
  if (!bruto) throw erro('Informe o número ou código do documento para consultar.');

  let termos = bruto
    .split(/[\r\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (termos.length === 1 && /\s+/.test(termos[0])) {
    const partes = termos[0].split(/\s+/).filter(Boolean);
    if (partes.length > 1 && partes.every((p) => /^(CP|CR|OC|SC|PV|PDV|ORC|INV|PROD)\d+$/i.test(p))) {
      termos = partes;
    }
  }

  termos = [...new Set(termos)].slice(0, 30);
  if (termos.length > 1) {
    const porTermo = await Promise.all(termos.map((t) => consultarDocumentoFiscal(t)));
    const vistos = new Set();
    const combinados = [];
    for (const res of porTermo) {
      for (const item of res.resultados || []) {
        const chave = `${item.origem}|${item.codigoDocumento}|${item.numeroDocumento}|${item.dataInsercao}|${item.valor}|${item.status}`;
        if (!vistos.has(chave)) {
          vistos.add(chave);
          combinados.push(item);
        }
      }
    }
    combinados.sort((a, b) => String(b.dataInsercao || '').localeCompare(String(a.dataInsercao || '')));
    return { termo: termos.join(', '), total: combinados.length, resultados: combinados };
  }

  const termo = termos[0];
  const like = `%${termo}%`;
  const resultados = [];
  const toBrl = (centavos) => (centavos == null ? null : Number((Number(centavos) / 100).toFixed(2)));

  // 1. Contas a Pagar (NF / Lançamentos / Títulos CP)
  const cps = await all(
    `SELECT cp.id, printf('CP%06d', cp.codigo) AS cp_codigo, cp.documento_origem, cp.documento_numero,
            cp.valor_reconhecido_centavos, cp.status, cp.favorecido, cp.data_emissao, cp.data_lancamento,
            cp.criado_em, cp.descricao,
            f.nome_sistema AS fornecedor_nome
     FROM contas_pagar cp
     LEFT JOIN fornecedores f ON f.id = cp.fornecedor_id
     WHERE printf('CP%06d', cp.codigo) LIKE ? COLLATE NOCASE
        OR CAST(cp.codigo AS TEXT) LIKE ? COLLATE NOCASE
        OR COALESCE(cp.documento_numero, '') LIKE ? COLLATE NOCASE
        OR cp.id LIKE ? COLLATE NOCASE
     ORDER BY cp.criado_em DESC LIMIT 50`,
    [like, like, like, like]
  );
  for (const r of cps) {
    resultados.push({
      origem: 'Contas a Pagar / NF Entrada',
      codigoDocumento: r.cp_codigo || '—',
      numeroDocumento: r.documento_numero || '—',
      tipoDocumento: r.documento_origem || 'CONTA_PAGAR',
      natureza: 'Débito',
      parceiro: r.fornecedor_nome || r.favorecido || '—',
      tipoParceiro: 'Fornecedor',
      dataInsercao: r.criado_em || r.data_emissao || r.data_lancamento || '—',
      valor: toBrl(r.valor_reconhecido_centavos),
      status: r.status || '—',
      detalhe: r.descricao || r.documento_origem || '',
    });
  }

  // 2. Pagamentos efetuados (CP Pagamentos)
  const pags = await all(
    `SELECT pg.id, pg.valor_centavos, pg.forma_pagamento, pg.tipo, pg.data_pagamento, pg.criado_em,
            printf('CP%06d', cp.codigo) AS cp_codigo, cp.documento_numero AS cp_doc_num, cp.favorecido,
            f.nome_sistema AS fornecedor_nome
     FROM contas_pagar_pagamentos pg
     JOIN contas_pagar_parcelas p ON p.id = pg.parcela_id
     JOIN contas_pagar cp ON cp.id = p.conta_id
     LEFT JOIN fornecedores f ON f.id = cp.fornecedor_id
     WHERE printf('CP%06d', cp.codigo) LIKE ? COLLATE NOCASE
        OR COALESCE(cp.documento_numero, '') LIKE ? COLLATE NOCASE
        OR pg.id LIKE ? COLLATE NOCASE
     ORDER BY pg.criado_em DESC LIMIT 50`,
    [like, like, like]
  );
  for (const r of pags) {
    resultados.push({
      origem: 'Pagamento Efetuado (Tesouraria)',
      codigoDocumento: r.cp_codigo || '—',
      numeroDocumento: r.cp_doc_num || '—',
      tipoDocumento: r.forma_pagamento || r.tipo || 'PAGAMENTO',
      natureza: r.tipo === 'ESTORNO' ? 'Crédito (Estorno)' : 'Débito',
      parceiro: r.fornecedor_nome || r.favorecido || '—',
      tipoParceiro: 'Fornecedor',
      dataInsercao: r.criado_em || r.data_pagamento || '—',
      valor: toBrl(r.valor_centavos),
      status: r.tipo || 'PAGO',
      detalhe: `Pagamento ref. ${r.cp_codigo || ''} (${r.data_pagamento || ''})`.trim(),
    });
  }

  // 3. Contas a Receber (Títulos CR)
  const crs = await all(
    `SELECT cr.id, printf('CR%06d', cr.codigo) AS cr_codigo, cr.origem, cr.valor_original_centavos,
            cr.status, cr.data_emissao, cr.criado_em, cr.descricao,
            c.nome_sistema AS cliente_nome
     FROM contas_receber cr
     LEFT JOIN clientes c ON c.id = cr.cliente_id
     WHERE printf('CR%06d', cr.codigo) LIKE ? COLLATE NOCASE
        OR CAST(cr.codigo AS TEXT) LIKE ? COLLATE NOCASE
        OR cr.id LIKE ? COLLATE NOCASE
     ORDER BY cr.criado_em DESC LIMIT 50`,
    [like, like, like]
  );
  for (const r of crs) {
    resultados.push({
      origem: 'Contas a Receber',
      codigoDocumento: r.cr_codigo || '—',
      numeroDocumento: r.cr_codigo || '—',
      tipoDocumento: r.origem || 'CONTA_RECEBER',
      natureza: 'Crédito',
      parceiro: r.cliente_nome || '—',
      tipoParceiro: 'Cliente',
      dataInsercao: r.criado_em || r.data_emissao || '—',
      valor: toBrl(r.valor_original_centavos),
      status: r.status || '—',
      detalhe: r.descricao || '',
    });
  }

  // 4. Recebimentos efetuados (CR Recebimentos)
  const recs = await all(
    `SELECT rr.id, rr.valor_centavos, rr.forma_pagamento, rr.tipo, rr.data_recebimento, rr.criado_em,
            printf('CR%06d', cr.codigo) AS cr_codigo, c.nome_sistema AS cliente_nome
     FROM contas_receber_recebimentos rr
     JOIN contas_receber_parcelas p ON p.id = rr.parcela_id
     JOIN contas_receber cr ON cr.id = p.conta_id
     LEFT JOIN clientes c ON c.id = cr.cliente_id
     WHERE printf('CR%06d', cr.codigo) LIKE ? COLLATE NOCASE
        OR rr.id LIKE ? COLLATE NOCASE
     ORDER BY rr.criado_em DESC LIMIT 50`,
    [like, like]
  );
  for (const r of recs) {
    resultados.push({
      origem: 'Recebimento Efetuado (Tesouraria)',
      codigoDocumento: r.cr_codigo || '—',
      numeroDocumento: r.cr_codigo || '—',
      tipoDocumento: r.forma_pagamento || r.tipo || 'RECEBIMENTO',
      natureza: r.tipo === 'ESTORNO' ? 'Débito (Estorno)' : 'Crédito',
      parceiro: r.cliente_nome || '—',
      tipoParceiro: 'Cliente',
      dataInsercao: r.criado_em || r.data_recebimento || '—',
      valor: toBrl(r.valor_centavos),
      status: r.tipo || 'RECEBIDO',
      detalhe: `Recebimento ref. ${r.cr_codigo || ''} (${r.data_recebimento || ''})`.trim(),
    });
  }

  // 5. Recebimentos de Compra (Compras / Físico)
  const recCompras = await all(
    `SELECT rc.id, rc.documento_tipo, rc.documento_numero, rc.recebido_em, rc.estornado_em,
            printf('OC%06d', oc.codigo) AS oc_codigo,
            (SELECT COALESCE(SUM(oi.total_centavos), 0) FROM ordens_compra_itens oi WHERE oi.ordem_id = oc.id) AS total_centavos,
            f.nome_sistema AS fornecedor_nome
     FROM recebimentos_compra rc
     LEFT JOIN ordens_compra oc ON oc.id = rc.ordem_id
     LEFT JOIN fornecedores f ON f.id = oc.fornecedor_id
     WHERE COALESCE(rc.documento_numero, '') LIKE ? COLLATE NOCASE
        OR printf('OC%06d', oc.codigo) LIKE ? COLLATE NOCASE
     ORDER BY rc.recebido_em DESC LIMIT 50`,
    [like, like]
  );
  for (const r of recCompras) {
    resultados.push({
      origem: 'Recebimento de Compra',
      codigoDocumento: r.oc_codigo || '—',
      numeroDocumento: r.documento_numero || '—',
      tipoDocumento: r.documento_tipo || 'RECEBIMENTO_COMPRA',
      natureza: r.estornado_em ? 'Estornado' : 'Físico (Entrada Compra)',
      parceiro: r.fornecedor_nome || '—',
      tipoParceiro: 'Fornecedor',
      dataInsercao: r.recebido_em || '—',
      valor: toBrl(r.total_centavos),
      status: r.estornado_em ? 'ESTORNADO' : 'RECEBIDO',
      detalhe: `Ordem de Compra ${r.oc_codigo || '—'}`,
    });
  }

  // 6. Ordens de Compra
  const ocs = await all(
    `SELECT oc.id, printf('OC%06d', oc.codigo) AS oc_codigo, oc.status, oc.criado_em,
            (SELECT COALESCE(SUM(oi.total_centavos), 0) FROM ordens_compra_itens oi WHERE oi.ordem_id = oc.id) AS total_centavos,
            f.nome_sistema AS fornecedor_nome
     FROM ordens_compra oc
     LEFT JOIN fornecedores f ON f.id = oc.fornecedor_id
     WHERE printf('OC%06d', oc.codigo) LIKE ? COLLATE NOCASE
        OR CAST(oc.codigo AS TEXT) LIKE ? COLLATE NOCASE
     ORDER BY oc.criado_em DESC LIMIT 50`,
    [like, like]
  );
  for (const r of ocs) {
    resultados.push({
      origem: 'Ordem de Compra',
      codigoDocumento: r.oc_codigo || '—',
      numeroDocumento: r.oc_codigo || '—',
      tipoDocumento: 'ORDEM_COMPRA',
      natureza: 'Débito (Previsto)',
      parceiro: r.fornecedor_nome || '—',
      tipoParceiro: 'Fornecedor',
      dataInsercao: r.criado_em || '—',
      valor: toBrl(r.total_centavos),
      status: r.status || '—',
      detalhe: '',
    });
  }

  // 7. Solicitações de Compra
  const scs = await all(
    `SELECT id, printf('SC%06d', codigo) AS sc_codigo, status, criado_em
     FROM solicitacoes_compra
     WHERE printf('SC%06d', codigo) LIKE ? COLLATE NOCASE
        OR CAST(codigo AS TEXT) LIKE ? COLLATE NOCASE
     ORDER BY criado_em DESC LIMIT 50`,
    [like, like]
  );
  for (const r of scs) {
    resultados.push({
      origem: 'Solicitação de Compra',
      codigoDocumento: r.sc_codigo || '—',
      numeroDocumento: r.sc_codigo || '—',
      tipoDocumento: 'SOLICITACAO_COMPRA',
      natureza: 'Neutro',
      parceiro: '—',
      tipoParceiro: '',
      dataInsercao: r.criado_em || '—',
      valor: null,
      status: r.status || '—',
      detalhe: '',
    });
  }

  // 8. Pedidos de Venda e Vendas PDV
  const pvs = await all(
    `SELECT pv.id, printf('PV%06d', pv.codigo) AS pv_codigo, pv.codigo_pdv_formatado, pv.valor_total_centavos,
            pv.status, pv.observacoes, pv.criado_em, c.nome_sistema AS cliente_nome
     FROM pedidos_venda pv
     LEFT JOIN clientes c ON c.id = pv.cliente_id
     WHERE printf('PV%06d', pv.codigo) LIKE ? COLLATE NOCASE
        OR CAST(pv.codigo AS TEXT) LIKE ? COLLATE NOCASE
        OR COALESCE(pv.codigo_pdv_formatado, '') LIKE ? COLLATE NOCASE
     ORDER BY pv.criado_em DESC LIMIT 50`,
    [like, like, like]
  );
  for (const r of pvs) {
    const isPdv = Boolean(r.codigo_pdv_formatado) || String(r.observacoes || '').includes('[PDV]');
    resultados.push({
      origem: isPdv ? 'Venda (PDV)' : 'Pedido de Venda',
      codigoDocumento: r.codigo_pdv_formatado || r.pv_codigo || '—',
      numeroDocumento: r.pv_codigo || '—',
      tipoDocumento: isPdv ? 'VENDA_PDV' : 'PEDIDO_VENDA',
      natureza: r.status === 'ESTORNADO' || r.status === 'CANCELADO' ? 'Estornado/Cancelado' : 'Crédito',
      parceiro: r.cliente_nome || (isPdv ? 'Consumidor Final / Sem Cliente' : '—'),
      tipoParceiro: 'Cliente',
      dataInsercao: r.criado_em || '—',
      valor: toBrl(r.valor_total_centavos),
      status: r.status || '—',
      detalhe: r.observacoes || '',
    });
  }

  // 9. Orçamentos de Venda
  const orcs = await all(
    `SELECT o.id, printf('ORC%06d', o.codigo) AS orc_codigo, o.valor_total_centavos, o.status, o.criado_em,
            c.nome_sistema AS cliente_nome
     FROM orcamentos_venda o
     LEFT JOIN clientes c ON c.id = o.cliente_id
     WHERE printf('ORC%06d', o.codigo) LIKE ? COLLATE NOCASE
        OR CAST(o.codigo AS TEXT) LIKE ? COLLATE NOCASE
     ORDER BY o.criado_em DESC LIMIT 50`,
    [like, like]
  );
  for (const r of orcs) {
    resultados.push({
      origem: 'Orçamento de Venda',
      codigoDocumento: r.orc_codigo || '—',
      numeroDocumento: r.orc_codigo || '—',
      tipoDocumento: 'ORCAMENTO_VENDA',
      natureza: 'Neutro (Orçamento)',
      parceiro: r.cliente_nome || '—',
      tipoParceiro: 'Cliente',
      dataInsercao: r.criado_em || '—',
      valor: toBrl(r.valor_total_centavos),
      status: r.status || '—',
      detalhe: '',
    });
  }

  // 10. Movimentações de Estoque
  const movs = await all(
    `SELECT me.id, me.referencia, me.origem, me.motivo, me.efeito, me.quantidade_micros, me.criado_em,
            printf('PROD%06d', p.codigo) AS prod_codigo, p.nome AS prod_nome, p.unidade_medida AS unidade,
            COALESCE(
              (SELECT oi.valor_unitario_centavos FROM ordens_compra_itens oi
               JOIN ordens_compra oc ON oc.id = oi.ordem_id
               WHERE oi.produto_id = p.id ORDER BY oc.criado_em DESC LIMIT 1),
              0
            ) AS custo_unit_centavos
     FROM movimentacoes_estoque me
     LEFT JOIN produtos p ON p.id = me.produto_id
     WHERE COALESCE(me.referencia, '') LIKE ? COLLATE NOCASE
        OR COALESCE(me.motivo, '') LIKE ? COLLATE NOCASE
        OR printf('PROD%06d', p.codigo) LIKE ? COLLATE NOCASE
     ORDER BY me.criado_em DESC LIMIT 50`,
    [like, like, like]
  );
  for (const r of movs) {
    const qtd = Number(r.quantidade_micros || 0) / 1_000_000;
    const custoUnit = Number(r.custo_unit_centavos || 0) / 100;
    const valorEst = Number((qtd * custoUnit).toFixed(2));
    const dir = Number(r.efeito) >= 0 ? 'ENTRADA' : 'SAIDA';
    resultados.push({
      origem: 'Movimentação de Estoque',
      codigoDocumento: r.referencia || r.prod_codigo || '—',
      numeroDocumento: r.referencia || '—',
      tipoDocumento: r.origem || 'MOV_ESTOQUE',
      natureza: `Físico (Estoque - ${dir})`,
      parceiro: `${r.prod_codigo || ''} - ${r.prod_nome || 'Produto'}`.trim(),
      tipoParceiro: 'Produto',
      dataInsercao: r.criado_em || '—',
      valor: valorEst,
      status: dir,
      detalhe: `${qtd.toFixed(3)} ${r.unidade || 'UN'} · ${r.motivo || ''}`.trim(),
    });
  }

  // 11. Inventários de Estoque
  const invs = await all(
    `SELECT id, printf('INV%06d', codigo) AS inv_codigo, status, criado_em
     FROM estoque_inventarios
     WHERE printf('INV%06d', codigo) LIKE ? COLLATE NOCASE
        OR CAST(codigo AS TEXT) LIKE ? COLLATE NOCASE
     ORDER BY criado_em DESC LIMIT 50`,
    [like, like]
  );
  for (const r of invs) {
    resultados.push({
      origem: 'Inventário de Estoque',
      codigoDocumento: r.inv_codigo || '—',
      numeroDocumento: r.inv_codigo || '—',
      tipoDocumento: 'INVENTARIO_ESTOQUE',
      natureza: 'Físico (Estoque)',
      parceiro: '—',
      tipoParceiro: '',
      dataInsercao: r.criado_em || '—',
      valor: null,
      status: r.status || '—',
      detalhe: '',
    });
  }

  // 12. Cobranças Pix
  const pixs = await all(
    `SELECT id, valor, status, cobrar_de, descricao, criado_em
     FROM cobrancas_pix
     WHERE COALESCE(id, '') LIKE ? COLLATE NOCASE
        OR COALESCE(descricao, '') LIKE ? COLLATE NOCASE
     ORDER BY criado_em DESC LIMIT 50`,
    [like, like]
  );
  for (const r of pixs) {
    resultados.push({
      origem: 'Cobrança Pix',
      codigoDocumento: r.id || '—',
      numeroDocumento: r.id || '—',
      tipoDocumento: 'PIX',
      natureza: 'Crédito (Pix)',
      parceiro: r.cobrar_de || '—',
      tipoParceiro: 'Cliente',
      dataInsercao: r.criado_em || '—',
      valor: r.valor == null ? null : Number(Number(r.valor).toFixed(2)),
      status: r.status || '—',
      detalhe: r.descricao || '',
    });
  }

  resultados.sort((a, b) => String(b.dataInsercao || '').localeCompare(String(a.dataInsercao || '')));
  return { termo, total: resultados.length, resultados };
}
