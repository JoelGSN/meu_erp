const CHAVE_SESSAO = 'api_banco_sessao_token';
const PERMISSOES_NOVAS = {
  'compras.solicitacao.criar':'permComprasSolicitacao',
  'compras.ordem.criar':'permComprasOrdem',
  'compras.ordem.criar_sem_solicitacao':'permComprasDireta',
  'cadastros.grupos_caixa.acessar':'permCadastroGruposCaixa',
  'cadastros.contas.acessar':'permCadastroContas',
  'cadastros.fornecedores.acessar':'permCadastroFornecedores',
  'cadastros.produtos.acessar':'permCadastroProdutos',
  'cadastros.categorias_produtos.acessar':'permCadastroCategorias',
  'cadastros.centros_custo.acessar':'permCadastroCentrosCusto',
  'cadastros.condicoes_pagamento.acessar':'permCadastroCondicoesPagamento',
  'cadastros.depositos.acessar':'permCadastroDepositos',
  'cadastros.motivos_estoque.acessar':'permCadastroMotivosEstoque',
  'cadastros.parametros_estoque.acessar':'permCadastroParametrosEstoque',
  'cadastros.tipos_documento.acessar':'permCadastroTiposDocumento',
  'cadastros.categorias_despesa.acessar':'permCadastroCategoriasDespesa',
  'dashboard.estoque.visualizar':'permDashboardEstoque',
  'dashboard.compras.visualizar':'permDashboardCompras',
  'dashboard.financeiro.visualizar':'permDashboardFinanceiro',
  'estoque.posicao.visualizar':'permEstoquePosicao',
  'estoque.movimentacao.registrar':'permEstoqueMovimentar',
  'estoque.movimentacao.consultar':'permEstoqueHistorico',
  'estoque.entrada.registrar':'permEstoqueEntrada',
  'estoque.saida.registrar':'permEstoqueSaida',
  'estoque.ajuste.registrar':'permEstoqueAjuste',
  'estoque.transferencia.registrar':'permEstoqueTransferencia',
  'estoque.inventario.visualizar':'permEstoqueInventarioVisualizar',
  'estoque.inventario.realizar':'permEstoqueInventarioRealizar',
  'estoque.inventario.excluir':'permEstoqueInventarioExcluir',
  'estoque.relatorios.visualizar':'permEstoqueRelatorios',
  'financeiro.contas_pagar.visualizar':'permPagarVisualizar',
  'financeiro.contas_pagar.criar':'permPagarCriar',
  'financeiro.contas_pagar.editar':'permPagarEditar',
  'financeiro.contas_pagar.pagar':'permPagarPagar',
  'financeiro.contas_pagar.estornar':'permPagarEstornar',
  'financeiro.contas_pagar.cancelar':'permPagarCancelar',
  'financeiro.contas_pagar.conferir':'permPagarConferir',
  'financeiro.contas_pagar.relatorios':'permPagarRelatorios',
  'financeiro.contas_pagar.exportar':'permPagarExportar',
};
let usuarioAtual = null;
function el(id){ return document.getElementById(id); }
function podeAdministrarUsuarios(){ return ['ADMIN','PROPRIETARIO'].includes(String(usuarioAtual?.perfil || '')); }
function ehProprietario(){ return String(usuarioAtual?.perfil || '') === 'PROPRIETARIO'; }
function getSessaoToken(){ return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal(){ try { sessionStorage.removeItem(CHAVE_SESSAO); } catch(_){} try { localStorage.removeItem(CHAVE_SESSAO); } catch(_){} }
function setStatus(id,msg,erro){ const n=el(id); if(!n) return; n.textContent=msg||''; n.classList.toggle('erro',Boolean(erro)); }
function clonarTemplate(id){ return el(id).content.cloneNode(true); }
function preencherTexto(root,campo,valor){ root.querySelector(`[data-field="${campo}"]`).textContent=valor??''; }
function mostrarLinhaVazia(tbody,colunas,mensagem,erro=false){
  const linha=clonarTemplate('templateLinhaVaziaOpcoes');
  const celula=linha.querySelector('td');
  celula.colSpan=colunas;celula.textContent=mensagem;
  if(erro)celula.classList.add('erro');
  tbody.replaceChildren(linha);
}

async function api(path, options={}){
  const headers = { 'Content-Type':'application/json', ...(options.headers||{}) };
  const token = getSessaoToken();
  if(token) headers['x-session-token'] = token;
  const resp = await fetch(path,{...options, headers});
  const data = await resp.json().catch(()=>({}));
  if(!resp.ok){
    if(resp.status===401 && /sessao invalida|sessao expirada|autenticacao necessaria/i.test(String(data.error || ''))){ limparSessaoLocal(); window.location.replace('/login.html'); }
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
  ['flagExtrato','flagRecebimento','flagConciliacao','flagValidacaoPix','flagOpcoes','usuarioAtivo'].forEach((id)=>{ const n=el(id); if(n) n.checked = (id==='usuarioAtivo'); });
  Object.values(PERMISSOES_NOVAS).forEach((id)=>{const n=el(id);if(n){n.checked=false;n.disabled=false;}});
  ['usuarioUsername','usuarioPerfil','flagExtrato','flagRecebimento','flagConciliacao','flagValidacaoPix','flagOpcoes','usuarioAtivo'].forEach(id=>{ const n=el(id); if(n) n.disabled=false; });
  el('usuarioAtivo').disabled = !podeAdministrarUsuarios();
  el('perfilAdmin').hidden = !ehProprietario();
  sincronizarPerfilForm();
}

function sincronizarPerfilForm(perfil=el('usuarioPerfil').value){
  const admin = ['ADMIN','PROPRIETARIO'].includes(String(perfil));
  document.querySelectorAll('.permissoes-especiais').forEach(fieldset=>fieldset.classList.toggle('permissoes-somente-leitura',admin));
  ['flagExtrato','flagRecebimento','flagConciliacao','flagValidacaoPix','flagOpcoes'].forEach(id=>{
    const campo = el(id);
    if(admin) campo.checked = true;
    campo.disabled = admin;
  });
  Object.values(PERMISSOES_NOVAS).forEach(id=>{
    const campo=el(id);
    if(!campo)return;
    if(admin)campo.checked=true;
    campo.disabled=admin;
  });
}

async function carregarUsuarios(){
  const tbody = el('tabelaUsuarios');
  try {
    const r = await api('/api/opcoes/usuarios');
    const usuarios = Array.isArray(r.usuarios) ? r.usuarios : [];
    if(!usuarios.length){ mostrarLinhaVazia(tbody,5,'Nenhum usuário.'); return; }
    const linhas = usuarios.map(u=>{
      const permissoes = u.flags || {};
      const qtdCadastros=Object.keys(PERMISSOES_NOVAS).filter(k=>k.startsWith('cadastros.')&&permissoes[k]).length+Number(!!permissoes.flag_opcoes);
      const qtdEstoque=Object.keys(PERMISSOES_NOVAS).filter(k=>k.startsWith('estoque.')&&permissoes[k]).length;
      const totalCad = Object.keys(PERMISSOES_NOVAS).filter(k=>k.startsWith('cadastros.')).length + 1;
      const totalEst = Object.keys(PERMISSOES_NOVAS).filter(k=>k.startsWith('estoque.')).length;
      const flags = `E:${permissoes.flag_extrato ? '1' : '0'} R:${permissoes.flag_recebimento ? '1' : '0'} K:${permissoes.flag_conciliacao ? '1' : '0'} V:${permissoes.flag_validacao_pix ? '1' : '0'} | Cadastros:${qtdCadastros}/${totalCad} | Compras:${Number(!!permissoes['compras.solicitacao.criar'])+Number(!!permissoes['compras.ordem.criar'])+Number(!!permissoes['compras.ordem.criar_sem_solicitacao'])}/3 | Estoque:${qtdEstoque}/${totalEst} | Pagar:${Object.keys(PERMISSOES_NOVAS).filter(k=>k.startsWith('financeiro.')&&permissoes[k]).length}/7`;
      const ativo = u.ativo ? 'Sim' : 'Não';
      const podeEditar = !(u.perfil === 'ADMIN' && !ehProprietario()) && !(u.perfil === 'PROPRIETARIO' && !ehProprietario());
      const podeAlterarStatus = podeAdministrarUsuarios() && u.perfil !== 'PROPRIETARIO' && u.id !== usuarioAtual?.id;
      const linha=clonarTemplate('templateUsuario');
      preencherTexto(linha,'usuario',u.username);preencherTexto(linha,'perfil',u.perfil);
      preencherTexto(linha,'flags',flags);preencherTexto(linha,'ativo',ativo);
      const editar=linha.querySelector('[data-action="editar"]');
      editar.dataset.id=u.id;editar.hidden=!podeEditar;
      const status=linha.querySelector('[data-action="status"]');
      status.dataset.id=u.id;status.dataset.ativo=u.ativo?'0':'1';
      status.textContent=u.ativo?'Inativar':'Ativar';status.hidden=!podeAlterarStatus;
      return linha;
    });
    tbody.replaceChildren(...linhas);
    tbody.querySelectorAll('.btn-editar-usuario').forEach(btn=>btn.addEventListener('click', ()=> preencherForm(usuarios.find(x=>x.id===btn.dataset.id))));
    tbody.querySelectorAll('.btn-status-usuario').forEach(btn=>btn.addEventListener('click', ()=> alterarStatusUsuario(btn.dataset.id, Number(btn.dataset.ativo))));
  } catch (e) {
    mostrarLinhaVazia(tbody,5,'Erro ao carregar usuários.',true);
    setStatus('statusUsuario', e.message, true);
  }
}

function preencherForm(u){
  if(!u) return;
  const permissoes = u.flags || {};
  el('usuarioId').value=u.id; el('usuarioUsername').value=u.username||''; el('usuarioNome').value=u.nomeExibicao||''; el('usuarioPerfil').value=u.perfil||'OPERADOR'; el('usuarioSenha').value=''; el('usuarioSenha2').value='';
  el('flagExtrato').checked=!!permissoes.flag_extrato; el('flagRecebimento').checked=!!permissoes.flag_recebimento; if(el('flagConciliacao')) el('flagConciliacao').checked=!!permissoes.flag_conciliacao; if(el('flagValidacaoPix')) el('flagValidacaoPix').checked=!!permissoes.flag_validacao_pix; el('flagOpcoes').checked=!!permissoes.flag_opcoes; el('usuarioAtivo').checked=!!u.ativo;
  Object.entries(PERMISSOES_NOVAS).forEach(([nome,id])=>{const n=el(id);if(n){n.checked=!!permissoes[nome];n.disabled=false;}});
  el('perfilAdmin').hidden = !ehProprietario();
  el('usuarioAtivo').disabled = !podeAdministrarUsuarios();
  sincronizarPerfilForm();
  if(String(u.perfil)==='PROPRIETARIO'){ ['usuarioUsername','usuarioPerfil','flagExtrato','flagRecebimento','flagConciliacao','flagValidacaoPix','flagOpcoes','usuarioAtivo'].forEach(id=>{ const n=el(id); if(n) n.disabled=true; }); setStatus('statusUsuario','Proprietário: edição limitada nesta etapa (sem rebaixar/desativar).'); }
  else { ['usuarioUsername','usuarioPerfil','flagExtrato','flagRecebimento','flagConciliacao','flagValidacaoPix','flagOpcoes','usuarioAtivo'].forEach(id=>{ const n=el(id); if(n) n.disabled=false; }); setStatus('statusUsuario','Editando usuário.'); }
  el('usuarioAtivo').disabled = !podeAdministrarUsuarios() || String(u.perfil) === 'PROPRIETARIO';
  if (['ADMIN','PROPRIETARIO'].includes(String(u.perfil))) sincronizarPerfilForm(u.perfil);
}

async function alterarStatusUsuario(id, ativo){
  const acao = ativo ? 'ativar' : 'inativar';
  const senha = await window.pedirSenhaModal({ titulo:`Confirmar ${acao} de usuario`, descricao:`Digite sua senha para ${acao} este usuario.`, textoConfirmar:'Confirmar' });
  if(!senha) return;
  try{
    await api(`/api/opcoes/usuarios/${encodeURIComponent(id)}/status`, { method:'PATCH', body:JSON.stringify({ ativo, senhaConfirmacao:senha }) });
    setStatus('statusUsuario',`Usuario ${ativo ? 'ativado' : 'inativado'} com sucesso.`);
    await carregarUsuarios();
    await carregarAuditoria();
  }catch(e){ setStatus('statusUsuario',e.message,true); }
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
    if(!logs.length){ mostrarLinhaVazia(tbody,4,'Sem registros.'); return; }
    const linhas=logs.map(log=>{
      const linha=clonarTemplate('templateLogAuditoria');
      preencherTexto(linha,'data',new Date(log.criado_em).toLocaleString('pt-BR'));
      preencherTexto(linha,'usuario',log.username||'-');preencherTexto(linha,'acao',log.acao);
      preencherTexto(linha,'detalhe',log.detalhe||'');
      return linha;
    });
    tbody.replaceChildren(...linhas);
  } catch (e) {
    mostrarLinhaVazia(tbody,4,'Erro ao carregar auditoria.',true);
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
    flag_conciliacao: el('flagConciliacao') && el('flagConciliacao').checked ? 1 : 0,
    flag_validacao_pix: el('flagValidacaoPix') && el('flagValidacaoPix').checked ? 1 : 0,
    flag_opcoes: el('flagOpcoes').checked ? 1 : 0,
    ...Object.fromEntries(Object.entries(PERMISSOES_NOVAS).map(([nome,id])=>[nome,el(id).checked?1:0])),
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
    const r = id
      ? await api(`/api/opcoes/usuarios/${encodeURIComponent(id)}`, { method:'PUT', body: JSON.stringify(payload) })
      : await api('/api/opcoes/usuarios', { method:'POST', body: JSON.stringify(payload) });
    if (!r || !r.usuario || r.usuario.username !== payload.username.toLowerCase()) throw new Error('A API nao confirmou os dados do usuario.');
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
    const me = await api('/api/opcoes/me'); // valida flag opcoes (403 redireciona)
    usuarioAtual = me.usuario || null;
  } catch(e){ setStatus('statusUsuario', e.message, true); return; }
  el('perfilAdmin').hidden = !ehProprietario();
  el('usuarioPerfil').addEventListener('change', sincronizarPerfilForm);
  el('btnSalvarUsuario').addEventListener('click', salvarUsuario);
  el('btnLimparUsuario').addEventListener('click', ()=>{ limparForm(); setStatus('statusUsuario',''); });
  el('btnSalvarPluggyPix').addEventListener('click', salvarConfiguracaoPix);
  el('btnEncerrarTodasSessoes').addEventListener('click', encerrarTodas);
  const btnSair = el('botaoSair'); if (btnSair && !btnSair.__sairBound) { btnSair.__sairBound = true; btnSair.addEventListener('click', sair); }
  el('botaoHardRefresh').addEventListener('click', hardRefresh);
  limparForm();
  await Promise.all([carregarUsuarios(), carregarConfiguracoes(), carregarAuditoria()]);
})();
