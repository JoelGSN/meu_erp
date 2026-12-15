(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);
  const state = { lista: [], produtosAtivos: [], todosParametros: [] };
  const fmt = (v) => v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 6 });

  function setStatus(id, msg, erro) {
    const el = $(id);
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('erro', Boolean(erro));
  }

  async function api(url, options) {
    const headers = { 'Content-Type': 'application/json', ...(options?.headers || {}) };
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    if (token) headers['x-session-token'] = token;
    const resp = await fetch(url, { ...(options || {}), headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || 'Erro na operação.');
    return data;
  }

  function renderSelectProdutos(produtoEdicao = null) {
    const prodSelect = $('paramProduto');
    if (!prodSelect) return;
    while (prodSelect.options.length > 1) prodSelect.remove(1);
    if (produtoEdicao) {
      const opt = document.createElement('option');
      opt.value = produtoEdicao.produtoId;
      opt.textContent = `${produtoEdicao.produtoCodigo} — ${produtoEdicao.produtoNome} (${produtoEdicao.unidadeMedida})`;
      prodSelect.append(opt);
      prodSelect.value = produtoEdicao.produtoId;
      return;
    }
    const comParametro = new Set(state.todosParametros.map((item) => item.produtoId));
    state.produtosAtivos
      .filter((p) => !comParametro.has(p.id))
      .forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `${p.codigo} — ${p.nome} (${p.unidadeMedida})`;
        prodSelect.append(opt);
      });
  }

  function limparForm() {
    $('formParametro').reset();
    $('parametroId').value = '';
    renderSelectProdutos();
    $('paramProduto').disabled = false;
    $('paramDeposito').disabled = false;
    $('paramMinimo').value = '0';
    $('paramPonto').value = '0';
    $('paramMaximo').value = '';
    $('paramStatus').value = 'ATIVO';
    $('tituloForm').textContent = 'Novo parâmetro';
    $('btnCancelar').hidden = true;
  }

  function preencherEdicao(p) {
    $('parametroId').value = p.id;
    renderSelectProdutos(p);
    $('paramDeposito').value = p.depositoId;
    $('paramProduto').disabled = true;
    $('paramDeposito').disabled = true;
    $('paramMinimo').value = p.estoqueMinimo;
    $('paramPonto').value = p.pontoReposicao;
    $('paramMaximo').value = p.estoqueMaximo === null ? '' : p.estoqueMaximo;
    $('paramStatus').value = p.status;
    $('tituloForm').textContent = `Editar parâmetro — ${p.produtoCodigo} (${p.depositoNome})`;
    $('btnCancelar').hidden = false;
    setStatus('statusForm', '');
    $('paramMinimo').focus();
  }

  function renderTabela() {
    const tbody = $('tbodyParametros');
    if (!state.lista.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">Nenhum parâmetro encontrado.</td></tr>';
      return;
    }
    tbody.replaceChildren(...state.lista.map((p) => {
      const tr = document.createElement('tr');
      const inativo = p.status === 'INATIVO';
      tr.innerHTML = `
        <td></td><td></td><td></td><td></td><td></td><td></td>
        <td><div class="acoes-linha">
          <button type="button" class="sec" data-acao="editar">Editar</button>
          <button type="button" class="sec" data-acao="excluir">Excluir</button>
        </div></td>
      `;
      tr.children[0].textContent = `${p.produtoCodigo} — ${p.produtoNome} (${p.unidadeMedida})`;
      tr.children[1].textContent = `${p.depositoCodigo} — ${p.depositoNome}`;
      tr.children[2].textContent = fmt(p.estoqueMinimo);
      tr.children[3].textContent = fmt(p.pontoReposicao);
      tr.children[4].textContent = fmt(p.estoqueMaximo);
      tr.children[5].textContent = inativo ? 'Inativo' : 'Ativo';
      tr.querySelectorAll('button').forEach((b) => { b.dataset.id = p.id; });
      return tr;
    }));
  }

  async function carregarAuxiliares() {
    const [prodResp, depResp, paramResp] = await Promise.all([
      api('/api/cadastros/produtos?status=ATIVO&limite=200'),
      api('/api/estoque/depositos?ativos=1'),
      api('/api/cadastros/parametros-estoque'),
    ]);
    state.produtosAtivos = prodResp.produtos || [];
    state.todosParametros = paramResp.parametros || [];
    renderSelectProdutos();
    const depSelect = $('paramDeposito');
    const filtroDep = $('filtroDeposito');
    (depResp.depositos || []).forEach((d) => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = `${d.codigo} — ${d.nome}`;
      depSelect.append(opt.cloneNode(true));
      filtroDep.append(opt);
    });
  }

  async function carregar() {
    const params = new URLSearchParams();
    const q = $('filtroBusca').value.trim();
    if (q) params.set('q', q);
    if ($('filtroDeposito').value) params.set('depositoId', $('filtroDeposito').value);
    if ($('filtroStatus').value !== 'TODOS') params.set('status', $('filtroStatus').value);
    setStatus('statusLista', 'Carregando parâmetros...');
    const data = await api(`/api/cadastros/parametros-estoque?${params}`);
    state.lista = data.parametros || [];
    renderTabela();
    setStatus('statusLista', `${state.lista.length} parâmetro(s) encontrado(s).`);
  }

  async function salvar(ev) {
    ev.preventDefault();
    const id = $('parametroId').value.trim();
    const payload = {
      produtoId: $('paramProduto').value,
      depositoId: $('paramDeposito').value,
      estoqueMinimo: $('paramMinimo').value,
      pontoReposicao: $('paramPonto').value,
      estoqueMaximo: $('paramMaximo').value.trim() === '' ? null : $('paramMaximo').value,
      status: $('paramStatus').value,
    };
    const btn = $('btnSalvar');
    btn.disabled = true;
    setStatus('statusForm', 'Salvando parâmetro...');
    try {
      if (id) {
        await api(`/api/cadastros/parametros-estoque/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Parâmetro atualizado com sucesso.');
      } else {
        await api('/api/cadastros/parametros-estoque', { method: 'POST', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Parâmetro cadastrado com sucesso.');
      }
      const allResp = await api('/api/cadastros/parametros-estoque');
      state.todosParametros = allResp.parametros || [];
      limparForm();
      await carregar();
    } catch (e) {
      setStatus('statusForm', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function excluir(p) {
    if (!window.confirm(`Deseja excluir o parâmetro de "${p.produtoNome}" no depósito "${p.depositoNome}"?`)) return;
    try {
      await api(`/api/cadastros/parametros-estoque/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      const allResp = await api('/api/cadastros/parametros-estoque');
      state.todosParametros = allResp.parametros || [];
      renderSelectProdutos();
      setStatus('statusLista', 'Parâmetro excluído com sucesso.');
      if ($('parametroId').value === p.id) limparForm();
      await carregar();
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    limparForm();
    try {
      await api('/api/auth/me');
      await carregarAuxiliares();
      await carregar();
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
    $('formParametro').addEventListener('submit', salvar);
    $('btnCancelar').addEventListener('click', limparForm);
    $('btnFiltrar').addEventListener('click', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroDeposito').addEventListener('change', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroStatus').addEventListener('change', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroBusca').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('btnFiltrar').click(); } });
    $('tbodyParametros').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-acao]');
      if (!btn) return;
      const p = state.lista.find((item) => item.id === btn.dataset.id);
      if (!p) return;
      if (btn.dataset.acao === 'editar') preencherEdicao(p);
      else if (btn.dataset.acao === 'excluir') excluir(p);
    });
  });
})();
