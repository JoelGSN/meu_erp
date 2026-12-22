(function () {
  const el = (id) => document.getElementById(id);
  const CHAVE_SESSAO = 'api_banco_sessao_token';

  function moeda(centavos) {
    return (Number(centavos || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function dataBr(iso) {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '—';
  }
  function statusMsg(msg, erro = false) {
    const p = el('statusRelVendas');
    if (!p) return;
    p.textContent = msg || '';
    p.classList.toggle('status-erro', Boolean(erro));
  }

  function montarParams() {
    const params = new URLSearchParams();
    if (el('relDataInicial').value) params.set('dataInicial', el('relDataInicial').value);
    if (el('relDataFinal').value) params.set('dataFinal', el('relDataFinal').value);
    if (el('relClienteId').value) params.set('clienteId', el('relClienteId').value);
    if (el('relStatusPedido').value && el('relStatusPedido').value !== 'TODOS') {
      params.set('status', el('relStatusPedido').value);
    }
    if (el('relSituacaoFat').value && el('relSituacaoFat').value !== 'TODOS') {
      params.set('situacaoFaturamento', el('relSituacaoFat').value);
    }
    if (el('relOrigemVenda')?.value && el('relOrigemVenda').value !== 'TODOS') {
      params.set('origemVenda', el('relOrigemVenda').value);
    }
    return params;
  }

  async function api(caminho) {
    const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
    const resp = await fetch(caminho, { headers: token ? { 'x-session-token': token } : {} });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) window.location.replace('/login.html');
      throw new Error(data.error || `Erro HTTP ${resp.status}`);
    }
    return data;
  }

  async function carregarClientes() {
    try {
      const { clientes } = await api('/api/clientes?status=ATIVO');
      const sel = el('relClienteId');
      sel.replaceChildren();
      const opt0 = document.createElement('option');
      opt0.value = '';
      opt0.textContent = 'Todos os clientes';
      sel.appendChild(opt0);
      for (const c of clientes || []) {
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = `${c.codigoFormatado} - ${c.nomeSistema}`;
        sel.appendChild(opt);
      }
    } catch {
      // Usuário sem permissão de clientes ainda pode consultar o relatório geral
    }
  }

  async function consultar() {
    statusMsg('Consultando relatório...');
    try {
      const params = montarParams();
      const data = await api(`/api/vendas/relatorios?${params.toString()}`);
      const r = data.resumo || {};
      const comp = data.comparativoOrigem || {};
      el('resQtdPedidos').textContent = String(r.quantidadePedidos || 0);
      if (el('resQtdOrigemPedido')) el('resQtdOrigemPedido').textContent = String(comp.pedidos?.quantidade || 0);
      if (el('resValorOrigemPedido')) el('resValorOrigemPedido').textContent = moeda(comp.pedidos?.valorTotalCentavos || 0);
      if (el('resQtdOrigemPdv')) el('resQtdOrigemPdv').textContent = String(comp.pdv?.quantidade || 0);
      if (el('resValorOrigemPdv')) el('resValorOrigemPdv').textContent = moeda(comp.pdv?.valorTotalCentavos || 0);
      el('resQtdFaturados').textContent = String(r.quantidadeFaturados || 0);
      el('resValorFaturados').textContent = moeda(r.valorFaturadosCentavos || 0);
      el('resQtdNaoFaturados').textContent = String(r.quantidadeNaoFaturados || 0);
      el('resValorNaoFaturados').textContent = moeda(r.valorNaoFaturadosCentavos || 0);
      el('resQtdCancelados').textContent = String(r.quantidadeCancelados || 0);
      el('resValorTotal').textContent = moeda(r.valorTotalCentavos || 0);

      const tb = el('tbodyRelVendas');
      tb.replaceChildren();
      const linhas = data.linhas || [];
      if (!linhas.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 9;
        td.textContent = 'Nenhum pedido encontrado para os filtros informados.';
        tr.appendChild(td);
        tb.appendChild(tr);
      } else {
        for (const l of linhas) {
          const tr = document.createElement('tr');
          const tdNum = document.createElement('td');
          tdNum.textContent = l.codigoPdvFormatado ? `${l.codigoPdvFormatado} (${l.numeroPedido})` : l.numeroPedido;
          const tdOri = document.createElement('td');
          tdOri.textContent = l.origemVenda === 'PDV' ? 'PDV' : 'Pedido';
          const tdCliCod = document.createElement('td'); tdCliCod.textContent = l.clienteCodigo || '—';
          const tdCli = document.createElement('td'); tdCli.textContent = l.clienteNome || '—';
          const tdDt = document.createElement('td'); tdDt.textContent = dataBr(l.dataPedido);
          const tdSt = document.createElement('td');
          const sp = document.createElement('span');
          sp.className = `badge badge-${l.statusPedido}`;
          sp.textContent = l.statusPedido;
          tdSt.appendChild(sp);
          const tdVal = document.createElement('td'); tdVal.textContent = moeda(l.valorTotalCentavos);
          const tdDtFat = document.createElement('td'); tdDtFat.textContent = dataBr(l.dataFaturamento);
          const tdFat = document.createElement('td'); tdFat.textContent = l.situacaoFaturamento === 'FATURADO' ? `Faturado (${l.contaReceberNumero || ''})` : 'Não faturado';
          tr.append(tdNum, tdOri, tdCliCod, tdCli, tdDt, tdSt, tdVal, tdDtFat, tdFat);
          tb.appendChild(tr);
        }
      }
      const tbAbc = el('tbodyCurvaAbcVendas');
      if (tbAbc) {
        tbAbc.replaceChildren();
        const abc = data.curvaAbcProdutos || [];
        if (!abc.length) {
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.colSpan = 7;
          td.textContent = 'Nenhum produto vendido para os filtros informados.';
          tr.appendChild(td);
          tbAbc.appendChild(tr);
        } else {
          abc.forEach((p, idx) => {
            const tr = document.createElement('tr');
            [
              `${idx + 1}º`,
              p.codigo || '—',
              p.nome || '—',
              p.unidadeMedida || '—',
              Number(p.quantidadeTotal || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 }),
              moeda(p.valorTotalCentavos),
              `${Number(p.percentualParticipacao || 0).toFixed(1)}%`,
            ].forEach((txt) => {
              const td = document.createElement('td');
              td.textContent = txt;
              tr.appendChild(td);
            });
            tbAbc.appendChild(tr);
          });
        }
      }
      statusMsg('');
    } catch (err) {
      statusMsg(err.message, true);
    }
  }

  async function exportarCsv() {
    try {
      const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
      const params = montarParams();
      const resp = await fetch(`/api/vendas/relatorios/exportar?${params.toString()}`, {
        headers: token ? { 'x-session-token': token } : {},
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || `Erro HTTP ${resp.status} ao exportar CSV.`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'relatorio-vendas.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      statusMsg(err.message, true);
    }
  }

  el('btnConsultarRelVendas').addEventListener('click', consultar);
  el('btnExportarCsvVendas').addEventListener('click', exportarCsv);
  el('btnImprimirRelVendas')?.addEventListener('click', () => window.print());

  carregarClientes().then(consultar);
})();
