(function () {
  const el = (id) => document.getElementById(id);
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  let clientes = [];
  let produtos = [];
  let condicoes = [];

  function moeda(centavos) {
    return (Number(centavos || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function paraCentavos(valorStr) {
    const n = Number(String(valorStr || '0').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  }
  function statusMsg(msg, erro = false) {
    const p = el('statusPedido');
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
    for (const tr of el('tbodyItensPed').querySelectorAll('tr')) {
      const qtd = Number(String(tr.querySelector('.item-qtd').value || '0').replace(',', '.')) || 0;
      const unit = paraCentavos(tr.querySelector('.item-unit').value);
      const desc = paraCentavos(tr.querySelector('.item-desc').value);
      const total = Math.max(0, Math.round(qtd * unit) - desc);
      tr.querySelector('.item-total').textContent = moeda(total);
      subtotal += total;
    }
    const descGeral = paraCentavos(el('pedDesconto').value);
    el('pedSubtotalTexto').textContent = moeda(subtotal);
    el('pedDescontoTexto').textContent = moeda(descGeral);
    el('pedTotalTexto').textContent = moeda(Math.max(0, subtotal - descGeral));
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
    inpQtd.type = 'number'; inpQtd.className = 'item-qtd'; inpQtd.min = '0.000001'; inpQtd.step = 'any'; inpQtd.required = true;
    inpQtd.value = item ? String(item.quantidade) : '1';
    inpQtd.addEventListener('input', recalcularTotais);
    tdQtd.appendChild(inpQtd);

    const tdUnit = document.createElement('td');
    const inpUnit = document.createElement('input');
    inpUnit.type = 'number'; inpUnit.className = 'item-unit'; inpUnit.min = '0'; inpUnit.step = '0.01'; inpUnit.required = true;
    inpUnit.value = item ? (item.valorUnitarioCentavos / 100).toFixed(2) : '0.00';
    inpUnit.addEventListener('input', recalcularTotais);
    tdUnit.appendChild(inpUnit);

    const tdDesc = document.createElement('td');
    const inpDesc = document.createElement('input');
    inpDesc.type = 'number'; inpDesc.className = 'item-desc'; inpDesc.min = '0'; inpDesc.step = '0.01';
    inpDesc.value = item ? (item.descontoCentavos / 100).toFixed(2) : '0.00';
    inpDesc.addEventListener('input', recalcularTotais);
    tdDesc.appendChild(inpDesc);

    const tdTot = document.createElement('td');
    tdTot.className = 'item-total';
    tdTot.textContent = moeda(0);

    const tdAc = document.createElement('td');
    tdAc.className = 'sem-impressao';
    const btnRem = document.createElement('button');
    btnRem.type = 'button'; btnRem.className = 'sec'; btnRem.textContent = 'Remover';
    btnRem.addEventListener('click', () => {
      if (el('tbodyItensPed').children.length > 1) { tr.remove(); recalcularTotais(); }
    });
    tdAc.appendChild(btnRem);

    tr.append(tdProd, tdQtd, tdUnit, tdDesc, tdTot, tdAc);
    el('tbodyItensPed').appendChild(tr);
    recalcularTotais();
  }

  function atualizarBotoesStatus(ped) {
    const st = ped?.status || '';
    el('btnSalvarPed').hidden = Boolean(ped && st !== 'ABERTO');
    el('btnConfirmarPed').hidden = st !== 'ABERTO';
    el('btnCancelarPed').hidden = !['ABERTO', 'CONFIRMADO'].includes(st);
  }

  function limparFormulario() {
    el('formPedido').reset();
    el('pedidoId').value = '';
    el('tituloFormPed').textContent = 'Novo Pedido de Venda';
    el('tbodyItensPed').replaceChildren();
    adicionarLinhaItem();
    atualizarBotoesStatus(null);
    el('boxHistoricoPed').hidden = true;
    statusMsg('');
  }

  function carregarPedidoNaTela(ped) {
    el('pedidoId').value = ped.id;
    el('tituloFormPed').textContent = `Pedido ${ped.codigoFormatado} (${ped.status})`;
    el('pedClienteId').value = ped.clienteId;
    el('pedCondicaoId').value = ped.condicaoPagamentoId;
    el('pedPrevisao').value = ped.previsaoEntregaEm || '';
    el('pedDesconto').value = (ped.descontoCentavos / 100).toFixed(2);
    el('pedObservacoes').value = ped.observacoes || '';
    el('tbodyItensPed').replaceChildren();
    for (const it of ped.itens || []) adicionarLinhaItem(it);
    atualizarBotoesStatus(ped);
    const ul = el('listaHistoricoPed');
    ul.replaceChildren();
    for (const h of ped.historico || []) {
      const li = document.createElement('li');
      li.textContent = `${h.criado_em.slice(0, 19).replace('T', ' ')} — ${h.evento} (${h.usuario_nome || 'Sistema'})`;
      ul.appendChild(li);
    }
    el('boxHistoricoPed').hidden = !(ped.historico && ped.historico.length);
  }

  async function carregarLista() {
    const params = new URLSearchParams();
    if (el('buscaPed').value.trim()) params.set('q', el('buscaPed').value.trim());
    if (el('filtroStatusPed').value) params.set('status', el('filtroStatusPed').value);
    const { pedidos } = await api(`/api/vendas/pedidos?${params.toString()}`);
    const tbody = el('tbodyListaPed');
    tbody.replaceChildren();
    for (const p of pedidos || []) {
      const tr = document.createElement('tr');
      const tdCod = document.createElement('td'); tdCod.textContent = p.codigoFormatado;
      const tdOrg = document.createElement('td'); tdOrg.textContent = p.orcamentoCodigoFormatado || 'Direto';
      const tdCli = document.createElement('td'); tdCli.textContent = p.clienteNome || '';
      const tdCond = document.createElement('td'); tdCond.textContent = p.condicaoPagamentoNome || '';
      const tdTot = document.createElement('td'); tdTot.textContent = moeda(p.valorTotalCentavos);
      const tdSt = document.createElement('td');
      const sp = document.createElement('span');
      sp.className = `badge badge-${p.status}`;
      sp.textContent = p.status;
      tdSt.appendChild(sp);
      const tdAc = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'sec'; btn.textContent = 'Abrir';
      btn.addEventListener('click', async () => {
        const res = await api(`/api/vendas/pedidos/${p.id}`);
        carregarPedidoNaTela(res.pedido);
      });
      tdAc.appendChild(btn);
      tr.append(tdCod, tdOrg, tdCli, tdCond, tdTot, tdSt, tdAc);
      tbody.appendChild(tr);
    }
  }

  el('formPedido').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const itens = [...el('tbodyItensPed').querySelectorAll('tr')].map((tr) => ({
        produtoId: tr.querySelector('.item-prod').value,
        quantidade: tr.querySelector('.item-qtd').value,
        valorUnitarioCentavos: paraCentavos(tr.querySelector('.item-unit').value),
        descontoCentavos: paraCentavos(tr.querySelector('.item-desc').value),
      }));
      const corpo = {
        operacaoId: crypto.randomUUID(),
        clienteId: el('pedClienteId').value,
        condicaoPagamentoId: el('pedCondicaoId').value,
        previsaoEntregaEm: el('pedPrevisao').value || null,
        descontoCentavos: paraCentavos(el('pedDesconto').value),
        observacoes: el('pedObservacoes').value,
        itens,
      };
      const id = el('pedidoId').value;
      const res = id
        ? await api(`/api/vendas/pedidos/${id}`, { method: 'PUT', body: JSON.stringify(corpo) })
        : await api('/api/vendas/pedidos', { method: 'POST', body: JSON.stringify(corpo) });
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(`Pedido ${res.pedido.codigoFormatado} salvo com sucesso.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  el('pedDesconto').addEventListener('input', recalcularTotais);
  el('btnAddItemPed').addEventListener('click', () => adicionarLinhaItem());
  el('btnNovoPedido').addEventListener('click', limparFormulario);
  el('btnImprimirPedido').addEventListener('click', () => window.print());
  el('btnAtualizarPed').addEventListener('click', () => carregarLista().catch((e) => statusMsg(e.message, true)));
  el('filtroStatusPed').addEventListener('change', () => carregarLista().catch((e) => statusMsg(e.message, true)));

  el('btnConfirmarPed').addEventListener('click', async () => {
    try {
      const res = await api(`/api/vendas/pedidos/${el('pedidoId').value}/confirmar`, { method: 'POST' });
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(`Pedido ${res.pedido.codigoFormatado} confirmado.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  el('btnCancelarPed').addEventListener('click', async () => {
    const justificativa = window.prompt('Informe a justificativa do cancelamento (mínimo 5 caracteres):');
    if (!justificativa) return;
    try {
      const res = await api(`/api/vendas/pedidos/${el('pedidoId').value}/cancelar`, {
        method: 'POST',
        body: JSON.stringify({ justificativa }),
      });
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(`Pedido ${res.pedido.codigoFormatado} cancelado.`);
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
    preencherSelect(el('pedClienteId'), clientes, (x) => `${x.codigoFormatado} - ${x.nomeSistema}`, 'Selecione o cliente...');
    preencherSelect(el('pedCondicaoId'), condicoes, (x) => x.nome, 'Selecione a condição...');
    limparFormulario();
    return carregarLista();
  }).catch((err) => statusMsg(err.message, true));
})();
