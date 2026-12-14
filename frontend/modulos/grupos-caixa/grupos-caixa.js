const CHAVE_SESSAO = 'api_banco_sessao_token';

function el(id) { return document.getElementById(id); }
function getSessaoToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal() {
  try { sessionStorage.removeItem(CHAVE_SESSAO); } catch (_) {}
  try { localStorage.removeItem(CHAVE_SESSAO); } catch (_) {}
}

function setStatus(msg, erro) {
  const n = el('statusGrupoCaixa');
  if (!n) return;
  n.textContent = msg || '';
  n.style.color = erro ? 'var(--bad)' : 'var(--muted)';
}

function escHtml(texto) {
  return String(texto || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
    if (resp.status === 403) {
      const msg = 'Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.';
      if (typeof window.mostrarModalAcessoNegado === 'function') window.mostrarModalAcessoNegado(msg);
      else { window.alert(msg); window.location.replace('/menu.html'); }
      throw new Error('Acesso negado.');
    }
    throw new Error(data.error || 'Erro na requisição.');
  }
  return data;
}

const estadoGrupos = { lista: [] };

function limparFormulario() {
  if (el('grupoCaixaIdEdicao')) el('grupoCaixaIdEdicao').value = '';
  if (el('grupoCaixaNome')) el('grupoCaixaNome').value = '';
  if (el('grupoCaixaTipo')) el('grupoCaixaTipo').value = 'CREDITO';
  if (el('tituloFormGrupo')) el('tituloFormGrupo').textContent = 'Novo grupo de caixa';
  if (el('btnCancelarGrupoCaixa')) el('btnCancelarGrupoCaixa').style.display = 'none';
}

function preencherEdicao(id) {
  const item = estadoGrupos.lista.find((g) => g.id === id);
  if (!item) return;
  el('grupoCaixaIdEdicao').value = item.id;
  el('grupoCaixaNome').value = item.nome;
  el('grupoCaixaTipo').value = item.tipo === 'DEBITO' ? 'DEBITO' : 'CREDITO';
  el('tituloFormGrupo').textContent = 'Editar grupo de caixa';
  el('btnCancelarGrupoCaixa').style.display = 'inline-block';
  el('grupoCaixaNome').focus();
}

function renderGrupos(lista) {
  estadoGrupos.lista = Array.isArray(lista) ? lista : [];
  const tbody = el('tbodyGruposCaixa');
  if (!tbody) return;
  if (!estadoGrupos.lista.length) {
    tbody.innerHTML = '<tr><td colspan="3" style="color:var(--muted)">Nenhum grupo de caixa cadastrado.</td></tr>';
    return;
  }
  tbody.innerHTML = estadoGrupos.lista.map((g) => {
    const isDebito = String(g.tipo).toUpperCase() === 'DEBITO';
    const badge = isDebito
      ? '<span class="tag-tipo-debito">Débito</span>'
      : '<span class="tag-tipo-credito">Crédito</span>';
    return '<tr>' +
      '<td>' + escHtml(g.nome) + '</td>' +
      '<td>' + badge + '</td>' +
      '<td style="white-space:nowrap">' +
        '<button type="button" class="sec btn-editar-grupo" data-id="' + escHtml(g.id) + '" style="width:auto;margin:0 6px 0 0;padding:6px 10px">Editar</button>' +
        '<button type="button" class="sec btn-excluir-grupo" data-id="' + escHtml(g.id) + '" style="width:auto;margin:0;padding:6px 10px">Excluir</button>' +
      '</td>' +
    '</tr>';
  }).join('');
}

async function carregarGrupos() {
  const r = await api('/api/cadastros/grupos-caixa');
  renderGrupos(r.grupos || []);
}

async function salvarGrupo() {
  const id = (el('grupoCaixaIdEdicao')?.value || '').trim();
  const nome = (el('grupoCaixaNome')?.value || '').trim();
  const tipo = (el('grupoCaixaTipo')?.value || 'CREDITO').trim();
  if (!nome) {
    setStatus('Informe o nome do item.', true);
    el('grupoCaixaNome')?.focus();
    return;
  }
  setStatus('Salvando...');
  try {
    if (id) {
      await api('/api/cadastros/grupos-caixa/' + encodeURIComponent(id), {
        method: 'PUT',
        body: JSON.stringify({ nome, tipo }),
      });
      setStatus('Grupo atualizado com sucesso.');
    } else {
      await api('/api/cadastros/grupos-caixa', {
        method: 'POST',
        body: JSON.stringify({ nome, tipo }),
      });
      setStatus('Grupo cadastrado com sucesso.');
    }
    limparFormulario();
    await carregarGrupos();
  } catch (e) {
    setStatus(e.message, true);
  }
}

async function excluirGrupo(id) {
  const item = estadoGrupos.lista.find((g) => g.id === id);
  const ok = window.confirm('Excluir o grupo "' + (item?.nome || '') + '"?');
  if (!ok) return;
  setStatus('Excluindo...');
  try {
    await api('/api/cadastros/grupos-caixa/' + encodeURIComponent(id), { method: 'DELETE' });
    if (el('grupoCaixaIdEdicao')?.value === id) limparFormulario();
    setStatus('Grupo excluído.');
    await carregarGrupos();
  } catch (e) {
    setStatus(e.message, true);
  }
}

async function sair(evento) {
  if (evento && typeof evento.preventDefault === 'function') evento.preventDefault();
  const token = getSessaoToken();
  limparSessaoLocal();
  try {
    if (token) {
      const ctrl = new AbortController();
      const timer = setTimeout(function () { ctrl.abort(); }, 1500);
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-token': token },
        keepalive: true,
        signal: ctrl.signal,
      }).catch(function () {}).finally(function () { clearTimeout(timer); });
    }
  } catch (_) {}
  window.location.replace('/login.html');
}

async function hardRefresh(ev) {
  if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
  try { if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map((k) => caches.delete(k))); } } catch (_) {}
  const u = new URL(location.href);
  u.searchParams.set('_hr', Date.now().toString());
  location.replace(u.toString());
}

(async function init() {
  if (!getSessaoToken()) { window.location.replace('/login.html'); return; }
  try { await api('/api/auth/status'); } catch { limparSessaoLocal(); window.location.replace('/login.html'); return; }

  el('btnSalvarGrupoCaixa')?.addEventListener('click', salvarGrupo);
  el('btnCancelarGrupoCaixa')?.addEventListener('click', function () { limparFormulario(); setStatus(''); });
  el('botaoSair')?.addEventListener('click', sair);
  el('botaoHardRefresh')?.addEventListener('click', hardRefresh);
  el('tbodyGruposCaixa')?.addEventListener('click', function (ev) {
    const btnEdit = ev.target?.closest?.('.btn-editar-grupo');
    if (btnEdit) { preencherEdicao(btnEdit.getAttribute('data-id')); return; }
    const btnDel = ev.target?.closest?.('.btn-excluir-grupo');
    if (btnDel) { excluirGrupo(btnDel.getAttribute('data-id')); }
  });

  try {
    await carregarGrupos();
  } catch (e) {
    setStatus(e.message, true);
  }
})();
