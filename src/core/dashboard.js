import { all, get } from './db.js';
import { usuarioTemPermissaoEspecial } from '../auth/auth.js';
import { obterIndicadoresEstoque, listarPosicaoEstoque } from '../estoque/estoque.js';
import { listarContasPagar, listarRecebimentosPendentesNF } from '../financeiro/contasPagar.js';
import { listarContasBancariasComSaldo } from '../financeiro/bancosMovimentacoes.js';
import { obterFluxoCaixa } from '../financeiro/fluxoCaixa.js';
import { listarDivergenciasPix } from '../financeiro/contasReceber.js';
import { obterCaixaPdvAtual, listarVendasPdv } from '../vendas/vendas.js';

function hojeBrasiliaIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function somarDiasIso(baseIso, dias) {
  const d = new Date(`${baseIso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

export async function obterDashboardPorUsuario(usuario) {
  const resultado = {
    permissoes: {
      estoque: usuarioTemPermissaoEspecial(usuario, 'dashboard.estoque.visualizar'),
      compras: usuarioTemPermissaoEspecial(usuario, 'dashboard.compras.visualizar'),
      financeiro: usuarioTemPermissaoEspecial(usuario, 'dashboard.financeiro.visualizar'),
      vendas: usuarioTemPermissaoEspecial(usuario, 'dashboard.vendas.visualizar'),
      pdv: usuarioTemPermissaoEspecial(usuario, 'vendas.pdv.operar') || usuarioTemPermissaoEspecial(usuario, 'dashboard.vendas.visualizar'),
    },
    estoque: null,
    compras: null,
    financeiro: null,
    contasReceber: null,
    vendas: null,
    lucroBruto: null,
    lucroPorCategoria: null,
    pdv: null,
    tesouraria: null,
    pix: null,
  };

  if (resultado.permissoes.estoque) {
    const [indicadores, paramAlertas, posSemSaldo, invRow, prodAtivosRow, estoqueValorRows, idadeRows] = await Promise.all([
      obterIndicadoresEstoque(),
      all(`SELECT printf('PROD%06d', p.codigo) AS codigo, p.nome, p.unidade_medida AS unidade, d.nome AS deposito,
          ep.estoque_minimo_micros AS minM, ep.estoque_maximo_micros AS maxM,
          (
            COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=ep.produto_id AND m.unidade_medida=p.unidade_medida AND m.deposito_id=ep.deposito_id),0)
            + COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=ep.produto_id AND t.unidade_medida=p.unidade_medida AND t.deposito_destino_id=ep.deposito_id),0)
            - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=ep.produto_id AND t.unidade_medida=p.unidade_medida AND t.deposito_origem_id=ep.deposito_id),0)
          ) AS saldoM
        FROM estoque_parametros ep
        JOIN produtos p ON p.id = ep.produto_id
        JOIN depositos d ON d.id = ep.deposito_id
        WHERE ep.status='ATIVO' AND p.status='ATIVO' AND d.status='ATIVO'`),
      listarPosicaoEstoque({ situacao: 'SEM_SALDO', limite: 8 }),
      get('SELECT COUNT(*) AS total FROM estoque_inventarios'),
      get("SELECT COUNT(*) AS total FROM produtos WHERE status = 'ATIVO'"),
      all(`SELECT p.id,
          COALESCE((SELECT SUM(m.quantidade_micros * m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida), 0) AS saldoM,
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
        WHERE p.status = 'ATIVO'`),
      all(`SELECT p.id,
          MAX(CASE WHEN m.efeito = 1 THEN m.criado_em END) AS ultimaEntrada
        FROM produtos p
        JOIN movimentacoes_estoque m ON m.produto_id = p.id AND m.unidade_medida = p.unidade_medida
        WHERE p.status = 'ATIVO'
        GROUP BY p.id
        HAVING COALESCE(SUM(m.quantidade_micros * m.efeito), 0) > 0`),
    ]);

    const itensParam = [];
    for (const r of paramAlertas) {
      const saldoM = Number(r.saldoM || 0);
      const minM = Number(r.minM || 0);
      const maxM = r.maxM === null || r.maxM === undefined ? null : Number(r.maxM);
      if (maxM !== null && maxM > 0 && saldoM > maxM) {
        itensParam.push({ codigo: r.codigo, nome: r.nome, deposito: r.deposito, saldo: saldoM / 1000000, unidade: r.unidade, situacao: 'ACIMA_MAXIMO' });
      } else if (minM > 0 && saldoM < minM) {
        itensParam.push({ codigo: r.codigo, nome: r.nome, deposito: r.deposito, saldo: saldoM / 1000000, unidade: r.unidade, situacao: 'ABAIXO_MINIMO' });
      }
    }

    const itensSemSaldo = (posSemSaldo.produtos || []).map((i) => ({
      codigo: i.codigo,
      nome: i.nome,
      deposito: Number(i.semDeposito || 0) > 0 ? 'Sem depósito' : '—',
      saldo: i.estoque ?? i.saldo ?? 0,
      unidade: i.unidadeMedida,
      situacao: 'SEM_SALDO',
    }));

    const valorTotalCentavos = estoqueValorRows.reduce((acc, r) => {
      const saldoM = Number(r.saldoM || 0);
      if (saldoM <= 0) return acc;
      return acc + Math.round((saldoM / 1000000) * Number(r.custoUnitCentavos || 0));
    }, 0);

    const agoraMs = Date.now();
    const idades = idadeRows
      .map((r) => Date.parse(r.ultimaEntrada || ''))
      .filter((ms) => Number.isFinite(ms))
      .map((ms) => Math.max(0, (agoraMs - ms) / 86400000));
    const idadeMediaDias = idades.length
      ? Math.round(idades.reduce((s, d) => s + d, 0) / idades.length)
      : null;

    resultado.estoque = {
      produtosAtivos: Number(prodAtivosRow?.total || 0),
      semSaldo: Number(indicadores.semSaldo || 0),
      abaixoMinimo: Number(indicadores.abaixoMinimo || 0),
      acimaMaximo: Number(indicadores.acimaMaximo || 0),
      semDeposito: Number(indicadores.comSemDeposito || 0),
      idadeMediaDias,
      valorTotalEstoque: valorTotalCentavos / 100,
      inventariosRealizados: Number(invRow?.total || 0),
      itensAtencao: [...itensParam, ...itensSemSaldo].slice(0, 8),
    };
  }

  if (resultado.permissoes.compras) {
    const [solAbertas, ordConfirmadas, ordParciais, recPendentes, ultimasOrdens] = await Promise.all([
      get("SELECT COUNT(*) AS total FROM solicitacoes_compra WHERE status = 'ABERTA'"),
      get("SELECT COUNT(*) AS total FROM ordens_compra WHERE status = 'CONFIRMADA'"),
      get("SELECT COUNT(*) AS total FROM ordens_compra WHERE status = 'PARCIALMENTE_RECEBIDA'"),
      listarRecebimentosPendentesNF(),
      all(
        `SELECT printf('OC%06d', o.codigo) AS numero, f.nome_sistema AS fornecedor, o.status, o.criado_em, o.previsao_entrega
         FROM ordens_compra o
         JOIN fornecedores f ON f.id = o.fornecedor_id
         WHERE o.status IN ('CONFIRMADA', 'PARCIALMENTE_RECEBIDA')
         ORDER BY o.criado_em DESC LIMIT 5`
      ),
    ]);
    const agoraMs = Date.now();
    resultado.compras = {
      solicitacoesAbertas: Number(solAbertas?.total || 0),
      ordensConfirmadas: Number(ordConfirmadas?.total || 0),
      ordensParciais: Number(ordParciais?.total || 0),
      recebimentosSemNF: recPendentes.length,
      ordensPendentes: ultimasOrdens.map((o) => {
        const criadoMs = Date.parse(o.criado_em || '');
        const diasAberto = Number.isFinite(criadoMs) ? Math.max(0, Math.floor((agoraMs - criadoMs) / 86400000)) : 0;
        return { ...o, diasAberto };
      }),
    };
  }

  if (resultado.permissoes.financeiro) {
    const cp = await listarContasPagar({});
    const hojeDt = new Date();
    const hoje = `${hojeDt.getFullYear()}-${String(hojeDt.getMonth() + 1).padStart(2, '0')}-${String(hojeDt.getDate()).padStart(2, '0')}`;
    const somarDias = (dias) => {
      const d = new Date(`${hoje}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + dias);
      return d.toISOString().slice(0, 10);
    };
    const lim10 = somarDias(10);
    const lim20 = somarDias(20);
    const lim30 = somarDias(30);

    const abertas = (cp.parcelas || []).filter((p) => Number(p.saldo_centavos || 0) > 0 && p.status !== 'CANCELADO' && p.situacao !== 'CANCELADO');
    let av10 = 0;
    let av20 = 0;
    let av30 = 0;
    const docsAtraso = new Set();
    const porData = new Map();

    for (const p of abertas) {
      const saldoC = Number(p.saldo_centavos ?? Math.round(Number(p.saldoAberto || 0) * 100));
      const venc = String(p.vencimento || '').slice(0, 10);
      if (venc < hoje) {
        docsAtraso.add(p.conta_id);
      } else if (venc <= lim10) {
        av10 += saldoC;
      } else if (venc <= lim20) {
        av20 += saldoC;
      } else if (venc <= lim30) {
        av30 += saldoC;
      }
      if (!porData.has(venc)) {
        porData.set(venc, { vencimento: venc, totalCentavos: 0, contas: new Set(), parcelas: 0 });
      }
      const grp = porData.get(venc);
      grp.totalCentavos += saldoC;
      grp.contas.add(p.conta_id);
      grp.parcelas += 1;
    }

    const compromissosPorData = [...porData.values()]
      .sort((a, b) => a.vencimento.localeCompare(b.vencimento))
      .slice(0, 10)
      .map((d) => ({
        vencimento: d.vencimento,
        vencida: d.vencimento < hoje,
        qtdDocumentos: d.contas.size,
        qtdParcelas: d.parcelas,
        total: d.totalCentavos / 100,
      }));

    resultado.financeiro = {
      totalEmAberto: cp.resumo?.totalEmAberto || 0,
      totalVencido: cp.resumo?.totalVencido || 0,
      qtdDocumentosAtraso: docsAtraso.size,
      totalAVencer10d: av10 / 100,
      totalAVencer20d: av20 / 100,
      totalAVencer30d: av30 / 100,
      totalPagoMes: cp.resumo?.totalPagoMes || 0,
      compromissosPorData,
    };

    const hojeBr = hojeBrasiliaIso();
    const mesBr = hojeBr.slice(0, 7);
    const limBr10 = somarDiasIso(hojeBr, 10);
    const limBr20 = somarDiasIso(hojeBr, 20);
    const limBr30 = somarDiasIso(hojeBr, 30);

    const [parcelasCr, recebidoMesRow] = await Promise.all([
      all(
        `SELECT p.id, p.conta_id, p.vencimento,
           (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos -
            COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                      FROM contas_receber_recebimentos r WHERE r.parcela_id = p.id), 0)) AS saldo_centavos
         FROM contas_receber_parcelas p
         JOIN contas_receber c ON c.id = p.conta_id
         WHERE c.status <> 'CANCELADO'
           AND p.status IN ('EM_ABERTO', 'PARCIALMENTE_RECEBIDO')`
      ),
      get(
        `SELECT COALESCE(SUM(CASE WHEN r.tipo = 'RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END), 0) AS totalCentavos
         FROM contas_receber_recebimentos r
         JOIN contas_receber_parcelas p ON p.id = r.parcela_id
         JOIN contas_receber c ON c.id = p.conta_id
         WHERE c.status <> 'CANCELADO'
           AND substr(r.data_recebimento, 1, 7) = ?`,
        [mesBr]
      ),
    ]);

    let crAtrasoC = 0;
    let crQtdVencidas = 0;
    let cr10dC = 0;
    let cr20dC = 0;
    let cr30dC = 0;
    const crPorData = new Map();

    for (const p of parcelasCr) {
      const saldoC = Number(p.saldo_centavos || 0);
      if (saldoC <= 0) continue;
      const venc = String(p.vencimento || '').slice(0, 10);
      if (venc < hojeBr) {
        crAtrasoC += saldoC;
        crQtdVencidas += 1;
      } else if (venc <= limBr10) {
        cr10dC += saldoC;
      } else if (venc <= limBr20) {
        cr20dC += saldoC;
      } else if (venc <= limBr30) {
        cr30dC += saldoC;
      }
      if (!crPorData.has(venc)) {
        crPorData.set(venc, { vencimento: venc, totalCentavos: 0, contas: new Set(), parcelas: 0 });
      }
      const g = crPorData.get(venc);
      g.totalCentavos += saldoC;
      g.contas.add(p.conta_id);
      g.parcelas += 1;
    }

    const totalRecebidoMesCentavos = Math.max(0, Number(recebidoMesRow?.totalCentavos || 0));
    resultado.contasReceber = {
      totalAtrasoCentavos: crAtrasoC,
      totalAtraso: crAtrasoC / 100,
      qtdParcelasVencidas: crQtdVencidas,
      aReceber10dCentavos: cr10dC,
      aReceber10d: cr10dC / 100,
      aReceber20dCentavos: cr20dC,
      aReceber20d: cr20dC / 100,
      aReceber30dCentavos: cr30dC,
      aReceber30d: cr30dC / 100,
      totalRecebidoMesCentavos,
      totalRecebidoMes: totalRecebidoMesCentavos / 100,
      recebimentosPorData: [...crPorData.values()]
        .sort((a, b) => a.vencimento.localeCompare(b.vencimento))
        .slice(0, 10)
        .map((d) => ({
          vencimento: d.vencimento,
          vencida: d.vencimento < hojeBr,
          qtdDocumentos: d.contas.size,
          qtdParcelas: d.parcelas,
          totalCentavos: d.totalCentavos,
          total: d.totalCentavos / 100,
        })),
    };
  }

  if (resultado.permissoes.vendas) {
    const mesBr = hojeBrasiliaIso().slice(0, 7);
    const [orcAbertos, orcAprovados, pedAbertos, pedConfirmados, pedFatMes, ultimosConfirmados] = await Promise.all([
      get("SELECT COUNT(*) AS total FROM orcamentos_venda WHERE status = 'ABERTO'"),
      get("SELECT COUNT(*) AS total FROM orcamentos_venda WHERE status = 'APROVADO'"),
      get("SELECT COUNT(*) AS total FROM pedidos_venda WHERE status = 'ABERTO'"),
      get("SELECT COUNT(*) AS total FROM pedidos_venda WHERE status = 'CONFIRMADO'"),
      get(
        `SELECT COUNT(*) AS qtd, COALESCE(SUM(valor_total_centavos), 0) AS totalCentavos
         FROM pedidos_venda
         WHERE status = 'FATURADO'
           AND substr(datetime(faturado_em, '-3 hours'), 1, 7) = ?`,
        [mesBr]
      ),
      all(
        `SELECT printf('PV%06d', p.codigo) AS numero, c.nome_sistema AS cliente, p.valor_total_centavos, p.criado_em
         FROM pedidos_venda p
         JOIN clientes c ON c.id = p.cliente_id
         WHERE p.status = 'CONFIRMADO'
         ORDER BY p.criado_em DESC LIMIT 5`
      ),
    ]);

    const valorFaturadoMesCentavos = Number(pedFatMes?.totalCentavos || 0);
    resultado.vendas = {
      orcamentosAbertos: Number(orcAbertos?.total || 0),
      orcamentosAprovadosNaoConvertidos: Number(orcAprovados?.total || 0),
      pedidosAbertos: Number(pedAbertos?.total || 0),
      pedidosAguardandoFaturamento: Number(pedConfirmados?.total || 0),
      pedidosFaturadosMes: Number(pedFatMes?.qtd || 0),
      valorFaturadoMesCentavos,
      valorFaturadoMes: valorFaturadoMesCentavos / 100,
      pedidosAguardandoLista: ultimosConfirmados.map((p) => ({
        numero: p.numero,
        cliente: p.cliente,
        valorTotalCentavos: Number(p.valor_total_centavos || 0),
        valorTotal: Number(p.valor_total_centavos || 0) / 100,
        criadoEm: p.criado_em,
      })),
    };
  }

  if (resultado.permissoes.pdv) {
    const hojeBr = hojeBrasiliaIso();
    const mesBr = hojeBr.slice(0, 7);
    const condPdv = "(p.codigo_pdv_numero IS NOT NULL OR COALESCE(p.observacoes, '') LIKE 'Venda PDV%' OR EXISTS (SELECT 1 FROM pdv_caixa_vendas pv WHERE pv.pedido_id = p.id))";
    const [caixaInfo, ultimasPdv, hojeRow, mesRow] = await Promise.all([
      obterCaixaPdvAtual().catch(() => ({ caixaAtual: null })),
      listarVendasPdv({ limite: 5 }).catch(() => []),
      get(
        `SELECT COUNT(*) AS qtd, COALESCE(SUM(p.valor_total_centavos), 0) AS totalCentavos
         FROM pedidos_venda p
         WHERE p.status = 'FATURADO' AND ${condPdv}
           AND date(COALESCE(p.faturado_em, p.criado_em), '-3 hours') = date(?)`,
        [hojeBr]
      ),
      get(
        `SELECT COUNT(*) AS qtd, COALESCE(SUM(p.valor_total_centavos), 0) AS totalCentavos
         FROM pedidos_venda p
         WHERE p.status = 'FATURADO' AND ${condPdv}
           AND substr(datetime(COALESCE(p.faturado_em, p.criado_em), '-3 hours'), 1, 7) = ?`,
        [mesBr]
      ),
    ]);
    resultado.pdv = {
      caixaAberto: Boolean(caixaInfo?.caixaAtual),
      valorAbertura: Number(caixaInfo?.caixaAtual?.valorAberturaCentavos || 0) / 100,
      vendasHojeQtd: Number(hojeRow?.qtd || 0),
      vendasHojeValor: Number(hojeRow?.totalCentavos || 0) / 100,
      vendasMesQtd: Number(mesRow?.qtd || 0),
      vendasMesValor: Number(mesRow?.totalCentavos || 0) / 100,
      ultimasVendas: (ultimasPdv || []).map((v) => ({
        numero: v.codigoPdvFormatado || v.codigoFormatado,
        cliente: v.clienteNome || 'Sem cliente',
        data: v.faturadoEm || v.criadoEm,
        valor: Number(v.valorTotalCentavos || 0) / 100,
      })),
    };
  }

  if (resultado.permissoes.financeiro) {
    const hojeBr = hojeBrasiliaIso();
    const inicioMes = `${hojeBr.slice(0, 7)}-01`;
    const [bancos, fluxoMes, pixStats, divPendentes] = await Promise.all([
      listarContasBancariasComSaldo().catch(() => []),
      obterFluxoCaixa({ dataInicial: inicioMes, dataFinal: hojeBr }).catch(() => ({ resumo: {} })),
      get(
        `SELECT
           SUM(CASE WHEN status = 'LOCAL_CRIADA' THEN 1 ELSE 0 END) AS pendentes,
           SUM(CASE WHEN status IN ('PAGO', 'RECEBIDO', 'CONCILIADO', 'CONCLUIDO') THEN 1 ELSE 0 END) AS concluidos,
           COALESCE(SUM(CASE WHEN status = 'LOCAL_CRIADA' THEN valor_centavos ELSE 0 END), 0) AS valorPendenteCentavos
         FROM cobrancas_pix`
      ).catch(() => ({})),
      listarDivergenciasPix({ status: 'PENDENTE' }).catch(() => []),
    ]);

    const contasAtivas = (bancos || []).filter((b) => b.ativa);
    const saldoTotalContas = contasAtivas.reduce((s, b) => s + Number(b.saldoAtualCentavos || 0), 0) / 100;

    resultado.tesouraria = {
      saldoTotalContas,
      entradasMes: Number(fluxoMes?.resumo?.entradasRealizadas || 0),
      saidasMes: Number(fluxoMes?.resumo?.saidasRealizadas || 0),
      saldoProjetadoMes: Number(fluxoMes?.resumo?.saldoProjetado || 0),
      contas: contasAtivas.slice(0, 8).map((b) => ({
        nome: b.nome || b.nomeBanco,
        provedor: b.provedor === 'caixa' ? 'Caixa (Dinheiro)' : (b.provedor || 'Banco'),
        saldoAtual: Number(b.saldoAtualCentavos || 0) / 100,
      })),
    };

    const listaDiv = Array.isArray(divPendentes?.divergencias) ? divPendentes.divergencias : [];
    resultado.pix = {
      pendentesQtd: Number(pixStats?.pendentes || 0),
      pendentesValor: Number(pixStats?.valorPendenteCentavos || 0) / 100,
      concluidosQtd: Number(pixStats?.concluidos || 0),
      divergenciasAbertas: listaDiv.length,
      divergenciasLista: listaDiv.slice(0, 5).map((d) => ({
        cobrarDe: d.cobrar_de || d.cobranca_cobrar_de || '—',
        motivo: d.motivo || d.tipo || 'Divergência',
        valor: Number(d.valor_centavos || d.cobranca_valor_centavos || 0) / 100,
        data: d.criado_em,
      })),
    };
  }

  if (resultado.permissoes.vendas || resultado.permissoes.financeiro) {
    const mesBr = hojeBrasiliaIso().slice(0, 7);
    const rowsLucro = await all(
      `SELECT
         COALESCE(cat.nome, 'Sem categoria') AS categoria,
         COUNT(DISTINCT pv.id) AS qtdPedidos,
         COALESCE(SUM(i.total_centavos), 0) AS receitaCentavos,
         COALESCE(SUM(CAST(ROUND((i.quantidade_micros / 1000000.0) * COALESCE(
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
         )) AS INTEGER)), 0) AS custoCentavos
       FROM pedidos_venda_itens i
       JOIN pedidos_venda pv ON pv.id = i.pedido_id
       JOIN produtos p ON p.id = i.produto_id
       LEFT JOIN categorias_produtos cat ON cat.id = p.categoria_id
       WHERE pv.status = 'FATURADO'
         AND substr(datetime(COALESCE(pv.faturado_em, pv.criado_em), '-3 hours'), 1, 7) = ?
       GROUP BY COALESCE(cat.id, 'SEM_CATEGORIA'), COALESCE(cat.nome, 'Sem categoria')
       ORDER BY (receitaCentavos - custoCentavos) DESC`,
      [mesBr]
    );
    const receitaTotalCentavos = rowsLucro.reduce((s, r) => s + Number(r.receitaCentavos || 0), 0);
    const custoTotalCentavos = rowsLucro.reduce((s, r) => s + Number(r.custoCentavos || 0), 0);
    const lucroTotalCentavos = receitaTotalCentavos - custoTotalCentavos;
    resultado.lucroPorCategoria = {
      mes: mesBr,
      receitaTotal: receitaTotalCentavos / 100,
      custoTotal: custoTotalCentavos / 100,
      lucroTotal: lucroTotalCentavos / 100,
      margemGeralPercentual: receitaTotalCentavos > 0
        ? Number(((lucroTotalCentavos / receitaTotalCentavos) * 100).toFixed(2))
        : 0,
      categorias: rowsLucro.map((r) => {
        const recC = Number(r.receitaCentavos || 0);
        const cusC = Number(r.custoCentavos || 0);
        const lucC = recC - cusC;
        return {
          categoria: r.categoria,
          qtdPedidos: Number(r.qtdPedidos || 0),
          receita: recC / 100,
          custo: cusC / 100,
          lucro: lucC / 100,
          margemPercentual: recC > 0 ? Number(((lucC / recC) * 100).toFixed(2)) : 0,
        };
      }),
    };
    const rowsProdutos = await all(
      `SELECT
         printf('PROD%06d', p.codigo) AS codigo,
         p.nome AS produto,
         SUM(i.quantidade_micros) / 1000000.0 AS qtdVendida,
         COALESCE(SUM(i.total_centavos), 0) AS receitaCentavos,
         COALESCE(SUM(CAST(ROUND((i.quantidade_micros / 1000000.0) * COALESCE(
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
         )) AS INTEGER)), 0) AS custoCentavos
       FROM pedidos_venda_itens i
       JOIN pedidos_venda pv ON pv.id = i.pedido_id
       JOIN produtos p ON p.id = i.produto_id
       WHERE pv.status = 'FATURADO'
         AND substr(datetime(COALESCE(pv.faturado_em, pv.criado_em), '-3 hours'), 1, 7) = ?
       GROUP BY p.id
       ORDER BY (receitaCentavos - custoCentavos) DESC
       LIMIT 8`,
      [mesBr]
    );

    resultado.lucroBruto = {
      mes: mesBr,
      receitaBruta: receitaTotalCentavos / 100,
      cmvTotal: custoTotalCentavos / 100,
      lucroBruto: lucroTotalCentavos / 100,
      margemBrutaPercentual: receitaTotalCentavos > 0
        ? Number(((lucroTotalCentavos / receitaTotalCentavos) * 100).toFixed(2))
        : 0,
      topProdutos: rowsProdutos.map((r) => {
        const recC = Number(r.receitaCentavos || 0);
        const cusC = Number(r.custoCentavos || 0);
        const lucC = recC - cusC;
        return {
          codigo: r.codigo,
          produto: r.produto,
          qtdVendida: Number(r.qtdVendida || 0),
          receita: recC / 100,
          cmv: cusC / 100,
          lucroBruto: lucC / 100,
          margemPercentual: recC > 0 ? Number(((lucC / recC) * 100).toFixed(2)) : 0,
        };
      }),
    };
  }

  return resultado;
}
