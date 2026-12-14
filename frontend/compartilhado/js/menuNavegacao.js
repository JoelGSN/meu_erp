(function () {
  const CHAVE_SESSAO = 'api_banco_sessao_token';

  function getToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
  function limparSessaoLocal() {
    try { sessionStorage.removeItem(CHAVE_SESSAO); } catch (_) {}
    try { localStorage.removeItem(CHAVE_SESSAO); } catch (_) {}
  }

  async function api(path, options) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, (options && options.headers) || {});
    const token = getToken();
    if (token) headers['x-session-token'] = token;
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 4000);
    try {
      const resp = await fetch(path, Object.assign({}, options || {}, { headers: headers, signal: ctrl.signal }));
      const data = await resp.json().catch(function () { return {}; });
      if (!resp.ok) {
        if (resp.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
        throw new Error(data.error || 'Erro na requisição.');
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function redirecionarLogin() {
    window.location.replace('/login.html');
  }

  async function sair(evento) {
    if (evento && typeof evento.preventDefault === 'function') evento.preventDefault();
    const token = getToken();
    limparSessaoLocal();
    try {
      if (token) {
        const ctrl = new AbortController();
        const timer = setTimeout(function () { ctrl.abort(); }, 1500);
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-session-token': token },
          keepalive: true,
          signal: ctrl.signal
        }).catch(function () {}).finally(function () { clearTimeout(timer); });
      }
    } catch (_) {}
    redirecionarLogin();
  }

  async function hardRefresh(evento) {
    if (evento && typeof evento.preventDefault === 'function') evento.preventDefault();
    try {
      if ('caches' in window) {
        const ks = await caches.keys();
        await Promise.all(ks.map(function (k) { return caches.delete(k); }));
      }
    } catch (_) {}
    const u = new URL(window.location.href);
    u.searchParams.set('_hr', Date.now().toString());
    window.location.replace(u.toString());
  }

  function bindTopbar() {
    const btnSair = document.getElementById('botaoSair');
    const btnHard = document.getElementById('botaoHardRefresh');
    if (btnSair && !btnSair.__sairBound) {
      btnSair.__sairBound = true;
      btnSair.addEventListener('click', sair);
    }
    if (btnHard && !btnHard.__hardRefreshBound) {
      btnHard.__hardRefreshBound = true;
      btnHard.addEventListener('click', hardRefresh);
    }
  }

  function temFlag(usuario, flag) {
    if (!usuario) return false;
    if (String(usuario.perfil) === 'PROPRIETARIO' || String(usuario.perfil) === 'ADMIN') return true;
    return !!(usuario.flags && Number(usuario.flags[flag]) === 1);
  }

  function temPermissao(usuario, permissao) {
    if (!usuario) return false;
    if (String(usuario.perfil) === 'PROPRIETARIO') return true;
    return usuario.flags?.[permissao] === true || Number(usuario.flags?.[permissao]) === 1;
  }

  function flagDaPaginaAtual() {
    const pagina = (window.location.pathname.split('/').pop() || 'index.html').toLowerCase();
    return {
    }[pagina] || '';
  }

  function ocultarElemento(el) {
    if (!el) return;
    const card = el.closest('.menu-card');
    if (card) card.classList.add('oculto-por-permissao');
    else el.classList.add('oculto-por-permissao');
  }

  function aplicarFlagsMenu(usuario) {
    if (!usuario) return;
    document.querySelectorAll('[data-flag]').forEach(function (el) {
      const flag = String(el.getAttribute('data-flag') || '').trim();
      if (!flag) return;
      if (!temFlag(usuario, flag)) ocultarElemento(el);
    });
    document.querySelectorAll('[data-any-flag]').forEach(function (el) {
      const flags = String(el.getAttribute('data-any-flag') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      const permissoes = String(el.getAttribute('data-any-permissao') || el.getAttribute('data-any-permission') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      const ok = flags.some(function (f) { return temFlag(usuario, f); }) || permissoes.some(function (p) { return temPermissao(usuario, p); });
      if (!ok) ocultarElemento(el);
    });
    document.querySelectorAll('[data-permissao]').forEach(function(el){
      const permissao=String(el.getAttribute('data-permissao')||'').trim();
      if(permissao&&!temPermissao(usuario,permissao))ocultarElemento(el);
    });
    document.querySelectorAll('[data-any-permissao]').forEach(function(el){
      if(el.hasAttribute('data-any-flag'))return;
      const permissoes=String(el.getAttribute('data-any-permissao')||'').split(',').map(function(s){return s.trim();}).filter(Boolean);
      if(!permissoes.some(function(p){return temPermissao(usuario,p);}))ocultarElemento(el);
    });
  }

  async function init() {
    bindTopbar();
    if (!getToken()) { redirecionarLogin(); return; }
    try {
      const st = await api('/api/auth/status');
      if (!st || !st.sessaoValida) { limparSessaoLocal(); redirecionarLogin(); return; }
      const usuario = st.usuario || window.__usuarioAutenticado || null;
      const permissoesPagina=String(document.body?.dataset.anyPermission||'').split(',').map((s)=>s.trim()).filter(Boolean);
      const flagsPagina=String(document.body?.dataset.anyFlag||'').split(',').map((s)=>s.trim()).filter(Boolean);
      const permissaoPagina=String(document.body?.dataset.permission||'').trim();
      if((permissaoPagina&&!temPermissao(usuario,permissaoPagina))||((permissoesPagina.length||flagsPagina.length)&&!permissoesPagina.some((p)=>temPermissao(usuario,p))&&!flagsPagina.some((p)=>temFlag(usuario,p)))){
        if(typeof window.mostrarModalAcessoNegado==='function')window.mostrarModalAcessoNegado('Acesso negado para este módulo de acordo com as permissões do usuário.');
        else window.location.replace('/menu.html');
        return;
      }
      const flagPagina = flagDaPaginaAtual();
      if (flagPagina && !temFlag(usuario, flagPagina)) {
        if (typeof window.mostrarModalAcessoNegado === 'function') {
          window.mostrarModalAcessoNegado('Acesso negado. Você não tem permissão para acessar os cadastros. Entre em contato com o administrador.');
        } else {
          window.alert('Acesso negado. Você não tem permissão para acessar os cadastros. Entre em contato com o administrador.');
          window.location.replace('/menu.html');
        }
        return;
      }
      aplicarFlagsMenu(usuario);
    } catch (_) {
      limparSessaoLocal();
      redirecionarLogin();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
