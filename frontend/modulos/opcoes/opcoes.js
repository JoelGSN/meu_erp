const CHAVE_SESSAO = 'api_banco_sessao_token';
function el(id){ return document.getElementById(id); }
function getSessaoToken(){ return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal(){ try { sessionStorage.removeItem(CHAVE_SESSAO); } catch(_){} try { localStorage.removeItem(CHAVE_SESSAO); } catch(_){} }
function setStatus(id,msg,erro){ const n=el(id); if(!n) return; n.textContent=msg||''; n.style.color=erro ? 'var(--bad)' : 'var(--muted)'; }

async function api(path, options={}){
  const headers = { 'Content-Type':'application/json', ...(options.headers||{}) };
  const token = getSessaoToken();
  if(token) headers['x-session-token'] = token;
  const resp = await fetch(path,{...options, headers});
  const data = await resp.json().catch(()=>({}));
  if(!resp.ok){
    if(resp.status===401){ limparSessaoLocal(); window.location.replace('/login.html'); }
    if(resp.status===403){ const msg='Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.'; setStatus('statusUsuarios', msg, true); if (typeof window.mostrarModalAcessoNegado === 'function') { window.mostrarModalAcessoNegado(msg); } else { window.alert(msg); window.location.replace('/menu.html'); } throw new Error('Acesso negado.'); }
    throw new Error(data.error || 'Erro na requisição.');
  }
  return data;
}

async function garantirAutenticacao(){
  if(!getSessaoToken()){ window.location.replace('/login.html'); return false; }
  try{ const st = await api('/api/auth/status'); if(!st.sessaoValida){ limparSessaoLocal(); window.location.replace('/login.html'); return false; } return true; }
  catch{ limparSessaoLocal(); window.location.replace('/login.html'); return false; }
}

function limparForm(){
  el('usuarioId').value=''; el('usuarioUsername').value=''; el('usuarioNome').value=''; el('usuarioPerfil').value='OPERADOR'; el('usuarioSenha').value=''; el('usuarioSenha2').value='';
  ['flagExtrato','flagRecebimento','flagCadastros','flagConciliacao','flagValidacaoPix','flagOpcoes','usuarioAtivo'].forEach((id)=>{ const n=el(id); if(n) n.checked = (id==='usuarioAtivo'); });
  ['usuarioUsername','usuarioPerfil','flagExtrato','flagRecebimento','flagCadastros','flagConciliacao','flagValidacaoPix','flagOpcoes','usuarioAtivo'].forEach(id=>{ const n=el(id); if(n) n.disabled=false; });
}

async function carregarUsuarios(){
  const tbody = el('tabelaUsuarios');
  try {
    const r = await api('/api/opcoes/usuarios');
    const usuarios = Array.isArray(r.usuarios) ? r.usuarios : [];
    if(!usuarios.length){ tbody.innerHTML='<tr><td colspan="5" style="color:var(--muted)">Nenhum usuário.</td></tr>'; return; }
    tbody.innerHTML = usuarios.map(u=>{
      const flags = `E:${u.flag_extrato ? '1' : '0'} R:${u.flag_recebimento ? '1' : '0'} C:${u.flag_cadastros ? '1' : '0'} K:${u.flag_conciliacao ? '1' : '0'} V:${u.flag_validacao_pix ? '1' : '0'} O:${u.flag_opcoes ? '1' : '0'}`;
      const ativo = u.ativo ? 'Sim' : 'Não';
      return `<tr><td>${u.username}</td><td>${u.perfil}</td><td style="font-size:11px">${flags}</td><td>${ativo}</td><td><button class="sec btn-editar-usuario" data-id="${u.id}" type="button" style="width:auto;margin:0;padding:4px 8px">Editar</button></td></tr>`;
    }).join('');
    tbody.querySelectorAll('.btn-editar-usuario').forEach(btn=>btn.addEventListener('click', ()=> preencherForm(usuarios.find(x=>x.id===btn.dataset.id))));
  } catch (e) {
    tbody.innerHTML = '<tr><td colspan="5" style="color:var(--bad)">Erro ao carregar usuários.</td></tr>';
    setStatus('statusUsuario', e.message, true);
  }
}

function preencherForm(u){
  if(!u) return;
  el('usuarioId').value=u.id; el('usuarioUsername').value=u.username||''; el('usuarioNome').value=u.nome_exibicao||''; el('usuarioPerfil').value=u.perfil||'OPERADOR'; el('usuarioSenha').value=''; el('usuarioSenha2').value='';
  el('flagExtrato').checked=!!u.flag_extrato; el('flagRecebimento').checked=!!u.flag_recebimento; el('flagCadastros').checked=!!u.flag_cadastros; if(el('flagConciliacao')) el('flagConciliacao').checked=!!u.flag_conciliacao; if(el('flagValidacaoPix')) el('flagValidacaoPix').checked=!!u.flag_validacao_pix; el('flagOpcoes').checked=!!u.flag_opcoes; el('usuarioAtivo').checked=!!u.ativo;
  if(String(u.perfil)==='PROPRIETARIO'){ ['usuarioUsername','usuarioPerfil','flagExtrato','flagRecebimento','flagCadastros','flagConciliacao','flagOpcoes','usuarioAtivo'].forEach(id=>{ const n=el(id); if(n) n.disabled=true; }); setStatus('statusUsuario','Proprietário: edição limitada nesta etapa (sem rebaixar/desativar).'); }
  else { ['usuarioUsername','usuarioPerfil','flagExtrato','flagRecebimento','flagCadastros','flagConciliacao','flagValidacaoPix','flagOpcoes','usuarioAtivo'].forEach(id=>{ const n=el(id); if(n) n.disabled=false; }); setStatus('statusUsuario','Editando usuário.'); }
}

async function carregarConfiguracoes(){
  try {
    const r = await api('/api/opcoes/configuracoes');
    const ativo = !!(r && r.configuracoes && r.configuracoes.pixPluggyAtivo);
    const cb = el('flagPluggyPixAtivo');
    if (cb) cb.checked = ativo;
  } catch (e) {
    setStatus('statusWebhook', e.message, true);
  }
}

async function salvarConfiguracaoPix(){
  const ativo = !!(el('flagPluggyPixAtivo') && el('flagPluggyPixAtivo').checked);
  let senhaMov = null;
  if (typeof window.pedirSenhaModal === 'function') {
    senhaMov = await window.pedirSenhaModal({ titulo:'Confirmar configuração', descricao:'Digite sua senha para alterar a configuração de criação de Pix (Pluggy/offline).', textoConfirmar:'Confirmar' });
  } else {
    senhaMov = window.prompt('Digite sua senha para confirmar a ação:');
  }
  if(!senhaMov) return setStatus('statusWebhook','Ação cancelada.');
  try {
    const r = await api('/api/opcoes/configuracoes', { method:'POST', body: JSON.stringify({ pixPluggyAtivo: ativo, senhaConfirmacao: senhaMov }) });
    const salvoAtivo = !!(r && r.configuracoes && r.configuracoes.pixPluggyAtivo);
    const cb = el('flagPluggyPixAtivo'); if (cb) cb.checked = salvoAtivo;
    setStatus('statusWebhook', salvoAtivo ? 'Criação de Pix via Pluggy ativada.' : 'Criação de Pix em modo offline/local ativada.');
    await carregarAuditoria();
  } catch (e) {
    setStatus('statusWebhook', e.message, true);
  }
}

async function carregarAuditoria(){
  const tbody = el('tabelaAuditoria');
  try {
    const r = await api('/api/opcoes/auditoria' + '?limite=100');
    const logs = Array.isArray(r.logs) ? r.logs : [];
    if(!logs.length){ tbody.innerHTML='<tr><td colspan="4" style="color:var(--muted)">Sem registros.</td></tr>'; return; }
    tbody.innerHTML = logs.map(l=>`<tr><td style="font-size:11px">${new Date(l.criado_em).toLocaleString('pt-BR')}</td><td>${l.username||'-'}</td><td>${l.acao}</td><td style="font-size:11px">${l.detalhe||''}</td></tr>`).join('');
  } catch (e) {
    tbody.innerHTML = '<tr><td colspan="4" style="color:var(--bad)">Erro ao carregar auditoria.</td></tr>';
    setStatus('statusSessoes', e.message, true);
  }
}

async function salvarUsuario(){
  const id = el('usuarioId').value.trim();
  const senhaNova = el('usuarioSenha').value || '';
  const senhaNova2 = el('usuarioSenha2').value || '';
  const payload = {
    username: el('usuarioUsername').value.trim(),
    nomeExibicao: el('usuarioNome').value.trim(),
    perfil: el('usuarioPerfil').value,
    senha: senhaNova,
    flag_extrato: el('flagExtrato').checked ? 1 : 0,
    flag_recebimento: el('flagRecebimento').checked ? 1 : 0,
    flag_cadastros: el('flagCadastros').checked ? 1 : 0,
    flag_conciliacao: el('flagConciliacao') && el('flagConciliacao').checked ? 1 : 0,
    flag_validacao_pix: el('flagValidacaoPix') && el('flagValidacaoPix').checked ? 1 : 0,
    flag_opcoes: el('flagOpcoes').checked ? 1 : 0,
    ativo: el('usuarioAtivo').checked ? 1 : 0,
  };
  if(!payload.username) return setStatus('statusUsuario','Informe o usuário.',true);
  if(!id && !payload.senha) return setStatus('statusUsuario','Informe a senha para o novo usuário.',true);
  if(payload.senha && payload.senha !== senhaNova2) return setStatus('statusUsuario','As senhas do usuário não conferem.',true);
  let senhaMov = null;
  if (typeof window.pedirSenhaModal === 'function') {
    senhaMov = await window.pedirSenhaModal({ titulo:'Confirmar ação', descricao:'Digite sua senha para salvar usuário/flags.', textoConfirmar:'Confirmar' });
  } else {
    senhaMov = window.prompt('Digite sua senha para confirmar a ação:');
  }
  if(!senhaMov) return setStatus('statusUsuario','Ação cancelada.');
  payload.senhaConfirmacao = senhaMov;
  try{
    if(id) await api(`/api/opcoes/usuarios/${encodeURIComponent(id)}`, { method:'PUT', body: JSON.stringify(payload) });
    else await api('/api/opcoes/usuarios', { method:'POST', body: JSON.stringify(payload) });
    setStatus('statusUsuario','Usuário salvo com sucesso.');
    limparForm();
    await carregarUsuarios();
    await carregarAuditoria();
  }catch(e){ setStatus('statusUsuario', e.message, true); }
}

async function encerrarTodas(){
  const senhaMov = await window.pedirSenhaModal({ titulo:'Encerrar sessões', descricao:'Confirme sua senha para encerrar todas as sessões.', textoConfirmar:'Encerrar' });
  if(!senhaMov) return;
  try{
    await api('/api/opcoes/sessoes/encerrar-todas', { method:'POST', body: JSON.stringify({ senhaConfirmacao: senhaMov }) });
    setStatus('statusSessoes','Sessões encerradas. Faça login novamente.');
    setTimeout(()=>{ limparSessaoLocal(); window.location.replace('/login.html'); }, 800);
  }catch(e){ setStatus('statusSessoes', e.message, true); }
}

async function sair(evento){
  if (evento && typeof evento.preventDefault === 'function') evento.preventDefault();
  const token = getSessaoToken();
  try { sessionStorage.removeItem(CHAVE_SESSAO); localStorage.removeItem(CHAVE_SESSAO); } catch (_) {}
  limparSessaoLocal();
  try {
    if (token) {
      const ctrl = new AbortController();
      const timer = setTimeout(function () { ctrl.abort(); }, 1500);
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-session-token': token }, keepalive: true, signal: ctrl.signal }).catch(function () {}).finally(function () { clearTimeout(timer); });
    }
  } catch (_) {}
  window.location.replace('/login.html');
}
async function hardRefresh(){ try{ if('caches' in window){ const ks=await caches.keys(); await Promise.all(ks.map(k=>caches.delete(k))); } }catch(_){} const u=new URL(location.href); u.searchParams.set('_hr',Date.now().toString()); location.replace(u.toString()); }

(async function init(){
  const ok = await garantirAutenticacao(); if(!ok) return;
  try {
    await api('/api/opcoes/me'); // valida flag opcoes (403 redireciona)
  } catch(e){ setStatus('statusUsuario', e.message, true); return; }
  el('btnSalvarUsuario').addEventListener('click', salvarUsuario);
  el('btnLimparUsuario').addEventListener('click', ()=>{ limparForm(); setStatus('statusUsuario',''); });
  el('btnSalvarPluggyPix').addEventListener('click', salvarConfiguracaoPix);
  el('btnEncerrarTodasSessoes').addEventListener('click', encerrarTodas);
  const btnSair = el('botaoSair'); if (btnSair && !btnSair.__sairBound) { btnSair.__sairBound = true; btnSair.addEventListener('click', sair); }
  el('botaoHardRefresh').addEventListener('click', hardRefresh);
  limparForm();
  await Promise.all([carregarUsuarios(), carregarConfiguracoes(), carregarAuditoria()]);
})();
