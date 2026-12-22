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
    $('formMotivo').reset();
    $('motivoId').value = '';
    $('motivoCodigo').value = 'Automático';
    $('motivoStatus').value = 'ATIVO';
    $('tituloForm').textContent = 'Novo motivo';
    $('btnCancelar').hidden = true;
  }

  function preencherEdicao(m) {
    $('motivoId').value = m.id;
    $('motivoCodigo').value = m.codigo;
    $('motivoTipo').value = m.tipo;
    $('motivoDescricao').value = m.descricao;
    $('motivoStatus').value = m.status;
    $('tituloForm').textContent = `Editar motivo — ${m.codigo}`;
    $('btnCancelar').hidden = false;
    setStatus('statusForm', '');
    $('motivoDescricao').focus();
  }

  function renderTabela() {
    const tbody = $('tbodyMotivos');
    if (!state.lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'muted';
      td.textContent = 'Nenhum motivo encontrado.';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      return;
    }
    const labels = { ENTRADA: 'Entrada', SAIDA: 'Saída', AJUSTE: 'Ajuste' };
    tbody.replaceChildren(...state.lista.map((m) => {
      const tr = document.createElement('tr');
      const inativo = m.status === 'INATIVO';
      [m.codigo, m.descricao, labels[m.tipo] || m.tipo, inativo ? 'Inativo' : 'Ativo'].forEach((val) => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });
      const tdAc = document.createElement('td');
      const box = document.createElement('div');
      box.className = 'acoes-linha';
      [['editar', 'Editar'], ['status', inativo ? 'Ativar' : 'Inativar']].forEach(([acao, txt]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sec';
        btn.dataset.acao = acao;
        btn.dataset.id = m.id;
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
    if ($('filtroTipo').value !== 'TODOS') params.set('tipo', $('filtroTipo').value);
    if ($('filtroAtivos').value === 'ATIVOS') params.set('ativos', '1');
    setStatus('statusLista', 'Carregando motivos...');
    const data = await api(`/api/cadastros/motivos-estoque?${params}`);
    state.lista = data.motivos || [];
    renderTabela();
    setStatus('statusLista', `${state.lista.length} motivo(s) encontrado(s).`);
  }

  async function salvar(ev) {
    ev.preventDefault();
    const id = $('motivoId').value.trim();
    const payload = {
      tipo: $('motivoTipo').value,
      descricao: $('motivoDescricao').value.trim(),
      status: $('motivoStatus').value,
    };
    const btn = $('btnSalvar');
    btn.disabled = true;
    setStatus('statusForm', 'Salvando motivo...');
    try {
      if (id) {
        await api(`/api/cadastros/motivos-estoque/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Motivo atualizado com sucesso.');
      } else {
        await api('/api/cadastros/motivos-estoque', { method: 'POST', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Motivo cadastrado com sucesso.');
      }
      limparForm();
      await carregar();
    } catch (e) {
      setStatus('statusForm', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function alternarStatus(m) {
    const novoStatus = m.status === 'ATIVO' ? 'INATIVO' : 'ATIVO';
    try {
      await api(`/api/cadastros/motivos-estoque/${encodeURIComponent(m.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ tipo: m.tipo, descricao: m.descricao, status: novoStatus }),
      });
      setStatus('statusLista', `Motivo ${novoStatus === 'INATIVO' ? 'inativado' : 'ativado'}.`);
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
    $('formMotivo').addEventListener('submit', salvar);
    $('btnCancelar').addEventListener('click', limparForm);
    $('btnFiltrar').addEventListener('click', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroTipo').addEventListener('change', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroAtivos').addEventListener('change', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroBusca').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('btnFiltrar').click(); } });
    $('tbodyMotivos').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-acao]');
      if (!btn) return;
      const m = state.lista.find((item) => item.id === btn.dataset.id);
      if (!m) return;
      if (btn.dataset.acao === 'editar') preencherEdicao(m);
      else if (btn.dataset.acao === 'status') alternarStatus(m);
    });
  });
})();
