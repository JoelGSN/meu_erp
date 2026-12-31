(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);
  const token = () => sessionStorage.getItem(TOKEN_KEY) || '';

  function novoUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  const state = { produto: null, itens: [], operacaoId: novoUuid() };

  function cloneTemplate(id) {
    return $(id).content.cloneNode(true);
  }

  function setText(root, field, value) {
    root.querySelector(`[data-field="${field}"]`).textContent = value ?? '';
  }

  function setStatus(message, isError = false) {
    $('statusSolicitacao').textContent = message || '';
    $('statusSolicitacao').classList.toggle('erro', isError);
  }

  function parseQuantidade(valor) {
    const num = Number(String(valor ?? '').trim().replace(',', '.'));
    return Number.isFinite(num) ? num : NaN;
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': token(),
        ...(options.headers || {}),
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.error || 'Falha na solicitação.');
    return data;
  }

  function formatUnit(unit) {
    const units = {
      UN: 'UN', KG: 'KG', G: 'G', LT: 'L', ML: 'mL', MT: 'm',
      M2: 'm²', M3: 'm³', CX: 'CX', PCT: 'PCT', FD: 'FD',
      PAR: 'PAR', RL: 'RL', SC: 'SC',
    };
    return units[unit] || unit;
  }

  async function loadCenters() {
    const response = await api('/api/compras/centros-custo');
    const options = [cloneTemplate('templateOpcaoCentro')];
    options[0].querySelector('option').value = '';
    options[0].querySelector('option').textContent = 'Selecione';

    for (const center of response.centros) {
      const option = cloneTemplate('templateOpcaoCentro');
      const element = option.querySelector('option');
      element.value = center.id;
      element.textContent = `${center.codigo} — ${center.nome}`;
      options.push(option);
    }
    $('centroCusto').replaceChildren(...options);
    const salvo = localStorage.getItem('compras_ultimo_centro_custo') || '';
    if (salvo && response.centros.some((c) => c.id === salvo)) {
      $('centroCusto').value = salvo;
    } else if (response.centros.length === 1) {
      $('centroCusto').value = response.centros[0].id;
    }
    $('centroCusto').addEventListener('change', () => {
      if ($('centroCusto').value) localStorage.setItem('compras_ultimo_centro_custo', $('centroCusto').value);
    });
  }

  function createProductResult(product) {
    const result = cloneTemplate('templateProduto');
    const detalhes = [
      product.marca || '',
      product.modelo || '',
      product.descricao || '',
      formatUnit(product.unidade_medida),
      `Estoque: ${Number(product.estoque_atual || 0).toLocaleString('pt-BR', { maximumFractionDigits: 6 })}`,
    ].filter(Boolean).join(' · ');
    setText(result, 'nome', `${product.codigo} — ${product.nome}`);
    setText(result, 'descricao', detalhes);
    result.querySelector('[data-action="selecionar"]').addEventListener('click', () => {
      $('dialogProdutos').close();
      selectProduct(product);
    });
    return result;
  }

  async function searchProducts() {
    const query = $('buscarProduto').value.trim();
    try {
      const response = await api(`/api/compras/produtos?q=${encodeURIComponent(query)}`);
      if (query && response.produtos.length === 1) {
        selectProduct(response.produtos[0]);
        return;
      }
      const results = $('resultadosProdutos');
      if (response.produtos.length) {
        results.replaceChildren(...response.produtos.map(createProductResult));
      } else {
        results.replaceChildren(cloneTemplate('templateProdutosVazios'));
      }
      $('dialogProdutos').showModal();
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  function selectProduct(product) {
    state.produto = product;
    const estoqueTxt = Number(product.estoque_atual || 0).toLocaleString('pt-BR', { maximumFractionDigits: 6 });
    $('produtoSelecionado').textContent =
      `${product.codigo} — ${product.nome} (${formatUnit(product.unidade_medida)}) · Estoque atual: ${estoqueTxt}`;
    if (!$('quantidadeProduto').value || Number($('quantidadeProduto').value) <= 0) {
      $('quantidadeProduto').value = '1';
    }
    $('quantidadeProduto').focus();
    $('quantidadeProduto').select();
    setStatus('');
  }

  function createCartRow(item, index) {
    const row = cloneTemplate('templateItemCarrinho');
    setText(row, 'codigo', item.codigo);
    setText(row, 'nome', item.nome);
    setText(row, 'unidade', formatUnit(item.unidade));

    const inputQtd = row.querySelector('.qtd-carrinho');
    inputQtd.value = item.quantidade;
    inputQtd.addEventListener('change', () => {
      const val = parseQuantidade(inputQtd.value);
      if (!val || val <= 0) {
        inputQtd.value = item.quantidade;
        setStatus('A quantidade no carrinho deve ser maior que zero.', true);
        return;
      }
      state.itens[index].quantidade = String(val);
      setStatus('');
    });

    const inputObs = row.querySelector('.obs-carrinho');
    inputObs.value = item.observacoes || '';
    inputObs.addEventListener('change', () => {
      state.itens[index].observacoes = inputObs.value.trim();
    });

    row.querySelector('[data-action="remover"]').addEventListener('click', () => {
      state.itens.splice(index, 1);
      renderCart();
    });
    return row;
  }

  function renderCart() {
    const tableBody = $('itensCarrinho');
    const resumo = $('resumoCarrinho');
    const btnLimpar = $('btnLimparCarrinho');
    if (resumo) {
      resumo.textContent = state.itens.length ? `(${state.itens.length} ${state.itens.length === 1 ? 'item' : 'itens'})` : '';
    }
    if (btnLimpar) btnLimpar.hidden = !state.itens.length;

    if (!state.itens.length) {
      tableBody.replaceChildren(cloneTemplate('templateCarrinhoVazio'));
      return;
    }
    tableBody.replaceChildren(...state.itens.map(createCartRow));
  }

  function addItem() {
    if (!state.produto) {
      setStatus('Pesquise e selecione um produto antes de adicionar ao carrinho.', true);
      $('buscarProduto').focus();
      return;
    }
    const qtdNum = parseQuantidade($('quantidadeProduto').value);
    if (!qtdNum || qtdNum <= 0) {
      setStatus('Informe uma quantidade maior que zero.', true);
      $('quantidadeProduto').focus();
      return;
    }

    const obs = $('observacaoItem').value.trim();
    const existente = state.itens.find((it) => it.produtoId === state.produto.id);
    if (existente) {
      const novaQtd = Number(existente.quantidade) + qtdNum;
      existente.quantidade = String(Number(novaQtd.toFixed(6)));
      if (obs) existente.observacoes = existente.observacoes ? `${existente.observacoes}; ${obs}` : obs;
      setStatus(`Quantidade de "${state.produto.nome}" somada no carrinho (${existente.quantidade}).`);
    } else {
      state.itens.push({
        produtoId: state.produto.id,
        codigo: state.produto.codigo,
        nome: state.produto.nome,
        unidade: state.produto.unidade_medida,
        quantidade: String(qtdNum),
        observacoes: obs,
      });
      setStatus(`"${state.produto.nome}" adicionado ao carrinho.`);
    }

    state.produto = null;
    $('produtoSelecionado').textContent = 'Selecione um produto nos resultados.';
    $('quantidadeProduto').value = '1';
    $('observacaoItem').value = '';
    $('resultadosProdutos').replaceChildren();
    $('buscarProduto').value = '';
    renderCart();
    $('buscarProduto').focus();
  }

  async function submitRequest() {
    if (!$('centroCusto').value) {
      setStatus('Selecione o centro de custo.', true);
      $('centroCusto').focus();
      return;
    }
    if (!$('justificativa').value.trim()) {
      setStatus('Informe a justificativa da compra.', true);
      $('justificativa').focus();
      return;
    }
    if (!state.itens.length) {
      setStatus('Adicione ao menos um produto ao carrinho.', true);
      $('buscarProduto').focus();
      return;
    }

    const button = $('btnFinalizarSolicitacao');
    button.disabled = true;
    try {
      const response = await api('/api/compras/solicitacoes', {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: state.operacaoId,
          centroCustoId: $('centroCusto').value,
          justificativa: $('justificativa').value,
          prioridade: $('prioridade').value,
          observacoes: $('observacoesSolicitacao').value,
          itens: state.itens.map(({ produtoId, quantidade, observacoes }) => ({
            produtoId,
            quantidade,
            observacoes,
          })),
        }),
      });

      if ($('centroCusto').value) localStorage.setItem('compras_ultimo_centro_custo', $('centroCusto').value);
      const stEl = $('statusSolicitacao');
      if (stEl) {
        stEl.replaceChildren();
        stEl.classList.remove('erro');
        stEl.append(`Solicitação ${response.solicitacao.numero} finalizada e enviada à fila de Compras. `);
        const link = document.createElement('a');
        link.href = `/ordens-compra.html?solicitacaoId=${encodeURIComponent(response.solicitacao.id)}`;
        link.textContent = 'Elaborar Ordem de Compra agora →';
        link.style.fontWeight = '700';
        link.style.textDecoration = 'underline';
        stEl.appendChild(link);
      }
      state.itens = [];
      state.operacaoId = novoUuid();
      renderCart();
      $('justificativa').value = '';
      $('observacoesSolicitacao').value = '';
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  $('btnBuscarProduto').addEventListener('click', searchProducts);
  $('buscarProduto').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchProducts();
    }
  });
  $('quantidadeProduto').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addItem();
    }
  });
  $('observacaoItem').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addItem();
    }
  });
  $('btnFecharProdutos').addEventListener('click', () => $('dialogProdutos').close());
  $('btnAdicionarItem').addEventListener('click', addItem);
  $('btnLimparCarrinho').addEventListener('click', () => {
    if (!state.itens.length || !window.confirm('Deseja limpar todos os itens do carrinho?')) return;
    state.itens = [];
    renderCart();
    setStatus('Carrinho limpo.');
  });
  $('btnFinalizarSolicitacao').addEventListener('click', submitRequest);

  async function loadLowStockProducts() {
    const painel = $('painelReposicao');
    const tbody = $('tbodyReposicao');
    if (!painel || !tbody) return;
    try {
      const resp = await api('/api/compras/produtos-reposicao');
      const lista = resp.produtos || [];
      if (!lista.length) {
        painel.hidden = true;
        return;
      }
      const fmt = (v) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 6 });
      tbody.replaceChildren(...lista.map((p) => {
        const tr = document.createElement('tr');
        tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td><button type="button" class="sec">Selecionar</button></td>';
        tr.children[0].textContent = `${p.codigo} — ${p.nome}`;
        tr.children[1].textContent = p.deposito;
        tr.children[2].textContent = `${fmt(p.estoque_atual)} ${formatUnit(p.unidade_medida)}`;
        tr.children[3].textContent = `${fmt(p.estoque_minimo)} / ${fmt(p.ponto_reposicao)}`;
        const sit = p.situacao === 'ABAIXO_MINIMO' ? 'Abaixo do mínimo' : 'Ponto de reposição';
        tr.children[4].textContent = sit;
        tr.children[4].className = p.situacao === 'ABAIXO_MINIMO' ? 'sit-baixo' : 'sit-ponto';
        tr.querySelector('button').addEventListener('click', () => {
          selectProduct(p);
          if (p.sugestao_compra > 0) $('quantidadeProduto').value = String(p.sugestao_compra);
          $('quantidadeProduto').focus();
        });
        return tr;
      }));
      const adicionarTodosReposicao = () => {
        let adicionados = 0;
        for (const p of lista) {
          const qtd = Number(p.sugestao_compra) > 0 ? Number(p.sugestao_compra) : 1;
          const existente = state.itens.find((it) => it.produtoId === p.id);
          if (existente) {
            existente.quantidade = String(Number((Number(existente.quantidade) + qtd).toFixed(6)));
          } else {
            state.itens.push({
              produtoId: p.id,
              codigo: p.codigo,
              nome: p.nome,
              unidade_medida: p.unidade_medida,
              quantidade: String(Number(qtd.toFixed(6))),
              observacoes: `Reposição (${p.deposito || 'Estoque'})`,
            });
          }
          adicionados += 1;
        }
        renderCart();
        if ($('justificativa') && !$('justificativa').value.trim()) {
          $('justificativa').value = 'Reposição de produtos abaixo do estoque mínimo / ponto de reposição.';
        }
        setStatus(`${adicionados} item(ns) de reposição adicionados ao carrinho.`);
      };

      const btnTodos = $('btnAdicionarTodosReposicao');
      if (btnTodos) btnTodos.onclick = adicionarTodosReposicao;
      const btnAuto = $('btnGerarReposicaoAuto');
      if (btnAuto && !btnAuto.__bound) {
        btnAuto.__bound = true;
        btnAuto.addEventListener('click', async () => {
          btnAuto.disabled = true;
          try {
            const respAuto = await api('/api/compras/solicitacoes/gerar-reposicao', {
              method: 'POST',
              body: JSON.stringify({ centroCustoId: $('centroCusto')?.value || undefined }),
            });
            const msg = `Solicitação ${respAuto.solicitacao?.numero || ''} gerada automaticamente com ${respAuto.qtdItens || 0} item(ns)!`;
            setStatus(msg);
            window.erpToast?.(msg, 'sucesso');
          } catch (e) {
            setStatus(e.message, true);
            window.erpToast?.(e.message, 'erro');
          } finally {
            btnAuto.disabled = false;
          }
        });
      }

      painel.hidden = false;
      if (new URLSearchParams(window.location.search).get('reposicao') === '1') {
        adicionarTodosReposicao();
      }
    } catch (_) {
      painel.hidden = true;
    }
  }

  if (!token()) {
    location.replace('/login.html');
    return;
  }
  Promise.all([loadCenters(), loadLowStockProducts()]).catch((error) => setStatus(error.message, true));
})();
