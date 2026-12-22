(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);
  const state = { ordens: [], ordemAtual: null };

  function money(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function dataBR(iso) {
    if (!iso) return '—';
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString('pt-BR');
  }

  function dataHoraBR(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR');
  }

  async function api(url, options) {
    const headers = { 'Content-Type': 'application/json', ...(options?.headers || {}) };
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    if (token) headers['x-session-token'] = token;
    const resp = await fetch(url, { ...(options || {}), headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) window.location.replace('/login.html');
      throw new Error(data.error || 'Erro na operação.');
    }
    return data;
  }

  async function carregarReferencias() {
    if ($('depositoRec').options.length <= 1) {
      try {
        const depResp = await api('/api/estoque/depositos?ativos=1');
        (depResp.depositos || []).forEach((d) => {
          $('depositoRec').appendChild(new Option(`${d.codigo} — ${d.nome}`, d.id));
        });
      } catch {}
    }
    if ($('tipoDocumentoRec').options.length <= 1) {
      try {
        const tdResp = await api('/api/cadastros/tipos-documento?ativos=1');
        (tdResp.tipos || []).forEach((t) => {
          $('tipoDocumentoRec').appendChild(new Option(`${t.sigla} — ${t.nome}`, t.sigla));
        });
      } catch {}
    }
  }

  async function carregarOrdens() {
    const filtro = $('filtroStatusRec').value;
    const params = new URLSearchParams();
    const q = $('filtroOrdemRec').value.trim();
    if (q) params.set('q', q);
    if (filtro === 'PENDENTES') params.set('status', 'CONFIRMADA,PARCIALMENTE_RECEBIDA');
    else if (filtro === 'RECEBIDA') params.set('status', 'RECEBIDA');
    else params.set('status', 'CONFIRMADA,PARCIALMENTE_RECEBIDA,RECEBIDA');

    const resp = await api(`/api/compras/ordens?${params}`);
    state.ordens = resp.ordens || [];
    const tbody = $('tbodyOrdensRec');
    if (!state.ordens.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="empty">Nenhuma ordem encontrada para este filtro.</td></tr>';
      return;
    }
    tbody.replaceChildren(...state.ordens.map((o) => {
      const tr = document.createElement('tr');
      const podeReceber = ['CONFIRMADA', 'PARCIALMENTE_RECEBIDA'].includes(o.status);
      tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
      tr.children[0].textContent = o.numero;
      tr.children[1].textContent = o.fornecedor;
      tr.children[2].textContent = o.produtos_resumo || '—';
      tr.children[3].textContent = o.centro_custo || '—';
      tr.children[4].textContent = dataBR(o.criado_em);
      tr.children[5].textContent = money(o.total);
      tr.children[6].textContent = o.status === 'PARCIALMENTE_RECEBIDA' ? 'Parcialmente recebida' : o.status === 'RECEBIDA' ? 'Recebida' : 'Aguardando recebimento';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = podeReceber ? '' : 'sec';
      btn.textContent = podeReceber ? 'Receber produtos' : 'Ver recebimentos';
      btn.addEventListener('click', () => abrirOrdem(o.id));
      tr.children[7].appendChild(btn);
      return tr;
    }));
  }

  async function abrirOrdem(id) {
    try {
      await carregarReferencias();
      const resp = await api(`/api/compras/ordens/${encodeURIComponent(id)}`);
      const o = resp.ordem;
      state.ordemAtual = o;
      $('tituloOrdemRec').textContent = `Recebimento — Ordem ${o.numero}`;
      $('subOrdemRec').textContent = `${o.fornecedor} · ${o.centro_custo} · Status: ${o.status}`;
      $('documentoRec').value = '';
      $('dataEmissaoNFRec').value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
      const depSel = $('depositoRec');
      if (depSel && !depSel.value && depSel.options.length > 1) {
        depSel.value = depSel.options[1].value;
      }

      const podeReceber = ['CONFIRMADA', 'PARCIALMENTE_RECEBIDA'].includes(o.status);
      $('blocoFormRecebimento').hidden = !podeReceber;

      $('tbodyItensRec').replaceChildren(...(o.itens || []).map((it) => {
        const tr = document.createElement('tr');
        const restante = Number(it.restante ?? (it.quantidade - it.quantidade_recebida));
        tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td>';
        tr.children[0].textContent = `${it.codigo_produto} — ${it.nome_produto} (${it.unidade_medida})`;
        tr.children[1].textContent = String(it.quantidade);
        tr.children[2].textContent = String(it.quantidade_recebida || 0);
        tr.children[3].textContent = String(restante);
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.min = '0';
        inp.max = String(restante);
        inp.step = '0.000001';
        inp.value = restante > 0 ? String(restante) : '0';
        inp.dataset.itemId = it.id;
        inp.dataset.restante = String(restante);
        inp.disabled = restante <= 0;
        tr.children[4].appendChild(inp);
        return tr;
      }));

      const tbodyHist = $('tbodyHistoricoRec');
      const recs = o.recebimentos || [];
      if (!recs.length) {
        tbodyHist.innerHTML = '<tr><td colspan="7" class="empty">Nenhum recebimento registrado para esta ordem.</td></tr>';
      } else {
        tbodyHist.replaceChildren(...recs.map((r) => {
          const tr = document.createElement('tr');
          tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
          tr.children[0].textContent = dataHoraBR(r.recebido_em);
          tr.children[1].textContent = [r.documento_tipo, r.documento_numero].filter(Boolean).join(' ') || 'Sem documento';
          tr.children[2].textContent = r.deposito_nome || 'Padrão';
          tr.children[3].textContent = (r.itens || []).map((i) => `${i.nome_produto}: ${i.quantidade}`).join(', ') || '—';
          tr.children[4].textContent = r.recebido_por_nome || '—';
          tr.children[5].textContent = r.estornado_em ? `Estornado (${dataHoraBR(r.estornado_em)})` : 'Ativo';
          if (!r.estornado_em) {
            const btnEst = document.createElement('button');
            btnEst.type = 'button';
            btnEst.className = 'sec';
            btnEst.textContent = 'Estornar';
            btnEst.addEventListener('click', () => estornarRecebimento(r.id));
            tr.children[6].appendChild(btnEst);
          } else {
            tr.children[6].textContent = '—';
          }
          return tr;
        }));
      }

      $('painelRecebimentoOrdem').hidden = false;
      $('painelRecebimentoOrdem').scrollIntoView({ behavior: 'smooth' });
    } catch (e) {
      alert(e.message);
    }
  }

  async function confirmarRecebimento() {
    if (!state.ordemAtual) return;
    const itens = [...$('tbodyItensRec').querySelectorAll('input[data-item-id]')]
      .filter((inp) => Number(inp.value) > 0)
      .map((inp) => ({ ordemItemId: inp.dataset.itemId, quantidade: inp.value }));
    if (!itens.length) {
      alert('Informe a quantidade recebida em pelo menos um item.');
      return;
    }
    const docTxt = [$('tipoDocumentoRec')?.value, $('documentoRec')?.value?.trim()].filter(Boolean).join(' ') || 'Sem documento';
    const depTxt = $('depositoRec')?.selectedOptions?.[0]?.textContent || 'Depósito padrão';
    if (!window.confirm(`Confirmar o recebimento físico da Ordem ${state.ordemAtual.numero}?\nDocumento: ${docTxt}\nDepósito: ${depTxt}\nItens: ${itens.length}`)) {
      return;
    }
    const btn = $('btnConfirmarRec');
    btn.disabled = true;
    try {
      const resp = await api(`/api/compras/ordens/${encodeURIComponent(state.ordemAtual.id)}/recebimentos`, {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: crypto.randomUUID(),
          documentoTipo: $('tipoDocumentoRec').value,
          documentoNumero: $('documentoRec').value,
          dataEmissaoNF: $('dataEmissaoNFRec').value || null,
          depositoId: $('depositoRec').value || null,
          itens,
        }),
      });
      alert('Recebimento físico registrado e estoque atualizado. Para gerar a obrigação financeira, lance e confira a Nota Fiscal no módulo Contas a Pagar.');
      await Promise.all([carregarOrdens(), abrirOrdem(resp.ordem.id)]);
    } catch (e) {
      alert(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function estornarRecebimento(recebimentoId) {
    if (!state.ordemAtual) return;
    const justificativa = window.prompt('Informe a justificativa do estorno (mínimo 5 caracteres):') || '';
    if (justificativa.trim().length < 5) return;
    try {
      await api(`/api/compras/ordens/${encodeURIComponent(state.ordemAtual.id)}/recebimentos/${encodeURIComponent(recebimentoId)}/estorno`, {
        method: 'POST',
        body: JSON.stringify({ operacaoId: crypto.randomUUID(), justificativa: justificativa.trim() }),
      });
      alert('Recebimento estornado e estoque revertido com sucesso.');
      await Promise.all([carregarOrdens(), abrirOrdem(state.ordemAtual.id)]);
    } catch (e) {
      alert(e.message);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('btnAtualizarRec').addEventListener('click', () => carregarOrdens().catch((e) => alert(e.message)));
    $('filtroStatusRec').addEventListener('change', () => carregarOrdens().catch((e) => alert(e.message)));
    $('filtroOrdemRec').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); carregarOrdens().catch((err) => alert(err.message)); }
    });
    $('btnFecharRecebimento').addEventListener('click', () => { $('painelRecebimentoOrdem').hidden = true; });
    $('btnPreencherRestanteRec').addEventListener('click', () => {
      $('tbodyItensRec').querySelectorAll('input[data-item-id]').forEach((inp) => {
        if (!inp.disabled) inp.value = inp.dataset.restante;
      });
    });
    $('btnConfirmarRec').addEventListener('click', confirmarRecebimento);
    carregarOrdens().catch((e) => alert(e.message));
  });
})();
