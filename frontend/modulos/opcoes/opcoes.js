const CHAVE_SESSAO = 'api_banco_sessao_token';
function el(id){ return document.getElementById(id); }
function getSessaoToken(){ return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal(){ sessionStorage.removeItem(CHAVE_SESSAO); }
function setStatus(id,msg,erro){ const n=el(id); if(!n) return; n.textContent=msg||''; n.style.color=erro ? 'var(--bad)' : 'var(--muted)'; }

async function api(path, options={}){
  const headers = { 'Content-Type':'application/json', ...(options.headers||{}) };
  const token = getSessaoToken();
  if(token) headers['x-session-token'] = token;
  const resp = await fetch(path,{...options, headers});
  const data = await resp.json().catch(()=>({}));
  if(!resp.ok){
    if(resp.status===401){ limparSessaoLocal(); window.location.replace('/login.html'); }
    if(resp.status===403){ alert(data.error || 'Acesso negado para este modulo.'); window.location.replace('/index.html'); }
    throw new Error(data.error || 'Erro na requisicao.');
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
  ['flagExtrato','flagRecebimento','flagCadastros','flagOpcoes','flagConciliacao','usuarioAtivo'].forEach((id)=>{ const n=el(id); if(n) n.checked = (id==='usuarioAtivo'); });
  ['usuarioUsername','usuarioPerfil','flagExtrato','flagRecebimento','flagCadastros','flagOpcoes','flagConciliacao','usuarioAtivo'].forEach(id=>{ const n=el(id); if(n) n.disabled=false; });
}

async function carregarUsuarios(){
  const r = await api('/api/opcoes/usuarios');
  const usuarios = Array.isArray(r.usuarios)?r.usuarios:[];
  const tbody = el('tabelaUsuarios');
  if(!usuarios.length){ tbody.innerHTML='<tr><td colspan="5" style="color:var(--muted)">Nenhum usuario.</td></tr>'; return; }
  tbody.innerHTML = usuarios.map(u=>{
    const flags = `E:${u.flag_extrato?'1':'0'} R:${u.flag_recebimento?'1':'0'} C:${u.flag_cadastros?'1':'0'} O:${u.flag_opcoes?'1':'0'} K:${u.flag_conciliacao?'1':'0'}`;
    const ativo = u.ativo ? 'Sim':'Nao';
    const acoes = `<button class="sec btn-editar-usuario" data-id="${u.id}" type="button" style="width:auto;margin:0 4px 0 0;padding:4px 8px">Editar</button>` +
      (String(u.perfil)==='PROPRIETARIO' ? '' : `<button class="sec btn-remover-usuario" data-id="${u.id}" type="button" style="width:auto;margin:0;padding:4px 8px">Remover</button>`);
    return `<tr><td>${u.username}</td><td>${u.perfil}</td><td style="font-size:11px">${flags}</td><td>${ativo}</td><td>${acoes}</td></tr>`;
  }).join('');
  tbody.querySelectorAll('.btn-editar-usuario').forEach(btn=>btn.addEventListener('click', ()=> preencherForm(usuarios.find(x=>x.id===btn.dataset.id))));
  tbody.querySelectorAll('.btn-remover-usuario').forEach(btn=>btn.addEventListener('click', ()=> removerUsuario(btn.dataset.id)));
}

function preencherForm(u){
  if(!u) return;
  el('usuarioId').value=u.id; el('usuarioUsername').value=u.username||''; el('usuarioNome').value=u.nome_exibicao||''; el('usuarioPerfil').value=u.perfil||'OPERADOR'; el('usuarioSenha').value=''; el('usuarioSenha2').value='';
  el('flagExtrato').checked=!!u.flag_extrato; el('flagRecebimento').checked=!!u.flag_recebimento; el('flagCadastros').checked=!!u.flag_cadastros; el('flagOpcoes').checked=!!u.flag_opcoes; el('flagConciliacao').checked=!!u.flag_conciliacao; el('usuarioAtivo').checked=!!u.ativo;
  const dono = String(u.perfil)==='PROPRIETARIO';
  ['usuarioUsername','usuarioPerfil','flagExtrato','flagRecebimento','flagCadastros','flagOpcoes','flagConciliacao','usuarioAtivo'].forEach(id=>{ const n=el(id); if(n) n.disabled=dono; });
  setStatus('statusUsuario', dono ? 'Proprietario: edicao limitada (sem rebaixar/desativar).' : 'Editando usuario.');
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
    senhaMov = await window.pedirSenhaModal({ titulo:'Confirmar configuracao', descricao:'Digite sua senha para alterar a configuracao de criacao Pix (Pluggy/offline).', textoConfirmar:'Confirmar' });
  } else {
    senhaMov = window.prompt('Digite sua senha para confirmar a acao:');
  }
  if(!senhaMov) return setStatus('statusWebhook','Acao cancelada.');
  try {
    const r = await api('/api/opcoes/configuracoes', { method:'POST', body: JSON.stringify({ pixPluggyAtivo: ativo ? 1 : 0, senhaConfirmacao: senhaMov }) });
    const salvoAtivo = !!(r && r.configuracoes && r.configuracoes.pixPluggyAtivo);
    const cb = el('flagPluggyPixAtivo'); if (cb) cb.checked = salvoAtivo;
    setStatus('statusWebhook', salvoAtivo ? 'Modo Pluggy ligado para criacao de cobranca Pix.' : 'Modo offline/local ligado (QR Code e copia e cola gerados localmente).');
    await carregarAuditoria();
  } catch (e) {
    setStatus('statusWebhook', e.message, true);
  }
}

async function carregarAuditoria(){
  const r = await api('/api/opcoes/auditoria?limite=30');
  const logs = Array.isArray(r.logs)?r.logs:[];
  const tbody = el('tabelaAuditoria');
  if(!logs.length){ tbody.innerHTML='<tr><td colspan="4" style="color:var(--muted)">Sem registros.</td></tr>'; return; }
  tbody.innerHTML = logs.map(l=>`<tr><td style="font-size:11px">${new Date(l.criado_em).toLocaleString('pt-BR')}</td><td>${l.username||'-'}</td><td>${l.acao}</td><td style="font-size:11px">${l.detalhe||''}</td></tr>`).join('');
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
    flag_extrato: el('flagExtrato').checked?1:0,
    flag_recebimento: el('flagRecebimento').checked?1:0,
    flag_cadastros: el('flagCadastros').checked?1:0,
    flag_opcoes: el('flagOpcoes').checked?1:0,
    flag_conciliacao: el('flagConciliacao').checked?1:0,
    ativo: el('usuarioAtivo').checked?1:0,
  };
  if(!payload.username) return setStatus('statusUsuario','Informe o usuario.',true);
  if(!id && !payload.senha) return setStatus('statusUsuario','Informe a senha para novo usuario.',true);
  if(payload.senha && payload.senha !== senhaNova2) return setStatus('statusUsuario','As senhas do usuario nao conferem.',true);
  let senhaMov = null;
  if (typeof window.pedirSenhaModal === 'function') {
    senhaMov = await window.pedirSenhaModal({ titulo:'Confirmar acao', descricao:'Digite sua senha para salvar usuario/flags.', textoConfirmar:'Confirmar' });
  } else {
    senhaMov = window.prompt('Digite sua senha para confirmar a acao:');
  }
  if(!senhaMov) return setStatus('statusUsuario','Acao cancelada.');
  payload.senhaConfirmacao = senhaMov;
  try{
    if(id) await api(`/api/opcoes/usuarios/${encodeURIComponent(id)}`, { method:'PUT', body: JSON.stringify(payload) });
    else await api('/api/opcoes/usuarios', { method:'POST', body: JSON.stringify(payload) });
    setStatus('statusUsuario','Usuario salvo com sucesso.');
    limparForm();
    await carregarUsuarios();
    await carregarAuditoria();
  }catch(e){ setStatus('statusUsuario', e.message, true); }
}

async function removerUsuario(id){
  if(!id) return;
  if(!window.confirm('Remover este usuario?')) return;
  let senhaMov = null;
  if (typeof window.pedirSenhaModal === 'function') {
    senhaMov = await window.pedirSenhaModal({ titulo:'Confirmar remocao', descricao:'Digite sua senha para remover o usuario.', textoConfirmar:'Remover' });
  } else {
    senhaMov = window.prompt('Digite sua senha para confirmar a remocao:');
  }
  if(!senhaMov) return;
  try{
    await api(`/api/opcoes/usuarios/${encodeURIComponent(id)}`, { method:'DELETE', body: JSON.stringify({ senhaConfirmacao: senhaMov }) });
    setStatus('statusUsuario','Usuario removido.');
    limparForm();
    await carregarUsuarios();
    await carregarAuditoria();
  }catch(e){ setStatus('statusUsuario', e.message, true); }
}

async function encerrarTodas(){
  const senhaMov = await window.pedirSenhaModal({ titulo:'Encerrar sessoes', descricao:'Confirme sua senha para encerrar todas as sessoes.', textoConfirmar:'Encerrar' });
  if(!senhaMov) return;
  try{
    await api('/api/opcoes/sessoes/encerrar-todas', { method:'POST', body: JSON.stringify({ senhaConfirmacao: senhaMov }) });
    setStatus('statusSessoes','Sessoes encerradas. Faca login novamente.');
    setTimeout(()=>{ limparSessaoLocal(); window.location.replace('/login.html'); }, 800);
  }catch(e){ setStatus('statusSessoes', e.message, true); }
}

async function sair(){ try{ await api('/api/auth/logout',{method:'POST'});}catch(_){} limparSessaoLocal(); window.location.replace('/login.html'); }
async function hardRefresh(){ try{ if('caches' in window){ const ks=await caches.keys(); await Promise.all(ks.map(k=>caches.delete(k))); } }catch(_){} const u=new URL(location.href); u.searchParams.set('_hr',Date.now().toString()); location.replace(u.toString()); }

(async function init(){
  const ok = await garantirAutenticacao(); if(!ok) return;
  try {
    await api('/api/opcoes/me');
  } catch(e){ setStatus('statusUsuario', e.message, true); return; }
  el('btnSalvarUsuario').addEventListener('click', salvarUsuario);
  el('btnLimparUsuario').addEventListener('click', ()=>{ limparForm(); setStatus('statusUsuario',''); });
  el('btnSalvarPluggyPix').addEventListener('click', salvarConfiguracaoPix);
  el('btnEncerrarTodasSessoes').addEventListener('click', encerrarTodas);
  el('botaoSair').addEventListener('click', sair);
  el('botaoHardRefresh').addEventListener('click', hardRefresh);
  limparForm();
  await carregarUsuarios();
  await carregarConfiguracoes();
  await carregarAuditoria();
})();
