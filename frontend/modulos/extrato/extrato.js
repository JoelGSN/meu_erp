/*
  ARQUIVO: frontend/js/bancoInterApp.js
  Tela de Extrato/Contas (protegida por login).
  - Seletor de banco cadastrado para direcionar a consulta por itemId.
  - Nao exibe saldo/extrato antes da consulta com senha.
  - Senha de acao solicitada no momento da consulta (nao fica visivel).
  - Hard Refresh limpa estado sensivel e recarrega.
  - Sem token/segredo exposto na tela.
*/

const CHAVE_SESSAO = 'api_banco_sessao_token';
const formatadorMoedaBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

const estado = {
  bancosCadastrados: [],
  bancoSelecionadoId: '',
  contas: [],
  transacoesCarregadas: [],
  transacoesFiltradas: [],
  saldoVisivel: false,
};

function el(id) { return document.getElementById(id); }
function formatarMoeda(v) { return formatadorMoedaBRL.format(Number(v || 0)); }
function formatarDataBR(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())  '' : d.toLocaleDateString('pt-BR');
}
function mascararDataBr(valor) {
  const d = String(valor || '').replace(/\D/g, '').slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0,2)}/${d.slice(2)}`;
  return `${d.slice(0,2)}/${d.slice(2,4)}/${d.slice(4)}`;
}
function dataBrParaIsoDate(valor) {
  const m = String(valor || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const dia=+m[1], mes=+m[2], ano=+m[3];
  const dt = new Date(Date.UTC(ano, mes-1, dia));
  if (dt.getUTCFullYear()!==ano || dt.getUTCMonth()+1!==mes || dt.getUTCDate()!==dia) return null;
  return `${ano}-${String(mes).padStart(2,'0')}-${String(dia).padStart(2,'0')}`;
}
function dataFiltroMs(valor, fimDoDia) {
  const iso = dataBrParaIsoDate(valor);
  if (!iso) return null;
  const ms = new Date(`${iso}T${fimDoDia  '23:59:59.999' : '00:00:00.000'}`).getTime();
  return Number.isNaN(ms)  null : ms;
}

function getSessaoToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal() { sessionStorage.removeItem(CHAVE_SESSAO); }

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401) {
      limparSessaoLocal();
      window.location.replace('/login.html');
    }
    if (resp.status === 403) {
      const e = new Error(data.error || 'Acesso negado para este modulo.');
      e.status = 403; throw e;
    }
    throw new Error(data.error || 'Erro na requisicao.');
  }
  return data;
}

function ocultar(elm) { if (elm) elm.classList.add('oculto-por-permissao'); }
function temFlag(flag) { const u = window.__usuarioAutenticado; return !!u && (String(u.perfil) === 'PROPRIETARIO' || Number(u.flags.[flag]) === 1); }

function aplicarPermissoesNaTela() {
  if (!temFlag('flag_extrato')) {
    ocultar(el('botaoSincronizarBanco')); ocultar(el('botaoConsultarExtrato')); ocultar(el('botaoLimparFiltros'));
    setStatus('Voce nao tem permissao para consultar extrato neste perfil.', true);
  }
  // sem flag cadastros, nao tenta carregar bancos para evitar 403 desnecessario
  if (!temFlag('flag_cadastros') && !temFlag('flag_extrato') && !temFlag('flag_recebimento')) {
    setStatusBancos('Sem permissao para listar bancos cadastrados.', true);
  }
}

function setStatus(msg, erro) {
  const n = el('statusConsulta');
  if (!n) return;
  n.textContent = msg || '';
  n.style.color = erro  'var(--bad)' : 'var(--muted)';
}

function setStatusBancos(msg, erro) {
  const n = el('statusBancosCadastro');
  if (!n) return;
  n.textContent = msg || '';
  n.style.color = erro  'var(--bad)' : 'var(--muted)';
}

function obterBancoSelecionado() {
  return estado.bancosCadastrados.find(b => b.id === estado.bancoSelecionadoId) || null;
}

function atualizarLogoBancoTopo(banco) {
  const img = el('logoBancoTopo');
  if (!img) return;
  const logoUrl = banco && banco.logoUrl  String(banco.logoUrl) : '';
  if (logoUrl) {
    img.src = logoUrl;
    img.alt = banco.nomeBanco  `Logo ${banco.nomeBanco}` : 'Logo do banco';
    img.classList.add('visivel');
  } else {
    img.removeAttribute('src');
    img.alt = '';
    img.classList.remove('visivel');
  }
}

function ocultarSaldoEExtrato(mensagemContas, mensagemTabela) {
  estado.saldoVisivel = false;
  estado.contas = [];
  estado.transacoesCarregadas = [];
  estado.transacoesFiltradas = [];
  const msgContas = mensagemContas || 'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".';
  const msgTabela = mensagemTabela || 'Extrato oculto. Confirme sua senha para consultar.';
  el('contasBancoInter').innerHTML = `<div class="status">${msgContas}</div>`;
  el('tabelaTransacoes').innerHTML = `<tr><td colspan="6" style="color:var(--muted)">${msgTabela}</td></tr>`;
  el('contadorTransacoes').textContent = 'Exibindo 0 de 0 transacoes';
  const selConta = el('filtroConta');
  if (selConta) selConta.innerHTML = '<option value="">Todas</option>';
}

function renderizarSeletorBancos() {
  const sel = el('filtroBanco');
  if (!sel) return;
  const bancos = Array.isArray(estado.bancosCadastrados)  estado.bancosCadastrados : [];
  if (bancos.length === 0) {
    sel.innerHTML = '<option value="">Nenhum banco cadastrado</option>';
    sel.disabled = true;
    estado.bancoSelecionadoId = '';
    atualizarLogoBancoTopo(null);
    setStatusBancos('Nenhum banco cadastrado. Cadastre um banco na tela de Cadastro para consultar o extrato.', true);
    ocultarSaldoEExtrato(
      'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.',
      'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.'
    );
    return;
  }

  sel.disabled = false;
  sel.innerHTML = '<option value="">Selecione um banco...</option>' + bancos.map(b => {
    const nome = b.nomeBanco || 'Banco';
    const ispb = b.ispb  ` (ISPB ${b.ispb})` : '';
    return `<option value="${b.id}">${nome}${ispb}</option>`;
  }).join('');

  if (estado.bancoSelecionadoId && bancos.some(b => b.id === estado.bancoSelecionadoId)) {
    sel.value = estado.bancoSelecionadoId;
  } else if (bancos.length === 1) {
    estado.bancoSelecionadoId = bancos[0].id;
    sel.value = estado.bancoSelecionadoId;
  } else {
    estado.bancoSelecionadoId = '';
    sel.value = '';
  }

  if (!estado.bancoSelecionadoId) {
    setStatusBancos('Selecione um banco para consultar saldo e extrato.');
    atualizarLogoBancoTopo(null);
    ocultarSaldoEExtrato(
      'Selecione um banco cadastrado para consultar saldo e extrato.',
      'Selecione um banco para consultar o extrato.'
    );
  } else {
    const banco = obterBancoSelecionado();
    atualizarLogoBancoTopo(banco);
    setStatusBancos(banco  `Banco selecionado: ${banco.nomeBanco || 'Banco'}.` : '');
  }
}

async function carregarBancosCadastrados() {
  // lista de bancos pode ser necessária para extrato/recebimento; backend permite por flags
  try {
    const r = await api('/api/cadastros/bancos');
    estado.bancosCadastrados = Array.isArray(r.bancos)  r.bancos : [];
    renderizarSeletorBancos();
  } catch (e) {
    estado.bancosCadastrados = [];
    renderizarSeletorBancos();
    if (e.status === 403) {
      setStatusBancos('Sem permissao para listar bancos cadastrados.', true);
      ocultarSaldoEExtrato('Sem permissao para consultar extrato/bancos neste perfil.', 'Sem permissao para consultar extrato.');
      return;
    }
    setStatusBancos(`Erro ao carregar bancos cadastrados: ${e.message}`, true);
  }
}

function renderizarContas(contas) {
  estado.contas = Array.isArray(contas)  contas : [];
  const sel = el('filtroConta');
  const atual = sel.value;
  sel.innerHTML = '<option value="">Todas</option>' + estado.contas.map(c => `<option value="${c.id}">${c.nome || c.id} (${c.tipo || ''})</option>`).join('');
  sel.value = atual;

  if (!estado.saldoVisivel) {
    el('contasBancoInter').innerHTML = '<div class="status">Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".</div>';
    return;
  }

  el('contasBancoInter').innerHTML = estado.contas.map(c => {
    const cls = Number(c.saldo) >= 0  'pos' : 'neg';
    const limD = c.limite_disponivel == null  '-' : formatarMoeda(c.limite_disponivel);
    const limT = c.limite_total == null  '-' : formatarMoeda(c.limite_total);
    return `<div class="card"><div class="name">${c.nome || 'Conta'}</div><div class="meta"><span class="pill">${c.tipo || ''}</span> ${c.subtipo || ''} ${c.numero  ' '+c.numero : ''}</div><div class="bal ${cls}">${formatarMoeda(c.saldo)}</div><div class="meta">Limite disp.: ${limD}  Total: ${limT}</div></div>`;
  }).join('') || '<div class="status">Nenhuma conta encontrada para o banco selecionado.</div>';
}

function nomeConta(id) {
  const c = estado.contas.find(x => x.id === id);
  return c  (c.nome || c.id) : id;
}

function renderizarTransacoes(lista) {
  estado.transacoesFiltradas = Array.isArray(lista)  lista : [];
  el('contadorTransacoes').textContent = `Exibindo ${estado.transacoesFiltradas.length} de ${estado.transacoesCarregadas.length} transacoes`;
  el('tabelaTransacoes').innerHTML = estado.transacoesFiltradas.map(t => {
    const cls = Number(t.valor) >= 0  'pos' : 'neg';
    return `<tr><td>${formatarDataBR(t.data)}</td><td>${nomeConta(t.account_id)}<div style="color:var(--muted);font-size:11px">${t.tipo_conta || ''}</div></td><td>${t.descricao || ''}</td><td>${t.categoria || ''}</td><td>${t.metodo_pagamento || ''}</td><td class="${cls}" style="font-weight:700;white-space:nowrap">${formatarMoeda(t.valor)}</td></tr>`;
  }).join('') || '<tr><td colspan="6" style="color:var(--muted)">Nenhuma transacao encontrada para os filtros.</td></tr>';
}

function aplicarFiltrosLocais() {
  const conta = el('filtroConta').value || '';
  const tipo = (el('filtroTipoConta').value || '').toUpperCase();
  const cat = (el('filtroCategoria').value || '').toLowerCase().trim();
  const de = dataFiltroMs(el('filtroDataDe').value, false);
  const ate = dataFiltroMs(el('filtroDataAte').value, true);
  const filtradas = estado.transacoesCarregadas.filter(t => {
    if (conta && t.account_id !== conta) return false;
    if (tipo && String(t.tipo_conta || '').toUpperCase() !== tipo) return false;
    if (cat && !String(t.categoria || '').toLowerCase().includes(cat)) return false;
    const ms = new Date(t.data).getTime();
    if (Number.isNaN(ms)) return false;
    if (de !== null && ms < de) return false;
    if (ate !== null && ms > ate) return false;
    return true;
  });
  renderizarTransacoes(filtradas);
}

function obterItemIdBancoSelecionado() {
  const banco = obterBancoSelecionado();
  if (!banco) return { banco: null, itemId: '' };
  return { banco, itemId: String(banco.itemId || '').trim() };
}

async function sincronizarBancoSelecionado() {
  const { banco, itemId } = obterItemIdBancoSelecionado();
  if (!banco) {
    ocultarSaldoEExtrato(
      estado.bancosCadastrados.length === 0
         'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.'
        : 'Selecione um banco cadastrado para consultar saldo e extrato.',
      estado.bancosCadastrados.length === 0
         'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.'
        : 'Selecione um banco para consultar o extrato.'
    );
    return setStatus(estado.bancosCadastrados.length === 0  'Cadastre um banco para sincronizar.' : 'Selecione um banco antes de sincronizar.', true);
  }
  if (!itemId) return setStatus('Banco selecionado sem itemId de conexao. Revise o cadastro do banco.', true);

  const btn = el('botaoSincronizarBanco');
  if (btn) btn.disabled = true;
  ocultarSaldoEExtrato('Saldo oculto. Sincronizacao em andamento. Confirme sua senha para consultar.', 'Extrato oculto. Sincronizacao em andamento.');
  setStatus(`Sincronizando "${banco.nomeBanco || 'banco selecionado'}"...`);
  try {
    const resumo = await api('/api/pluggy/sync', {
      method: 'POST',
      body: JSON.stringify({ itemId }),
    });
    const contas = resumo.contas || {};
    const trans = resumo.transacoes || {};
    const avisos = Array.isArray(resumo.avisos)  resumo.avisos.filter(Boolean) : [];
    const partes = [
      `Sincronizacao concluida para "${banco.nomeBanco || 'banco selecionado'}".`,
      `Contas: ${Number(contas.total || 0)} (novas ${Number(contas.inseridas || 0)}, atualizadas ${Number(contas.atualizadas || 0)}).`,
      `Transacoes processadas: ${Number(trans.totalProcessadas || 0)}.`
    ];
    if (avisos.length) partes.push(`Avisos: ${avisos.length}.`);
    if (Number(contas.total || 0) === 0) partes.push('Nenhuma conta retornada para este banco no momento.');
    else if (Number(trans.totalProcessadas || 0) === 0) partes.push('Nenhuma transacao encontrada para este banco no periodo sincronizado.');
    setStatus(partes.join(' '), avisos.length > 0);
  } catch (e) {
    setStatus(`Falha ao sincronizar o banco selecionado: ${e.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function consultarExtratoComSenha() {
  const { banco, itemId } = obterItemIdBancoSelecionado();
  if (!banco) {
    ocultarSaldoEExtrato(
      estado.bancosCadastrados.length === 0
         'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.'
        : 'Selecione um banco cadastrado para consultar saldo e extrato.',
      estado.bancosCadastrados.length === 0
         'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.'
        : 'Selecione um banco para consultar o extrato.'
    );
    return setStatus(estado.bancosCadastrados.length === 0  'Cadastre um banco para consultar o extrato.' : 'Selecione um banco antes de consultar o extrato.', true);
  }
  if (!itemId) return setStatus('Banco selecionado sem itemId de conexao. Revise o cadastro do banco.', true);

  const senha = await window.pedirSenhaModal({
    titulo: 'Confirmar consulta',
    descricao: 'Digite sua senha para consultar saldo e extrato.',
    textoConfirmar: 'Consultar'
  });
  if (!senha) { setStatus('Consulta cancelada. A senha nao foi informada.'); return; }

  const btn = el('botaoConsultarExtrato');
  btn.disabled = true;
  setStatus(`Validando senha e consultando dados do banco "${banco.nomeBanco || 'selecionado'}"...`);
  try {
    const headersSenha = { 'x-confirm-password': senha };
    const qs = `itemId=${encodeURIComponent(itemId)}`;
    const [contas, transacoes] = await Promise.all([
      api(`/api/contas${qs}`, { headers: headersSenha }),
      api(`/api/transacoes${qs}`, { headers: headersSenha }),
    ]);
    estado.saldoVisivel = true;
    estado.transacoesCarregadas = Array.isArray(transacoes)  transacoes : [];
    renderizarContas(contas);
    aplicarFiltrosLocais();
    const msgBase = `Consulta realizada com sucesso para "${banco.nomeBanco || 'banco selecionado'}".`;
    if (estado.transacoesCarregadas.length === 0) {
      setStatus(`${msgBase} Nenhuma transacao encontrada. Se necessario, clique em "Sincronizar banco selecionado" e consulte novamente.`);
    } else {
      setStatus(msgBase);
    }
  } catch (e) {
    ocultarSaldoEExtrato(
      'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".',
      'Extrato oculto. Confirme sua senha para consultar.'
    );
    setStatus(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

function limparFiltros() {
  ['filtroConta','filtroTipoConta','filtroCategoria','filtroDataDe','filtroDataAte'].forEach(id => { const n=el(id); if(n) n.value=''; });
  if (estado.saldoVisivel) aplicarFiltrosLocais();
  else ocultarSaldoEExtrato(
    estado.bancoSelecionadoId  'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".' : (estado.bancosCadastrados.length === 0  'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.' : 'Selecione um banco cadastrado para consultar saldo e extrato.'),
    estado.bancoSelecionadoId  'Extrato oculto. Confirme sua senha para consultar.' : (estado.bancosCadastrados.length === 0  'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.' : 'Selecione um banco para consultar o extrato.')
  );
}

function onTrocarBanco() {
  estado.bancoSelecionadoId = String(el('filtroBanco').value || '');
  ocultarSaldoEExtrato(
    estado.bancoSelecionadoId  'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".' : (estado.bancosCadastrados.length === 0  'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.' : 'Selecione um banco cadastrado para consultar saldo e extrato.'),
    estado.bancoSelecionadoId  'Extrato oculto. Confirme sua senha para consultar.' : (estado.bancosCadastrados.length === 0  'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.' : 'Selecione um banco para consultar o extrato.')
  );
  const banco = obterBancoSelecionado();
  atualizarLogoBancoTopo(banco);
  if (banco) setStatusBancos(`Banco selecionado: ${banco.nomeBanco || 'Banco'}. Confirme a senha para consultar.`);
  else if (estado.bancosCadastrados.length > 0) setStatusBancos('Selecione um banco para consultar saldo e extrato.');
  setStatus('Troca de banco aplicada. Consulte novamente para exibir o extrato deste banco.');
}

async function hardRefreshSeguro() {
  ocultarSaldoEExtrato();
  ['filtroConta','filtroTipoConta','filtroCategoria','filtroDataDe','filtroDataAte','filtroBanco'].forEach(id => { const n=el(id); if(n) n.value=''; });
  setStatus('Limpando dados da tela...');
  try {
    if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); }
    if ('serviceWorker' in navigator) { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())); }
  } catch (_) {}
  const url = new URL(window.location.href);
  url.searchParams.set('_hr', Date.now().toString());
  window.location.replace(url.toString());
}

async function sair() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  limparSessaoLocal();
  ocultarSaldoEExtrato();
  window.location.replace('/login.html');
}

async function garantirAutenticacao() {
  const token = getSessaoToken();
  if (!token) { window.location.replace('/login.html'); return false; }
  try {
    const st = await api('/api/auth/status');
    if (!st.sessaoValida) { limparSessaoLocal(); window.location.replace('/login.html'); return false; }
    return true;
  } catch (_) {
    limparSessaoLocal(); window.location.replace('/login.html'); return false;
  }
}

function configurarEventos() {
  const btnSync = el('botaoSincronizarBanco');
  if (btnSync) btnSync.addEventListener('click', sincronizarBancoSelecionado);
  el('botaoConsultarExtrato').addEventListener('click', consultarExtratoComSenha);
  el('botaoLimparFiltros').addEventListener('click', limparFiltros);
  el('botaoHardRefresh').addEventListener('click', hardRefreshSeguro);
  el('botaoSair').addEventListener('click', sair);
  el('filtroBanco').addEventListener('change', onTrocarBanco);
  ['filtroDataDe','filtroDataAte'].forEach(id => el(id).addEventListener('input', e => { e.target.value = mascararDataBr(e.target.value); }));
}

(async function iniciar() {
  if (!el('botaoConsultarExtrato')) return;
  configurarEventos();
  const ok = await garantirAutenticacao();
  if (!ok) return;
  if (window.__usuarioAutenticado) aplicarPermissoesNaTela();
  else document.addEventListener('usuario-carregado', aplicarPermissoesNaTela, { once: true });
  ocultarSaldoEExtrato();
  await carregarBancosCadastrados();
})();
