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

  function bindConfirmacaoBotao(btn, { idDlg, titulo, mensagem, textoConfirmar, corBtn }) {
    if (!btn || btn.__confirmacaoBound) return;
    btn.__confirmacaoBound = true;
    btn.addEventListener('click', function (ev) {
      if (btn.__acaoConfirmada) {
        btn.__acaoConfirmada = false;
        return;
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      let dlg = document.getElementById(idDlg);
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = idDlg;
        dlg.style.cssText = 'max-width:420px;width:92%;border-radius:12px;border:2px solid rgba(255,255,255,0.85);background:#1e293b;color:#f1f5f9;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,0.75);';
        const h3 = document.createElement('h3');
        h3.style.cssText = 'margin:0 0 8px;color:#fde047;';
        h3.textContent = titulo;
        const p = document.createElement('p');
        p.style.cssText = 'margin:0 0 16px;line-height:1.45;';
        p.textContent = mensagem;
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;';
        const btnNao = document.createElement('button');
        btnNao.type = 'button';
        btnNao.className = 'sec';
        btnNao.style.width = 'auto';
        btnNao.textContent = 'Cancelar';
        const btnSim = document.createElement('button');
        btnSim.type = 'button';
        btnSim.style.cssText = corBtn || 'width:auto;background:#dc2626;color:#fff;border-color:#ef4444;';
        btnSim.textContent = textoConfirmar;
        btnNao.addEventListener('click', function () { if (dlg.open) dlg.close(); });
        btnSim.addEventListener('click', function () {
          if (dlg.open) dlg.close();
          btn.__acaoConfirmada = true;
          btn.click();
        });
        row.append(btnNao, btnSim);
        dlg.append(h3, p, row);
        document.body.appendChild(dlg);
      }
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else if (window.confirm(mensagem)) {
        btn.__acaoConfirmada = true;
        btn.click();
      }
    }, true);
  }

  function bindTopbar() {
    const btnSair = document.getElementById('botaoSair');
    const btnHard = document.getElementById('botaoHardRefresh');
    if (btnSair) {
      btnSair.textContent = 'Logout';
      bindConfirmacaoBotao(btnSair, {
        idDlg: 'dlgConfirmarLogoutGlobal',
        titulo: 'Confirmar Logout',
        mensagem: 'Tem certeza que deseja sair do sistema?',
        textoConfirmar: 'Sim, sair',
      });
      if (!btnSair.__sairBound) {
        btnSair.__sairBound = true;
        btnSair.addEventListener('click', sair);
      }
    }
    if (btnHard) {
      if (!document.getElementById('dlgConfirmarHardRefreshPdv')) {
        bindConfirmacaoBotao(btnHard, {
          idDlg: 'dlgConfirmarHardRefreshGlobal',
          titulo: 'Confirmar Hard Refresh',
          mensagem: 'Tem certeza que deseja executar o Hard Refresh? Dados não salvos na tela serão recarregados.',
          textoConfirmar: 'Sim, recarregar',
          corBtn: 'width:auto;background:#eab308;color:#111827;border-color:#facc15;',
        });
      }
      if (!btnHard.__hardRefreshBound) {
        btnHard.__hardRefreshBound = true;
        btnHard.addEventListener('click', hardRefresh);
      }
    }

    const container = (btnHard || btnSair)?.closest('.topbar-acoes');
    if (container && !container.querySelector('.topbar-acoes-sistema')) {
      const grupo = document.createElement('span');
      grupo.className = 'topbar-acoes-sistema';
      if (btnHard) grupo.appendChild(btnHard);
      if (btnSair) grupo.appendChild(btnSair);
      const outros = Array.from(container.children).filter((el) => el !== grupo);
      if (outros.length > 0) grupo.classList.add('com-separador');
      container.appendChild(grupo);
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
