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
        renderKpis($('kpisEstoque'), [
          { label: 'Produtos ativos', valor: String(data.estoque.produtosAtivos) },
          { label: 'Sem saldo', valor: String(data.estoque.semSaldo), classe: data.estoque.semSaldo > 0 ? 'alerta' : '' },
          { label: 'Abaixo do mínimo', valor: String(data.estoque.abaixoMinimo), classe: data.estoque.abaixoMinimo > 0 ? 'perigo' : '' },
          { label: 'Sem depósito', valor: String(data.estoque.semDeposito) },
          { label: 'Inventários realizados', valor: String(data.estoque.inventariosRealizados) },
        ]);
        renderTabela(
          $('tbodyDashEstoque'),
          (data.estoque.itensAtencao || []).map((i) => [
            i.codigo,
            i.nome,
            i.deposito,
            `${i.saldo} ${i.unidade || ''}`.trim(),
            i.situacao === 'ABAIXO_MINIMO' ? 'Abaixo do mínimo' : 'Sem saldo',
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
          (data.compras.ordensPendentes || []).map((o) => [
            o.numero,
            o.fornecedor,
            o.status === 'PARCIALMENTE_RECEBIDA' ? 'Parcialmente recebida' : 'Confirmada',
            dataBR(o.criado_em),
          ]),
          4,
          'Nenhuma ordem pendente de recebimento.'
        );
      }

      if (data.financeiro) {
        algum = true;
        $('setorFinanceiro').hidden = false;
        renderKpis($('kpisFinanceiro'), [
          { label: 'Total em aberto', valor: money(data.financeiro.totalEmAberto) },
          { label: 'Total vencido', valor: money(data.financeiro.totalVencido), classe: data.financeiro.totalVencido > 0 ? 'perigo' : '' },
          { label: 'A vencer (7 dias)', valor: money(data.financeiro.totalAVencer7d), classe: data.financeiro.totalAVencer7d > 0 ? 'alerta' : '' },
          { label: 'Pago no mês', valor: money(data.financeiro.totalPagoMes), classe: 'sucesso' },
          { label: 'Pendentes conferência', valor: String(data.financeiro.pendentesConferencia), classe: data.financeiro.pendentesConferencia > 0 ? 'alerta' : '' },
        ]);
        renderTabela(
          $('tbodyDashFinanceiro'),
          (data.financeiro.proximosVencimentos || []).map((p) => [
            p.codigo,
            p.fornecedor,
            p.parcela,
            dataBR(p.vencimento) + (p.vencida ? ' (Vencida)' : ''),
            money(p.saldo),
            p.conferencia === 'CONFERIDO' ? 'Conferido' : 'Pendente',
          ]),
          6,
          'Nenhuma parcela em aberto.'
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
