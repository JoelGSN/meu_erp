(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'api_banco_sessao_token';
  const token = () => sessionStorage.getItem(TOKEN_KEY) || '';

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function moeda(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function setStatus(msg, erro = false) {
    const el = $('statusDre');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = erro ? '#fca5a5' : '#93c5fd';
  }

  async function api(url) {
    const resp = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': token(),
      },
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401) {
      window.location.replace('/login.html');
      return null;
    }
    if (!resp.ok || !data.ok) {
      throw new Error(data.erro || data.error || data.message || `Erro HTTP ${resp.status}`);
    }
    return data;
  }

  function preencherDatasPadrao(comp) {
    if (!comp) return;
    const [ano, mes] = comp.split('-').map(Number);
    const ultimo = new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
    $('dreDataInicial').value = `${comp}-01`;
    $('dreDataFinal').value = ultimo;
  }

  function queryPeriodo() {
    const comp = $('dreCompetencia').value;
    const di = $('dreDataInicial').value;
    const df = $('dreDataFinal').value;
    const regime = $('dreRegime')?.value || 'AMBOS';
    const p = new URLSearchParams();
    if (comp) p.set('competencia', comp);
    if (di) p.set('dataInicial', di);
    if (df) p.set('dataFinal', df);
    if (regime) p.set('regime', regime);
    return p.toString();
  }

  function aplicarVisibilidadeRegime() {
    const regime = $('dreRegime')?.value || 'AMBOS';
    const verComp = regime === 'AMBOS' || regime === 'COMPETENCIA';
    const verCaixa = regime === 'AMBOS' || regime === 'CAIXA';
    if ($('cardDreComp')) $('cardDreComp').style.display = verComp ? '' : 'none';
    if ($('secDreCompetencia')) $('secDreCompetencia').style.display = verComp ? '' : 'none';
    if ($('secDreProdutos')) $('secDreProdutos').style.display = verComp ? '' : 'none';
    if ($('cardDreCaixa')) $('cardDreCaixa').style.display = verCaixa ? '' : 'none';
    if ($('secDreCaixa')) $('secDreCaixa').style.display = verCaixa ? '' : 'none';
  }

  function renderResultadoCard(elValor, elBadge, valor, posLabel, negLabel) {
    const num = Number(valor || 0);
    const positivo = num >= 0;
    if (elValor) {
      elValor.textContent = moeda(num);
      elValor.style.color = positivo ? '#4ade80' : '#f87171';
    }
    if (elBadge) {
      elBadge.textContent = positivo ? posLabel : negLabel;
      elBadge.style.background = positivo ? 'rgba(34,197,94,0.18)' : 'rgba(239,68,68,0.18)';
      elBadge.style.color = positivo ? '#86efac' : '#fca5a5';
    }
  }

  function renderLinhas(tbodyId, linhas) {
    const tb = $(tbodyId);
    if (!tb) return;
    tb.innerHTML = linhas.map((l) => `
      <tr style="${l.destaque ? 'font-weight:700;background:rgba(30,41,59,0.55);' : ''}">
        <td>${esc(l.titulo)}</td>
        <td class="num" style="color:${l.valor >= 0 ? '#86efac' : '#fca5a5'};">${esc(moeda(l.valor))}</td>
        <td>${esc(l.obs || '')}</td>
      </tr>
    `).join('');
  }

  async function carregarDre() {
    aplicarVisibilidadeRegime();
    setStatus('Calculando DRE (Competência e Caixa)...');
    try {
      const data = await api(`/api/fiscal/dre-gerencial?${queryPeriodo()}`);
      if (!data) return;

      const c = data.competenciaDre || {};
      const cx = data.caixaDre || {};
      const co = data.conciliacao || {};

      renderResultadoCard($('valorResComp'), $('badgeSitComp'), c.resultadoLiquido, 'LUCRO', 'PREJUÍZO');
      $('detalheResComp').textContent = `Margem Bruta: ${c.margemBrutaPct ?? 0}% · Margem Líquida: ${c.margemLiquidaPct ?? 0}%`;

      renderResultadoCard($('valorResCaixa'), $('badgeSitCaixa'), cx.resultadoCaixa, 'SUPERÁVIT', 'DÉFICIT');
      $('detalheResCaixa').textContent = `Recebido: ${moeda(cx.totalRecebido)} · Pago: ${moeda(cx.totalPago)}`;

      renderLinhas('tbodyDreCompetencia', [
        { titulo: '(+) Receita Bruta de Vendas', valor: c.receitaBruta, obs: `Pedidos: ${moeda(c.receitaPedidos)} (${c.qtdPedidos}) · PDV: ${moeda(c.receitaPdv)} (${c.qtdPdv})` },
        { titulo: '(-) Custo das Mercadorias Vendidas (CMV)', valor: -Number(c.cmv || 0), obs: 'Custo unitário de compra dos itens efetivamente vendidos' },
        { titulo: '(=) Lucro Bruto', valor: c.lucroBruto, obs: `Margem Bruta: ${c.margemBrutaPct ?? 0}%`, destaque: true },
        { titulo: '(-) Despesas Operacionais (Competência)', valor: -Number(c.despesasOperacionais || 0), obs: 'Contas a pagar lançadas sem vínculo de compra para estoque' },
        { titulo: `(=) Resultado Líquido (${c.situacao || ''})`, valor: c.resultadoLiquido, obs: `Margem Líquida: ${c.margemLiquidaPct ?? 0}%`, destaque: true },
      ]);

      renderLinhas('tbodyDreCaixa', [
        { titulo: '(+) Entradas / Recebimentos Realizados', valor: cx.totalRecebido, obs: (cx.recebimentosPorForma || []).map((f) => `${f.forma}: ${moeda(f.total)}`).join(' · ') || 'Sem recebimentos' },
        { titulo: '(-) Pagamentos a Fornecedores (Compras)', valor: -Number(cx.pagoComprasFornecedores || 0), obs: 'Pagamentos de NFs/Ordens de Compra' },
        { titulo: '(-) Pagamentos de Despesas Operacionais', valor: -Number(cx.pagoDespesasOperacionais || 0), obs: 'Pagamentos de despesas avulsas/operacionais' },
        { titulo: `(=) Resultado de Caixa do Período (${cx.situacao || ''})`, valor: cx.resultadoCaixa, obs: 'Diferença líquida que entrou ou saiu do caixa/banco', destaque: true },
      ]);

      const prods = Array.isArray(data.produtosCmv) ? data.produtosCmv : [];
      const tbProd = $('tbodyDreProdutos');
      if (!prods.length) {
        tbProd.innerHTML = '<tr><td colspan="8" class="vazio">Nenhuma venda faturada no período selecionado.</td></tr>';
      } else {
        tbProd.innerHTML = prods.map((p) => `
          <tr>
            <td>${esc(p.codigoProduto)}</td>
            <td>${esc(p.nomeProduto)}</td>
            <td class="num">${Number(p.quantidade || 0).toFixed(3)} ${esc(p.unidade)}</td>
            <td class="num">${esc(moeda(p.receita))}</td>
            <td class="num">${esc(moeda(p.custoUnitario))}</td>
            <td class="num">${esc(moeda(p.cmvTotal))}</td>
            <td class="num" style="color:${p.lucroBruto >= 0 ? '#86efac' : '#fca5a5'};font-weight:600;">${esc(moeda(p.lucroBruto))}</td>
            <td class="num">${Number(p.margemPct || 0).toFixed(2)}%</td>
          </tr>
        `).join('');
      }

      renderLinhas('tbodyDreConciliacao', [
        { titulo: 'Compras de Mercadorias (NFs de Entrada)', valor: co.comprasMercadoriasPeriodo, obs: 'Entra como estoque (patrimônio) e só vira custo (CMV) quando vendido' },
        { titulo: 'Saldo Atual Valorizado em Estoque', valor: co.valorEstoqueAtual, obs: 'Mercadorias disponíveis para venda a preço de custo' },
        { titulo: 'Contas a Receber em Aberto', valor: co.contasReceberEmAberto, obs: 'Vendas faturadas que ainda vão entrar no caixa' },
        { titulo: 'Contas a Pagar em Aberto', valor: -Number(co.contasPagarEmAberto || 0), obs: 'Compromissos em aberto que ainda vão sair do caixa' },
      ]);

      setStatus(`DRE apurado para ${data.periodo?.dataInicial} a ${data.periodo?.dataFinal}.`);
    } catch (err) {
      setStatus(err.message || 'Erro ao gerar DRE.', true);
    }
  }

  async function baixarCsv(rota, nomeArquivo) {
    try {
      const resp = await fetch(`${rota}?${queryPeriodo()}`, {
        headers: { 'x-session-token': token() },
      });
      if (resp.status === 401) {
        window.location.replace('/login.html');
        return;
      }
      if (!resp.ok) throw new Error(`Erro HTTP ${resp.status}`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = nomeArquivo;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setStatus(err.message || 'Erro ao exportar CSV.', true);
    }
  }

  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date());
  $('dreCompetencia').value = hoje;
  preencherDatasPadrao(hoje);

  $('dreCompetencia')?.addEventListener('change', () => {
    preencherDatasPadrao($('dreCompetencia').value);
    carregarDre();
  });
  $('dreRegime')?.addEventListener('change', aplicarVisibilidadeRegime);
  $('btnGerarDre')?.addEventListener('click', carregarDre);
  $('btnExportarDreCsv')?.addEventListener('click', () => baixarCsv('/api/fiscal/dre-gerencial/exportar-csv', `dre-gerencial-${$('dreCompetencia').value || 'periodo'}.csv`));
  $('btnExportarDrePowerBi')?.addEventListener('click', () => baixarCsv('/api/fiscal/dre-gerencial/exportar-powerbi-csv', `dre-powerbi-${$('dreCompetencia').value || 'periodo'}.csv`));
  $('btnImprimirDre')?.addEventListener('click', () => window.print());

  carregarDre();
})();
