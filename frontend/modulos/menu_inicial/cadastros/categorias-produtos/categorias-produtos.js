const CATEGORIAS_SESSAO_KEY='api_banco_sessao_token';
const estadoCategorias={lista:[]};
function el(id){return document.getElementById(id);}
function token(){return sessionStorage.getItem(CATEGORIAS_SESSAO_KEY)||'';}
function limparSessao(){try{sessionStorage.removeItem(CATEGORIAS_SESSAO_KEY);}catch(_){}try{localStorage.removeItem(CATEGORIAS_SESSAO_KEY);}catch(_){}}
function clonarTemplate(id){return el(id).content.cloneNode(true);}
function preencherTexto(root,campo,valor){root.querySelector(`[data-field="${campo}"]`).textContent=valor??'';}
function setStatus(msg,erro){const n=el('statusCategoria');if(!n)return;n.textContent=msg||'';n.classList.toggle('erro',Boolean(erro));}

async function api(caminho,opcoes={}){
  const headers={'Content-Type':'application/json',...(opcoes.headers||{})};const t=token();if(t)headers['x-session-token']=t;
  const resp=await fetch(caminho,{...opcoes,headers});const dados=await resp.json().catch(()=>({}));
  if(!resp.ok){if(resp.status===401){limparSessao();window.location.replace('/login.html');}if(resp.status===403){const msg='Acesso negado. Você não tem permissão para acessar este módulo.';if(typeof window.mostrarModalAcessoNegado==='function')window.mostrarModalAcessoNegado(msg);else window.alert(msg);throw new Error(msg);}throw new Error(dados.error||'Não foi possível concluir a operação.');}
  return dados;
}

function limparFormulario(){el('formCategoria').reset();el('categoriaId').value='';el('categoriaCodigo').value='';el('categoriaCodigo').readOnly=false;el('categoriaStatus').value='ATIVA';el('tituloCategoria').textContent='Nova categoria';el('btnSalvarCategoria').textContent='Salvar categoria';el('btnCancelarCategoria').hidden=true;}
function renderCategorias(lista){
  estadoCategorias.lista=Array.isArray(lista)?lista:[];const tbody=el('tbodyCategorias');if(!tbody)return;
  if(!estadoCategorias.lista.length){const row=clonarTemplate('templateLinhaVaziaCategoria');row.querySelector('td').textContent='Nenhuma categoria encontrada.';tbody.replaceChildren(row);return;}
  const rows=estadoCategorias.lista.map(c=>{
    const row=clonarTemplate('templateCategoria');
    preencherTexto(row,'codigo',c.codigo);
    preencherTexto(row,'nome',c.nome);
    preencherTexto(row,'centroCusto',c.centroCustoNome||'—');
    preencherTexto(row,'descricao',c.descricao||'-');
    const status=row.querySelector('[data-field="status"]');
    status.textContent=c.status==='ATIVA'?'Ativa':'Inativa';
    status.classList.add(c.status==='ATIVA'?'tag-ativo':'tag-inativo');
    row.querySelector('[data-action="editar"]').dataset.editarCategoria=c.id;
    return row;
  });
  tbody.replaceChildren(...rows);
}
async function carregarCentrosCusto(){try{const r=await api('/api/cadastros/centros-custo?status=ATIVA');const sel=el('categoriaCentroCusto');if(!sel)return;sel.replaceChildren(new Option('Selecione o centro de custo...',''));for(const cc of (r.centros||[])){sel.appendChild(new Option(`${cc.codigo} — ${cc.nome}`,cc.id));}}catch(_){}}
async function carregarCategorias(){const q=(el('buscaCategoria').value||'').trim();const params=new URLSearchParams();if(q)params.set('q',q);const r=await api('/api/cadastros/categorias-produtos?'+params.toString());renderCategorias(r.categorias||[]);}
function editarCategoria(id){const c=estadoCategorias.lista.find(x=>x.id===id);if(!c)return;el('categoriaId').value=c.id;el('categoriaCodigo').value=c.codigo;el('categoriaCodigo').readOnly=true;el('categoriaNome').value=c.nome;el('categoriaCentroCusto').value=c.centroCustoId||'';el('categoriaDescricao').value=c.descricao||'';el('categoriaStatus').value=c.status;el('tituloCategoria').textContent='Editar categoria';el('btnSalvarCategoria').textContent='Salvar alterações';el('btnCancelarCategoria').hidden=false;el('categoriaNome').focus();window.scrollTo({top:0,behavior:'smooth'});}
async function salvarCategoria(ev){ev.preventDefault();const id=(el('categoriaId').value||'').trim();const payload={nome:el('categoriaNome').value,centroCustoId:el('categoriaCentroCusto').value,descricao:el('categoriaDescricao').value,status:el('categoriaStatus').value};if(!id && el('categoriaCodigo').value.trim()) payload.codigo=el('categoriaCodigo').value.trim();const btn=el('btnSalvarCategoria');btn.disabled=true;setStatus('Salvando categoria...');try{const r=await api(id?'/api/cadastros/categorias-produtos/'+encodeURIComponent(id):'/api/cadastros/categorias-produtos',{method:id?'PUT':'POST',body:JSON.stringify(payload)});setStatus('Categoria '+r.categoria.codigo+' salva com sucesso.');limparFormulario();await carregarCategorias();}catch(e){setStatus(e.message,true);}finally{btn.disabled=false;}}
async function sair(ev){if(ev)ev.preventDefault();const t=token();limparSessao();try{if(t)await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','x-session-token':t},keepalive:true});}catch(_){}window.location.replace('/login.html');}
async function hardRefresh(){try{if('caches'in window)await Promise.all((await caches.keys()).map(k=>caches.delete(k)));}catch(_){}const u=new URL(location.href);u.searchParams.set('_hr',Date.now().toString());location.replace(u.toString());}

(async function iniciar(){if(!token()){window.location.replace('/login.html');return;}try{await api('/api/auth/status');await Promise.all([carregarCentrosCusto(),carregarCategorias()]);}catch(e){setStatus(e.message,true);return;}el('formCategoria').addEventListener('submit',salvarCategoria);el('btnCancelarCategoria').addEventListener('click',limparFormulario);el('btnBuscarCategoria').addEventListener('click',()=>carregarCategorias().catch(e=>setStatus(e.message,true)));el('btnLimparBuscaCategoria').addEventListener('click',()=>{el('buscaCategoria').value='';carregarCategorias().catch(e=>setStatus(e.message,true));});el('buscaCategoria').addEventListener('keydown',ev=>{if(ev.key==='Enter'){ev.preventDefault();el('btnBuscarCategoria').click();}});el('tbodyCategorias').addEventListener('click',ev=>{const b=ev.target.closest('[data-editar-categoria]');if(b)editarCategoria(b.dataset.editarCategoria);});el('botaoSair').addEventListener('click',sair);el('botaoHardRefresh').addEventListener('click',hardRefresh);})();
