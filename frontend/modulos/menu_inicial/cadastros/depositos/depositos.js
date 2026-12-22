(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);
  const state = { lista: [] };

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

  function limparForm() {
    $('formDeposito').reset();
    $('depositoId').value = '';
    $('depositoCodigo').value = 'Automático';
    $('depositoStatus').value = 'ATIVO';
    $('depositoStatus').disabled = true;
    $('tituloForm').textContent = 'Novo depósito';
    $('btnCancelar').hidden = true;
  }

  function preencherEdicao(dep) {
    $('depositoId').value = dep.id;
    $('depositoCodigo').value = dep.codigo;
    $('depositoNome').value = dep.nome;
    $('depositoDescricao').value = dep.descricao || '';
    $('depositoResponsavel').value = dep.responsavel || '';
    $('depositoObservacoes').value = dep.observacoes || '';
    $('depositoStatus').value = dep.status;
    $('depositoStatus').disabled = false;
    $('tituloForm').textContent = `Editar depósito — ${dep.codigo}`;
    $('btnCancelar').hidden = false;
    setStatus('statusForm', '');
    $('depositoNome').focus();
  }

  function renderTabela() {
    const tbody = $('tbodyDepositos');
    if (!state.lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'muted';
      td.textContent = 'Nenhum depósito encontrado.';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      return;
    }
    tbody.replaceChildren(...state.lista.map((dep) => {
      const tr = document.createElement('tr');
      const inativo = dep.status === 'INATIVO';
      [dep.codigo, dep.nome, dep.descricao || '—', dep.responsavel || '—', inativo ? 'Inativo' : 'Ativo'].forEach((val) => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });
      const tdAc = document.createElement('td');
      const box = document.createElement('div');
      box.className = 'acoes-linha';
      [['editar', 'Editar'], ['status', inativo ? 'Ativar' : 'Inativar'], ['excluir', 'Excluir']].forEach(([acao, txt]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sec';
        btn.dataset.acao = acao;
        btn.dataset.id = dep.id;
        btn.textContent = txt;
        box.appendChild(btn);
      });
      tdAc.appendChild(box);
      tr.appendChild(tdAc);
      return tr;
    }));
  }

  async function carregar() {
    const params = new URLSearchParams();
    const q = $('filtroBusca').value.trim();
    if (q) params.set('q', q);
    if ($('filtroAtivos').value === 'ATIVOS') params.set('ativos', '1');
    setStatus('statusLista', 'Carregando depósitos...');
    const data = await api(`/api/estoque/depositos?${params}`);
    state.lista = data.depositos || [];
    renderTabela();
    setStatus('statusLista', `${state.lista.length} depósito(s) encontrado(s).`);
  }

  async function salvar(ev) {
    ev.preventDefault();
    const id = $('depositoId').value.trim();
    const payload = {
      nome: $('depositoNome').value.trim(),
      descricao: $('depositoDescricao').value.trim(),
      responsavel: $('depositoResponsavel').value.trim(),
      observacoes: $('depositoObservacoes').value.trim(),
      status: $('depositoStatus').value,
    };
    const btn = $('btnSalvar');
    btn.disabled = true;
    setStatus('statusForm', 'Salvando depósito...');
    try {
      if (id) {
        await api(`/api/estoque/depositos/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Depósito atualizado com sucesso.');
      } else {
        await api('/api/estoque/depositos', { method: 'POST', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Depósito cadastrado com sucesso.');
      }
      limparForm();
      await carregar();
    } catch (e) {
      setStatus('statusForm', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function alternarStatus(dep) {
    const novoStatus = dep.status === 'ATIVO' ? 'INATIVO' : 'ATIVO';
    if (!window.confirm(`Deseja ${novoStatus === 'INATIVO' ? 'inativar' : 'ativar'} o depósito "${dep.nome}"?`)) return;
    try {
      await api(`/api/estoque/depositos/${encodeURIComponent(dep.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          nome: dep.nome,
          descricao: dep.descricao || '',
          responsavel: dep.responsavel || '',
          observacoes: dep.observacoes || '',
          status: novoStatus,
        }),
      });
      setStatus('statusLista', `Depósito ${novoStatus === 'INATIVO' ? 'inativado' : 'ativado'} com sucesso.`);
      await carregar();
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
  }

  async function excluir(dep) {
    if (!window.confirm(`Deseja excluir o depósito "${dep.nome}"? Depósitos com movimentações não podem ser excluídos.`)) return;
    try {
      await api(`/api/estoque/depositos/${encodeURIComponent(dep.id)}`, { method: 'DELETE' });
      setStatus('statusLista', 'Depósito excluído com sucesso.');
      if ($('depositoId').value === dep.id) limparForm();
      await carregar();
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    limparForm();
    try {
      await api('/api/auth/me');
      await carregar();
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
    $('formDeposito').addEventListener('submit', salvar);
    $('btnCancelar').addEventListener('click', limparForm);
    $('btnFiltrar').addEventListener('click', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroAtivos').addEventListener('change', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroBusca').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('btnFiltrar').click(); } });
    $('tbodyDepositos').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-acao]');
      if (!btn) return;
      const dep = state.lista.find((d) => d.id === btn.dataset.id);
      if (!dep) return;
      if (btn.dataset.acao === 'editar') preencherEdicao(dep);
      else if (btn.dataset.acao === 'status') alternarStatus(dep);
      else if (btn.dataset.acao === 'excluir') excluir(dep);
    });
  });
})();
