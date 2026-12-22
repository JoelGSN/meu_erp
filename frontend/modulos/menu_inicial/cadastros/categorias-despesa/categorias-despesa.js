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
    $('formCatDesp').reset();
    $('catDespId').value = '';
    $('catDespStatus').value = 'ATIVA';
    $('tituloForm').textContent = 'Nova categoria de despesa';
    $('btnCancelar').hidden = true;
  }

  function preencherEdicao(c) {
    $('catDespId').value = c.id;
    $('catDespNome').value = c.nome || '';
    $('catDespCentro').value = c.centro_custo_id || '';
    $('catDespStatus').value = c.status || 'ATIVA';
    $('tituloForm').textContent = `Editar categoria — ${c.nome}`;
    $('btnCancelar').hidden = false;
    setStatus('statusForm', '');
    $('catDespNome').focus();
  }

  function renderTabela() {
    const tbody = $('tbodyCatDesp');
    if (!state.lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.className = 'muted';
      td.textContent = 'Nenhuma categoria cadastrada.';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      return;
    }
    tbody.replaceChildren(...state.lista.map((c) => {
      const tr = document.createElement('tr');
      const inativa = c.status === 'INATIVA';
      [c.nome, c.centro_custo_nome || '—', inativa ? 'Inativa' : 'Ativa'].forEach((val) => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });
      const tdAc = document.createElement('td');
      const box = document.createElement('div');
      box.className = 'acoes-linha';
      const btnEd = document.createElement('button');
      btnEd.type = 'button';
      btnEd.className = 'sec';
      btnEd.dataset.acao = 'editar';
      btnEd.dataset.id = c.id;
      btnEd.textContent = 'Editar';
      const btnSt = document.createElement('button');
      btnSt.type = 'button';
      btnSt.className = 'sec';
      btnSt.dataset.acao = 'status';
      btnSt.dataset.id = c.id;
      btnSt.textContent = inativa ? 'Ativar' : 'Inativar';
      box.append(btnEd, btnSt);
      tdAc.appendChild(box);
      tr.appendChild(tdAc);
      return tr;
    }));
  }

  async function carregar() {
    const [ccResp, catResp] = await Promise.all([
      api('/api/cadastros/centros-custo?status=ATIVA'),
      api('/api/financeiro/contas-pagar/categorias?incluirInativas=1'),
    ]);
    const sel = $('catDespCentro');
    const atual = sel.value;
    sel.replaceChildren(new Option('Selecione...', ''));
    for (const cc of (ccResp.centros || [])) {
      sel.appendChild(new Option(`${cc.codigo} — ${cc.nome}`, cc.id));
    }
    if (atual) sel.value = atual;
    state.lista = catResp.categorias || [];
    renderTabela();
    setStatus('statusLista', `${state.lista.length} categoria(s) carregada(s).`);
  }

  async function salvar(ev) {
    ev.preventDefault();
    const id = $('catDespId').value.trim();
    const payload = {
      nome: $('catDespNome').value.trim(),
      centroCustoId: $('catDespCentro').value,
      status: $('catDespStatus').value,
    };
    $('btnSalvar').disabled = true;
    setStatus('statusForm', 'Salvando categoria...');
    try {
      if (id) {
        await api(`/api/cadastros/categorias-despesa/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Categoria atualizada com sucesso.');
      } else {
        await api('/api/financeiro/contas-pagar/categorias', { method: 'POST', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Categoria cadastrada com sucesso.');
      }
      limparForm();
      await carregar();
    } catch (e) {
      setStatus('statusForm', e.message, true);
    } finally {
      $('btnSalvar').disabled = false;
    }
  }

  async function alternarStatus(c) {
    const status = c.status === 'INATIVA' ? 'ATIVA' : 'INATIVA';
    try {
      await api(`/api/cadastros/categorias-despesa/${encodeURIComponent(c.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      await carregar();
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('formCatDesp').addEventListener('submit', salvar);
    $('btnCancelar').addEventListener('click', () => { limparForm(); setStatus('statusForm', ''); });
    $('tbodyCatDesp').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-acao]');
      if (!btn) return;
      const item = state.lista.find((x) => x.id === btn.dataset.id);
      if (!item) return;
      if (btn.dataset.acao === 'editar') preencherEdicao(item);
      if (btn.dataset.acao === 'status') alternarStatus(item);
    });
    limparForm();
    carregar().catch((e) => setStatus('statusLista', e.message, true));
  });
})();
