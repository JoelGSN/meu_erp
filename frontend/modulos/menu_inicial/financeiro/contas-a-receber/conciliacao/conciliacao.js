const CHAVE_SESSAO = 'api_banco_sessao_token';
const estadoGruposCaixaConciliacao = [];
function el(id){ return document.getElementById(id); }
function clonarTemplate(id){ return el(id).content.cloneNode(true); }
function definirTexto(raiz,campo,valor){ raiz.querySelector(`[data-field="${campo}"]`).textContent=valor??''; }
function token(){ return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessao(){ try { sessionStorage.removeItem(CHAVE_SESSAO); } catch (_) {} try { localStorage.removeItem(CHAVE_SESSAO); } catch (_) {} }
function setStatus(msg, erro){ const n=el('statusConciliacao'); if(!n) return; n.textContent=msg||''; n.classList.toggle('erro',Boolean(erro)); }
function fmtMoeda(v){ return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(v||0)); }
function fmtData(iso){ if(!iso) return '-'; const d=new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR'); }

async function api(path, options={}){
  const headers = { 'Content-Type':'application/json', ...(options.headers||{}) };
  const t = token(); if (t) headers['x-session-token'] = t;
  const resp = await fetch(path,{...options, headers});
  const data = await resp.json().catch(()=>({}));
  if(!resp.ok){
    if(resp.status===401){ limparSessao(); window.location.replace('/login.html'); }
    if(resp.status===403){ const msg = 'Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.'; setStatus(msg, true); if (typeof window.mostrarModalAcessoNegado === 'function') { window.mostrarModalAcessoNegado(msg); } else { window.alert(msg); window.location.replace('/menu.html'); } throw new Error('Acesso negado.'); }
    throw new Error(data.error || 'Erro na requisição.');
  }
  return data;
}

function mostrarGrupos(raiz,vinculos){
  const nums = Array.from(new Set((vinculos||[]).map(v=>Number(v.grupo)).filter(Boolean))).sort((a,b)=>a-b);
  if(!nums.length){ raiz.textContent='-'; return; }
  const tags=nums.map(numero=>{
    const tag=clonarTemplate('templateTagGrupo');
    tag.querySelector('.tag-grupo').textContent=String(numero);
    return tag;
  });
  raiz.replaceChildren(...tags);
}

function somarCheckboxesMarcados(selector){
  let total = 0;
  document.querySelectorAll(selector + ':checked').forEach(cb => {
    const val = Number(cb.dataset.valor || 0);
    if (Number.isFinite(val)) total += val;
  });
  return total;
}

function atualizarSomatoriosSelecionados(){
  const somaExtrato = somarCheckboxesMarcados('.ck-extrato');
  const somaPix = somarCheckboxesMarcados('.ck-pix');
  const diferenca = somaExtrato - somaPix;
  const difCentavos = Math.round(diferenca * 100);
  const diferencaExibicao = difCentavos === 0 ? 0 : diferenca;

  const elExt = el('totalExtratoMarcado');
  const elPix = el('totalPixMarcado');
  const elDif = el('diferencaMarcados');
  const cardDif = el('cardDiferencaMarcados');

  if (elExt) elExt.textContent = fmtMoeda(somaExtrato);
  if (elPix) elPix.textContent = fmtMoeda(somaPix);
  if (elDif) elDif.textContent = fmtMoeda(diferencaExibicao);
  if (cardDif) {
    cardDif.classList.toggle('conc-dif-ok', difCentavos === 0);
    cardDif.classList.toggle('conc-dif-alerta', difCentavos !== 0);
  }
}

function formatarRotuloGrupoCaixa(g){
  const tipoTxt = String(g?.tipo || '').toUpperCase() === 'DEBITO' ? 'Débito' : 'Crédito';
  return String(g?.nome || '') + ' (' + tipoTxt + ')';
}

function preencherOpcoesGrupoCaixa(seletor,idSelecionado){
  const opts = [clonarTemplate('templateOpcaoGrupo')];
  const primeiraOpcao=opts[0].querySelector('option');
  primeiraOpcao.value='';primeiraOpcao.textContent='Selecionar grupo...';
  estadoGruposCaixaConciliacao.forEach(g => {
    const tipoTxt = String(g.tipo || '').toUpperCase() === 'DEBITO' ? 'Débito' : 'Crédito';
    const opcao=clonarTemplate('templateOpcaoGrupo').querySelector('option');
    opcao.value=g.id;opcao.dataset.texto=formatarRotuloGrupoCaixa(g);
    opcao.textContent=`[${tipoTxt}] ${g.nome}`;
    opts.push(opcao);
  });
  seletor.replaceChildren(...opts);
  seletor.value=String(idSelecionado||'');
}

function mostrarLinhaVazia(tbody,colunas,mensagem){
  const linha=clonarTemplate('templateLinhaVaziaConciliacao');
  const celula=linha.querySelector('td');celula.colSpan=colunas;celula.textContent=mensagem;
  tbody.replaceChildren(linha);
}

function renderExtrato(lista){
  const tbody = el('tbodyExtrato');
  if(!tbody) return;
  if(!lista.length){ mostrarLinhaVazia(tbody,7,'Sem lançamentos.'); atualizarSomatoriosSelecionados(); return; }
  const linhas = lista.map(t=>{
    const marcado = (t.conciliacoes||[]).length>0;
    const desc = t.descricao||'-';
    const bancoNome = String(t.bancoNome || t.conta || '').trim();
    const banco = bancoNome ? bancoNome : 'Sem banco';
    const valorNum = Number(t.valor || 0);
    const linha=clonarTemplate('templateLinhaExtrato');
    const tr=linha.querySelector('tr');tr.dataset.transacaoId=t.id;
    tr.classList.toggle('linha-conciliada',marcado);
    const checkbox=tr.querySelector('.ck-extrato');checkbox.value=t.id;checkbox.dataset.valor=String(Number.isFinite(valorNum)?valorNum:0);
    mostrarGrupos(tr.querySelector('[data-field="grupos"]'),t.conciliacoes);
    definirTexto(tr,'data',fmtData(t.data));definirTexto(tr,'banco',banco);
    definirTexto(tr,'descricao',desc);tr.querySelector('[data-field="descricao"]').title=desc;
    const seletor=tr.querySelector('.sel-grupo-caixa');seletor.dataset.id=t.id;
    preencherOpcoesGrupoCaixa(seletor,t.grupoCaixaId);
    const input=tr.querySelector('.inp-grupo-caixa');input.dataset.id=t.id;
    input.dataset.grupoId=t.grupoCaixaId||'';input.value=t.grupoCaixaTexto||'';
    definirTexto(tr,'valor',fmtMoeda(t.valor));
    return linha;
  });
  tbody.replaceChildren(...linhas);
  atualizarSomatoriosSelecionados();
}

function renderPix(lista){
  const tbody = el('tbodyPix');
  if(!tbody) return;
  if(!lista.length){ mostrarLinhaVazia(tbody,7,'Sem cobranças.'); atualizarSomatoriosSelecionados(); return; }
  const linhas=lista.map(c=>{
    const marcado = (c.conciliacoes||[]).length>0;
    const desc = String(c.descricao||'-');
    const cobrarDe = String(c.cobrarDe||'-');
    const valorNum = Number(c.valor || 0);
    const linha=clonarTemplate('templateLinhaPix');const tr=linha.querySelector('tr');
    tr.classList.toggle('linha-conciliada',marcado);
    const checkbox=tr.querySelector('.ck-pix');checkbox.value=c.id;checkbox.dataset.valor=String(Number.isFinite(valorNum)?valorNum:0);
    mostrarGrupos(tr.querySelector('[data-field="grupos"]'),c.conciliacoes);
    definirTexto(tr,'data',fmtData(c.criadoEm));definirTexto(tr,'cobrarDe',cobrarDe);
    definirTexto(tr,'descricao',desc);tr.querySelector('[data-field="descricao"]').title=desc;
    definirTexto(tr,'valor',fmtMoeda(c.valor));definirTexto(tr,'status',c.status||'-');
    return linha;
  });
  tbody.replaceChildren(...linhas);
  atualizarSomatoriosSelecionados();
}

function coletarSelecionados(selector){
  return Array.from(document.querySelectorAll(selector+':checked')).map(i=>i.value);
}

async function carregarBancosConciliacao(){
  const sel = el('filtroBancoConciliacao');
  if (!sel) return;
  try {
    const r = await api('/api/cadastros/bancos');
    const bancos = Array.isArray(r.bancos) ? r.bancos : [];
    if (!bancos.length) {
      const option=clonarTemplate('templateOpcaoBancoConciliacao');
      const elemento=option.querySelector('option');elemento.value='';elemento.textContent='Nenhum banco cadastrado';
      sel.replaceChildren(option);
      sel.disabled = true;
      setStatus('Nenhum banco cadastrado. Cadastre um banco para carregar o extrato da conciliação.', true);
      return;
    }
    const atual = sel.value;
    sel.disabled = false;
    const opcoes=[clonarTemplate('templateOpcaoBancoConciliacao')];
    const primeira=opcoes[0].querySelector('option');primeira.value='';primeira.textContent='Todos os bancos';
    bancos.forEach(b => {
      const nome = String(b.nomeBanco || 'Banco');
      const ispb = b.ispb ? ' (ISPB ' + b.ispb + ')' : '';
      const option=clonarTemplate('templateOpcaoBancoConciliacao').querySelector('option');
      option.value=b.id;option.dataset.itemId=b.itemId||'';option.textContent=nome+ispb;
      opcoes.push(option);
    });
    sel.replaceChildren(...opcoes);
    if (atual && bancos.some(b => b.id === atual)) sel.value = atual;
  } catch (e) {
    const option=clonarTemplate('templateOpcaoBancoConciliacao');
    const elemento=option.querySelector('option');elemento.value='';elemento.textContent='Erro ao carregar bancos';
    sel.replaceChildren(option);
    setStatus('Erro ao carregar bancos: ' + e.message, true);
  }
}

function obterItemIdBancoSelecionado(){
  const sel = el('filtroBancoConciliacao');
  if (!sel) return '';
  const opt = sel.options[sel.selectedIndex];
  return opt ? String(opt.getAttribute('data-item-id') || '').trim() : '';
}

function sincronizarDatasPixComExtrato(){
  const flag = el('flagMesmaDataExtrato');
  const diExt = el('filtroDataInicialConciliacao');
  const dfExt = el('filtroDataFinalConciliacao');
  const diPix = el('filtroPixDataInicialConciliacao');
  const dfPix = el('filtroPixDataFinalConciliacao');
  if (!diPix || !dfPix) return;
  const mesmaData = flag ? Boolean(flag.checked) : true;
  if (mesmaData) {
    diPix.value = diExt ? diExt.value : '';
    dfPix.value = dfExt ? dfExt.value : '';
  }
  diPix.disabled = mesmaData;
  dfPix.disabled = mesmaData;
}

function obterFiltrosData(){
  sincronizarDatasPixComExtrato();
  const di = (el('filtroDataInicialConciliacao')?.value || '').trim();
  const df = (el('filtroDataFinalConciliacao')?.value || '').trim();
  const pdi = (el('filtroPixDataInicialConciliacao')?.value || '').trim();
  const pdf = (el('filtroPixDataFinalConciliacao')?.value || '').trim();
  return { dataInicial: di, dataFinal: df, pixDataInicial: pdi, pixDataFinal: pdf };
}

async function carregar(){
  setStatus('Carregando conciliação...');
  const itemId = obterItemIdBancoSelecionado();
  const { dataInicial, dataFinal, pixDataInicial, pixDataFinal } = obterFiltrosData();
  const params = new URLSearchParams();
  params.set('limite', '300');
  if (itemId) params.set('itemId', itemId);
  if (dataInicial) params.set('dataInicial', dataInicial);
  if (dataFinal) params.set('dataFinal', dataFinal);
  params.set('pixDataInicial', pixDataInicial);
  params.set('pixDataFinal', pixDataFinal);
  const r = await api('/api/conciliacao/lancamentos' + '?' + params.toString());
  renderExtrato(Array.isArray(r.extrato) ? r.extrato : []);
  renderPix(Array.isArray(r.pix) ? r.pix : []);
  const resumo = await api('/api/conciliacao/resumo');
  const t = (resumo && resumo.resumo && resumo.resumo.totais) ? resumo.resumo.totais : {};
  if (el('kpiCriados')) el('kpiCriados').textContent = String(t.pixCriados != null ? t.pixCriados : '-');
  if (el('kpiConciliados')) el('kpiConciliados').textContent = String(t.pixConciliados != null ? t.pixConciliados : '-');
  if (el('kpiPendentes')) el('kpiPendentes').textContent = String(t.pixPendentes != null ? t.pixPendentes : '-');
  if (el('kpiCreditos')) el('kpiCreditos').textContent = String(t.creditosExtratoSemVinculo != null ? t.creditosExtratoSemVinculo : '-');
  const difs = ((resumo && resumo.resumo && resumo.resumo.diferencasValor) || []);
  const sem = ((resumo && resumo.resumo && resumo.resumo.semCorrespondencia) || []).length;
  const pend = ((resumo && resumo.resumo && resumo.resumo.pendentes) || []).slice(0,5).map(p=> (p.cobrarDe||p.id) + ' (' + fmtMoeda(p.valor) + ')').join(', ');
  const painel = el('painelDivergencias');
  if (painel) {
    const conteudo=clonarTemplate('templatePainelDivergencias');
    const textoDiferencas=difs.length?difs.map(d=>'Grupo '+d.grupo+': extrato '+fmtMoeda(d.totalExtrato)+' x pix '+fmtMoeda(d.totalPix)+' (dif '+fmtMoeda(d.diferenca)+')').join(' | '):'nenhuma';
    definirTexto(conteudo,'diferencas',textoDiferencas);
    definirTexto(conteudo,'semCorrespondencia',sem);
    definirTexto(conteudo,'pendentes',pend||'nenhum');
    painel.replaceChildren(conteudo);
  }
  setStatus('Conciliação atualizada.');
}

async function carregarGruposCaixaConciliacao(){
  try {
    const r = await api('/api/cadastros/grupos-caixa');
    estadoGruposCaixaConciliacao.length = 0;
    (Array.isArray(r.grupos) ? r.grupos : []).forEach(g => estadoGruposCaixaConciliacao.push(g));
  } catch {
    estadoGruposCaixaConciliacao.length = 0;
  }
}

async function salvarGruposCaixa(){
  const linhas = Array.from(document.querySelectorAll('#tbodyExtrato tr[data-transacao-id]'));
  if (!linhas.length) return setStatus('Não há linhas no extrato para salvar.', true);
  const itens = linhas.map(tr => {
    const transacaoId = tr.getAttribute('data-transacao-id') || '';
    const sel = tr.querySelector('.sel-grupo-caixa');
    const inp = tr.querySelector('.inp-grupo-caixa');
    const grupoCaixaId = (sel && sel.value) ? sel.value : (inp ? (inp.getAttribute('data-grupo-id') || '') : '');
    const grupoCaixaTexto = inp ? inp.value.trim() : '';
    return { transacaoId, grupoCaixaId: grupoCaixaId || null, grupoCaixaTexto };
  });
  setStatus('Salvando grupos de caixa...');
  try {
    const r = await api('/api/conciliacao/grupos-caixa', {
      method: 'POST',
      body: JSON.stringify({ itens }),
    });
    setStatus('Grupos de caixa salvos (' + Number(r.atualizados || 0) + ' linha(s) atualizada(s)).');
  } catch (e) {
    setStatus(e.message, true);
  }
}

async function conciliar(){
  const grupoNumero = Number(el('grupoNumero').value || 0);
  const extratoIds = coletarSelecionados('.ck-extrato');
  const cobrancaIds = coletarSelecionados('.ck-pix');
  if(!grupoNumero || grupoNumero < 1) return setStatus('Informe um número de grupo válido (1, 2, 3...).', true);
  if(!extratoIds.length && !cobrancaIds.length) return setStatus('Selecione ao menos uma linha do extrato ou de cobranças Pix.', true);
  const ok = window.confirm('Conciliar o grupo ' + grupoNumero + ' com os itens selecionados?');
  if(!ok) return setStatus('Ação cancelada.');
  try{
    await api('/api/conciliacao/conciliar', { method:'POST', body: JSON.stringify({ grupoNumero, extratoIds, cobrancaIds }) });
    setStatus('Grupo ' + grupoNumero + ' conciliado com sucesso.');
    await carregar();
  }catch(e){ setStatus(e.message, true); }
}

async function desfazer(){
  const grupo = Number(el('grupoDesfazer').value || 0);
  if(!grupo || grupo < 1) return setStatus('Informe o grupo para desfazer.', true);
  const ok = window.confirm('Desfazer a conciliação do grupo ' + grupo + ' ?');
  if(!ok) return setStatus('Ação cancelada.');
  try{
    await api('/api/conciliacao/desfazer/' + encodeURIComponent(grupo), { method:'POST', body: JSON.stringify({}) });
    setStatus('Grupo ' + grupo + ' desfeito.');
    await carregar();
  }catch(e){ setStatus(e.message, true); }
}

async function sair(evento){
  if (evento && typeof evento.preventDefault === 'function') evento.preventDefault();
  const t = token();
  limparSessao();
  try {
    if (t) {
      const ctrl = new AbortController();
      const timer = setTimeout(function () { ctrl.abort(); }, 1500);
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-session-token': t }, keepalive: true, signal: ctrl.signal }).catch(function () {}).finally(function () { clearTimeout(timer); });
    }
  } catch (_) {}
  window.location.replace('/login.html');
}
async function hardRefresh(ev){
  if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
  try{ if('caches' in window){ const ks=await caches.keys(); await Promise.all(ks.map(k=>caches.delete(k))); } }catch(_){}
  const u=new URL(location.href); u.searchParams.set('_hr',Date.now().toString()); location.replace(u.toString());
}

(async function init(){
  if(!token()){ window.location.replace('/login.html'); return; }
  try { await api('/api/auth/status'); } catch { limparSessao(); window.location.replace('/login.html'); return; }
  const btnConciliar = el('btnConciliar'); if (btnConciliar) btnConciliar.addEventListener('click', conciliar);
  const btnSalvarGrupos = el('btnSalvarGruposCaixa'); if (btnSalvarGrupos) btnSalvarGrupos.addEventListener('click', salvarGruposCaixa);
  const btnAtualizar = el('btnAtualizarConciliacao'); if (btnAtualizar) btnAtualizar.addEventListener('click', carregar);
  const btnDesfazer = el('btnDesfazerConciliacao'); if (btnDesfazer) btnDesfazer.addEventListener('click', desfazer);
  const btnAplicar = el('btnAplicarFiltroConciliacao'); if (btnAplicar) btnAplicar.addEventListener('click', function(){ carregar().catch(function(e){ setStatus(e.message,true); }); });
  const btnLimpar = el('btnLimparFiltroConciliacao'); if (btnLimpar) btnLimpar.addEventListener('click', function(){
    const di=el('filtroDataInicialConciliacao'); const df=el('filtroDataFinalConciliacao');
    const pdi=el('filtroPixDataInicialConciliacao'); const pdf=el('filtroPixDataFinalConciliacao');
    if(di) di.value=''; if(df) df.value=''; if(pdi) pdi.value=''; if(pdf) pdf.value='';
    sincronizarDatasPixComExtrato();
    carregar().catch(function(e){ setStatus(e.message,true); });
  });
  const diExtEl = el('filtroDataInicialConciliacao'); if (diExtEl) diExtEl.addEventListener('change', sincronizarDatasPixComExtrato);
  const dfExtEl = el('filtroDataFinalConciliacao'); if (dfExtEl) dfExtEl.addEventListener('change', sincronizarDatasPixComExtrato);
  const flagMesmaData = el('flagMesmaDataExtrato'); if (flagMesmaData) flagMesmaData.addEventListener('change', sincronizarDatasPixComExtrato);
  sincronizarDatasPixComExtrato();
  const btnSair = el('botaoSair'); if (btnSair && !btnSair.__sairBound) { btnSair.__sairBound = true; btnSair.addEventListener('click', sair); }
  const btnHard = el('botaoHardRefresh'); if (btnHard && !btnHard.__hardRefreshBound) { btnHard.__hardRefreshBound = true; btnHard.addEventListener('click', hardRefresh); }
  const selBanco = el('filtroBancoConciliacao'); if (selBanco) selBanco.addEventListener('change', function(){ carregar().catch(function(e){ setStatus(e.message,true); }); });
  const tbodyExt = el('tbodyExtrato'); if (tbodyExt) tbodyExt.addEventListener('change', function(ev){
    if (!ev.target) return;
    if (ev.target.classList.contains('ck-extrato')) { atualizarSomatoriosSelecionados(); return; }
    if (ev.target.classList.contains('sel-grupo-caixa')) {
      const tr = ev.target.closest('tr');
      const inp = tr ? tr.querySelector('.inp-grupo-caixa') : null;
      const opt = ev.target.options[ev.target.selectedIndex];
      const texto = opt ? (opt.getAttribute('data-texto') || '') : '';
      if (inp) {
        inp.value = texto;
        inp.setAttribute('data-grupo-id', ev.target.value || '');
      }
    }
  });
  const tbodyPix = el('tbodyPix'); if (tbodyPix) tbodyPix.addEventListener('change', function(ev){ if (ev.target && ev.target.classList.contains('ck-pix')) atualizarSomatoriosSelecionados(); });
  await carregarBancosConciliacao();
  await carregarGruposCaixaConciliacao();
  try{ await carregar(); }catch(e){ setStatus(e.message,true); }
})();
