const CATEGORIAS_SESSAO_KEY='api_banco_sessao_token';
const estadoCategorias={lista:[]};
function el(id){return document.getElementById(id);}
function token(){return sessionStorage.getItem(CATEGORIAS_SESSAO_KEY)||'';}
function limparSessao(){try{sessionStorage.removeItem(CATEGORIAS_SESSAO_KEY);}catch(_){}try{localStorage.removeItem(CATEGORIAS_SESSAO_KEY);}catch(_){}}
function escapar(v){return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function setStatus(msg,erro){const n=el('statusCategoria');if(!n)return;n.textContent=msg||'';n.style.color=erro?'var(--bad)':'var(--muted)';}

async function api(caminho,opcoes={}){
  const headers={'Content-Type':'application/json',...(opcoes.headers||{})};const t=token();if(t)headers['x-session-token']=t;
  const resp=await fetch(caminho,{...opcoes,headers});const dados=await resp.json().catch(()=>({}));
  if(!resp.ok){if(resp.status===401){limparSessao();window.location.replace('/login.html');}if(resp.status===403){const msg='Acesso negado. Você não tem permissão para acessar este módulo.';if(typeof window.mostrarModalAcessoNegado==='function')window.mostrarModalAcessoNegado(msg);else window.alert(msg);throw new Error(msg);}throw new Error(dados.error||'Não foi possível concluir a operação.');}
  return dados;
}

function limparFormulario(){el('formCategoria').reset();el('categoriaId').value='';el('categoriaCodigo').value='Gerado automaticamente ao salvar';el('categoriaStatus').value='ATIVA';el('tituloCategoria').textContent='Nova categoria';el('btnSalvarCategoria').textContent='Salvar categoria';el('btnCancelarCategoria').hidden=true;}
function renderCategorias(lista){
  estadoCategorias.lista=Array.isArray(lista)?lista:[];const tbody=el('tbodyCategorias');if(!tbody)return;
  if(!estadoCategorias.lista.length){tbody.innerHTML='<tr><td colspan="5" class="muted">Nenhuma categoria encontrada.</td></tr>';return;}
  tbody.innerHTML=estadoCategorias.lista.map(c=>'<tr><td>'+escapar(c.codigo)+'</td><td>'+escapar(c.nome)+'</td><td>'+escapar(c.descricao||'-')+'</td><td><span class="tag-status '+(c.status==='ATIVA'?'tag-ativo':'tag-inativo')+'">'+(c.status==='ATIVA'?'Ativa':'Inativa')+'</span></td><td><div class="acoes-categoria"><button class="sec" data-editar-categoria="'+escapar(c.id)+'" type="button">Editar</button></div></td></tr>').join('');
}
async function carregarCategorias(){const q=(el('buscaCategoria').value||'').trim();const params=new URLSearchParams();if(q)params.set('q',q);const r=await api('/api/cadastros/categorias-produtos?'+params.toString());renderCategorias(r.categorias||[]);}
function editarCategoria(id){const c=estadoCategorias.lista.find(x=>x.id===id);if(!c)return;el('categoriaId').value=c.id;el('categoriaCodigo').value=c.codigo;el('categoriaNome').value=c.nome;el('categoriaDescricao').value=c.descricao||'';el('categoriaStatus').value=c.status;el('tituloCategoria').textContent='Editar categoria';el('btnSalvarCategoria').textContent='Salvar alterações';el('btnCancelarCategoria').hidden=false;el('categoriaNome').focus();window.scrollTo({top:0,behavior:'smooth'});}
async function salvarCategoria(ev){ev.preventDefault();const id=(el('categoriaId').value||'').trim();const payload={nome:el('categoriaNome').value,descricao:el('categoriaDescricao').value,status:el('categoriaStatus').value};const btn=el('btnSalvarCategoria');btn.disabled=true;setStatus('Salvando categoria...');try{const r=await api(id?'/api/cadastros/categorias-produtos/'+encodeURIComponent(id):'/api/cadastros/categorias-produtos',{method:id?'PUT':'POST',body:JSON.stringify(payload)});setStatus('Categoria '+r.categoria.codigo+' salva com sucesso.');limparFormulario();await carregarCategorias();}catch(e){setStatus(e.message,true);}finally{btn.disabled=false;}}
async function sair(ev){if(ev)ev.preventDefault();const t=token();limparSessao();try{if(t)await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','x-session-token':t},keepalive:true});}catch(_){}window.location.replace('/login.html');}
async function hardRefresh(){try{if('caches'in window)await Promise.all((await caches.keys()).map(k=>caches.delete(k)));}catch(_){}const u=new URL(location.href);u.searchParams.set('_hr',Date.now().toString());location.replace(u.toString());}

(async function iniciar(){if(!token()){window.location.replace('/login.html');return;}try{await api('/api/auth/status');await carregarCategorias();}catch(e){setStatus(e.message,true);return;}el('formCategoria').addEventListener('submit',salvarCategoria);el('btnCancelarCategoria').addEventListener('click',limparFormulario);el('btnBuscarCategoria').addEventListener('click',()=>carregarCategorias().catch(e=>setStatus(e.message,true)));el('btnLimparBuscaCategoria').addEventListener('click',()=>{el('buscaCategoria').value='';carregarCategorias().catch(e=>setStatus(e.message,true));});el('buscaCategoria').addEventListener('keydown',ev=>{if(ev.key==='Enter'){ev.preventDefault();el('btnBuscarCategoria').click();}});el('tbodyCategorias').addEventListener('click',ev=>{const b=ev.target.closest('[data-editar-categoria]');if(b)editarCategoria(b.dataset.editarCategoria);});el('botaoSair').addEventListener('click',sair);el('botaoHardRefresh').addEventListener('click',hardRefresh);})();
