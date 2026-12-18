(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);

  function money(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function dataBR(iso) {
    if (!iso) return '—';
    const d = String(iso).slice(0, 10).split('-');
    return d.length === 3 ? `${d[2]}/${d[1]}/${d[0]}` : iso;
  }

  function renderKpis(container, cards) {
    container.replaceChildren(...cards.map((c) => {
      const div = document.createElement('div');
      div.className = 'dash-kpi';
      const lbl = document.createElement('span');
      lbl.className = 'dash-kpi-label';
      lbl.textContent = c.label;
      const val = document.createElement('strong');
      val.className = `dash-kpi-valor${c.classe ? ` ${c.classe}` : ''}`;
      val.textContent = c.valor;
      div.append(lbl, val);
      return div;
    }));
  }

  function renderTabela(tbody, rows, cols, emptyMsg) {
    if (!rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = cols;
      td.className = 'muted';
      td.textContent = emptyMsg;
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      return;
    }
    tbody.replaceChildren(...rows.map((cells) => {
      const tr = document.createElement('tr');
      for (const txt of cells) {
        const td = document.createElement('td');
        td.textContent = txt ?? '—';
        tr.appendChild(td);
      }
      return tr;
    }));
  }

  async function carregarDashboard() {
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    if (!token) return;
    const status = $('statusDashboard');
    try {
      const resp = await fetch('/api/dashboard', { headers: { 'x-session-token': token } });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (resp.status === 404) throw new Error('Rota /api/dashboard indisponível. Reinicie o servidor para carregar as atualizações.');
        throw new Error(data.error || `Erro ao carregar dashboard (${resp.status}).`);
      }

      let algum = false;

      if (data.estoque) {
        algum = true;
        $('setorEstoque').hidden = false;
        const idadeTxt = data.estoque.idadeMediaDias === null || data.estoque.idadeMediaDias === undefined
          ? '—'
          : `${data.estoque.idadeMediaDias} ${data.estoque.idadeMediaDias === 1 ? 'dia' : 'dias'}`;
        renderKpis($('kpisEstoque'), [
          { label: 'Produtos ativos', valor: String(data.estoque.produtosAtivos) },
          { label: 'Sem saldo', valor: String(data.estoque.semSaldo), classe: data.estoque.semSaldo > 0 ? 'alerta' : '' },
          { label: 'Abaixo do mínimo', valor: String(data.estoque.abaixoMinimo), classe: data.estoque.abaixoMinimo > 0 ? 'perigo' : '' },
          { label: 'Acima do máximo', valor: String(data.estoque.acimaMaximo || 0), classe: (data.estoque.acimaMaximo || 0) > 0 ? 'alerta' : '' },
          { label: 'Sem depósito', valor: String(data.estoque.semDeposito), classe: data.estoque.semDeposito > 0 ? 'alerta' : '' },
          { label: 'Idade média do estoque', valor: idadeTxt },
          { label: 'Precificação do estoque', valor: money(data.estoque.valorTotalEstoque || 0), classe: 'sucesso' },
          { label: 'Inventários realizados', valor: String(data.estoque.inventariosRealizados) },
        ]);
        const labelSituacao = (s) => (
          s === 'ACIMA_MAXIMO' ? 'Acima do máximo'
            : s === 'ABAIXO_MINIMO' ? 'Abaixo do mínimo'
              : 'Sem saldo'
        );
        renderTabela(
          $('tbodyDashEstoque'),
          (data.estoque.itensAtencao || []).map((i) => [
            i.codigo,
            i.nome,
            i.deposito,
            `${i.saldo} ${i.unidade || ''}`.trim(),
            labelSituacao(i.situacao),
          ]),
          5,
          'Nenhum item crítico no momento.'
        );
      }

      if (data.compras) {
        algum = true;
        $('setorCompras').hidden = false;
        renderKpis($('kpisCompras'), [
          { label: 'Solicitações abertas', valor: String(data.compras.solicitacoesAbertas) },
          { label: 'Ordens confirmadas', valor: String(data.compras.ordensConfirmadas) },
          { label: 'Receb. parcial', valor: String(data.compras.ordensParciais), classe: data.compras.ordensParciais > 0 ? 'alerta' : '' },
          { label: 'Receb. aguardando NF', valor: String(data.compras.recebimentosSemNF), classe: data.compras.recebimentosSemNF > 0 ? 'alerta' : '' },
        ]);
        renderTabela(
          $('tbodyDashCompras'),
          (data.compras.ordensPendentes || []).map((o) => {
            const dias = Number(o.diasAberto ?? 0);
            const tempoAberto = dias === 0 ? 'Hoje' : `${dias} ${dias === 1 ? 'dia' : 'dias'}`;
            return [
              o.numero,
              o.fornecedor,
              o.status === 'PARCIALMENTE_RECEBIDA' ? 'Parcialmente recebida' : 'Confirmada',
              dataBR(o.criado_em),
              dataBR(o.previsao_entrega),
              tempoAberto,
            ];
          }),
          6,
          'Nenhuma ordem pendente de recebimento.'
        );
      }

      if (data.financeiro) {
        algum = true;
        $('setorFinanceiro').hidden = false;
        renderKpis($('kpisFinanceiro'), [
          { label: 'Total em aberto', valor: money(data.financeiro.totalEmAberto) },
          { label: 'Total vencido', valor: money(data.financeiro.totalVencido), classe: data.financeiro.totalVencido > 0 ? 'perigo' : '' },
          { label: 'Docs. em atraso', valor: String(data.financeiro.qtdDocumentosAtraso || 0), classe: (data.financeiro.qtdDocumentosAtraso || 0) > 0 ? 'perigo' : '' },
          { label: 'Hoje a +10 dias', valor: money(data.financeiro.totalAVencer10d || 0), classe: (data.financeiro.totalAVencer10d || 0) > 0 ? 'alerta' : '' },
          { label: '+11 a +20 dias', valor: money(data.financeiro.totalAVencer20d || 0), classe: (data.financeiro.totalAVencer20d || 0) > 0 ? 'alerta' : '' },
          { label: '+21 a +30 dias', valor: money(data.financeiro.totalAVencer30d || 0), classe: (data.financeiro.totalAVencer30d || 0) > 0 ? 'alerta' : '' },
          { label: 'Pago no mês', valor: money(data.financeiro.totalPagoMes), classe: 'sucesso' },
        ]);
        renderTabela(
          $('tbodyDashFinanceiro'),
          (data.financeiro.compromissosPorData || []).map((d) => [
            dataBR(d.vencimento) + (d.vencida ? ' (Vencida)' : ''),
            String(d.qtdDocumentos),
            String(d.qtdParcelas),
            money(d.total),
          ]),
          4,
          'Nenhum compromisso em aberto.'
        );
      }

      if (data.contasReceber) {
        algum = true;
        $('setorContasReceber').hidden = false;
        renderKpis($('kpisContasReceber'), [
          { label: 'Total em atraso', valor: money(data.contasReceber.totalAtraso || 0), classe: (data.contasReceber.totalAtraso || 0) > 0 ? 'perigo' : '' },
          { label: 'Parcelas vencidas', valor: String(data.contasReceber.qtdParcelasVencidas || 0), classe: (data.contasReceber.qtdParcelasVencidas || 0) > 0 ? 'perigo' : '' },
          { label: 'Hoje a +10 dias', valor: money(data.contasReceber.aReceber10d || 0), classe: (data.contasReceber.aReceber10d || 0) > 0 ? 'alerta' : '' },
          { label: '+11 a +20 dias', valor: money(data.contasReceber.aReceber20d || 0), classe: (data.contasReceber.aReceber20d || 0) > 0 ? 'alerta' : '' },
          { label: '+21 a +30 dias', valor: money(data.contasReceber.aReceber30d || 0), classe: (data.contasReceber.aReceber30d || 0) > 0 ? 'alerta' : '' },
          { label: 'Recebido no mês', valor: money(data.contasReceber.totalRecebidoMes || 0), classe: 'sucesso' },
        ]);
        renderTabela(
          $('tbodyDashContasReceber'),
          (data.contasReceber.recebimentosPorData || []).map((d) => [
            dataBR(d.vencimento) + (d.vencida ? ' (Vencida)' : ''),
            String(d.qtdDocumentos),
            String(d.qtdParcelas),
            money(d.total),
          ]),
          4,
          'Nenhum recebimento previsto em aberto.'
        );
      }

      if (data.vendas) {
        algum = true;
        $('setorVendas').hidden = false;
        renderKpis($('kpisVendas'), [
          { label: 'Orçamentos abertos', valor: String(data.vendas.orcamentosAbertos || 0) },
          { label: 'Orç. aprovados (pendentes)', valor: String(data.vendas.orcamentosAprovadosNaoConvertidos || 0), classe: (data.vendas.orcamentosAprovadosNaoConvertidos || 0) > 0 ? 'alerta' : '' },
          { label: 'Pedidos em aberto', valor: String(data.vendas.pedidosAbertos || 0) },
          { label: 'Aguardando faturamento', valor: String(data.vendas.pedidosAguardandoFaturamento || 0), classe: (data.vendas.pedidosAguardandoFaturamento || 0) > 0 ? 'alerta' : '' },
          { label: 'Faturados no mês', valor: String(data.vendas.pedidosFaturadosMes || 0), classe: 'sucesso' },
          { label: 'Faturamento no mês', valor: money(data.vendas.valorFaturadoMes || 0), classe: 'sucesso' },
        ]);
        renderTabela(
          $('tbodyDashVendas'),
          (data.vendas.pedidosAguardandoLista || []).map((p) => [
            p.numero,
            p.cliente,
            dataBR(p.criadoEm),
            money(p.valorTotal),
          ]),
          4,
          'Nenhum pedido confirmado aguardando faturamento.'
        );
      }

      $('semDashboard').hidden = algum;
      if (status) status.textContent = '';
    } catch (e) {
      if (status) {
        status.textContent = e.message;
        status.classList.add('erro');
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    carregarDashboard();
  });
})();
