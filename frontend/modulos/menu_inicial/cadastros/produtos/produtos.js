const SESSAO_KEY = 'api_banco_sessao_token';
const UNIDADES_LABEL = { UN:'UN', KG:'KG', G:'G', LT:'LT', ML:'ML', MT:'MT', M2:'M²', M3:'M³', CX:'CX', PCT:'PCT', FD:'FD', PAR:'PAR', RL:'RL', SC:'SC' };
const estadoProdutos = { pagina:1, limite:20, paginas:1, categorias:[], lista:[], produtoEditado:null, produtoEstoque:null, produtoHistorico:null, paginaHistorico:1, paginasHistorico:1, operacaoCadastroId:null, operacaoEstoqueId:null };
function el(id){ return document.getElementById(id); }
function token(){ return sessionStorage.getItem(SESSAO_KEY) || ''; }
function limparSessao(){ try{sessionStorage.removeItem(SESSAO_KEY);}catch(_){} try{localStorage.removeItem(SESSAO_KEY);}catch(_){} }
function setStatus(id, msg, erro){ const n=el(id); if(!n)return; n.textContent=msg||''; n.classList.toggle('erro',Boolean(erro)); }
function clonarTemplate(id){ return el(id).content.cloneNode(true); }
function preencherTexto(root,campo,valor){ root.querySelector(`[data-field="${campo}"]`).textContent=valor??''; }
function fmtQtd(v){ return new Intl.NumberFormat('pt-BR',{minimumFractionDigits:0,maximumFractionDigits:6}).format(Number(v||0)); }
function fmtData(v){ if(!v)return '-'; const d=new Date(v); return Number.isNaN(d.getTime())?String(v):d.toLocaleString('pt-BR'); }
function novoUuid(){ if(window.crypto?.randomUUID)return window.crypto.randomUUID(); return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.random()*16|0;return(c==='x'?r:(r&3|8)).toString(16);}); }

async function api(caminho, opcoes={}){
  const headers={'Content-Type':'application/json',...(opcoes.headers||{})};
  const t=token(); if(t)headers['x-session-token']=t;
  const resp=await fetch(caminho,{...opcoes,headers});
  const dados=await resp.json().catch(()=>({}));
  if(!resp.ok){
    if(resp.status===401){limparSessao();window.location.replace('/login.html');}
    if(resp.status===403){const msg='Acesso negado. Você não tem permissão para acessar este módulo.';if(typeof window.mostrarModalAcessoNegado==='function')window.mostrarModalAcessoNegado(msg);else window.alert(msg);throw new Error(msg);}
    throw new Error(dados.error||'Não foi possível concluir a operação.');
  }
  return dados;
}

function renderOpcoesCategoria(categoriaSelecionada){
  const select=el('produtoCategoria'); if(!select)return;
  const atual=categoriaSelecionada===undefined?select.value:categoriaSelecionada;
  const ativas=estadoProdutos.categorias.filter(c=>c.status==='ATIVA');
  const opcoes=[criarOpcaoCategoria('','Sem categoria')];
  ativas.forEach(c=>opcoes.push(criarOpcaoCategoria(c.id,c.codigo+' — '+c.nome)));
  const categoriaAtual=estadoProdutos.categorias.find(c=>c.id===atual);
  if(categoriaAtual&&categoriaAtual.status!=='ATIVA')opcoes.push(criarOpcaoCategoria(categoriaAtual.id,categoriaAtual.codigo+' — '+categoriaAtual.nome+' (inativa; vínculo atual)'));
  select.replaceChildren(...opcoes); select.value=atual;
}

function criarOpcaoCategoria(valor,texto){
  const opcao=clonarTemplate('templateOpcaoCategoria').querySelector('option');
  opcao.value=valor;opcao.textContent=texto;return opcao;
}

function renderFiltroCategoria(){
  const select=el('filtroCategoriaProduto'); if(!select)return;
  const atual=select.value;
  const opcoes=[criarOpcaoCategoria('','Todas')];
  estadoProdutos.categorias.forEach(c=>opcoes.push(criarOpcaoCategoria(c.id,c.codigo+' — '+c.nome+(c.status==='INATIVA'?' (inativa)':''))));
  select.replaceChildren(...opcoes);
  select.value=atual;
}

async function carregarCategorias(){
  const r=await api('/api/cadastros/categorias-produtos');
  estadoProdutos.categorias=Array.isArray(r.categorias)?r.categorias:[];
  renderOpcoesCategoria(); renderFiltroCategoria();
}

function atualizarIndicadores(resumo={}){
  if(el('totalProdutos'))el('totalProdutos').textContent=String(resumo.total||0);
  if(el('produtosAtivos'))el('produtosAtivos').textContent=String(resumo.ativos||0);
  if(el('produtosInativos'))el('produtosInativos').textContent=String(resumo.inativos||0);
  if(el('produtosEstoqueZero'))el('produtosEstoqueZero').textContent=String(resumo.estoqueZero||0);
}

function renderProdutos(lista){
  const tbody=el('tbodyProdutos'); if(!tbody)return;
  estadoProdutos.lista=Array.isArray(lista)?lista:[];
  if(!lista.length){const row=clonarTemplate('templateLinhaVaziaProduto');row.querySelector('td').textContent='Nenhum produto encontrado.';tbody.replaceChildren(row);return;}
  const rows=estadoProdutos.lista.map(p=>{
    const inativo=p.status==='INATIVO';
    const row=clonarTemplate('templateProduto');
    preencherTexto(row,'codigo',p.codigo);preencherTexto(row,'nome',p.nome);
    preencherTexto(row,'barras',p.codigoBarras||'');preencherTexto(row,'categoria',p.categoria||'-');
    preencherTexto(row,'unidade',UNIDADES_LABEL[p.unidadeMedida]||p.unidadeMedida);
    preencherTexto(row,'marca',p.marca||'-');preencherTexto(row,'estoque',fmtQtd(p.estoqueAtual));
    const status=row.querySelector('[data-field="status"]');
    status.textContent=inativo?'Inativo':'Ativo';status.classList.add(inativo?'tag-inativo':'tag-ativo');
    row.querySelectorAll('[data-produto-acao]').forEach(button=>{button.dataset.id=p.id;});
    return row;
  });
  tbody.replaceChildren(...rows);
}

async function carregarProdutos(){
  const params=new URLSearchParams({pagina:String(estadoProdutos.pagina),limite:String(estadoProdutos.limite)});
  const q=(el('filtroBuscaProduto')?.value||'').trim();
  const categoriaId=el('filtroCategoriaProduto')?.value||'';
  const status=el('filtroStatusProduto')?.value||'TODOS';
  if(q)params.set('q',q);if(categoriaId)params.set('categoriaId',categoriaId);if(status!=='TODOS')params.set('status',status);
  if(el('filtroEstoqueZero')?.checked)params.set('estoqueZero','true');
  const r=await api('/api/cadastros/produtos?'+params.toString());
  renderProdutos(Array.isArray(r.produtos)?r.produtos:[]);
  atualizarIndicadores(r.resumo||{});
  estadoProdutos.paginas=r.paginacao?.paginas||1;
  if(el('textoPaginacao'))el('textoPaginacao').textContent='Página '+(r.paginacao?.pagina||1)+' de '+estadoProdutos.paginas+' · '+(r.paginacao?.total||0)+' produto(s)';
  if(el('btnPaginaAnterior'))el('btnPaginaAnterior').disabled=estadoProdutos.pagina<=1;
  if(el('btnProximaPagina'))el('btnProximaPagina').disabled=estadoProdutos.pagina>=estadoProdutos.paginas;
}

function resetarFormularioProduto(){
  el('formProduto')?.reset();
  if(el('produtoId'))el('produtoId').value='';
  if(el('produtoCodigo'))el('produtoCodigo').value='Gerado automaticamente ao salvar';
  if(el('produtoUnidade'))el('produtoUnidade').value='UN';
  if(el('produtoStatus'))el('produtoStatus').value='ATIVO';
  if(el('produtoSaldoInicial'))el('produtoSaldoInicial').value='0';
  if(el('campoSaldoInicial'))el('campoSaldoInicial').hidden=false;
  if(el('ajusteUnidade'))el('ajusteUnidade').hidden=true;
  if(el('tituloProduto'))el('tituloProduto').textContent='Novo produto';
  if(el('btnSalvarProduto'))el('btnSalvarProduto').textContent='Salvar produto';
  if(el('btnCancelarProduto'))el('btnCancelarProduto').hidden=true;
  estadoProdutos.produtoEditado=null;estadoProdutos.operacaoCadastroId=null;
  renderOpcoesCategoria();
}

function atualizarCampoAjusteUnidade(){
  const atual=estadoProdutos.produtoEditado;
  const alterou=!!(atual&&Number(atual.movimentacoesCount)>0&&el('produtoUnidade')?.value!==atual.unidadeMedida);
  if(el('ajusteUnidade'))el('ajusteUnidade').hidden=!alterou;
}

async function editarProduto(id){
  try{
    const r=await api('/api/cadastros/produtos/'+encodeURIComponent(id));
    const p=r.produto;estadoProdutos.produtoEditado=p;
    if(!estadoProdutos.categorias.some(c=>c.id===p.categoriaId)&&p.categoriaId){
      estadoProdutos.categorias.push({id:p.categoriaId,nome:p.categoria||'Categoria inativa',codigo:'',status:'INATIVA'});
    }
    renderOpcoesCategoria(p.categoriaId||'');
    el('produtoId').value=p.id;el('produtoCodigo').value=p.codigo;el('produtoNome').value=p.nome;
    el('produtoDescricao').value=p.descricao||'';el('produtoCategoria').value=p.categoriaId||'';
    el('produtoUnidade').value=p.unidadeMedida;el('produtoMarca').value=p.marca||'';
    el('produtoModelo').value=p.modelo||'';el('produtoCodigoBarras').value=p.codigoBarras||'';el('produtoStatus').value=p.status;
    el('campoSaldoInicial').hidden=true;el('tituloProduto').textContent='Editar produto';
    el('btnSalvarProduto').textContent='Salvar alterações';el('btnCancelarProduto').hidden=false;
    atualizarCampoAjusteUnidade();setStatus('statusProduto','Produto '+p.codigo+' carregado para edição.');
    el('produtoNome').focus();window.scrollTo({top:0,behavior:'smooth'});
  }catch(e){setStatus('statusProduto',e.message,true);}
}

async function salvarProduto(ev){
  ev.preventDefault();
  const id=(el('produtoId').value||'').trim();
  const unidadeAlterada=!!(id&&estadoProdutos.produtoEditado&&Number(estadoProdutos.produtoEditado.movimentacoesCount)>0&&el('produtoUnidade').value!==estadoProdutos.produtoEditado.unidadeMedida);
  const saldoInicial=el('produtoSaldoInicial').value||'0';
  if(!id&&el('produtoStatus').value==='INATIVO'&&Number(saldoInicial)>0){setStatus('statusProduto','Produto inativo não pode receber saldo inicial. Ative o produto para cadastrar o estoque.',true);return;}
  if(unidadeAlterada){
    const motivo=(el('motivoAlteracaoUnidade').value||'').trim();
    if(!motivo){setStatus('statusProduto','Informe o motivo da mudança de unidade.');el('motivoAlteracaoUnidade').focus();return;}
    const confirma=window.confirm('A mudança de unidade vai registrar o saldo atual como zeragem na unidade antiga e definir o saldo informado na unidade nova. Deseja continuar?');
    if(!confirma)return;
  }
  const payload={nome:el('produtoNome').value,descricao:el('produtoDescricao').value,categoriaId:el('produtoCategoria').value,unidadeMedida:el('produtoUnidade').value,marca:el('produtoMarca').value,modelo:el('produtoModelo').value,codigoBarras:el('produtoCodigoBarras').value,status:el('produtoStatus').value};
  let metodo='PUT',caminho='/api/cadastros/produtos/'+encodeURIComponent(id);
  if(!id){
    metodo='POST';caminho='/api/cadastros/produtos';
    if(!estadoProdutos.operacaoCadastroId)estadoProdutos.operacaoCadastroId=novoUuid();
    payload.operacaoId=estadoProdutos.operacaoCadastroId;payload.saldoInicial=saldoInicial;
  }else if(unidadeAlterada){
    payload.confirmarAjusteUnidade=true;payload.motivoAlteracaoUnidade=el('motivoAlteracaoUnidade').value;
    payload.saldoNovaUnidade=el('saldoNovaUnidade').value||'0';
  }
  const botao=el('btnSalvarProduto');botao.disabled=true;setStatus('statusProduto','Salvando produto...');
  try{
    const r=await api(caminho,{method:metodo,body:JSON.stringify(payload)});
    setStatus('statusProduto','Produto '+r.produto.codigo+' salvo com sucesso.');
    resetarFormularioProduto();estadoProdutos.pagina=1;await carregarProdutos();
  }catch(e){setStatus('statusProduto',e.message,true);}
  finally{botao.disabled=false;}
}

async function sair(ev){if(ev)ev.preventDefault();const t=token();limparSessao();try{if(t)await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','x-session-token':t},keepalive:true});}catch(_){}window.location.replace('/login.html');}
async function hardRefresh(){try{if('caches'in window)await Promise.all((await caches.keys()).map(k=>caches.delete(k)));}catch(_){}const u=new URL(location.href);u.searchParams.set('_hr',Date.now().toString());location.replace(u.toString());}

(async function iniciar(){
  if(!token()){window.location.replace('/login.html');return;}
  try{await api('/api/auth/status');await carregarCategorias();await carregarProdutos();}
  catch(e){setStatus('statusProduto',e.message,true);return;}
  el('formProduto').addEventListener('submit',salvarProduto);
  el('btnCancelarProduto').addEventListener('click',resetarFormularioProduto);
  el('produtoUnidade').addEventListener('change',atualizarCampoAjusteUnidade);
  el('btnAplicarFiltrosProduto').addEventListener('click',()=>{estadoProdutos.pagina=1;carregarProdutos().catch(e=>setStatus('statusProduto',e.message,true));});
  el('btnLimparFiltrosProduto').addEventListener('click',()=>{el('filtroBuscaProduto').value='';el('filtroCategoriaProduto').value='';el('filtroStatusProduto').value='TODOS';el('filtroEstoqueZero').checked=false;estadoProdutos.pagina=1;carregarProdutos().catch(e=>setStatus('statusProduto',e.message,true));});
  el('filtroBuscaProduto').addEventListener('keydown',ev=>{if(ev.key==='Enter'){ev.preventDefault();el('btnAplicarFiltrosProduto').click();}});
  el('btnPaginaAnterior').addEventListener('click',()=>{if(estadoProdutos.pagina>1){estadoProdutos.pagina--;carregarProdutos();}});
  el('btnProximaPagina').addEventListener('click',()=>{if(estadoProdutos.pagina<estadoProdutos.paginas){estadoProdutos.pagina++;carregarProdutos();}});
  el('tbodyProdutos').addEventListener('click',ev=>{const b=ev.target.closest('[data-produto-acao]');if(!b||b.disabled)return;if(b.dataset.produtoAcao==='editar')editarProduto(b.dataset.id);});
  el('botaoSair').addEventListener('click',sair);el('botaoHardRefresh').addEventListener('click',hardRefresh);
})();
