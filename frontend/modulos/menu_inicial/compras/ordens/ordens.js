(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const state = {
    centros: [],
    fornecedores: [],
    solicitacao: null,
    linhas: [],
    modo: 'SOLICITACAO',
    produtoDireto: null,
    ordem: null,
    operacaoId: crypto.randomUUID()
  };

  const $ = (id) => document.getElementById(id);
  const token = () => sessionStorage.getItem(TOKEN_KEY) || '';

  async function api(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': token(),
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.error || 'Falha na operação.');
    return data;
  }

  function template(id) {
    return $(id).content.firstElementChild.cloneNode(true);
  }

  function setText(root, field, value) {
    root.querySelector(`[data-field="${field}"]`).textContent = value ?? '';
  }

  function showEmptyRow(tableBody, columnCount, message) {
    const row = template('templateLinhaVazia');
    const cell = row.querySelector('td');
    cell.colSpan = columnCount;
    cell.textContent = message;
    tableBody.replaceChildren(row);
  }

  function setStatus(message, isError = false) {
    const status = $('statusOrdem');
    status.textContent = message || '';
    status.classList.toggle('erro', isError);
  }

  function formatMoney(value) {
    return Number(value || 0).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    });
  }

  function formatQuantity(value) {
    return Number(value || 0).toLocaleString('pt-BR', {
      maximumFractionDigits: 6
    });
  }

  function formatDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
  }

  function formatUnit(unit) {
    const units = {
      UN: 'UN', KG: 'KG', G: 'G', LT: 'L', ML: 'mL', MT: 'm',
      M2: 'm²', M3: 'm³', CX: 'CX', PCT: 'PCT', FD: 'FD',
      PAR: 'PAR', RL: 'RL', SC: 'SC'
    };
    return units[unit] || unit;
  }

  function createOption(value, label, selected = false) {
    const option = template('templateOpcao');
    option.value = value;
    option.textContent = label;
    option.selected = selected;
    return option;
  }

  function fillSelect(select, emptyLabel, items, getValue, getLabel) {
    if (!select) return;
    const options = [createOption('', emptyLabel)];
    for (const item of items) {
      options.push(createOption(getValue(item), getLabel(item)));
    }
    select.replaceChildren(...options);
  }

  function fillSupplierSelect(select, selectedId = '') {
    if (!select) return;
    fillSelect(
      select,
      'Selecione',
      state.fornecedores,
      (supplier) => supplier.id,
      (supplier) => supplier.nome
    );
    select.value = selectedId;
  }

  async function loadReferences() {
    const [centersResponse, suppliersResponse, conditionsResponse] = await Promise.all([
      api('/api/compras/centros-custo'),
      api('/api/compras/fornecedores'),
      api('/api/compras/condicoes-pagamento')
    ]);

    state.centros = centersResponse.centros;
    state.fornecedores = suppliersResponse.fornecedores;
    state.condicoes = conditionsResponse.condicoes || [];

    fillSelect($('filtroCentro'), 'Todos', state.centros, (center) => center.id, (center) => center.nome);
    fillSelect($('centroDireta'), 'Selecione', state.centros, (center) => center.id, (center) => center.nome);
    fillSelect(
      $('condicaoPagamento'),
      'Selecione uma condição de pagamento...',
      conditionsResponse.condicoes,
      (condition) => condition.id,
      (condition) => `${condition.codigo} — ${condition.nome} (${condition.vencimentosDias.map((days) => `${days}d`).join('/')})`
    );
    fillSupplierSelect($('fornecedorDireto'));
    fillSupplierSelect($('fornecedorTodos'));
  }

  function createOrderRow(order) {
    const row = template('templateOrdem');
    setText(row, 'numero', order.numero);
    setText(row, 'origem', order.origem === 'DIRETA' ? 'Direta' : 'Solicitação');
    setText(row, 'solicitacao', order.solicitacao_numero || '—');
    setText(row, 'fornecedor', order.fornecedor);
    const resumoProdutos = Array.isArray(order.itens) && order.itens.length
      ? order.itens.map((it) => `${it.nome} (${formatQuantity(it.quantidade)} ${formatUnit(it.unidade)})`).join('\n')
      : `${order.quantidade_itens || 0} item(ns)`;
    setText(row, 'produtos', resumoProdutos);
    setText(row, 'centro', order.centro_custo);
    setText(row, 'emissao', new Date(order.confirmado_em).toLocaleDateString('pt-BR'));
    setText(row, 'total', formatMoney(order.total));
    setText(row, 'status', order.status);

    const openButton = row.querySelector('[data-action="abrir"]');
    openButton.addEventListener('click', () => openOrder(order.id));

    const deleteButton = row.querySelector('[data-action="excluir"]');
    deleteButton.hidden = order.status !== 'CONFIRMADA';
    deleteButton.dataset.id = order.id;
    deleteButton.dataset.numero = order.numero;
    deleteButton.addEventListener('click', () => deleteOrder(order.id, order.numero));
    return row;
  }

  async function loadOrders() {
    const tableBody = $('tbodyOrdens');
    if (!tableBody) return;
    try {
      const params = new URLSearchParams();
      const query = $('filtroOrdem').value.trim();
      const origin = $('filtroOrigem').value;
      const checkboxes = [...$('filtroStatusOrdem').querySelectorAll('input[type="checkbox"]')];
      const marcados = checkboxes.filter((cb) => cb.checked).map((cb) => cb.value);
      const status = marcados.length === 0
        ? 'NENHUM'
        : marcados.length === checkboxes.length
          ? ''
          : marcados.join(',');
      const startDate = $('dataEmissaoInicial').value;
      const endDate = $('dataEmissaoFinal').value;

      if (query) params.set('q', query);
      if (origin) params.set('origem', origin);
      if (status) params.set('status', status);
      if (startDate) params.set('dataInicial', startDate);
      if (endDate) params.set('dataFinal', endDate);

      const response = await api(`/api/compras/ordens?${params}`);
      if (!response.ordens.length) {
        showEmptyRow(tableBody, 10, 'Nenhuma Ordem encontrada para os filtros selecionados.');
        return;
      }
      tableBody.replaceChildren(...response.ordens.map(createOrderRow));
    } catch (error) {
      showEmptyRow(tableBody, 10, error.message);
    }
  }

  function createRequestRow(request) {
    const row = template('templateSolicitacao');
    setText(row, 'numero', request.numero);
    setText(row, 'data', new Date(request.criado_em).toLocaleDateString('pt-BR'));
    setText(row, 'solicitante', request.solicitante_nome);
    setText(row, 'centro', request.centro_custo);
    setText(row, 'prioridade', request.prioridade);
    row.querySelector('[data-field="prioridade"]').classList.toggle(
      'tag-urgente',
      request.prioridade === 'URGENTE'
    );
    setText(row, 'itens', request.quantidade_itens);
    setText(row, 'pendente', formatQuantity(request.quantidade_pendente));
    row.querySelector('[data-action="elaborar"]').addEventListener(
      'click',
      () => openRequest(request.id)
    );
    return row;
  }

  async function loadRequests() {
    const tableBody = $('tbodySolicitacoes');
    if (!tableBody) return;
    try {
      const params = new URLSearchParams();
      const query = $('filtroSolicitacao').value.trim();
      const centerId = $('filtroCentro').value;
      const priority = $('filtroPrioridade').value;

      if (query) params.set('q', query);
      if (centerId) params.set('centroCustoId', centerId);
      if (priority) params.set('prioridade', priority);

      const response = await api(`/api/compras/solicitacoes?${params}`);
      if (!response.solicitacoes.length) {
        showEmptyRow(tableBody, 8, 'Não há solicitações pendentes.');
        return;
      }
      tableBody.replaceChildren(...response.solicitacoes.map(createRequestRow));
    } catch (error) {
      showEmptyRow(tableBody, 8, error.message);
    }
  }

  function createElaborationRow(item, index) {
    const row = template('templateLinhaElaboracao');
    row.dataset.index = index;
    setText(row, 'produto', `${item.codigo} — ${item.nome}`);
    setText(row, 'unidade', formatUnit(item.unidade));
    setText(row, 'solicitado', item.solicitado === null ? 'Direta' : formatQuantity(item.solicitado));
    setText(row, 'comprado', item.comprado === null ? '—' : formatQuantity(item.comprado));
    setText(row, 'pendente', item.pendente === null ? '—' : formatQuantity(item.pendente));

    const supplierSelect = row.querySelector('.fornecedor-linha');
    fillSupplierSelect(supplierSelect, item.fornecedorId || '');
    row.querySelector('.quantidade-linha').value = item.quantidade || '';
    row.querySelector('.preco-linha').value = item.valorUnitario || '';
    row.querySelector('.desconto-linha').value = item.desconto || '0';

    const divideButton = row.querySelector('[data-action="dividir"]');
    divideButton.hidden = state.modo !== 'SOLICITACAO';
    divideButton.addEventListener('click', () => divideLine(index));
    row.querySelector('[data-action="remover"]').addEventListener('click', () => removeLine(index));
    return row;
  }

  function atualizarTotalElaboracao() {
    const el = $('resumoTotalElaboracao');
    if (!el) return;
    let totalItens = 0;
    [...$('tbodyElaboracao').querySelectorAll('tr')].forEach((row) => {
      const qtd = Number(row.querySelector('.quantidade-linha')?.value || 0);
      const unit = Number(row.querySelector('.preco-linha')?.value || 0);
      const desc = Number(row.querySelector('.desconto-linha')?.value || 0);
      if (qtd > 0) totalItens += Math.max(0, qtd * unit - desc);
    });
    const frete = Number($('frete')?.value || 0);
    const outras = Number($('outrasDespesas')?.value || 0);
    const totalOrdem = Math.max(0, totalItens + frete + outras);
    el.textContent = `Total dos itens: ${formatMoney(totalItens)} | Total da Ordem: ${formatMoney(totalOrdem)}`;
  }

  let ultimaChaveUltimasCompras = '';

  async function carregarUltimasComprasElaboracao() {
    const tbody = $('tbodyUltimasComprasElaboracao');
    if (!tbody) return;
    const ids = [...new Set(state.linhas.map((l) => l.produtoId).filter(Boolean))];
    const chave = ids.join(',');
    if (!ids.length) {
      ultimaChaveUltimasCompras = '';
      showEmptyRow(tbody, 10, 'Adicione produtos para ver as últimas compras.');
      return;
    }
    if (chave === ultimaChaveUltimasCompras) return;
    ultimaChaveUltimasCompras = chave;
    try {
      const resp = await api(`/api/compras/produtos/ultimas-compras?produtoIds=${encodeURIComponent(chave)}`);
      const lista = resp.historico || [];
      if (!lista.length) {
        showEmptyRow(tbody, 10, 'Nenhuma compra anterior encontrada para os produtos desta ordem.');
        return;
      }
      tbody.replaceChildren(...lista.map((h) => {
        const tr = document.createElement('tr');
        const tdOc = document.createElement('td');
        if (h.ordemId && h.ordemNumero) {
          const btnOc = document.createElement('button');
          btnOc.type = 'button';
          btnOc.className = 'sec';
          btnOc.style.width = 'auto';
          btnOc.textContent = h.ordemNumero;
          btnOc.title = `Abrir detalhes de ${h.ordemNumero}`;
          btnOc.addEventListener('click', () => openOrder(h.ordemId));
          tdOc.appendChild(btnOc);
        } else {
          tdOc.textContent = h.ordemNumero || '—';
        }
        tr.appendChild(tdOc);
        [
          `${h.codigoProduto || ''} — ${h.nomeProduto || ''}`,
          h.fornecedorNome || '—',
          formatDate(h.dataCompra),
          `${formatQuantity(h.quantidade)} ${formatUnit(h.unidadeMedida)}`,
          formatMoney(h.valorUnitario),
          h.teveFrete ? 'Sim' : 'Não',
          h.teveFrete ? formatMoney(h.valorFrete) : 'R$ 0,00',
          h.teveDesconto ? 'Sim' : 'Não',
          h.teveDesconto ? formatMoney(h.valorDesconto) : 'R$ 0,00',
        ].forEach((txt) => {
          const td = document.createElement('td');
          td.textContent = txt;
          tr.appendChild(td);
        });
        return tr;
      }));
    } catch {
      showEmptyRow(tbody, 10, 'Não foi possível carregar o histórico de compras.');
    }
  }

  function renderElaborationLines() {
    $('tbodyElaboracao').replaceChildren(
      ...state.linhas.map(createElaborationRow)
    );
    atualizarTotalElaboracao();
    carregarUltimasComprasElaboracao();
  }

  function divideLine(index) {
    const original = state.linhas[index];
    state.linhas.splice(index + 1, 0, {
      ...original,
      quantidade: '',
      fornecedorId: '',
      valorUnitario: '',
      desconto: '0',
      divisao: true
    });
    renderElaborationLines();
  }

  function removeLine(index) {
    state.linhas.splice(index, 1);
    renderElaborationLines();
  }

  function aplicarPadroesElaboracao() {
    const condSel = $('condicaoPagamento');
    if (condSel && !condSel.value) {
      const condSalva = localStorage.getItem('compras_ultima_condicao') || '';
      if (condSalva && state.condicoes?.some((c) => c.id === condSalva)) {
        condSel.value = condSalva;
      } else {
        const avista = state.condicoes?.find((c) => /vista/i.test(c.nome || '')) || state.condicoes?.[0];
        if (avista) condSel.value = avista.id;
      }
    }
    const fornPadrao = localStorage.getItem('compras_ultimo_fornecedor')
      || (state.fornecedores?.length === 1 ? state.fornecedores[0].id : '');
    if (fornPadrao && state.fornecedores?.some((f) => f.id === fornPadrao)) {
      if ($('fornecedorTodos')) $('fornecedorTodos').value = fornPadrao;
      let alterou = false;
      state.linhas.forEach((l) => {
        if (!l.fornecedorId) { l.fornecedorId = fornPadrao; alterou = true; }
      });
      if (alterou) renderElaborationLines();
    }
  }

  async function openRequest(id) {
    try {
      const response = await api(`/api/compras/solicitacoes/${encodeURIComponent(id)}`);
      state.solicitacao = response.solicitacao;
      state.modo = 'SOLICITACAO';
      state.operacaoId = crypto.randomUUID();
      state.linhas = state.solicitacao.itens
        .filter((item) => item.pendente > 0)
        .map((item) => ({
          solicitacaoItemId: item.id,
          produtoId: item.produto_id,
          codigo: item.codigo_produto,
          nome: item.nome_produto,
          unidade: item.unidade_medida,
          solicitado: item.quantidade,
          comprado: item.comprado,
          pendente: item.pendente,
          quantidade: String(item.pendente),
          valorUnitario: '',
          desconto: '0'
        }));

      $('tituloElaboracao').textContent = `Elaborar Ordem — ${state.solicitacao.numero}`;
      $('infoSolicitacao').textContent =
        `${state.solicitacao.solicitante_nome} · ${state.solicitacao.centro_custo} · ${state.solicitacao.prioridade}`;
      $('centroDireta').value = state.solicitacao.centro_custo_id;
      $('centroDireta').disabled = true;
      $('condicaoPagamento').value = '';
      $('diretaAdicionar').hidden = true;
      if ($('painelDetalheOrdem')) $('painelDetalheOrdem').hidden = true;
      $('painelElaboracao').hidden = false;
      renderElaborationLines();
      aplicarPadroesElaboracao();
      $('painelElaboracao').scrollIntoView({ behavior: 'smooth' });
    } catch (error) {
      alert(error.message);
    }
  }

  function startDirectOrder() {
    state.modo = 'DIRETA';
    state.solicitacao = null;
    state.operacaoId = crypto.randomUUID();
    state.linhas = [];
    $('tituloElaboracao').textContent = 'Nova Ordem de Compra Direta';
    $('infoSolicitacao').textContent = 'Ordem sem solicitação de origem. O centro de custo é obrigatório.';
    $('centroDireta').disabled = false;
    $('centroDireta').value = state.centros?.length === 1 ? state.centros[0].id : '';
    $('condicaoPagamento').value = '';
    $('diretaAdicionar').hidden = false;
    if ($('painelDetalheOrdem')) $('painelDetalheOrdem').hidden = true;
    $('painelElaboracao').hidden = false;
    renderElaborationLines();
    aplicarPadroesElaboracao();
    $('painelElaboracao').scrollIntoView({ behavior: 'smooth' });
  }

  function createProductResult(product) {
    const result = template('templateProdutoDireto');
    setText(
      result,
      'produto',
      `${product.codigo} — ${product.nome} (${formatUnit(product.unidade_medida)})`
    );
    result.querySelector('[data-action="selecionar"]').addEventListener('click', () => {
      state.produtoDireto = product;
      $('produtoDiretoSelecionado').textContent = `${product.codigo} — ${product.nome}`;
      $('btnAdicionarDireta').disabled = false;
      $('dialogProdutosDireta').close();
    });
    return result;
  }

  async function searchDirectProducts() {
    const query = $('buscaProdutoDireta').value.trim();
    try {
      const response = await api(`/api/compras/produtos?q=${encodeURIComponent(query)}`);
      const results = $('resultadosProdutoDireta');
      if (!response.produtos.length) {
        results.replaceChildren(template('templateProdutoVazio'));
      } else {
        results.replaceChildren(...response.produtos.map(createProductResult));
      }
      $('dialogProdutosDireta').showModal();
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  function addDirectItem() {
    const product = state.produtoDireto;
    if (!product) return;

    const quantity = $('quantidadeDireta').value;
    const supplierId = $('fornecedorDireto').value;
    if (!quantity || Number(quantity) <= 0 || !supplierId) {
      setStatus('Informe quantidade e fornecedor do item.', true);
      return;
    }

    state.linhas.push({
      produtoId: product.id,
      codigo: product.codigo,
      nome: product.nome,
      unidade: product.unidade_medida,
      solicitado: null,
      comprado: null,
      pendente: null,
      quantidade,
      valorUnitario: $('precoDireto').value || '0',
      desconto: $('descontoDireto').value || '0',
      fornecedorId: supplierId
    });

    state.produtoDireto = null;
    $('produtoDiretoSelecionado').textContent = 'Selecione um produto nos resultados.';
    $('btnAdicionarDireta').disabled = true;
    $('quantidadeDireta').value = '';
    $('precoDireto').value = '';
    $('descontoDireto').value = '0';
    $('buscaProdutoDireta').value = '';
    $('resultadosProdutoDireta').replaceChildren();
    renderElaborationLines();
  }

  function applySupplierToAll() {
    const supplierId = $('fornecedorTodos').value;
    if (!supplierId) return;
    document.querySelectorAll('#tbodyElaboracao .fornecedor-linha').forEach((select) => {
      select.value = supplierId;
    });
  }

  function collectOrderItems() {
    const rows = [...$('tbodyElaboracao').querySelectorAll('tr')];
    return rows.map((row, index) => ({
      ...state.linhas[index],
      fornecedorId: row.querySelector('.fornecedor-linha').value,
      quantidade: row.querySelector('.quantidade-linha').value,
      valorUnitario: row.querySelector('.preco-linha').value || '0',
      desconto: row.querySelector('.desconto-linha').value || '0'
    }));
  }

  function findExcessItems(items) {
    if (state.modo !== 'SOLICITACAO') return [];

    const totals = new Map();
    for (const item of items) {
      totals.set(
        item.solicitacaoItemId,
        (totals.get(item.solicitacaoItemId) || 0) + Number(item.quantidade)
      );
    }

    const excessItems = [];
    for (const [requestItemId, total] of totals) {
      const item = state.linhas.find((line) => line.solicitacaoItemId === requestItemId);
      if (item && total > Number(item.pendente)) {
        excessItems.push({
          nome: item.nome,
          quantidade: total - Number(item.pendente),
          unidade: item.unidade
        });
      }
    }
    return excessItems;
  }

  function requestExcessConfirmation(excessItems) {
    if (!excessItems.length) {
      return { confirm: false, justification: '' };
    }

    const summary = excessItems
      .map((item) => `${item.nome}: ${formatQuantity(item.quantidade)} ${formatUnit(item.unidade)}`)
      .join('\n');
    if (!window.confirm(`A compra excede a quantidade ainda solicitada:\n${summary}\n\nDeseja confirmar o excedente?`)) {
      return null;
    }

    const justification = window.prompt('Justifique o excedente (obrigatório):') || '';
    if (justification.trim().length < 5) {
      setStatus('Justificativa do excedente obrigatória.', true);
      return null;
    }
    return { confirm: true, justification };
  }

  async function confirmOrder() {
    if (state.modo === 'DIRETA' && !$('centroDireta').value) {
      setStatus('Selecione o centro de custo.', true);
      return;
    }
    if (!$('condicaoPagamento').value) {
      setStatus('Selecione uma condição de pagamento válida.', true);
      const dlg = $('dialogAvisoOrdem');
      const txt = $('textoAvisoOrdem');
      const btnOk = $('btnFecharAvisoOrdem');
      if (dlg && txt && btnOk) {
        txt.textContent = 'Selecione uma condição de pagamento válida.';
        btnOk.onclick = () => {
          dlg.close();
          $('condicaoPagamento').focus();
        };
        dlg.showModal();
      } else {
        window.alert('Selecione uma condição de pagamento válida.');
        $('condicaoPagamento').focus();
      }
      return;
    }
    if (!state.linhas.length) {
      setStatus('Adicione pelo menos um item à Ordem.', true);
      return;
    }

    const items = collectOrderItems();
    if (items.some((item) => !item.fornecedorId || !item.quantidade || Number(item.quantidade) <= 0)) {
      setStatus('Cada linha precisa de fornecedor e quantidade maior que zero.', true);
      return;
    }

    const excess = requestExcessConfirmation(findExcessItems(items));
    if (!excess) return;

    const body = {
      operacaoId: state.operacaoId,
      solicitacaoId: state.solicitacao?.id || undefined,
      centroCustoId: $('centroDireta').value || undefined,
      itens: items.map((item) => ({
        produtoId: item.produtoId,
        solicitacaoItemId: item.solicitacaoItemId,
        fornecedorId: item.fornecedorId,
        quantidade: item.quantidade,
        valorUnitario: item.valorUnitario,
        desconto: item.desconto,
        justificativaExcedente: excess.justification || undefined
      })),
      frete: $('frete').value || '0',
      outrasDespesas: $('outrasDespesas').value || '0',
      condicaoPagamento: $('condicaoPagamento').value,
      previsaoEntrega: $('previsaoEntrega').value,
      observacoes: $('observacoesOrdem').value,
      confirmarExcedente: excess.confirm,
      justificativaExcedente: excess.justification
    };

    const button = $('btnConfirmarOrdem');
    button.disabled = true;
    try {
      const url = state.modo === 'DIRETA' ? '/api/compras/ordens/direta' : '/api/compras/ordens';
      const response = await api(url, { method: 'POST', body: JSON.stringify(body) });
      const orderNumbers = response.ordens.map((order) => `${order.numero} — ${order.fornecedor}`).join('; ');
      setStatus(`Confirmada(s): ${orderNumbers}`);
      state.operacaoId = crypto.randomUUID();
      state.solicitacao = null;
      state.linhas = [];
      $('painelElaboracao').hidden = true;
      await Promise.all([loadOrders(), loadRequests()]);
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  function createDetailItemRow(item) {
    const row = template('templateItemDetalhe');
    setText(row, 'produto', `${item.codigo_produto} — ${item.nome_produto}`);
    setText(row, 'quantidade', `${formatQuantity(item.quantidade)} ${formatUnit(item.unidade_medida)}`);
    setText(row, 'recebido', formatQuantity(item.quantidade_recebida));
    setText(row, 'preco', formatMoney(item.valor_unitario));
    setText(row, 'total', formatMoney(item.total));
    return row;
  }

  function createReceiptHistoryRow(receipt) {
    const row = template('templateRecebimentoHistorico');
    setText(row, 'data', new Date(receipt.recebido_em).toLocaleString('pt-BR'));
    setText(row, 'documento', receipt.documento_numero || '—');
    setText(row, 'emissao', formatDate(receipt.data_emissao_nf));
    const itensTexto = receipt.itens
      .map((item) => `${item.produto}: ${formatQuantity(item.quantidade)} ${formatUnit(item.unidade)}`)
      .join('\n');
    setText(
      row,
      'itens',
      receipt.deposito_nome ? `${itensTexto}\nDepósito: ${receipt.deposito_nome}` : itensTexto
    );
    setText(
      row,
      'conta',
      `${receipt.conta_pagar_numero || '—'} ${receipt.conta_pagar_status || ''}`.trim()
    );
    setText(
      row,
      'situacao',
      receipt.estornado_em
        ? `Estornado em ${new Date(receipt.estornado_em).toLocaleString('pt-BR')}`
        : 'Ativo'
    );

    const button = row.querySelector('[data-action="estornar"]');
    if (receipt.estornado_em) {
      button.parentElement.textContent = '—';
    } else {
      button.addEventListener('click', () => reverseReceipt(receipt.id));
    }
    return row;
  }

  function createReceiveItemRow(item) {
    const remaining = Math.max(0, item.quantidade - item.quantidade_recebida);
    const row = template('templateLinhaReceber');
    setText(row, 'produto', `${item.codigo_produto} — ${item.nome_produto}`);
    setText(row, 'quantidade', formatQuantity(item.quantidade));
    setText(row, 'recebido', formatQuantity(item.quantidade_recebida));
    setText(row, 'restante', formatQuantity(remaining));

    const input = row.querySelector('[data-action="receber"]');
    input.dataset.receberItem = item.id;
    input.max = remaining;
    input.disabled = remaining <= 0;
    return row;
  }

  function fillOrderDetails(order) {
    const details = template('templateDetalheOrdem');
    setText(details, 'fornecedor', order.fornecedor);
    setText(details, 'centro', order.centro_custo);
    setText(details, 'status', order.status);
    setText(details, 'total', formatMoney(order.total_centavos / 100));
    setText(details, 'comprado-por', order.confirmado_por_nome || order.criado_por_nome || '—');
    setText(details, 'solicitado-por', order.solicitante_nome || 'Sem solicitação vinculada');
    setText(details, 'condicao', order.condicao_pagamento || '—');
    setText(details, 'previsao', order.previsao_entrega || '—');
    setText(details, 'observacoes', order.observacoes || '');

    const itemBody = details.querySelector('[data-section="itens"]');
    if (order.itens.length) {
      itemBody.replaceChildren(...order.itens.map(createDetailItemRow));
    } else {
      showEmptyRow(itemBody, 5, 'Nenhum item nesta Ordem.');
    }

    const receiptsBody = details.querySelector('[data-section="recebimentos"]');
    if (order.recebimentos?.length) {
      receiptsBody.replaceChildren(...order.recebimentos.map(createReceiptHistoryRow));
    } else {
      showEmptyRow(receiptsBody, 7, 'Nenhum recebimento registrado.');
    }

    $('conteudoDetalheOrdem').replaceChildren(details);
  }

  async function openOrder(id) {
    try {
      const response = await api(`/api/compras/ordens/${encodeURIComponent(id)}`);
      state.ordem = response.ordem;
      $('dataEmissaoNF').value = '';
      if ($('depositoRecebimento') && $('depositoRecebimento').options.length <= 1) {
        try {
          const depResp = await api('/api/estoque/depositos?ativos=1');
          (depResp.depositos || []).forEach((d) => {
            const opt = document.createElement('option');
            opt.value = d.id;
            opt.textContent = `${d.codigo} — ${d.nome}`;
            $('depositoRecebimento').append(opt);
          });
        } catch (_) {}
      }
      if ($('tipoDocumentoRecebimento') && $('tipoDocumentoRecebimento').options.length <= 1) {
        try {
          const tdResp = await api('/api/cadastros/tipos-documento?ativos=1');
          (tdResp.tipos || []).forEach((t) => {
            const opt = document.createElement('option');
            opt.value = t.sigla;
            opt.textContent = `${t.sigla} — ${t.nome}`;
            $('tipoDocumentoRecebimento').append(opt);
          });
        } catch (_) {}
      }
      $('tituloDetalhe').textContent = `Ordem de Compra ${response.ordem.numero}`;
      $('subDetalhe').textContent = response.ordem.origem === 'DIRETA'
        ? 'Ordem de Compra Direta'
        : `Solicitação de origem ${response.ordem.solicitacao_numero}`;

      fillOrderDetails(response.ordem);
      const receiptRows = response.ordem.itens.map(createReceiveItemRow);
      $('tbodyRecebimento').replaceChildren(...receiptRows);
      const podeReceber = !['RECEBIDA', 'CANCELADA'].includes(response.ordem.status);
      $('tabBtnReceber').hidden = !podeReceber;
      ativarAbaDetalhe(document.body?.dataset.modoRecebimento === '1' && podeReceber ? 'receber' : 'resumo');
      if ($('painelElaboracao')) $('painelElaboracao').hidden = true;
      $('painelDetalheOrdem').hidden = false;
      $('painelDetalheOrdem').scrollIntoView({ behavior: 'smooth' });
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteOrder(orderId, orderNumber) {
    if (!window.confirm(`A Ordem ${orderNumber} será cancelada e permanecerá no histórico. Deseja continuar?`)) {
      return;
    }

    const justification = window.prompt('Informe a justificativa para excluir a Ordem (mínimo 5 caracteres):') || '';
    if (justification.trim().length < 5) {
      alert('Informe uma justificativa com pelo menos 5 caracteres.');
      return;
    }

    try {
      const response = await api(`/api/compras/ordens/${encodeURIComponent(orderId)}`, {
        method: 'DELETE',
        body: JSON.stringify({ justificativa: justification })
      });
      await Promise.all([loadOrders(), loadRequests()]);
      $('painelDetalheOrdem').hidden = true;
      alert(`Ordem ${response.ordem.numero} cancelada. O histórico e os vínculos foram preservados.`);
    } catch (error) {
      alert(error.message);
    }
  }

  async function registerReceipt() {
    const items = [...$('tbodyRecebimento').querySelectorAll('[data-receber-item]')]
      .filter((input) => Number(input.value) > 0)
      .map((input) => ({
        ordemItemId: input.dataset.receberItem,
        quantidade: input.value
      }));
    if (!items.length) {
      alert('Informe a quantidade recebida em pelo menos um item.');
      return;
    }
    const docTxt = [$('tipoDocumentoRecebimento')?.value, $('documentoRecebimento')?.value?.trim()].filter(Boolean).join(' ') || 'Sem documento';
    const depTxt = $('depositoRecebimento')?.selectedOptions?.[0]?.textContent || 'Depósito padrão';
    if (!window.confirm(`Confirmar o recebimento físico da Ordem ${state.ordem?.numero || ''}?\nDocumento: ${docTxt}\nDepósito: ${depTxt}\nItens: ${items.length}`)) {
      return;
    }

    const invoiceDate = $('dataEmissaoNF').value || null;

    const button = $('btnRegistrarRecebimento');
    button.disabled = true;
    try {
      const response = await api(`/api/compras/ordens/${encodeURIComponent(state.ordem.id)}/recebimentos`, {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: crypto.randomUUID(),
          documentoTipo: $('tipoDocumentoRecebimento').value,
          documentoNumero: $('documentoRecebimento').value,
          dataEmissaoNF: invoiceDate,
          depositoId: $('depositoRecebimento')?.value || null,
          itens: items
        })
      });

      await openOrder(response.ordem.id);
      await loadOrders();
      if (response.contaPagar) {
        const dueDates = response.contaPagar.parcelas
          .map((installment) => `${installment.numero}/${installment.total_parcelas}: ${formatDate(installment.vencimento)}`)
          .join('\n');
        alert(`Recebimento registrado, estoque atualizado e obrigação ${response.contaPagar.numero} criada em Contas a Pagar.\n${dueDates}`);
      } else {
        alert('Recebimento físico registrado e estoque atualizado. Para gerar a obrigação financeira, lance e confira a Nota Fiscal no módulo Contas a Pagar.');
      }
    } catch (error) {
      alert(error.message);
    } finally {
      button.disabled = false;
    }
  }

  async function reverseReceipt(receiptId) {
    const justification = window.prompt('Informe a justificativa do estorno (mínimo 5 caracteres):') || '';
    if (justification.trim().length < 5) return;

    try {
      const response = await api(
        `/api/compras/ordens/${encodeURIComponent(state.ordem.id)}/recebimentos/${encodeURIComponent(receiptId)}/estorno`,
        {
          method: 'POST',
          body: JSON.stringify({
            operacaoId: crypto.randomUUID(),
            justificativa: justification
          })
        }
      );
      await openOrder(response.ordem.id);
      await loadOrders();
      alert('Recebimento estornado. O estoque foi revertido e o título correspondente foi cancelado, quando existente.');
    } catch (error) {
      alert(error.message);
    }
  }

  function prepareEmail() {
    const email = state.ordem?.fornecedor_email || '';
    if (!email) {
      alert('O cadastro deste fornecedor não possui e-mail.');
      return;
    }

    const subject = encodeURIComponent(`Ordem de Compra ${state.ordem.numero}`);
    const body = encodeURIComponent(
      `Olá,\n\nSegue a Ordem de Compra ${state.ordem.numero}, no valor de ${formatMoney(state.ordem.total_centavos / 100)}.\n\nExporte/imprima a Ordem como PDF e anexe a este e-mail antes do envio.\n\nAtenciosamente`
    );
    location.href = `mailto:${encodeURIComponent(email)}?subject=${subject}&body=${body}`;
  }

  $('btnAtualizarOrdens')?.addEventListener('click', loadOrders);
  $('btnAtualizarSolicitacoes')?.addEventListener('click', loadRequests);
  $('filtroOrdem')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') loadOrders();
  });
  function atualizarResumoStatus() {
    const container = $('filtroStatusOrdem');
    if (!container) return;
    const checkboxes = [...container.querySelectorAll('input[type="checkbox"]')];
    const marcados = checkboxes.filter((cb) => cb.checked);
    const resumo = $('filtroStatusBtn');
    if (!resumo) return;
    if (marcados.length === checkboxes.length) resumo.textContent = 'Todos os status';
    else if (marcados.length === 0) resumo.textContent = 'Nenhum selecionado';
    else if (marcados.length === checkboxes.length - 1 && !marcados.some((cb) => cb.value === 'CANCELADA')) {
      resumo.textContent = 'Todos exceto Cancelada';
    } else if (marcados.length === 1) {
      resumo.textContent = marcados[0].parentElement.textContent.trim();
    } else {
      resumo.textContent = `${marcados.length} status selecionados`;
    }
  }

  $('filtroOrigem')?.addEventListener('change', loadOrders);
  $('filtroStatusOrdem')?.addEventListener('change', () => {
    atualizarResumoStatus();
    loadOrders();
  });
  $('filtroStatusOrdem')?.addEventListener('click', (event) => {
    const presetBtn = event.target.closest('[data-status-preset]');
    if (!presetBtn) return;
    const preset = presetBtn.dataset.statusPreset;
    $('filtroStatusOrdem').querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.checked = preset === 'TODOS' ? true : cb.value !== 'CANCELADA';
    });
    atualizarResumoStatus();
    loadOrders();
  });
  document.addEventListener('click', (event) => {
    const dd = $('filtroStatusDropdown');
    if (dd && dd.open && !dd.contains(event.target)) dd.open = false;
  });
  atualizarResumoStatus();
  $('dataEmissaoInicial')?.addEventListener('change', loadOrders);
  $('dataEmissaoFinal')?.addEventListener('change', loadOrders);
  $('btnNovaOrdemDireta')?.addEventListener('click', startDirectOrder);
  $('btnFecharElaboracao')?.addEventListener('click', () => {
    if ($('painelElaboracao')) $('painelElaboracao').hidden = true;
  });
  $('btnCancelarElaboracao')?.addEventListener('click', () => {
    state.solicitacao = null;
    state.linhas = [];
    $('tbodyElaboracao')?.replaceChildren();
    setStatus('statusOrdem', '');
    if ($('painelElaboracao')) $('painelElaboracao').hidden = true;
  });
  $('tbodyElaboracao')?.addEventListener('input', atualizarTotalElaboracao);
  $('frete')?.addEventListener('input', atualizarTotalElaboracao);
  $('outrasDespesas')?.addEventListener('input', atualizarTotalElaboracao);
  $('btnConfirmarOrdem')?.addEventListener('click', confirmOrder);
  $('btnAplicarFornecedorTodos')?.addEventListener('click', applySupplierToAll);
  $('btnBuscarProdutoDireta')?.addEventListener('click', searchDirectProducts);
  $('btnFecharProdutosDireta')?.addEventListener('click', () => {
    $('dialogProdutosDireta')?.close();
  });
  $('buscaProdutoDireta')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchDirectProducts();
    }
  });
  $('btnAdicionarDireta')?.addEventListener('click', addDirectItem);
  function ativarAbaDetalhe(aba) {
    document.querySelectorAll('.tab-detalhe').forEach((btn) => {
      btn.classList.toggle('ativo', btn.dataset.detalheTab === aba);
    });
    const secResumo = $('detalheSecaoResumo');
    const secHist = $('detalheSecaoHistorico');
    if (secResumo) secResumo.hidden = aba !== 'resumo';
    if (secHist) secHist.hidden = aba !== 'historico';
    $('painelReceber').hidden = aba !== 'receber';
  }

  document.querySelectorAll('.tab-detalhe').forEach((btn) => {
    btn.addEventListener('click', () => ativarAbaDetalhe(btn.dataset.detalheTab));
  });
  $('btnPreencherRecebimentoTotal')?.addEventListener('click', () => {
    $('tbodyRecebimento')?.querySelectorAll('[data-receber-item]').forEach((input) => {
      if (!input.disabled && Number(input.max) > 0) input.value = input.max;
    });
  });
  $('btnFecharDetalhe')?.addEventListener('click', () => {
    if ($('painelDetalheOrdem')) $('painelDetalheOrdem').hidden = true;
  });
  $('btnRegistrarRecebimento')?.addEventListener('click', registerReceipt);
  $('btnImprimirOrdem')?.addEventListener('click', () => window.print());
  $('btnEmailOrdem')?.addEventListener('click', prepareEmail);

  if (!token()) {
    location.replace('/login.html');
    return;
  }
  $('condicaoPagamento')?.addEventListener('change', () => {
    if ($('condicaoPagamento').value) localStorage.setItem('compras_ultima_condicao', $('condicaoPagamento').value);
  });
  $('fornecedorTodos')?.addEventListener('change', () => {
    if ($('fornecedorTodos').value) localStorage.setItem('compras_ultimo_fornecedor', $('fornecedorTodos').value);
  });
  loadReferences()
    .then(async () => {
      await Promise.all([loadOrders(), loadRequests()]);
      const solId = new URLSearchParams(window.location.search).get('solicitacaoId');
      if (solId) await openRequest(solId);
    })
    .catch((error) => setStatus(error.message, true));
})();
