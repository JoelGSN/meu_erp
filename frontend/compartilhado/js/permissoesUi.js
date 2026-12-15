/* frontend/js/permissoesUi.js
   Oculta nav/acoes por flags de perfil. Nao substitui seguranca do backend. */
(function () {
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  function token() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }

  async function buscarUsuario() {
    const t = token();
    if (!t) return null;
    try {
      const resp = await fetch('/api/auth/me', { headers: { 'x-session-token': t } });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) return null;
      return data.usuario || null;
    } catch { return null; }
  }

  function temFlag(usuario, flag) {
    if (!usuario) return false;
    if (String(usuario.perfil) === 'PROPRIETARIO' || String(usuario.perfil) === 'ADMIN') return true;
    return Number((usuario.flags && usuario.flags[flag])) === 1;
  }
  function temPermissao(usuario, permissao) {
    if (!usuario) return false;
    if (String(usuario.perfil) === 'PROPRIETARIO') return true;
    return usuario.flags?.[permissao] === true || Number(usuario.flags?.[permissao]) === 1;
  }

  function mostrarUsuarioLogado(usuario) {
    if (!usuario) return;
    const titulo = document.querySelector('.topbar h1');
    const area = titulo && (titulo.closest('.topbar-identidade > div') || titulo.parentElement);
    if (!area || area.querySelector('.usuario-logado')) return;
    const identificacao = document.createElement('span');
    identificacao.className = 'usuario-logado';
    identificacao.textContent = 'Logado: ' + (usuario.nomeExibicao || usuario.username || 'Usuário');
    identificacao.title = usuario.username ? `Usuário: ${usuario.username}` : 'Usuário conectado';
    area.appendChild(identificacao);
  }

  function ocultar(el) {
    if (!el) return;
    el.classList.add('oculto-por-permissao');
    el.setAttribute('aria-hidden', 'true');
    el.tabIndex = -1;
  }

  function mostrarAvisoNegadoERedirecionar(mensagem) {
    if (window.__modalAcessoNegadoAberto) return;
    window.__modalAcessoNegadoAberto = true;
    var confirmando = false;

    function irMenu() {
      if (confirmando) return;
      confirmando = true;
      var btn = document.getElementById('btnConfirmarAcessoNegado');
      if (btn) btn.disabled = true;
      var ov = document.getElementById('aviso-permissao-negada');
      if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
      window.location.replace('/menu.html');
    }

    var overlay = document.getElementById('aviso-permissao-negada');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'aviso-permissao-negada';
      overlay.className = 'modal-acesso-negado-overlay';
      overlay.setAttribute('role', 'alertdialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-labelledby', 'aviso-permissao-negada-titulo');

      var caixa = document.createElement('div');
      caixa.className = 'modal-acesso-negado';

      var titulo = document.createElement('h3');
      titulo.id = 'aviso-permissao-negada-titulo';
      titulo.textContent = 'Acesso negado';

      var texto = document.createElement('p');
      texto.textContent = mensagem || 'Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.';

      var botao = document.createElement('button');
      botao.id = 'btnConfirmarAcessoNegado';
      botao.type = 'button';
      botao.textContent = 'Voltar ao Menu Iniciar';
      botao.addEventListener('click', irMenu);

      caixa.appendChild(titulo);
      caixa.appendChild(texto);
      caixa.appendChild(botao);
      overlay.appendChild(caixa);

      (document.body || document.documentElement).appendChild(overlay);
      setTimeout(function () { try { botao.focus(); } catch (_) {} }, 20);
    }
  }

  window.mostrarModalAcessoNegado = mostrarAvisoNegadoERedirecionar;

  function aplicar(usuario) {
    if (!usuario) return;
    const mapaNav = [
      { sel: 'a[href="/index.html"]', flag: 'flag_extrato' },
      { sel: 'a[href="/extrato.html"]', flag: 'flag_extrato' },
      { sel: 'a[href="/recebimento-pix.html"]', flag: 'flag_recebimento' },
      { sel: 'a[href="/opcoes.html"]', flag: 'flag_opcoes' },
      { sel: 'a[href="/conciliacao.html"]', flag: 'flag_conciliacao' },
      { sel: 'a[href="/validacao-pix.html"]', flag: 'flag_validacao_pix' },
    ];
    mapaNav.forEach(({ sel, flag }) => {
      if (!temFlag(usuario, flag)) document.querySelectorAll(sel).forEach(ocultar);
    });
    const permissoesCadastroNav = [
      {sel:'a[href="/cadastro.html"]',permissao:'cadastros.contas.acessar'},
      {sel:'a[href="/grupos-caixa.html"]',permissao:'cadastros.grupos_caixa.acessar'},
      {sel:'a[href="/fornecedores.html"]',permissao:'cadastros.fornecedores.acessar'},
      {sel:'a[href="/produtos.html"]',permissao:'cadastros.produtos.acessar'},
      {sel:'a[href="/categorias-produtos.html"]',permissao:'cadastros.categorias_produtos.acessar'},
    ];
    permissoesCadastroNav.forEach(({sel,permissao})=>{if(!temPermissao(usuario,permissao))document.querySelectorAll(sel).forEach(ocultar);});
    document.querySelectorAll('[data-permissao]').forEach((el)=>{const p=el.dataset.permissao;if(p&&!temPermissao(usuario,p))ocultar(el);});
    document.querySelectorAll('[data-any-permissao]').forEach((el)=>{const ps=String(el.dataset.anyPermissao||'').split(',').map((p)=>p.trim()).filter(Boolean);if(ps.length&&!ps.some((p)=>temPermissao(usuario,p)))ocultar(el);});

    const pagina = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
    const paginaFlag = {
      'index.html': 'flag_extrato',
      'extrato.html': 'flag_extrato',
      'recebimento-pix.html': 'flag_recebimento',
      'opcoes.html': 'flag_opcoes',
      'conciliacao.html': 'flag_conciliacao',
      'validacao-pix.html': 'flag_validacao_pix',
    }[pagina];
    if (paginaFlag && !temFlag(usuario, paginaFlag)) {
      mostrarAvisoNegadoERedirecionar();
      return;
    }
    const permissaoPagina=String(document.body?.dataset.permission||'').trim();
    const permissoesPagina=String(document.body?.dataset.anyPermission||'').split(',').map((p)=>p.trim()).filter(Boolean);
    const flagsPagina=String(document.body?.dataset.anyFlag||'').split(',').map((p)=>p.trim()).filter(Boolean);
    if((permissaoPagina&&!temPermissao(usuario,permissaoPagina))||((permissoesPagina.length||flagsPagina.length)&&!permissoesPagina.some((p)=>temPermissao(usuario,p))&&!flagsPagina.some((p)=>temFlag(usuario,p)))){
      mostrarAvisoNegadoERedirecionar('Acesso negado para esta tela de cadastro.');return;
    }
    if (!temFlag(usuario, 'flag_extrato')) {
      ['botaoSincronizarBanco','botaoConsultarExtrato','botaoLimparFiltros'].forEach(id => ocultar(document.getElementById(id)));
    }
    if (!temFlag(usuario, 'flag_recebimento')) {
      ['botaoCriarCobrancaPix','botaoFecharQr','botaoRegistrarRecebedorPix','botaoAlternarHistorico','filtroHistoricoTodos','filtroHistoricoNaoConcluidos','filtroHistoricoFinalizados','btnBaixarQrWhats','btnCopiarQrWhats','btnCopiarMensagemWhats','btnEnviarWhats','btnCopiarCopiaColaUltimo','btnCopiarLinkUltimo'].forEach(id => ocultar(document.getElementById(id)));
    }
    if (!temFlag(usuario, 'flag_conciliacao')) {
      ['btnConciliar','btnAtualizarConciliacao','btnDesfazerConciliacao'].forEach(id => ocultar(document.getElementById(id)));
    }

    document.body.dataset.perfilUsuario = String(usuario.perfil || '');
    document.body.dataset.flagsUsuario = JSON.stringify(usuario.flags || {});
  }

  function carregarSidebar(usuario) {
    if (!usuario || document.body?.classList.contains('pagina-login')) return;
    if (typeof window.iniciarSidebarGlobal === 'function') {
      window.iniciarSidebarGlobal(usuario);
      return;
    }
    if (document.querySelector('script[data-sidebar-global]')) return;
    const s = document.createElement('script');
    s.src = '/compartilhado/js/sidebar.js';
    s.dataset.sidebarGlobal = '1';
    s.onload = () => {
      if (typeof window.iniciarSidebarGlobal === 'function') window.iniciarSidebarGlobal(usuario);
    };
    document.head.appendChild(s);
  }

  async function init() {
    const usuario = await buscarUsuario();
    window.__usuarioAutenticado = usuario;
    aplicar(usuario);
    carregarSidebar(usuario);
    document.dispatchEvent(new CustomEvent('usuario-carregado', { detail: usuario }));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
