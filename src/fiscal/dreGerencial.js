import { all, get } from '../core/db.js';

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

function resolverPeriodo(filtros = {}) {
  const comp = extrairCompetencia(filtros.competencia)
    || extrairCompetencia(filtros.dataInicial)
    || hojeBrasiliaIso().slice(0, 7);
  const dataInicial = String(filtros.dataInicial || `${comp}-01`).trim();
  const dataFinal = String(filtros.dataFinal || ultimoDiaMes(comp)).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataInicial) || !/^\d{4}-\d{2}-\d{2}$/.test(dataFinal)) {
    throw erro('Informe datas válidas no formato AAAA-MM-DD.');
  }
  if (dataInicial > dataFinal) {
    throw erro('Data inicial não pode ser maior que a data final.');
  }
  return { competencia: comp, dataInicial, dataFinal };
}

export async function gerarDreGerencial(filtros = {}) {
  const { competencia, dataInicial, dataFinal } = resolverPeriodo(filtros);
  const condPdvSql = `(p.codigo_pdv_formatado IS NOT NULL OR COALESCE(p.observacoes, '') LIKE '%[PDV]%')`;
  const condCompraCpSql = `(c.ordem_compra_id IS NOT NULL OR c.recebimento_id IS NOT NULL OR UPPER(COALESCE(c.origem, '')) IN ('COMPRA', 'RECEBIMENTO_COMPRA', 'ORDEM_COMPRA'))`;

  const [
    vendasResumo,
    itensVendidosRows,
    cpCompetenciaRows,
    recebimentosPorForma,
    pagamentosResumoRows,
    estoqueValorRows,
    cpAbertoRow,
    crAbertoRow,
  ] = await Promise.all([
    get(
      `SELECT
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' THEN p.valor_total_centavos ELSE 0 END), 0) AS receitaBrutaCentavos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND NOT ${condPdvSql} THEN p.valor_total_centavos ELSE 0 END), 0) AS receitaPedidosCentavos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND NOT ${condPdvSql} THEN 1 ELSE 0 END), 0) AS qtdPedidos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND ${condPdvSql} THEN p.valor_total_centavos ELSE 0 END), 0) AS receitaPdvCentavos,
         COALESCE(SUM(CASE WHEN p.status <> 'CANCELADO' AND ${condPdvSql} THEN 1 ELSE 0 END), 0) AS qtdPdv
       FROM pedidos_venda p
       WHERE date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') BETWEEN date(?) AND date(?)`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT p.id AS pedido_id, pr.id AS produto_id, printf('PROD%06d', pr.codigo) AS codigoProduto,
              pr.nome AS nomeProduto, pr.unidade_medida AS unidade,
              SUM(i.quantidade_micros) AS qtdMicros,
              SUM(i.total_centavos) AS receitaCentavos,
              COALESCE(
                (SELECT oi.valor_unitario_centavos FROM recebimentos_compra_itens ri
                 JOIN recebimentos_compra rc ON rc.id = ri.recebimento_id
                 JOIN ordens_compra_itens oi ON oi.id = ri.ordem_item_id
                 WHERE ri.produto_id = pr.id AND rc.estornado_em IS NULL
                 ORDER BY rc.recebido_em DESC LIMIT 1),
                (SELECT oi.valor_unitario_centavos FROM ordens_compra_itens oi
                 JOIN ordens_compra oc ON oc.id = oi.ordem_id
                 WHERE oi.produto_id = pr.id
                 ORDER BY oc.criado_em DESC LIMIT 1),
                0
              ) AS custoUnitCentavos
       FROM pedidos_venda_itens i
       JOIN pedidos_venda p ON p.id = i.pedido_id
       JOIN produtos pr ON pr.id = i.produto_id
       WHERE p.status <> 'CANCELADO'
         AND date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') BETWEEN date(?) AND date(?)
       GROUP BY pr.id, pr.codigo, pr.nome, pr.unidade_medida
       ORDER BY receitaCentavos DESC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT
         CASE WHEN ${condCompraCpSql} THEN 'COMPRA_MERCADORIA' ELSE 'DESPESA_OPERACIONAL' END AS classe,
         COALESCE(cd.nome, 'Sem categoria') AS categoria,
         COUNT(*) AS quantidade,
         COALESCE(SUM(c.valor_reconhecido_centavos), 0) AS totalCentavos
       FROM contas_pagar c
       LEFT JOIN categorias_despesa cd ON cd.id = c.categoria_id
       WHERE c.status <> 'CANCELADO'
         AND date(COALESCE(c.data_competencia, c.data_emissao, c.data_lancamento)) BETWEEN date(?) AND date(?)
       GROUP BY classe, categoria
       ORDER BY totalCentavos DESC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT COALESCE(NULLIF(TRIM(r.forma_pagamento), ''), 'OUTROS') AS forma,
              COUNT(*) AS quantidade,
              COALESCE(SUM(r.valor_centavos), 0) AS totalCentavos
       FROM contas_receber_recebimentos r
       WHERE r.tipo = 'RECEBIMENTO'
         AND NOT EXISTS (
           SELECT 1 FROM contas_receber_recebimentos e
           WHERE e.recebimento_original_id = r.id AND e.tipo = 'ESTORNO'
         )
         AND date(r.data_recebimento) BETWEEN date(?) AND date(?)
       GROUP BY forma
       ORDER BY totalCentavos DESC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT
         CASE WHEN ${condCompraCpSql} THEN 'PAGAMENTO_COMPRAS' ELSE 'PAGAMENTO_DESPESAS' END AS classe,
         COALESCE(NULLIF(TRIM(pg.forma_pagamento), ''), 'OUTROS') AS forma,
         COUNT(*) AS quantidade,
         COALESCE(SUM(pg.valor_centavos), 0) AS totalCentavos
       FROM contas_pagar_pagamentos pg
       JOIN contas_pagar_parcelas p ON p.id = pg.parcela_id
       JOIN contas_pagar c ON c.id = p.conta_id
       WHERE pg.tipo = 'PAGAMENTO'
         AND NOT EXISTS (
           SELECT 1 FROM contas_pagar_pagamentos e
           WHERE e.pagamento_original_id = pg.id AND e.tipo = 'ESTORNO'
         )
         AND date(pg.data_pagamento) BETWEEN date(?) AND date(?)
       GROUP BY classe, forma
       ORDER BY totalCentavos DESC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT p.id,
              COALESCE((SELECT SUM(m.quantidade_micros * m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id = p.id AND m.unidade_medida = p.unidade_medida), 0) AS saldoM,
              COALESCE(
                (SELECT oi.valor_unitario_centavos FROM recebimentos_compra_itens ri
                 JOIN recebimentos_compra rc ON rc.id = ri.recebimento_id
                 JOIN ordens_compra_itens oi ON oi.id = ri.ordem_item_id
                 WHERE ri.produto_id = p.id AND rc.estornado_em IS NULL
                 ORDER BY rc.recebido_em DESC LIMIT 1),
                (SELECT oi.valor_unitario_centavos FROM ordens_compra_itens oi
                 JOIN ordens_compra oc ON oc.id = oi.ordem_id
                 WHERE oi.produto_id = p.id
                 ORDER BY oc.criado_em DESC LIMIT 1),
                0
              ) AS custoUnitCentavos
       FROM produtos p
       WHERE p.status = 'ATIVO'`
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

  const receitaBrutaCentavos = Number(vendasResumo?.receitaBrutaCentavos || 0);
  const receitaPedidosCentavos = Number(vendasResumo?.receitaPedidosCentavos || 0);
  const receitaPdvCentavos = Number(vendasResumo?.receitaPdvCentavos || 0);

  let cmvTotalCentavos = 0;
  const produtosCmv = (itensVendidosRows || []).map((row) => {
    const qtd = Number(row.qtdMicros || 0) / 1_000_000;
    const receitaCent = Number(row.receitaCentavos || 0);
    const custoUnitCent = Number(row.custoUnitCentavos || 0);
    const cmvCent = Math.round(qtd * custoUnitCent);
    cmvTotalCentavos += cmvCent;
    const lucroBrutoItemCent = receitaCent - cmvCent;
    const margemPct = receitaCent > 0 ? Number(((lucroBrutoItemCent / receitaCent) * 100).toFixed(2)) : 0;
    return {
      codigoProduto: row.codigoProduto,
      nomeProduto: row.nomeProduto,
      unidade: row.unidade,
      quantidade: qtd,
      receita: receitaCent / 100,
      custoUnitario: custoUnitCent / 100,
      cmvTotal: cmvCent / 100,
      lucroBruto: lucroBrutoItemCent / 100,
      margemPct,
    };
  });

  const lucroBrutoCentavos = receitaBrutaCentavos - cmvTotalCentavos;

  let comprasMercadoriaCompetenciaCentavos = 0;
  let despesasOperacionaisCompetenciaCentavos = 0;
  const despesasDetalhe = [];
  for (const r of cpCompetenciaRows || []) {
    const valCent = Number(r.totalCentavos || 0);
    if (r.classe === 'COMPRA_MERCADORIA') {
      comprasMercadoriaCompetenciaCentavos += valCent;
    } else {
      despesasOperacionaisCompetenciaCentavos += valCent;
      despesasDetalhe.push({
        categoria: r.categoria,
        quantidade: Number(r.quantidade || 0),
        total: valCent / 100,
      });
    }
  }

  const resultadoLiquidoCompetenciaCentavos = lucroBrutoCentavos - despesasOperacionaisCompetenciaCentavos;

  const totalRecebidoCaixaCentavos = (recebimentosPorForma || []).reduce((acc, r) => acc + Number(r.totalCentavos || 0), 0);
  let pagoComprasCentavos = 0;
  let pagoDespesasCentavos = 0;
  for (const r of pagamentosResumoRows || []) {
    const valCent = Number(r.totalCentavos || 0);
    if (r.classe === 'PAGAMENTO_COMPRAS') pagoComprasCentavos += valCent;
    else pagoDespesasCentavos += valCent;
  }
  const totalPagoCaixaCentavos = pagoComprasCentavos + pagoDespesasCentavos;
  const resultadoCaixaCentavos = totalRecebidoCaixaCentavos - totalPagoCaixaCentavos;

  let valorEstoqueAtualCentavos = 0;
  for (const er of estoqueValorRows || []) {
    const saldoM = Number(er.saldoM || 0);
    if (saldoM <= 0) continue;
    valorEstoqueAtualCentavos += Math.round((saldoM / 1_000_000) * Number(er.custoUnitCentavos || 0));
  }

  const margemBrutaPct = receitaBrutaCentavos > 0
    ? Number(((lucroBrutoCentavos / receitaBrutaCentavos) * 100).toFixed(2))
    : 0;
  const margemLiquidaPct = receitaBrutaCentavos > 0
    ? Number(((resultadoLiquidoCompetenciaCentavos / receitaBrutaCentavos) * 100).toFixed(2))
    : 0;

  return {
    periodo: { competencia, dataInicial, dataFinal },
    competenciaDre: {
      receitaBruta: receitaBrutaCentavos / 100,
      receitaPedidos: receitaPedidosCentavos / 100,
      qtdPedidos: Number(vendasResumo?.qtdPedidos || 0),
      receitaPdv: receitaPdvCentavos / 100,
      qtdPdv: Number(vendasResumo?.qtdPdv || 0),
      cmv: cmvTotalCentavos / 100,
      lucroBruto: lucroBrutoCentavos / 100,
      margemBrutaPct,
      despesasOperacionais: despesasOperacionaisCompetenciaCentavos / 100,
      resultadoLiquido: resultadoLiquidoCompetenciaCentavos / 100,
      margemLiquidaPct,
      situacao: resultadoLiquidoCompetenciaCentavos >= 0 ? 'LUCRO' : 'PREJUIZO',
    },
    caixaDre: {
      totalRecebido: totalRecebidoCaixaCentavos / 100,
      totalPago: totalPagoCaixaCentavos / 100,
      pagoComprasFornecedores: pagoComprasCentavos / 100,
      pagoDespesasOperacionais: pagoDespesasCentavos / 100,
      resultadoCaixa: resultadoCaixaCentavos / 100,
      situacao: resultadoCaixaCentavos >= 0 ? 'SUPERAVIT' : 'DEFICIT',
      recebimentosPorForma: (recebimentosPorForma || []).map((r) => ({
        forma: r.forma,
        quantidade: Number(r.quantidade || 0),
        total: Number(r.totalCentavos || 0) / 100,
      })),
      pagamentosDetalhe: (pagamentosResumoRows || []).map((r) => ({
        classe: r.classe,
        forma: r.forma,
        quantidade: Number(r.quantidade || 0),
        total: Number(r.totalCentavos || 0) / 100,
      })),
    },
    conciliacao: {
      comprasMercadoriasPeriodo: comprasMercadoriaCompetenciaCentavos / 100,
      valorEstoqueAtual: valorEstoqueAtualCentavos / 100,
      contasReceberEmAberto: Number(crAbertoRow?.saldoCentavos || 0) / 100,
      contasPagarEmAberto: Number(cpAbertoRow?.saldoCentavos || 0) / 100,
    },
    produtosCmv,
    despesasDetalhe,
  };
}

export function exportarDreGerencialCsv(dre, regimeRaw = 'AMBOS') {
  const regime = ['COMPETENCIA', 'CAIXA'].includes(String(regimeRaw || '').toUpperCase())
    ? String(regimeRaw).toUpperCase()
    : 'AMBOS';
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const val = (n) => Number(n || 0).toFixed(2).replace('.', ',');
  const comp = dre?.periodo?.competencia || '';
  const c = dre?.competenciaDre || {};
  const cx = dre?.caixaDre || {};
  const co = dre?.conciliacao || {};

  const linhas = [
    ['Competencia', 'Regime', 'Linha_DRE', 'Valor_BRL', 'Observacao'].map(esc).join(';'),
  ];

  if (regime === 'AMBOS' || regime === 'COMPETENCIA') {
    linhas.push(
      [comp, 'COMPETENCIA', '(+) Receita Bruta de Vendas', val(c.receitaBruta), `Pedidos: ${c.qtdPedidos || 0} | PDV: ${c.qtdPdv || 0}`].map(esc).join(';'),
      [comp, 'COMPETENCIA', '(-) Custo das Mercadorias Vendidas (CMV)', val(-Number(c.cmv || 0)), 'Custo unitário de compra dos itens vendidos'].map(esc).join(';'),
      [comp, 'COMPETENCIA', '(=) Lucro Bruto', val(c.lucroBruto), `Margem Bruta: ${c.margemBrutaPct || 0}%`].map(esc).join(';'),
      [comp, 'COMPETENCIA', '(-) Despesas Operacionais', val(-Number(c.despesasOperacionais || 0)), 'Contas a pagar sem vínculo de compra de estoque'].map(esc).join(';'),
      [comp, 'COMPETENCIA', `(=) Resultado Líquido (${c.situacao || ''})`, val(c.resultadoLiquido), `Margem Líquida: ${c.margemLiquidaPct || 0}%`].map(esc).join(';')
    );
  }

  if (regime === 'AMBOS' || regime === 'CAIXA') {
    linhas.push(
      [comp, 'CAIXA', '(+) Entradas / Recebimentos Realizados', val(cx.totalRecebido), 'Recebimentos efetivos no período'].map(esc).join(';'),
      [comp, 'CAIXA', '(-) Pagamentos a Fornecedores (Compras)', val(-Number(cx.pagoComprasFornecedores || 0)), 'Saídas de caixa de compras'].map(esc).join(';'),
      [comp, 'CAIXA', '(-) Pagamentos de Despesas Operacionais', val(-Number(cx.pagoDespesasOperacionais || 0)), 'Saídas de caixa de despesas'].map(esc).join(';'),
      [comp, 'CAIXA', `(=) Resultado de Caixa (${cx.situacao || ''})`, val(cx.resultadoCaixa), 'Superávit ou Déficit financeiro do período'].map(esc).join(';')
    );
  }

  linhas.push(
    [comp, 'INFORMATIVO', 'Compras de Mercadorias (NFs de Entrada)', val(co.comprasMercadoriasPeriodo), 'Vira estoque (ativo) até ser vendido'].map(esc).join(';'),
    [comp, 'INFORMATIVO', 'Saldo Atual em Estoque (Custo)', val(co.valorEstoqueAtual), 'Patrimônio em mercadorias'].map(esc).join(';'),
    [comp, 'INFORMATIVO', 'Contas a Receber em Aberto', val(co.contasReceberEmAberto), 'Valores futuros a entrar no caixa'].map(esc).join(';'),
    [comp, 'INFORMATIVO', 'Contas a Pagar em Aberto', val(co.contasPagarEmAberto), 'Valores futuros a sair do caixa'].map(esc).join(';')
  );

  return `\uFEFF${linhas.join('\r\n')}\r\n`;
}

export async function exportarDrePowerBiCsv(filtros = {}) {
  const { competencia, dataInicial, dataFinal } = resolverPeriodo(filtros);
  const regime = ['COMPETENCIA', 'CAIXA'].includes(String(filtros.regime || '').toUpperCase())
    ? String(filtros.regime).toUpperCase()
    : 'AMBOS';
  const incluirComp = regime === 'AMBOS' || regime === 'COMPETENCIA';
  const incluirCaixa = regime === 'AMBOS' || regime === 'CAIXA';
  const condPdvSql = `(p.codigo_pdv_formatado IS NOT NULL OR COALESCE(p.observacoes, '') LIKE '%[PDV]%')`;
  const condCompraCpSql = `(c.ordem_compra_id IS NOT NULL OR c.recebimento_id IS NOT NULL OR UPPER(COALESCE(c.origem, '')) IN ('COMPRA', 'RECEBIMENTO_COMPRA', 'ORDEM_COMPRA'))`;

  const [itensVenda, despesasComp, recebimentos, pagamentos] = await Promise.all([
    all(
      `SELECT printf('PV%06d', p.codigo) AS numeroPedido, p.codigo_pdv_formatado,
              CASE WHEN ${condPdvSql} THEN 'PDV' ELSE 'PEDIDO_VENDA' END AS canal,
              date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') AS dataMov,
              CASE WHEN COALESCE(p.observacoes, '') LIKE '%[SEM_CLIENTE]%' THEN 'Sem cliente' ELSE COALESCE(cl.nome_sistema, 'Cliente') END AS cliente,
              printf('PROD%06d', pr.codigo) AS codigoProduto, pr.nome AS nomeProduto,
              COALESCE(catp.nome, 'Mercadoria') AS categoriaProduto,
              p.observacoes AS pedidoObs,
              i.quantidade_micros, i.total_centavos,
              COALESCE(
                (SELECT oi.valor_unitario_centavos FROM recebimentos_compra_itens ri
                 JOIN recebimentos_compra rc ON rc.id = ri.recebimento_id
                 JOIN ordens_compra_itens oi ON oi.id = ri.ordem_item_id
                 WHERE ri.produto_id = pr.id AND rc.estornado_em IS NULL
                 ORDER BY rc.recebido_em DESC LIMIT 1),
                (SELECT oi.valor_unitario_centavos FROM ordens_compra_itens oi
                 JOIN ordens_compra oc ON oc.id = oi.ordem_id
                 WHERE oi.produto_id = pr.id
                 ORDER BY oc.criado_em DESC LIMIT 1),
                0
              ) AS custoUnitCentavos
       FROM pedidos_venda_itens i
       JOIN pedidos_venda p ON p.id = i.pedido_id
       JOIN produtos pr ON pr.id = i.produto_id
       LEFT JOIN categorias_produtos catp ON catp.id = pr.categoria_id
       LEFT JOIN clientes cl ON cl.id = p.cliente_id
       WHERE p.status <> 'CANCELADO'
         AND date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') BETWEEN date(?) AND date(?)
       ORDER BY dataMov ASC, p.codigo ASC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT printf('CP%06d', c.codigo) AS titulo, c.documento_numero,
              date(COALESCE(c.data_competencia, c.data_emissao, c.data_lancamento)) AS dataMov,
              COALESCE(f.nome_sistema, c.favorecido, '—') AS fornecedor,
              COALESCE(cd.nome, 'Despesa Operacional') AS categoria,
              c.descricao, c.valor_reconhecido_centavos
       FROM contas_pagar c
       LEFT JOIN fornecedores f ON f.id = c.fornecedor_id
       LEFT JOIN categorias_despesa cd ON cd.id = c.categoria_id
       WHERE c.status <> 'CANCELADO'
         AND NOT ${condCompraCpSql}
         AND date(COALESCE(c.data_competencia, c.data_emissao, c.data_lancamento)) BETWEEN date(?) AND date(?)
       ORDER BY dataMov ASC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT printf('CR%06d', cr.codigo) AS titulo,
              r.data_recebimento AS dataMov, r.forma_pagamento AS forma,
              CASE
                WHEN pv.id IS NOT NULL AND (${condPdvSql.replace(/\bp\./g, 'pv.')}) THEN 'PDV'
                WHEN pv.id IS NOT NULL THEN 'PEDIDO_VENDA'
                ELSE 'MANUAL'
              END AS origemRecebimento,
              COALESCE(cl.nome_sistema, 'Cliente') AS cliente,
              cr.descricao AS crDescricao,
              r.valor_centavos
       FROM contas_receber_recebimentos r
       JOIN contas_receber_parcelas p ON p.id = r.parcela_id
       JOIN contas_receber cr ON cr.id = p.conta_id
       LEFT JOIN pedidos_venda pv ON pv.conta_receber_id = cr.id
       LEFT JOIN clientes cl ON cl.id = cr.cliente_id
       WHERE r.tipo = 'RECEBIMENTO'
         AND NOT EXISTS (
           SELECT 1 FROM contas_receber_recebimentos e
           WHERE e.recebimento_original_id = r.id AND e.tipo = 'ESTORNO'
         )
         AND date(r.data_recebimento) BETWEEN date(?) AND date(?)
       ORDER BY dataMov ASC`,
      [dataInicial, dataFinal]
    ),
    all(
      `SELECT printf('CP%06d', c.codigo) AS titulo,
              pg.data_pagamento AS dataMov, pg.forma_pagamento AS forma,
              CASE WHEN ${condCompraCpSql} THEN 'Pagamento Fornecedor (Compra)' ELSE 'Pagamento Despesa Operacional' END AS tipoSaida,
              COALESCE(f.nome_sistema, c.favorecido, '—') AS fornecedor,
              c.descricao AS cpDescricao,
              pg.valor_centavos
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
       ORDER BY dataMov ASC`,
      [dataInicial, dataFinal]
    ),
  ]);

  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const val = (n) => Number(n || 0).toFixed(2).replace('.', ',');
  const dataBr = (s) => {
    const m = String(s || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(s || '');
  };

  const linhas = [
    [
      'Competencia',
      'Data',
      'Regime',
      'Origem_Recebimento',
      'Grupo_DRE',
      'Origem_Canal',
      'Documento',
      'Parceiro',
      'Produto_Codigo',
      'Produto_Nome',
      'Categoria_Forma',
      'Descricao',
      'Quantidade',
      'Valor_Assinado_BRL',
    ].map(esc).join(';'),
  ];

  if (incluirComp) {
    for (const it of itensVenda || []) {
      const doc = it.codigo_pdv_formatado || it.numeroPedido;
      const qtd = Number(it.quantidade_micros || 0) / 1_000_000;
      const rec = Number(it.total_centavos || 0) / 100;
      const cmv = Math.round(qtd * Number(it.custoUnitCentavos || 0)) / 100;

      linhas.push([
        competencia, dataBr(it.dataMov), 'COMPETENCIA', '', '(+) Receita de Venda',
        it.canal, doc, it.cliente, it.codigoProduto, it.nomeProduto, it.categoriaProduto, 'Receita de venda do produto',
        qtd.toFixed(3).replace('.', ','), val(rec),
      ].map(esc).join(';'));

      linhas.push([
        competencia, dataBr(it.dataMov), 'COMPETENCIA', '', '(-) CMV (Custo Mercadoria Vendida)',
        it.canal, doc, it.cliente, it.codigoProduto, it.nomeProduto, it.categoriaProduto, 'Custo da mercadoria vendida (CMV)',
        qtd.toFixed(3).replace('.', ','), val(-cmv),
      ].map(esc).join(';'));
    }

    for (const d of despesasComp || []) {
      const v = Number(d.valor_reconhecido_centavos || 0) / 100;
      linhas.push([
        competencia, dataBr(d.dataMov), 'COMPETENCIA', '', '(-) Despesa Operacional',
        'CONTAS_PAGAR', d.titulo, d.fornecedor, '', '', d.categoria, d.descricao || 'Despesa operacional',
        '', val(-v),
      ].map(esc).join(';'));
    }
  }

  if (incluirCaixa) {
    for (const r of recebimentos || []) {
      const v = Number(r.valor_centavos || 0) / 100;
      linhas.push([
        competencia, dataBr(r.dataMov), 'CAIXA', r.origemRecebimento || 'MANUAL', '(+) Recebimento',
        'TESOURARIA_RECEBIMENTO', r.titulo, r.cliente, '', '', r.forma || 'RECEBIMENTO', r.crDescricao || 'Recebimento de título', '', val(v),
      ].map(esc).join(';'));
    }

    for (const p of pagamentos || []) {
      const v = Number(p.valor_centavos || 0) / 100;
      linhas.push([
        competencia, dataBr(p.dataMov), 'CAIXA', '', `(-) ${p.tipoSaida}`,
        'TESOURARIA_PAGAMENTO', p.titulo, p.fornecedor, '', '', p.forma || 'PAGAMENTO', p.cpDescricao || p.tipoSaida, '', val(-v),
      ].map(esc).join(';'));
    }
  }

  return `\uFEFF${linhas.join('\r\n')}\r\n`;
}
