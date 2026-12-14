const SESSAO_KEY = 'api_banco_sessao_token';
const UNIDADES_LABEL = { UN:'UN', KG:'KG', G:'G', LT:'LT', ML:'ML', MT:'MT', M2:'M²', M3:'M³', CX:'CX', PCT:'PCT', FD:'FD', PAR:'PAR', RL:'RL', SC:'SC' };
const estadoProdutos = { pagina:1, limite:20, paginas:1, categorias:[], lista:[], produtoEditado:null, produtoEstoque:null, produtoHistorico:null, paginaHistorico:1, paginasHistorico:1, operacaoCadastroId:null, operacaoEstoqueId:null };
function el(id){ return document.getElementById(id); }
function token(){ return sessionStorage.getItem(SESSAO_KEY) || ''; }
function limparSessao(){ try{sessionStorage.removeItem(SESSAO_KEY);}catch(_){} try{localStorage.removeItem(SESSAO_KEY);}catch(_){} }
function setStatus(id, msg, erro){ const n=el(id); if(!n)return; n.textContent=msg||''; n.style.color=erro?'var(--bad)':'var(--muted)'; }
function escapar(v){ return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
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
  let html='<option value="">Sem categoria</option>'+ativas.map(c=>'<option value="'+escapar(c.id)+'">'+escapar(c.codigo+' — '+c.nome)+'</option>').join('');
  const categoriaAtual=estadoProdutos.categorias.find(c=>c.id===atual);
  if(categoriaAtual&&categoriaAtual.status!=='ATIVA')html+='<option value="'+escapar(categoriaAtual.id)+'">'+escapar(categoriaAtual.codigo+' — '+categoriaAtual.nome+' (inativa; vínculo atual)')+'</option>';
  select.innerHTML=html; select.value=atual;
}

function renderFiltroCategoria(){
  const select=el('filtroCategoriaProduto'); if(!select)return;
  const atual=select.value;
  select.innerHTML='<option value="">Todas</option>'+estadoProdutos.categorias.map(c=>'<option value="'+escapar(c.id)+'">'+escapar(c.codigo+' — '+c.nome+(c.status==='INATIVA'?' (inativa)':''))+'</option>').join('');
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
  if(!lista.length){tbody.innerHTML='<tr><td colspan="8" class="muted">Nenhum produto encontrado.</td></tr>';return;}
  tbody.innerHTML=estadoProdutos.lista.map(p=>{
    const inativo=p.status==='INATIVO';
    return '<tr><td>'+escapar(p.codigo)+'</td><td><strong>'+escapar(p.nome)+'</strong><div class="muted">'+escapar(p.codigoBarras||'')+'</div></td><td>'+escapar(p.categoria||'-')+'</td><td>'+escapar(UNIDADES_LABEL[p.unidadeMedida]||p.unidadeMedida)+'</td><td>'+escapar(p.marca||'-')+'</td><td>'+fmtQtd(p.estoqueAtual)+'</td><td><span class="tag-status '+(inativo?'tag-inativo':'tag-ativo')+'">'+(inativo?'Inativo':'Ativo')+'</span></td><td><div class="acoes-produto"><button class="sec" data-produto-acao="editar" data-id="'+escapar(p.id)+'" type="button">Editar</button><button class="sec" data-produto-acao="estoque" data-id="'+escapar(p.id)+'" type="button" '+(inativo?'disabled title="Produto inativo"':'')+'>Estoque</button><button class="sec" data-produto-acao="historico" data-id="'+escapar(p.id)+'" type="button">Histórico</button></div></td></tr>';
  }).join('');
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

function abrirPainelEstoque(produto){
  estadoProdutos.produtoEstoque=produto;estadoProdutos.operacaoEstoqueId=null;
  el('tituloEstoque').textContent='Movimentar estoque — '+produto.codigo+' · '+produto.nome;
  el('saldoAtualEstoque').textContent='Saldo atual: '+fmtQtd(produto.estoqueAtual)+' '+(UNIDADES_LABEL[produto.unidadeMedida]||produto.unidadeMedida);
  el('formMovimentacao').reset();el('movimentoProdutoId').value=produto.id;el('movimentoTipo').value='ENTRADA';alternarTipoMovimento();
  el('painelEstoque').hidden=false;el('painelHistorico').hidden=true;
  setStatus('statusEstoque','');el('movimentoTipo').focus();el('painelEstoque').scrollIntoView({behavior:'smooth',block:'start'});
}

function alternarTipoMovimento(){
  const ajuste=el('movimentoTipo').value==='AJUSTE';
  el('campoQuantidadeMovimento').hidden=ajuste;el('campoSaldoDesejado').hidden=!ajuste;
  el('movimentoQuantidade').required=!ajuste;el('movimentoSaldoDesejado').required=ajuste;
}

async function registrarMovimento(ev){
  ev.preventDefault();const id=(el('movimentoProdutoId').value||'').trim();
  const tipo=el('movimentoTipo').value;const payload={tipo,motivo:el('movimentoMotivo').value,referencia:el('movimentoReferencia').value};
  if(tipo==='AJUSTE')payload.saldoDesejado=el('movimentoSaldoDesejado').value;
  else payload.quantidade=el('movimentoQuantidade').value;
  if(!estadoProdutos.operacaoEstoqueId)estadoProdutos.operacaoEstoqueId=novoUuid();payload.operacaoId=estadoProdutos.operacaoEstoqueId;
  const botao=el('btnRegistrarMovimentacao');botao.disabled=true;setStatus('statusEstoque','Registrando movimentação...');
  try{
    const r=await api('/api/cadastros/produtos/'+encodeURIComponent(id)+'/movimentacoes',{method:'POST',body:JSON.stringify(payload)});
    estadoProdutos.operacaoEstoqueId=null;
    setStatus('statusEstoque',r.repetida?'Movimentação já registrada; nenhuma duplicidade foi criada.':'Movimentação registrada. Saldo atual: '+fmtQtd(r.produto.estoqueAtual)+' '+(UNIDADES_LABEL[r.produto.unidadeMedida]||r.produto.unidadeMedida)+'.');
    el('movimentoMotivo').value='';el('movimentoReferencia').value='';el('movimentoQuantidade').value='';el('movimentoSaldoDesejado').value='';
    await carregarProdutos();
    if(estadoProdutos.produtoEstoque)estadoProdutos.produtoEstoque=r.produto;
    el('saldoAtualEstoque').textContent='Saldo atual: '+fmtQtd(r.produto.estoqueAtual)+' '+(UNIDADES_LABEL[r.produto.unidadeMedida]||r.produto.unidadeMedida);
    if(!el('painelHistorico').hidden)await carregarHistorico();
  }catch(e){setStatus('statusEstoque',e.message,true);}
  finally{botao.disabled=false;}
}

async function abrirHistorico(produto){
  estadoProdutos.produtoHistorico=produto;estadoProdutos.paginaHistorico=1;
  el('tituloHistorico').textContent='Histórico de estoque — '+produto.codigo+' · '+produto.nome;
  el('painelHistorico').hidden=false;el('painelEstoque').hidden=true;
  await carregarHistorico();el('painelHistorico').scrollIntoView({behavior:'smooth',block:'start'});
}

async function carregarHistorico(){
  const produto=estadoProdutos.produtoHistorico;if(!produto)return;
  const params=new URLSearchParams({pagina:String(estadoProdutos.paginaHistorico),limite:'50',tipo:el('historicoTipo').value||'TODOS'});
  const di=el('historicoDataInicial').value,df=el('historicoDataFinal').value;
  if(di)params.set('dataInicial',di);if(df)params.set('dataFinal',df);
  try{
    const r=await api('/api/cadastros/produtos/'+encodeURIComponent(produto.id)+'/movimentacoes?'+params.toString());
    const lista=Array.isArray(r.movimentacoes)?r.movimentacoes:[];const tbody=el('tbodyHistorico');
    if(!lista.length)tbody.innerHTML='<tr><td colspan="8" class="muted">Nenhuma movimentação encontrada para os filtros.</td></tr>';
    else tbody.innerHTML=lista.map(m=>{
      const tipo=m.tipo==='ALTERACAO_UNIDADE'?'Alteração de unidade':m.tipo==='AJUSTE'?'Ajuste ('+(m.efeito>0?'entrada':'saída')+')':m.tipo==='SALDO_INICIAL'?'Saldo inicial':m.tipo==='SAIDA'?'Saída':'Entrada';
      const quantidade=m.quantidade===null?'—':(m.efeito<0?'−':'')+fmtQtd(m.quantidade);
      return '<tr><td>'+escapar(fmtData(m.criadoEm))+'</td><td>'+tipo+'</td><td>'+quantidade+'</td><td>'+escapar(UNIDADES_LABEL[m.unidadeMedida]||m.unidadeMedida)+'</td><td>'+fmtQtd(m.saldoResultante)+'</td><td>'+escapar(m.motivo)+'</td><td>'+escapar(m.referencia||'-')+'</td><td>'+escapar(m.usuario||'-')+'</td></tr>';
    }).join('');
    estadoProdutos.paginasHistorico=r.paginacao?.paginas||1;
    el('textoPaginacaoHistorico').textContent='Página '+(r.paginacao?.pagina||1)+' de '+estadoProdutos.paginasHistorico+' · '+(r.paginacao?.total||0)+' movimentação(ões)';
    el('btnHistoricoAnterior').disabled=estadoProdutos.paginaHistorico<=1;el('btnHistoricoProxima').disabled=estadoProdutos.paginaHistorico>=estadoProdutos.paginasHistorico;
  }catch(e){const tbody=el('tbodyHistorico');if(tbody)tbody.innerHTML='<tr><td colspan="8" class="muted">'+escapar(e.message)+'</td></tr>';}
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
  el('tbodyProdutos').addEventListener('click',ev=>{const b=ev.target.closest('[data-produto-acao]');if(!b||b.disabled)return;const id=b.dataset.id;if(b.dataset.produtoAcao==='editar')editarProduto(id);else{const produto=estadoProdutos.lista.find(p=>p.id===id);if(produto){if(b.dataset.produtoAcao==='estoque')abrirPainelEstoque(produto);else abrirHistorico(produto);}}});
  el('formMovimentacao').addEventListener('submit',registrarMovimento);el('movimentoTipo').addEventListener('change',alternarTipoMovimento);
  el('btnFiltrarHistorico').addEventListener('click',()=>{estadoProdutos.paginaHistorico=1;carregarHistorico();});
  el('btnHistoricoAnterior').addEventListener('click',()=>{if(estadoProdutos.paginaHistorico>1){estadoProdutos.paginaHistorico--;carregarHistorico();}});
  el('btnHistoricoProxima').addEventListener('click',()=>{if(estadoProdutos.paginaHistorico<estadoProdutos.paginasHistorico){estadoProdutos.paginaHistorico++;carregarHistorico();}});
  document.querySelectorAll('[data-fechar]').forEach(b=>b.addEventListener('click',()=>{el(b.dataset.fechar).hidden=true;}));
  el('botaoSair').addEventListener('click',sair);el('botaoHardRefresh').addEventListener('click',hardRefresh);
})();
