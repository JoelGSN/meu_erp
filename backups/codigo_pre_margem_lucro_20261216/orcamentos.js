(function () {
  const el = (id) => document.getElementById(id);
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  let clientes = [];
  let produtos = [];
  let condicoes = [];
  let orcamentoAtual = null;

  function moeda(centavos) {
    return (Number(centavos || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function paraCentavos(valorStr) {
    const n = Number(String(valorStr || '0').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  }
  function statusMsg(msg, erro = false) {
    const p = el('statusOrcamento');
    p.textContent = msg || '';
    p.classList.toggle('status-erro', Boolean(erro));
  }

  async function api(caminho, opcoes = {}) {
    const headers = { ...(opcoes.headers || {}) };
    if (opcoes.body) headers['Content-Type'] = 'application/json';
    const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
    if (token) headers['x-session-token'] = token;
    const resp = await fetch(caminho, { ...opcoes, headers });
    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) window.location.replace('/login.html');
      throw new Error(dados.error || 'Erro ao processar solicitação.');
    }
    return dados;
  }

  function preencherSelect(selectEl, lista, textoFn, placeholder) {
    selectEl.replaceChildren();
    const opt0 = document.createElement('option');
    opt0.value = '';
    opt0.textContent = placeholder;
    selectEl.appendChild(opt0);
    for (const item of lista) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = textoFn(item);
      selectEl.appendChild(opt);
    }
  }

  function recalcularTotais() {
    let subtotal = 0;
    for (const tr of el('tbodyItensOrc').querySelectorAll('tr')) {
      const qtd = Number(String(tr.querySelector('.item-qtd').value || '0').replace(',', '.')) || 0;
      const unit = paraCentavos(tr.querySelector('.item-unit').value);
      const desc = paraCentavos(tr.querySelector('.item-desc').value);
      const total = Math.max(0, Math.round(qtd * unit) - desc);
      tr.querySelector('.item-total').textContent = moeda(total);
      subtotal += total;
    }
    const descGeral = paraCentavos(el('orcDesconto').value);
    el('orcSubtotalTexto').textContent = moeda(subtotal);
    el('orcDescontoTexto').textContent = moeda(descGeral);
    el('orcTotalTexto').textContent = moeda(Math.max(0, subtotal - descGeral));
  }

  function adicionarLinhaItem(item = null) {
    const tr = document.createElement('tr');

    const tdProd = document.createElement('td');
    const sel = document.createElement('select');
    sel.className = 'item-prod';
    sel.required = true;
    preencherSelect(sel, produtos, (p) => `${p.codigoFormatado || ''} - ${p.nome} (${p.unidadeMedida})`, 'Selecione...');
    if (item?.produtoId) sel.value = item.produtoId;
    tdProd.appendChild(sel);

    const tdQtd = document.createElement('td');
    const inpQtd = document.createElement('input');
    inpQtd.type = 'number';
    inpQtd.className = 'item-qtd';
    inpQtd.min = '0.000001';
    inpQtd.step = 'any';
    inpQtd.required = true;
    inpQtd.value = item ? String(item.quantidade) : '1';
    inpQtd.addEventListener('input', recalcularTotais);
    tdQtd.appendChild(inpQtd);

    const tdUnit = document.createElement('td');
    const inpUnit = document.createElement('input');
    inpUnit.type = 'number';
    inpUnit.className = 'item-unit';
    inpUnit.min = '0';
    inpUnit.step = '0.01';
    inpUnit.required = true;
    inpUnit.value = item ? (item.valorUnitarioCentavos / 100).toFixed(2) : '0.00';
    inpUnit.addEventListener('input', recalcularTotais);
    tdUnit.appendChild(inpUnit);

    const tdDesc = document.createElement('td');
    const inpDesc = document.createElement('input');
    inpDesc.type = 'number';
    inpDesc.className = 'item-desc';
    inpDesc.min = '0';
    inpDesc.step = '0.01';
    inpDesc.value = item ? (item.descontoCentavos / 100).toFixed(2) : '0.00';
    inpDesc.addEventListener('input', recalcularTotais);
    tdDesc.appendChild(inpDesc);

    const tdTot = document.createElement('td');
    tdTot.className = 'item-total';
    tdTot.textContent = moeda(0);

    const tdAc = document.createElement('td');
    tdAc.className = 'sem-impressao';
    const btnRem = document.createElement('button');
    btnRem.type = 'button';
    btnRem.className = 'sec';
    btnRem.textContent = 'Remover';
    btnRem.addEventListener('click', () => {
      if (el('tbodyItensOrc').children.length > 1) {
        tr.remove();
        recalcularTotais();
      }
    });
    tdAc.appendChild(btnRem);

    tr.append(tdProd, tdQtd, tdUnit, tdDesc, tdTot, tdAc);
    el('tbodyItensOrc').appendChild(tr);
    recalcularTotais();
  }

  function atualizarBotoesStatus(orc) {
    const st = orc?.status || '';
    el('btnSalvarOrc').hidden = Boolean(orc && st !== 'ABERTO');
    el('btnAprovarOrc').hidden = st !== 'ABERTO';
    el('btnReabrirOrc').hidden = st !== 'APROVADO';
    el('btnConverterOrc').hidden = st !== 'APROVADO';
    el('btnCancelarOrc').hidden = !['ABERTO', 'APROVADO'].includes(st);
    el('boxConverterPedido').hidden = true;
  }

  function limparFormulario() {
    orcamentoAtual = null;
    el('formOrcamento').reset();
    el('orcamentoId').value = '';
    el('tituloFormOrc').textContent = 'Novo Orçamento';
    el('tbodyItensOrc').replaceChildren();
    adicionarLinhaItem();
    atualizarBotoesStatus(null);
    el('boxHistoricoOrc').hidden = true;
    statusMsg('');
  }

  function carregarOrcamentoNaTela(orc) {
    orcamentoAtual = orc;
    el('orcamentoId').value = orc.id;
    el('tituloFormOrc').textContent = `Orçamento ${orc.codigoFormatado} (${orc.status})`;
    el('orcClienteId').value = orc.clienteId;
    el('orcValidade').value = orc.validadeEm || '';
    el('orcDesconto').value = (orc.descontoCentavos / 100).toFixed(2);
    el('orcObservacoes').value = orc.observacoes || '';
    el('tbodyItensOrc').replaceChildren();
    for (const it of orc.itens || []) adicionarLinhaItem(it);
    atualizarBotoesStatus(orc);
    const ul = el('listaHistoricoOrc');
    ul.replaceChildren();
    for (const h of orc.historico || []) {
      const li = document.createElement('li');
      li.textContent = `${h.criado_em.slice(0, 19).replace('T', ' ')} — ${h.evento} (${h.usuario_nome || 'Sistema'})`;
      ul.appendChild(li);
    }
    el('boxHistoricoOrc').hidden = !(orc.historico && orc.historico.length);
  }

  async function carregarLista() {
    const params = new URLSearchParams();
    if (el('buscaOrc').value.trim()) params.set('q', el('buscaOrc').value.trim());
    if (el('filtroStatusOrc').value) params.set('status', el('filtroStatusOrc').value);
    const { orcamentos } = await api(`/api/vendas/orcamentos?${params.toString()}`);
    const tbody = el('tbodyListaOrc');
    tbody.replaceChildren();
    for (const o of orcamentos || []) {
      const tr = document.createElement('tr');
      const tdCod = document.createElement('td'); tdCod.textContent = o.codigoFormatado;
      const tdCli = document.createElement('td'); tdCli.textContent = o.clienteNome || '';
      const tdVal = document.createElement('td'); tdVal.textContent = o.validadeEm || '—';
      const tdTot = document.createElement('td'); tdTot.textContent = moeda(o.valorTotalCentavos);
      const tdSt = document.createElement('td');
      const sp = document.createElement('span');
      sp.className = `badge badge-${o.status}`;
      sp.textContent = o.status;
      tdSt.appendChild(sp);
      const tdPed = document.createElement('td'); tdPed.textContent = o.pedidoCodigoFormatado || '—';
      const tdAc = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sec';
      btn.textContent = 'Abrir';
      btn.addEventListener('click', async () => {
        const res = await api(`/api/vendas/orcamentos/${o.id}`);
        carregarOrcamentoNaTela(res.orcamento);
      });
      tdAc.appendChild(btn);
      tr.append(tdCod, tdCli, tdVal, tdTot, tdSt, tdPed, tdAc);
      tbody.appendChild(tr);
    }
  }

  async function salvar(e) {
    e.preventDefault();
    try {
      const itens = [...el('tbodyItensOrc').querySelectorAll('tr')].map((tr) => ({
        produtoId: tr.querySelector('.item-prod').value,
        quantidade: tr.querySelector('.item-qtd').value,
        valorUnitarioCentavos: paraCentavos(tr.querySelector('.item-unit').value),
        descontoCentavos: paraCentavos(tr.querySelector('.item-desc').value),
      }));
      const corpo = {
        operacaoId: crypto.randomUUID(),
        clienteId: el('orcClienteId').value,
        validadeEm: el('orcValidade').value || null,
        descontoCentavos: paraCentavos(el('orcDesconto').value),
        observacoes: el('orcObservacoes').value,
        itens,
      };
      const id = el('orcamentoId').value;
      const res = id
        ? await api(`/api/vendas/orcamentos/${id}`, { method: 'PUT', body: JSON.stringify(corpo) })
        : await api('/api/vendas/orcamentos', { method: 'POST', body: JSON.stringify(corpo) });
      carregarOrcamentoNaTela(res.orcamento);
      await carregarLista();
      statusMsg(`Orçamento ${res.orcamento.codigoFormatado} salvo com sucesso.`);
    } catch (err) {
      statusMsg(err.message, true);
    }
  }

  el('formOrcamento').addEventListener('submit', salvar);
  el('orcDesconto').addEventListener('input', recalcularTotais);
  el('btnAddItemOrc').addEventListener('click', () => adicionarLinhaItem());
  el('btnNovoOrcamento').addEventListener('click', limparFormulario);
  el('btnImprimirOrcamento').addEventListener('click', () => window.print());
  el('btnAtualizarOrc').addEventListener('click', () => carregarLista().catch((e) => statusMsg(e.message, true)));
  el('filtroStatusOrc').addEventListener('change', () => carregarLista().catch((e) => statusMsg(e.message, true)));

  el('btnAprovarOrc').addEventListener('click', async () => {
    try {
      const res = await api(`/api/vendas/orcamentos/${el('orcamentoId').value}/aprovar`, { method: 'POST' });
      carregarOrcamentoNaTela(res.orcamento);
      await carregarLista();
      statusMsg(`Orçamento ${res.orcamento.codigoFormatado} aprovado.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  el('btnReabrirOrc').addEventListener('click', async () => {
    try {
      const res = await api(`/api/vendas/orcamentos/${el('orcamentoId').value}/reabrir`, { method: 'POST' });
      carregarOrcamentoNaTela(res.orcamento);
      await carregarLista();
      statusMsg(`Orçamento ${res.orcamento.codigoFormatado} reaberto para edição.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  el('btnConverterOrc').addEventListener('click', () => { el('boxConverterPedido').hidden = false; });
  el('btnFecharConversao').addEventListener('click', () => { el('boxConverterPedido').hidden = true; });
  el('btnConfirmarConversao').addEventListener('click', async () => {
    try {
      const res = await api(`/api/vendas/orcamentos/${el('orcamentoId').value}/converter`, {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: crypto.randomUUID(),
          condicaoPagamentoId: el('convCondicaoId').value,
          previsaoEntregaEm: el('convPrevisao').value || null,
        }),
      });
      const orcAtualizado = await api(`/api/vendas/orcamentos/${el('orcamentoId').value}`);
      carregarOrcamentoNaTela(orcAtualizado.orcamento);
      await carregarLista();
      statusMsg(`Convertido no Pedido ${res.pedido.codigoFormatado}.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  el('btnCancelarOrc').addEventListener('click', async () => {
    const justificativa = window.prompt('Informe a justificativa do cancelamento (mínimo 5 caracteres):');
    if (!justificativa) return;
    try {
      const res = await api(`/api/vendas/orcamentos/${el('orcamentoId').value}/cancelar`, {
        method: 'POST',
        body: JSON.stringify({ justificativa }),
      });
      carregarOrcamentoNaTela(res.orcamento);
      await carregarLista();
      statusMsg(`Orçamento ${res.orcamento.codigoFormatado} cancelado.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  Promise.all([
    api('/api/clientes?status=ATIVO'),
    api('/api/cadastros/produtos?status=ATIVO'),
    api('/api/cadastros/condicoes-pagamento?status=ATIVA'),
  ]).then(([c, p, cp]) => {
    clientes = c.clientes || [];
    produtos = p.produtos || [];
    condicoes = cp.condicoes || [];
    preencherSelect(el('orcClienteId'), clientes, (x) => `${x.codigoFormatado} - ${x.nomeSistema}`, 'Selecione o cliente...');
    preencherSelect(el('convCondicaoId'), condicoes, (x) => x.nome, 'Selecione a condição...');
    limparFormulario();
    return carregarLista();
  }).catch((err) => statusMsg(err.message, true));
})();
