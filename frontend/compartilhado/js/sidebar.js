(function () {
  const CHAVE_TEMA = 'erp_tema';
  function aplicarTemaSalvo(tema) {
    const t = tema === 'claro' ? 'claro' : 'escuro';
    document.documentElement.dataset.tema = t;
    localStorage.setItem(CHAVE_TEMA, t);
    const btn = document.getElementById('btnAlternarTemaErp');
    if (btn) {
      btn.title = t === 'claro' ? 'Mudar para tema escuro' : 'Mudar para tema claro';
      btn.setAttribute('aria-pressed', t === 'claro' ? 'true' : 'false');
      btn.innerHTML = t === 'claro'
        ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg><span>Claro</span>'
        : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><span>Escuro</span>';
    }
  }
  aplicarTemaSalvo(localStorage.getItem(CHAVE_TEMA) || 'escuro');

  const TOKEN_KEY = 'api_banco_sessao_token';
  const PREF_COLLAPSED_PREFIX = 'api_banco_sidebar_recolhida';
  const PREF_GROUPS_PREFIX = 'api_banco_sidebar_grupos';

  if (document.body?.classList.contains('pagina-login') || window.location.pathname.toLowerCase().endsWith('/login.html')) {
    return;
  }

  const emIframe = (() => {
    try { return window.self !== window.top; } catch { return true; }
  })();
  const modoPopup = new URLSearchParams(window.location.search).get('popup') === '1';
  if (emIframe || modoPopup) {
    return;
  }

  const ICONS = {
    brand: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
    toggle: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>',
    chevron: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>',
    home: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 10.5L12 3l9 7.5V21a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
    box: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
    tag: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>',
    warehouse: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 21V8l9-5 9 5v13"/><path d="M9 21v-6h6v6"/></svg>',
    sliders: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
    clipboard: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/></svg>',
    chart: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
    cart: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>',
    truck: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>',
    dollar: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>',
    bank: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 10h18M5 10v8m4-8v8m6-8v8m4-8v8M2 20h20M12 3l10 5H2z"/></svg>',
    file: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
    users: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    user: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    repeat: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>',
    check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="20 6 9 17 4 12"/></svg>',
    calendar: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    search: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  };

  const GRUPOS = [
    {
      id: 'inicio',
      titulo: 'Início',
      fixo: true,
      itens: [
        { label: 'Início', href: '/menu.html', icone: 'home', livre: true },
        { label: 'Mapa do Site / Guia', href: '/mapa-site.html', icone: 'file', livre: true },
      ],
    },
    {
      id: 'estoque',
      titulo: 'Estoque',
      itens: [
        { label: 'Operações de Estoque', href: '/estoque.html', icone: 'repeat', anyPerm: ['estoque.posicao.visualizar', 'estoque.movimentacao.registrar', 'estoque.movimentacao.consultar', 'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar', 'estoque.transferencia.registrar'] },
        { label: 'Inventário Físico', href: '/inventario.html', icone: 'clipboard', anyPerm: ['estoque.inventario.gerenciar', 'estoque.inventario.visualizar', 'estoque.inventario.realizar'] },
        { label: 'Relatórios de Estoque', href: '/relatorios-estoque.html', icone: 'chart', anyPerm: ['estoque.relatorios.visualizar'] },
      ],
    },
    {
      id: 'compras',
      titulo: 'Compras e Suprimentos',
      itens: [
        { label: 'Solicitações de Compra', href: '/solicitacao-compra.html', icone: 'clipboard', anyPerm: ['compras.solicitacao.criar'] },
        { label: 'Ordens de Compra', href: '/ordens-compra.html', icone: 'cart', anyPerm: ['compras.ordem.criar'] },
        { label: 'Recebimentos', href: '/recebimentos-compra.html', icone: 'truck', anyPerm: ['compras.ordem.criar'] },
      ],
    },
    {
      id: 'vendas',
      titulo: 'Vendas por Pedido',
      itens: [
        { label: 'Orçamentos de Venda', href: '/vendas-orcamentos.html', icone: 'clipboard', anyPerm: ['vendas.orcamento.visualizar', 'vendas.orcamento.criar', 'vendas.orcamento.aprovar', 'vendas.orcamento.reabrir', 'vendas.orcamento.cancelar'] },
        { label: 'Pedidos de Venda', href: '/vendas-pedidos.html', icone: 'cart', anyPerm: ['vendas.pedido.visualizar', 'vendas.pedido.criar', 'vendas.pedido.confirmar', 'vendas.pedido.faturar', 'vendas.pedido.cancelar', 'vendas.reserva.consultar', 'vendas.reserva.criar', 'vendas.reserva.liberar'] },
        { label: 'Relatórios de Vendas', href: '/vendas-relatorios.html', icone: 'chart', anyPerm: ['vendas.relatorios.visualizar', 'vendas.relatorios.exportar'] },
      ],
    },
    {
      id: 'pdv',
      titulo: 'Vendas (PDV)',
      itens: [
        { label: 'Frente de Caixa (PDV)', href: '/vendas-pdv.html', aliases: ['/pdv.html'], icone: 'cart', anyPerm: ['vendas.pdv.operar'] },
      ],
    },
    {
      id: 'fiscal',
      titulo: 'Fiscal',
      itens: [
        { label: 'Lançamento de NF', href: '/fiscal-lancamento-nf.html', icone: 'file', anyPerm: ['fiscal.nf.lancar', 'financeiro.contas_pagar.conferir'] },
        { label: 'SPED Gerencial', href: '/fiscal-sped.html', icone: 'chart', anyPerm: ['fiscal.sped.visualizar', 'fiscal.nf.lancar'] },
        { label: 'DRE Gerencial', href: '/fiscal-dre.html', icone: 'chart', anyPerm: ['fiscal.sped.visualizar', 'fiscal.nf.lancar', 'financeiro.fluxo_caixa.visualizar'] },
        { label: 'Consulta de Documento', href: '/fiscal-consulta-documento.html', icone: 'search', anyPerm: ['fiscal.sped.visualizar', 'fiscal.nf.lancar', 'fiscal.fechamento.gerenciar'] },
        { label: 'Fechamento Fiscal', href: '/fiscal-fechamento.html', icone: 'check', anyPerm: ['fiscal.fechamento.gerenciar'] },
      ],
    },
    {
      id: 'financeiro',
      titulo: 'Financeiro',
      subgrupos: [
        {
          titulo: 'Contas a Pagar',
          itens: [
            { label: 'Contas a Pagar', href: '/contas-pagar.html', icone: 'dollar', anyPerm: ['financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar'] },
          ],
        },
        {
          titulo: 'Contas a Receber',
          itens: [
            { label: 'Títulos a Receber', href: '/contas-receber.html', icone: 'dollar', anyPerm: ['financeiro.contas_receber.visualizar', 'financeiro.contas_receber.criar'] },
            { label: 'Extrato Bancário', href: '/index.html', aliases: ['/extrato.html', '/'], icone: 'file', anyFlag: ['flag_extrato'] },
            { label: 'Recebimento Pix', href: '/recebimento-pix.html', icone: 'dollar', anyFlag: ['flag_recebimento'] },
            { label: 'Conciliações', href: '/conciliacao.html', icone: 'check', anyFlag: ['flag_conciliacao'] },
            { label: 'Validação de Pix', href: '/validacao-pix.html', icone: 'check', anyFlag: ['flag_validacao_pix'] },
            { label: 'Divergências Pix', href: '/pix-divergencias.html', icone: 'file', anyPerm: ['financeiro.contas_receber.visualizar', 'financeiro.contas_receber.receber'] },
          ],
        },
        {
          titulo: 'Tesouraria e Caixa',
          itens: [
            { label: 'Bancos e Movimentações', href: '/bancos-movimentacoes.html', icone: 'bank', anyPerm: ['financeiro.bancos.movimentacoes.visualizar'] },
            { label: 'Fluxo de Caixa', href: '/fluxo-caixa.html', icone: 'sliders', anyPerm: ['financeiro.fluxo_caixa.visualizar'] },
            { label: 'Relatórios Financeiros', href: '/relatorios-financeiro.html', icone: 'file', anyPerm: ['financeiro.contas_receber.relatorios', 'financeiro.contas_pagar.relatorios', 'financeiro.fluxo_caixa.visualizar'] },
          ],
        },
      ],
    },
    {
      id: 'cadastros',
      titulo: 'Cadastros',
      subgrupos: [
        {
          titulo: 'Financeiro',
          itens: [
            { label: 'Grupos de Caixa', href: '/grupos-caixa.html', icone: 'sliders', anyPerm: ['cadastros.grupos_caixa.acessar'] },
            { label: 'Contas Bancárias e Pix', href: '/cadastro.html', icone: 'bank', anyPerm: ['cadastros.contas.acessar'] },
          ],
        },
        {
          titulo: 'Produtos e Estoque',
          itens: [
            { label: 'Categorias de Produtos', href: '/categorias-produtos.html', icone: 'tag', anyPerm: ['cadastros.categorias_produtos.acessar'] },
            { label: 'Produtos', href: '/produtos.html', icone: 'box', anyPerm: ['cadastros.produtos.acessar'] },
            { label: 'Margem de Lucro', href: '/cadastros-margens-lucro.html', icone: 'dollar', anyPerm: ['cadastros.margem_lucro.visualizar', 'cadastros.margem_lucro.gerenciar'] },
            { label: 'Depósitos', href: '/cadastros-depositos.html', icone: 'warehouse', anyPerm: ['cadastros.depositos.acessar'] },
            { label: 'Parâmetros de Estoque', href: '/cadastros-parametros-estoque.html', icone: 'sliders', anyPerm: ['cadastros.parametros_estoque.acessar'] },
            { label: 'Motivos de Movimentação', href: '/cadastros-motivos-estoque.html', icone: 'file', anyPerm: ['cadastros.motivos_estoque.acessar'] },
          ],
        },
        {
          titulo: 'Compras e Suprimentos',
          itens: [
            { label: 'Fornecedores', href: '/fornecedores.html', icone: 'truck', anyPerm: ['cadastros.fornecedores.acessar'] },
            { label: 'Condições de Pagamento', href: '/condicoes-pagamento.html', icone: 'calendar', anyPerm: ['cadastros.condicoes_pagamento.acessar'] },
          ],
        },
        {
          titulo: 'Comercial',
          itens: [
            { label: 'Clientes', href: '/clientes.html', icone: 'users', anyPerm: ['cadastros.clientes.acessar'] },
          ],
        },
        {
          titulo: 'Fiscal',
          itens: [
            { label: 'Centros de Custo', href: '/centros-custo.html', icone: 'sliders', anyPerm: ['cadastros.centros_custo.acessar'] },
            { label: 'Categorias de Despesa', href: '/categorias-despesa.html', icone: 'tag', anyPerm: ['cadastros.categorias_despesa.acessar'], anyFlag: ['flag_opcoes'] },
            { label: 'Tipos de Documento', href: '/cadastros-tipos-documento.html', icone: 'file', anyPerm: ['cadastros.tipos_documento.acessar'] },
          ],
        },
      ],
    },
    {
      id: 'sistema',
      titulo: 'Sistema e Usuários',
      itens: [
        { label: 'Usuários e Preferências', href: '/opcoes.html', icone: 'users', anyFlag: ['flag_opcoes'] },
      ],
    },
  ];

  function temPermissaoItem(usuario, item) {
    if (item.livre) return true;
    if (!usuario) return false;
    const perfil = String(usuario.perfil || '');
    if (perfil === 'PROPRIETARIO') return true;
    if (perfil === 'ADMIN' && item.anyFlag?.length) return true;
    const flags = usuario.flags || {};
    const okFlag = (item.anyFlag || []).some((f) => Number(flags[f]) === 1 || flags[f] === true);
    const okPerm = (item.anyPerm || []).some((p) => Number(flags[p]) === 1 || flags[p] === true);
    return okFlag || okPerm;
  }

  function rotaAtualNormalizada() {
    const p = window.location.pathname.toLowerCase();
    return p === '/' ? '/index.html' : p;
  }

  function itemEhAtivo(item, rotaAtual) {
    if (item.href.toLowerCase() === rotaAtual) return true;
    return (item.aliases || []).some((a) => a.toLowerCase() === rotaAtual);
  }

  function prefKey(base, usuario) {
    const u = usuario?.username ? `:${usuario.username}` : '';
    return `${base}${u}`;
  }

  function lerRecolhido(usuario) {
    try {
      return localStorage.getItem(prefKey(PREF_COLLAPSED_PREFIX, usuario)) === '1';
    } catch { return false; }
  }

  function salvarRecolhido(usuario, recolhido) {
    try {
      localStorage.setItem(prefKey(PREF_COLLAPSED_PREFIX, usuario), recolhido ? '1' : '0');
    } catch {}
  }

  function lerGruposAbertos(usuario) {
    try {
      const raw = localStorage.getItem(prefKey(PREF_GROUPS_PREFIX, usuario));
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  function salvarGruposAbertos(usuario, mapa) {
    try {
      localStorage.setItem(prefKey(PREF_GROUPS_PREFIX, usuario), JSON.stringify(mapa));
    } catch {}
  }

  function inserirBreadcrumb(grupoAtivo, itemAtivo) {
    const topbar = document.querySelector('.topbar');
    const h1 = topbar?.querySelector('h1');
    if (!topbar || !h1 || topbar.querySelector('.breadcrumb-nav')) return;
    if (rotaAtualNormalizada() === '/menu.html') return;
    const nav = document.createElement('div');
    nav.className = 'breadcrumb-nav';
    const homeLink = document.createElement('a');
    homeLink.href = '/menu.html';
    homeLink.textContent = 'Início';
    nav.appendChild(homeLink);
    if (grupoAtivo && grupoAtivo.id !== 'inicio') {
      const sep1 = document.createElement('span');
      sep1.textContent = '›';
      const grpSpan = document.createElement('span');
      grpSpan.textContent = grupoAtivo.titulo;
      nav.append(sep1, grpSpan);
    }
    if (itemAtivo) {
      const sep2 = document.createElement('span');
      sep2.textContent = '›';
      const curSpan = document.createElement('strong');
      curSpan.textContent = itemAtivo.label;
      nav.append(sep2, curSpan);
    }
    h1.parentElement.insertBefore(nav, h1);
  }

  function inserirBotaoMobile() {
    const topbar = document.querySelector('.topbar');
    if (!topbar || topbar.querySelector('.btn-menu-mobile')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-menu-mobile';
    btn.setAttribute('aria-label', 'Abrir menu lateral');
    btn.innerHTML = ICONS.toggle;
    btn.addEventListener('click', () => {
      document.body.classList.toggle('sidebar-mobile-aberta');
    });
    const acoes = topbar.querySelector('.topbar-acoes');
    if (acoes) acoes.prepend(btn);
    else topbar.prepend(btn);
  }

  function bindConfirmacaoBotao(btn, { idDlg, titulo, mensagem, textoConfirmar, corBtn }) {
    if (!btn || btn.__confirmacaoBound) return;
    btn.__confirmacaoBound = true;
    btn.addEventListener('click', (ev) => {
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
        btnNao.addEventListener('click', () => { if (dlg.open) dlg.close(); });
        btnSim.addEventListener('click', () => {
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

  function padronizarBotoesSistemaTopbar() {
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
    }
    if (btnHard && !document.getElementById('dlgConfirmarHardRefreshPdv')) {
      bindConfirmacaoBotao(btnHard, {
        idDlg: 'dlgConfirmarHardRefreshGlobal',
        titulo: 'Confirmar Hard Refresh',
        mensagem: 'Tem certeza que deseja executar o Hard Refresh? Dados não salvos na tela serão recarregados.',
        textoConfirmar: 'Sim, recarregar',
        corBtn: 'width:auto;background:#eab308;color:#111827;border-color:#facc15;',
      });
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

  function montarSidebar(usuario) {
    padronizarBotoesSistemaTopbar();
    if (document.getElementById('appSidebar')) return;
    const rotaAtual = rotaAtualNormalizada();
    const gruposSalvos = lerGruposAbertos(usuario) || {};
    let grupoAtivo = null;
    let itemAtivo = null;

    document.body.classList.add('layout-com-sidebar');
    if (lerRecolhido(usuario)) {
      document.body.classList.add('sidebar-recolhida');
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'sidebar-backdrop';
    backdrop.addEventListener('click', () => document.body.classList.remove('sidebar-mobile-aberta'));

    const aside = document.createElement('aside');
    aside.id = 'appSidebar';
    aside.className = 'app-sidebar';
    aside.setAttribute('aria-label', 'Navegação global');

    const topo = document.createElement('div');
    topo.className = 'sidebar-topo';
    topo.innerHTML = `
      <a class="sidebar-marca" href="/menu.html">
        <span class="sidebar-marca-icone">${ICONS.brand}</span>
        <span class="sidebar-marca-texto">Gestão ERP</span>
      </a>
      <button type="button" class="sidebar-toggle" id="btnToggleSidebar" title="Recolher ou expandir menu" aria-label="Recolher ou expandir menu">${ICONS.toggle}</button>
    `;

    const nav = document.createElement('nav');
    nav.className = 'sidebar-nav';

    const temAlgumGrupoAtivo = GRUPOS.some((g) => !g.fixo && (
      (Array.isArray(g.subgrupos) ? g.subgrupos.flatMap((sg) => sg.itens) : (g.itens || []))
        .some((it) => temPermissaoItem(usuario, it) && itemEhAtivo(it, rotaAtual))
    ));

    for (const grupo of GRUPOS) {
      const criarLink = (item) => {
        const ativo = itemEhAtivo(item, rotaAtual);
        const a = document.createElement('a');
        a.className = `sidebar-link${ativo ? ' ativo' : ''}`;
        a.href = item.href;
        a.title = item.label;
        a.innerHTML = `<span class="sidebar-icone">${ICONS[item.icone] || ICONS.file}</span><span class="sidebar-texto"></span>`;
        a.querySelector('.sidebar-texto').textContent = item.label;
        a.addEventListener('click', () => {
          document.body.classList.remove('sidebar-mobile-aberta');
        });
        return a;
      };

      const subgruposVisiveis = Array.isArray(grupo.subgrupos)
        ? grupo.subgrupos
            .map((sg) => ({ ...sg, visiveis: sg.itens.filter((it) => temPermissaoItem(usuario, it)) }))
            .filter((sg) => sg.visiveis.length > 0)
        : null;
      const visiveis = subgruposVisiveis
        ? subgruposVisiveis.flatMap((sg) => sg.visiveis)
        : (grupo.itens || []).filter((it) => temPermissaoItem(usuario, it));
      if (!visiveis.length) continue;

      const contemAtivo = visiveis.some((it) => itemEhAtivo(it, rotaAtual));
      if (contemAtivo) {
        grupoAtivo = grupo;
        itemAtivo = visiveis.find((it) => itemEhAtivo(it, rotaAtual));
      }

      const aberto = grupo.fixo || contemAtivo || (!temAlgumGrupoAtivo && gruposSalvos[grupo.id] === true);

      const sec = document.createElement('div');
      sec.className = `sidebar-grupo${aberto ? ' aberto' : ''}`;
      sec.dataset.grupoId = grupo.id;

      if (!grupo.fixo) {
        const btnGrupo = document.createElement('button');
        btnGrupo.type = 'button';
        btnGrupo.className = 'sidebar-grupo-btn';
        btnGrupo.innerHTML = `<span class="sidebar-grupo-titulo">${grupo.titulo}</span><span class="sidebar-grupo-seta">${ICONS.chevron}</span>`;
        btnGrupo.addEventListener('click', () => {
          const vaiAbrir = !sec.classList.contains('aberto');
          const atual = {};
          nav.querySelectorAll('.sidebar-grupo').forEach((outro) => {
            if (outro.dataset.grupoId === 'inicio') return;
            if (outro === sec) {
              outro.classList.toggle('aberto', vaiAbrir);
              atual[outro.dataset.grupoId] = vaiAbrir;
            } else {
              outro.classList.remove('aberto');
              atual[outro.dataset.grupoId] = false;
            }
          });
          salvarGruposAbertos(usuario, atual);
        });
        sec.appendChild(btnGrupo);
      }

      const lista = document.createElement('div');
      lista.className = 'sidebar-grupo-itens';

      if (subgruposVisiveis) {
        for (const sg of subgruposVisiveis) {
          const box = document.createElement('div');
          box.className = 'sidebar-subgrupo';
          const tituloSg = document.createElement('div');
          tituloSg.className = 'sidebar-subgrupo-titulo';
          tituloSg.textContent = sg.titulo;
          box.appendChild(tituloSg);
          for (const item of sg.visiveis) box.appendChild(criarLink(item));
          lista.appendChild(box);
        }
      } else {
        for (const item of visiveis) {
          lista.appendChild(criarLink(item));
        }
      }

      sec.appendChild(lista);
      nav.appendChild(sec);
    }

    const rodape = document.createElement('div');
    rodape.className = 'sidebar-rodape';
    const nomeUsuario = usuario?.nomeExibicao || usuario?.username || 'Usuário';
    const perfilUsuario = usuario?.perfil || '';
    rodape.innerHTML = `
      <div class="sidebar-usuario" title="${nomeUsuario}">
        <span class="sidebar-icone">${ICONS.user}</span>
        <div class="sidebar-usuario-info">
          <div class="sidebar-usuario-nome"></div>
          <div style="font-size:11px;opacity:.75">${perfilUsuario}</div>
        </div>
      </div>
    `;
    rodape.querySelector('.sidebar-usuario-nome').textContent = nomeUsuario;

    const topbarAcoes = document.querySelector('.topbar-acoes');
    if (topbarAcoes && !document.getElementById('btnAlternarTemaErp')) {
      const btnTema = document.createElement('button');
      btnTema.id = 'btnAlternarTemaErp';
      btnTema.type = 'button';
      btnTema.className = 'btn-tema-toggle';
      btnTema.addEventListener('click', () => {
        const atual = document.documentElement.dataset.tema === 'claro' ? 'claro' : 'escuro';
        aplicarTemaSalvo(atual === 'claro' ? 'escuro' : 'claro');
      });
      topbarAcoes.prepend(btnTema);
      aplicarTemaSalvo(localStorage.getItem(CHAVE_TEMA) || 'escuro');
    }

    aside.append(topo, nav, rodape);
    document.body.prepend(backdrop, aside);

    const rotasDisponiveis = [];
    for (const g of GRUPOS) {
      const itens = Array.isArray(g.subgrupos)
        ? g.subgrupos.flatMap((sg) => sg.itens.map((it) => ({ ...it, grupoTitulo: `${g.titulo} › ${sg.titulo}` })))
        : (g.itens || []).map((it) => ({ ...it, grupoTitulo: g.titulo }));
      for (const it of itens) {
        if (temPermissaoItem(usuario, it)) rotasDisponiveis.push(it);
      }
    }

    const buscaWrap = document.createElement('div');
    buscaWrap.className = 'sidebar-busca-wrap';
    const btnBusca = document.createElement('button');
    btnBusca.type = 'button';
    btnBusca.className = 'sidebar-busca-btn';
    btnBusca.innerHTML = `<span style="display:flex;align-items:center;gap:6px;">${ICONS.search}<span>Ir para tela...</span></span><span class="sidebar-busca-kbd">Ctrl+K</span>`;
    buscaWrap.appendChild(btnBusca);
    aside.insertBefore(buscaWrap, nav);

    function abrirBuscaRapida() {
      let dlg = document.getElementById('dlgBuscaRapidaErp');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'dlgBuscaRapidaErp';
        dlg.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
            <strong style="font-size:15px;">Navegação Rápida</strong>
            <button type="button" id="btnFecharBuscaRapida" class="sec" style="width:auto;margin:0;padding:4px 10px;">Esc</button>
          </div>
          <input id="inpBuscaRapidaErp" type="search" placeholder="Digite o nome da tela (ex: pdv, dre, estoque, pagar)..." style="width:100%;margin:0;" />
          <div id="listaBuscaRapidaErp" class="busca-rapida-lista"></div>
        `;
        document.body.appendChild(dlg);
        dlg.querySelector('#btnFecharBuscaRapida').addEventListener('click', () => dlg.close());
        const inp = dlg.querySelector('#inpBuscaRapidaErp');
        const listaEl = dlg.querySelector('#listaBuscaRapidaErp');
        const renderLista = (q) => {
          const termo = String(q || '').trim().toLowerCase();
          const filtrados = rotasDisponiveis.filter((r) => !termo || r.label.toLowerCase().includes(termo) || r.grupoTitulo.toLowerCase().includes(termo));
          listaEl.replaceChildren(...filtrados.slice(0, 18).map((r) => {
            const a = document.createElement('a');
            a.className = 'busca-rapida-item';
            a.href = r.href;
            const s1 = document.createElement('span');
            s1.textContent = r.label;
            const s2 = document.createElement('span');
            s2.className = 'busca-rapida-grupo';
            s2.textContent = r.grupoTitulo;
            a.append(s1, s2);
            return a;
          }));
          if (!filtrados.length) {
            const vazio = document.createElement('div');
            vazio.style.cssText = 'padding:12px;color:var(--cor-texto-secundario);font-size:13px;';
            vazio.textContent = 'Nenhuma tela encontrada.';
            listaEl.appendChild(vazio);
          }
        };
        inp.addEventListener('input', () => renderLista(inp.value));
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            const first = listaEl.querySelector('a.busca-rapida-item');
            if (first) { ev.preventDefault(); window.location.href = first.href; }
          }
        });
        dlg.__renderLista = renderLista;
      }
      const inp = dlg.querySelector('#inpBuscaRapidaErp');
      inp.value = '';
      dlg.__renderLista('');
      dlg.showModal();
      setTimeout(() => inp.focus(), 20);
    }

    btnBusca.addEventListener('click', abrirBuscaRapida);
    if (!window.__erpAtalhosGlobaisBound) {
      window.__erpAtalhosGlobaisBound = true;
      document.addEventListener('keydown', (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
          ev.preventDefault();
          abrirBuscaRapida();
        }
      });
    }

    const pixRotas = [
      { href: '/recebimento-pix.html', label: 'Recebimento Pix', anyFlag: ['flag_recebimento'] },
      { href: '/conciliacao.html', label: 'Conciliações', anyFlag: ['flag_conciliacao'] },
      { href: '/validacao-pix.html', label: 'Validação de Pix', anyFlag: ['flag_validacao_pix'] },
      { href: '/pix-divergencias.html', label: 'Divergências Pix', anyPerm: ['financeiro.contas_receber.visualizar', 'financeiro.contas_receber.receber'] },
    ];
    if (pixRotas.some((p) => p.href === rotaAtual)) {
      const container = document.querySelector('.container') || document.querySelector('main');
      const topbar = container?.querySelector('.topbar');
      if (container && !container.querySelector('.pix-abas-topo')) {
        const abas = document.createElement('nav');
        abas.className = 'pix-abas-topo';
        for (const p of pixRotas) {
          if (!temPermissaoItem(usuario, p)) continue;
          const a = document.createElement('a');
          a.href = p.href;
          a.textContent = p.label;
          if (p.href === rotaAtual) a.className = 'ativo';
          abas.appendChild(a);
        }
        if (topbar && topbar.nextSibling) container.insertBefore(abas, topbar.nextSibling);
        else container.prepend(abas);
      }
    }

    if (!window.erpToast) {
      window.erpToast = (mensagem, tipo = 'info') => {
        let wrap = document.querySelector('.erp-toast-wrap');
        if (!wrap) {
          wrap = document.createElement('div');
          wrap.className = 'erp-toast-wrap';
          document.body.appendChild(wrap);
        }
        const t = document.createElement('div');
        t.className = `erp-toast ${tipo}`;
        t.textContent = String(mensagem || '');
        wrap.appendChild(t);
        setTimeout(() => { t.remove(); }, 3800);
      };
    }

    const btnToggle = document.getElementById('btnToggleSidebar');
    if (btnToggle) {
      btnToggle.addEventListener('click', () => {
        const recolhida = document.body.classList.toggle('sidebar-recolhida');
        salvarRecolhido(usuario, recolhida);
      });
    }

    inserirBotaoMobile();
    inserirBreadcrumb(grupoAtivo, itemAtivo);

    if (rotaAtual === '/mapa-site.html') {
      const mapaItensPorHref = new Map();
      for (const g of GRUPOS) {
        const lista = Array.isArray(g.subgrupos) ? g.subgrupos.flatMap((sg) => sg.itens) : (g.itens || []);
        for (const it of lista) {
          mapaItensPorHref.set(it.href.toLowerCase(), it);
          for (const al of (it.aliases || [])) mapaItensPorHref.set(al.toLowerCase(), it);
        }
      }
      document.querySelectorAll('.mapa-links a[href], .guia-passos a[href]').forEach((a) => {
        const href = (a.getAttribute('href') || '').split('?')[0].toLowerCase();
        const item = mapaItensPorHref.get(href);
        if (item && !temPermissaoItem(usuario, item)) {
          if (a.closest('.mapa-links')) {
            a.remove();
          } else {
            const strong = document.createElement('strong');
            strong.textContent = a.textContent;
            a.replaceWith(strong);
          }
        }
      });
      document.querySelectorAll('.mapa-links').forEach((box) => {
        if (!box.querySelector('a')) {
          const card = box.closest('.guia-card');
          if (card) card.hidden = true;
        }
      });
    }
  }

  window.iniciarSidebarGlobal = montarSidebar;
})();
