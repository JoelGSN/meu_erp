(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);
  const state = { lista: [] };
  const LABELS_CAT = {
    FISCAL: 'Fiscal',
    TRIBUTARIO: 'Tributário / Guia',
    FINANCEIRO: 'Financeiro',
    COMERCIAL: 'Comercial',
    OUTRO: 'Outro',
  };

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
    $('formTipoDoc').reset();
    $('tipoDocId').value = '';
    $('tipoDocCodigo').value = 'Automático';
    $('tipoDocCategoria').value = 'FISCAL';
    $('tipoDocExigeChave').value = '0';
    $('tipoDocExigeNumero').value = '1';
    $('tipoDocStatus').value = 'ATIVO';
    $('tituloForm').textContent = 'Novo tipo de documento';
    $('btnCancelar').hidden = true;
  }

  function preencherEdicao(t) {
    $('tipoDocId').value = t.id;
    $('tipoDocCodigo').value = t.codigoFormatado || t.codigo;
    $('tipoDocSigla').value = t.sigla || '';
    $('tipoDocNome').value = t.nome || '';
    $('tipoDocCategoria').value = t.categoria || 'FISCAL';
    $('tipoDocModelo').value = t.modeloFiscal || '';
    $('tipoDocExigeChave').value = t.exigeChaveAcesso ? '1' : '0';
    $('tipoDocExigeNumero').value = t.exigeNumero ? '1' : '0';
    $('tipoDocDescricao').value = t.descricao || '';
    $('tipoDocStatus').value = t.status || 'ATIVO';
    $('tituloForm').textContent = `Editar tipo de documento — ${t.codigoFormatado || t.sigla}`;
    $('btnCancelar').hidden = false;
    setStatus('statusForm', '');
    $('tipoDocSigla').focus();
  }

  function renderTabela() {
    const tbody = $('tbodyTiposDoc');
    if (!state.lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 9;
      td.className = 'muted';
      td.textContent = 'Nenhum tipo de documento encontrado.';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      return;
    }
    tbody.replaceChildren(...state.lista.map((t) => {
      const tr = document.createElement('tr');
      const inativo = t.status === 'INATIVO';
      const tdCod = document.createElement('td');
      tdCod.textContent = t.codigoFormatado || t.codigo;
      const tdSigla = document.createElement('td');
      const st = document.createElement('strong');
      st.textContent = t.sigla;
      tdSigla.appendChild(st);
      const tdNome = document.createElement('td');
      tdNome.textContent = t.nome;
      const tdCat = document.createElement('td');
      const spCat = document.createElement('span');
      spCat.className = 'badge-cat';
      spCat.textContent = LABELS_CAT[t.categoria] || t.categoria;
      tdCat.appendChild(spCat);
      tr.append(tdCod, tdSigla, tdNome, tdCat);
      [t.modeloFiscal || '—', t.exigeChaveAcesso ? 'Sim' : 'Não', t.exigeNumero ? 'Sim' : 'Não', inativo ? 'Inativo' : 'Ativo'].forEach((val) => {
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
        btn.dataset.id = t.id;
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
    if ($('filtroCategoria').value !== 'TODOS') params.set('categoria', $('filtroCategoria').value);
    if ($('filtroAtivos').value === 'ATIVOS') params.set('ativos', '1');
    setStatus('statusLista', 'Carregando tipos de documento...');
    const data = await api(`/api/cadastros/tipos-documento?${params}`);
    state.lista = data.tipos || [];
    renderTabela();
    setStatus('statusLista', `${state.lista.length} tipo(s) de documento encontrado(s).`);
  }

  async function salvar(ev) {
    ev.preventDefault();
    const id = $('tipoDocId').value.trim();
    const payload = {
      sigla: $('tipoDocSigla').value.trim(),
      nome: $('tipoDocNome').value.trim(),
      categoria: $('tipoDocCategoria').value,
      modeloFiscal: $('tipoDocModelo').value.trim(),
      exigeChaveAcesso: $('tipoDocExigeChave').value === '1',
      exigeNumero: $('tipoDocExigeNumero').value === '1',
      descricao: $('tipoDocDescricao').value.trim(),
      status: $('tipoDocStatus').value,
    };
    const btn = $('btnSalvar');
    btn.disabled = true;
    setStatus('statusForm', 'Salvando tipo de documento...');
    try {
      if (id) {
        await api(`/api/cadastros/tipos-documento/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Tipo de documento atualizado com sucesso.');
      } else {
        await api('/api/cadastros/tipos-documento', { method: 'POST', body: JSON.stringify(payload) });
        setStatus('statusForm', 'Tipo de documento cadastrado com sucesso.');
      }
      limparForm();
      await carregar();
    } catch (e) {
      setStatus('statusForm', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function alternarStatus(t) {
    const novoStatus = t.status === 'INATIVO' ? 'ATIVO' : 'INATIVO';
    try {
      await api(`/api/cadastros/tipos-documento/${encodeURIComponent(t.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ status: novoStatus }),
      });
      await carregar();
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
  }

  function init() {
    $('formTipoDoc').addEventListener('submit', salvar);
    $('btnCancelar').addEventListener('click', () => {
      limparForm();
      setStatus('statusForm', '');
    });
    $('btnFiltrar').addEventListener('click', () => carregar().catch((e) => setStatus('statusLista', e.message, true)));
    $('filtroBusca').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        carregar().catch((err) => setStatus('statusLista', err.message, true));
      }
    });
    $('tbodyTiposDoc').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-acao]');
      if (!btn) return;
      const item = state.lista.find((x) => x.id === btn.dataset.id);
      if (!item) return;
      if (btn.dataset.acao === 'editar') preencherEdicao(item);
      if (btn.dataset.acao === 'status') alternarStatus(item);
    });
    limparForm();
    carregar().catch((e) => setStatus('statusLista', e.message, true));
  }

  document.addEventListener('DOMContentLoaded', init);
})();
