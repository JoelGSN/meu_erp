(function () {
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'api_banco_sessao_token';
  const token = () => sessionStorage.getItem(TOKEN_KEY) || '';

  function moeda(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function dataBR(iso) {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '—';
  }
  function dataHoraBR(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR');
  }
  function setStatus(msg, erro = false) {
    const el = $('statusSped');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('erro', Boolean(erro));
  }

  async function api(url, options = {}) {
    const resp = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': token(),
        ...(options.headers || {}),
      },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) window.location.replace('/login.html');
      throw new Error(data.error || `Erro HTTP ${resp.status}`);
    }
    return data;
  }

  function preencherTabela(tbodyId, rows, cols, emptyMsg) {
    const tb = $(tbodyId);
    if (!tb) return;
    tb.replaceChildren();
    if (!rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = cols;
      td.className = 'empty';
      td.textContent = emptyMsg;
      tr.appendChild(td);
      tb.appendChild(tr);
      return;
    }
    for (const cells of rows) {
      const tr = document.createElement('tr');
      for (const txt of cells) {
        const td = document.createElement('td');
        td.textContent = txt ?? '—';
        tr.appendChild(td);
      }
      tb.appendChild(tr);
    }
  }

  function montarQuery() {
    const p = new URLSearchParams();
    if ($('spedCompetencia').value) p.set('competencia', $('spedCompetencia').value);
    if ($('spedDataInicial').value) p.set('dataInicial', $('spedDataInicial').value);
    if ($('spedDataFinal').value) p.set('dataFinal', $('spedDataFinal').value);
    return p;
  }

  function aplicarPeriodoPadrao() {
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const comp = hoje.slice(0, 7);
    if (!$('spedCompetencia').value) $('spedCompetencia').value = comp;
    if (!$('spedDataInicial').value) $('spedDataInicial').value = `${comp}-01`;
    if (!$('spedDataFinal').value) $('spedDataFinal').value = hoje;
  }

  async function carregarSped() {
    setStatus('Gerando SPED Gerencial...');
    try {
      const q = montarQuery();
      const rel = await api(`/api/fiscal/sped-gerencial?${q.toString()}`);

      const p = rel.periodo || {};
      const r = rel.resumo || {};
      const fechado = p.statusFechamento === 'FECHADO';

      const badge = $('badgeStatusPeriodo');
      if (badge) {
        badge.textContent = fechado
          ? `FECHADO (${p.competencia}) por ${p.fechadoPor || '—'}`
          : `ABERTO (${p.competencia || ''})`;
        badge.style.background = fechado ? '#991b1b' : '#065f46';
        badge.style.color = '#ffffff';
      }

      $('kpiSpedVendido').textContent = moeda(r.totalVendido);
      $('subSpedVendido').textContent = `Pedidos: ${r.totalPedidosQtd || 0} (${moeda(r.totalPedidosValor)}) · PDV: ${r.totalPdvQtd || 0} (${moeda(r.totalPdvValor)})`;
      $('kpiSpedRecebido').textContent = moeda(r.totalRecebido);
      $('subSpedRecebido').textContent = `${r.recebimentosQtd || 0} recebimento(s) · Pix: ${r.pixConfirmadosQtd || 0} (${moeda(r.pixConfirmadosValor)})`;
      $('kpiSpedEntradas').textContent = moeda(r.totalNotasEntrada);
      $('subSpedEntradas').textContent = `${r.notasEntradaQtd || 0} nota(s)/obrigação(ões)`;
      $('kpiSpedPago').textContent = moeda(r.totalPago);
      $('subSpedPago').textContent = `${r.pagamentosQtd || 0} pagamento(s)`;
      $('kpiSpedCaixa').textContent = moeda(r.resultadoCaixaPeriodo);
      $('kpiSpedOperacional').textContent = moeda(r.saldoOperacionalVendasEntradas);
      if ($('kpiSpedEstoqueValor')) $('kpiSpedEstoqueValor').textContent = moeda(r.valorEstoqueAtual || 0);
      if ($('subSpedEstoqueValor')) $('subSpedEstoqueValor').textContent = `${r.quantidadeProdutosComSaldo || 0} produto(s) com saldo`;
      if ($('kpiSpedEmAberto')) $('kpiSpedEmAberto').textContent = moeda((r.contasReceberEmAberto || 0) - (r.contasPagarEmAberto || 0));
      if ($('subSpedEmAberto')) $('subSpedEmAberto').textContent = `CR: ${moeda(r.contasReceberEmAberto || 0)} · CP: ${moeda(r.contasPagarEmAberto || 0)}`;

      preencherTabela(
        'tbodySpedTiposEntrada',
        (rel.entradasNfPorTipo || []).map((t) => [t.tipoDocumento, String(t.quantidade), moeda(t.total)]),
        3,
        'Sem entradas fiscais no período.'
      );
      preencherTabela(
        'tbodySpedRecebTipos',
        (rel.recebimentosFisicosPorTipo || []).map((t) => [t.tipoDocumento, String(t.quantidade)]),
        2,
        'Sem recebimentos físicos no período.'
      );
      preencherTabela(
        'tbodySpedEntradasLista',
        (rel.entradasNfLista || []).map((n) => [
          n.titulo,
          n.tipoDocumento,
          n.numeroDocumento,
          n.fornecedor,
          dataBR(n.dataEmissao),
          n.conferencia,
          moeda(n.valor),
        ]),
        7,
        'Nenhuma nota de entrada no período.'
      );
      preencherTabela(
        'tbodySpedVendas',
        (rel.vendasLista || []).map((v) => [
          v.codigo_pdv_formatado ? `${v.codigo_pdv_formatado} (${v.numeroPedido})` : v.numeroPedido,
          v.origem,
          v.cliente || '—',
          dataBR(v.dataVenda),
          v.status,
          moeda(v.valorTotal),
        ]),
        6,
        'Nenhuma venda no período.'
      );
      preencherTabela(
        'tbodySpedProdutos',
        (rel.produtosVendidos || []).map((pr) => [
          pr.codigoProduto,
          pr.nomeProduto,
          `${Number(pr.quantidade || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${pr.unidade || ''}`.trim(),
          moeda(pr.total),
        ]),
        4,
        'Nenhum produto vendido no período.'
      );
      preencherTabela(
        'tbodySpedEstoqueValorizado',
        (rel.estoqueValorizadoLista || []).map((ev) => [
          ev.codigoProduto,
          ev.nomeProduto,
          `${Number(ev.quantidade || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${ev.unidade || ''}`.trim(),
          moeda(ev.custoUnitario),
          moeda(ev.valorTotal),
        ]),
        5,
        'Nenhum produto com saldo positivo em estoque.'
      );
      preencherTabela(
        'tbodySpedEstoque',
        (rel.estoqueMovPorTipo || []).map((m) => [
          m.direcao === 'ENTRADA' ? 'Entrada' : 'Saída',
          m.origem,
          m.motivo,
          String(m.movimentos),
          Number(m.quantidadeTotal || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 }),
        ]),
        5,
        'Nenhuma movimentação de estoque no período.'
      );
      preencherTabela(
        'tbodySpedRecebimentos',
        (rel.recebimentosLista || []).map((rc) => [
          rc.titulo,
          rc.cliente,
          rc.forma || '—',
          dataBR(rc.dataRecebimento),
          moeda(rc.valor),
        ]),
        5,
        'Nenhum recebimento financeiro no período.'
      );
      preencherTabela(
        'tbodySpedPagamentos',
        (rel.pagamentosLista || []).map((pg) => [
          pg.titulo,
          pg.fornecedor,
          pg.forma || '—',
          dataBR(pg.dataPagamento),
          moeda(pg.valor),
        ]),
        5,
        'Nenhum pagamento financeiro no período.'
      );
      setStatus('');
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  async function baixarArquivo(endpoint, nomeBase) {
    try {
      const q = montarQuery();
      const resp = await fetch(`${endpoint}?${q.toString()}`, {
        headers: { 'x-session-token': token() },
      });
      if (!resp.ok) {
        const d = await resp.json().catch(() => ({}));
        throw new Error(d.error || `Erro HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = nomeBase;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  $('spedCompetencia')?.addEventListener('change', () => {
    const comp = $('spedCompetencia').value;
    if (/^\d{4}-\d{2}$/.test(comp)) {
      const [ano, mes] = comp.split('-').map(Number);
      const ult = new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
      $('spedDataInicial').value = `${comp}-01`;
      $('spedDataFinal').value = ult;
    }
  });
  $('btnConsultarSped')?.addEventListener('click', carregarSped);
  $('btnExportarSpedTxt')?.addEventListener('click', () => baixarArquivo('/api/fiscal/sped-gerencial/exportar-txt', `sped-gerencial-${$('spedCompetencia').value || 'periodo'}.txt`));
  $('btnExportarSpedCsv')?.addEventListener('click', () => baixarArquivo('/api/fiscal/sped-gerencial/exportar-csv', `sped-gerencial-${$('spedCompetencia').value || 'periodo'}.csv`));
  $('btnImprimirSped')?.addEventListener('click', () => window.print());

  if (!token()) {
    window.location.replace('/login.html');
    return;
  }
  aplicarPeriodoPadrao();
  carregarSped();
})();
