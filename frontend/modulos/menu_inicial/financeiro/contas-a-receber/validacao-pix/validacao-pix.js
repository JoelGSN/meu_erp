const CHAVE_SESSAO = 'api_banco_sessao_token';
function el(id){ return document.getElementById(id); }
function token(){ return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessao(){ try { sessionStorage.removeItem(CHAVE_SESSAO); } catch (_) {} try { localStorage.removeItem(CHAVE_SESSAO); } catch (_) {} }
function setStatus(msg, erro){ const n=el('statusValidacao'); if(!n) return; n.textContent=msg||''; n.classList.toggle('erro',Boolean(erro)); }
function fmtMoeda(v){ return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(v||0)); }
function fmtData(iso){ if(!iso) return '-'; const d=new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR'); }
function clonarTemplate(id){ return el(id).content.cloneNode(true); }
function preencherTexto(root,campo,valor){ root.querySelector(`[data-field="${campo}"]`).textContent=valor??''; }

const estadoValidacao = { itens: [], selecionados: new Set() };

async function api(path, options={}){
  const headers = { 'Content-Type':'application/json', ...(options.headers||{}) };
  const t = token(); if (t) headers['x-session-token'] = t;
  const resp = await fetch(path,{...options, headers});
  const data = await resp.json().catch(()=>({}));
  if(!resp.ok){
    if(resp.status===401){ limparSessao(); window.location.replace('/login.html'); }
    if(resp.status===403){ const msg='Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.'; setStatus(msg, true); if (typeof window.mostrarModalAcessoNegado === 'function') { window.mostrarModalAcessoNegado(msg); } else { window.alert(msg); window.location.replace('/menu.html'); } throw new Error('Acesso negado.'); }
    throw new Error(data.error || 'Erro na requisição.');
  }
  return data;
}

function criarTagConciliacao(item){
  if(item.inutilizada) return clonarTemplate('templatePixInutilizado');
  if(!item.conciliada) return clonarTemplate('templatePixPendente');
  const fragment=clonarTemplate('templatePixConciliado');
  for(const grupo of item.gruposConciliacao||[]){
    const tag=clonarTemplate('templateGrupoConciliacao');
    tag.querySelector('.tag-grupo').textContent=grupo;
    fragment.append(tag);
  }
  return fragment;
}

async function pedirSenhaAcao(titulo, descricao, textoConfirmar){
  if (typeof window.pedirSenhaModal === 'function') {
    return await window.pedirSenhaModal({ titulo: titulo, descricao: descricao, textoConfirmar: textoConfirmar || 'Confirmar' });
  }
  const v = window.prompt((descricao || titulo || 'Confirme sua senha') + '\nDigite sua senha:');
  return v ? String(v) : null;
}

function obterItensSelecionados(){
  return estadoValidacao.itens.filter((item) => estadoValidacao.selecionados.has(String(item.id)));
}

function atualizarContadorSelecionados(){
  const n = estadoValidacao.selecionados.size;
  const alvo = el('contadorSelecionadosValidacao');
  if (alvo) alvo.textContent = n + ' selecionado(s)';
  const master = el('checkSelecionarTodosVisiveis');
  if (!master) return;
  const total = estadoValidacao.itens.length;
  master.checked = total > 0 && n === total;
  master.indeterminate = n > 0 && n < total;
  master.disabled = total === 0;
}

function sincronizarSelecaoComItensVisiveis(){
  const idsVisiveis = new Set(estadoValidacao.itens.map((item) => String(item.id)));
  for (const id of Array.from(estadoValidacao.selecionados)) {
    if (!idsVisiveis.has(id)) estadoValidacao.selecionados.delete(id);
  }
  atualizarContadorSelecionados();
}

function renderLista(lista){
  const tbody = el('tbodyValidacaoPix');
  if(!tbody) return;
  estadoValidacao.itens = Array.isArray(lista) ? lista.slice() : [];
  sincronizarSelecaoComItensVisiveis();
  if(!estadoValidacao.itens.length){
    const row=clonarTemplate('templateLinhaVaziaPix');
    row.querySelector('td').textContent='Nenhuma cobrança Pix encontrada para o filtro.';
    tbody.replaceChildren(row);
    atualizarContadorSelecionados();
    return;
  }
  const rows=estadoValidacao.itens.map(item => {
    const id = String(item.id || '');
    const row=clonarTemplate('templateCobrancaPix');
    const checkbox=row.querySelector('[data-action="selecionar"]');
    checkbox.dataset.id=id;
    checkbox.checked=estadoValidacao.selecionados.has(id);
    const statusTxt = item.inutilizada ? 'Inutilizada' : (item.status || '-');
    preencherTexto(row,'criada',fmtData(item.criadoEm));
    preencherTexto(row,'cobrar',item.cobrarDe||'-');
    preencherTexto(row,'descricao',item.descricao||'-');
    preencherTexto(row,'valor',fmtMoeda(item.valor));
    preencherTexto(row,'status',statusTxt);
    row.querySelector('[data-field="descricao"]').title=item.descricao||'-';
    row.querySelector('[data-section="conciliacao"]').replaceChildren(criarTagConciliacao(item));
    checkbox.addEventListener('change',function(){
      const selectedId=String(checkbox.dataset.id||'');
      if (!selectedId) return;
      if (checkbox.checked) estadoValidacao.selecionados.add(selectedId);
      else estadoValidacao.selecionados.delete(selectedId);
      atualizarContadorSelecionados();
    });
    return row;
  });
  tbody.replaceChildren(...rows);
  atualizarContadorSelecionados();
}

function alternarSelecionarTodosVisiveis(marcado){
  estadoValidacao.selecionados.clear();
  if (marcado) {
    estadoValidacao.itens.forEach((item) => {
      const id = String(item.id || '');
      if (id) estadoValidacao.selecionados.add(id);
    });
  }
  renderLista(estadoValidacao.itens);
}

function resumoSelecaoProblemas(rotulo, itens){
  if (!itens.length) return '';
  const ids = itens.slice(0, 3).map((i) => String(i.cobrarDe || i.id || 'item')).join(', ');
  const extra = itens.length > 3 ? ' (+' + (itens.length - 3) + ')' : '';
  return rotulo + ': ' + itens.length + ' [' + ids + extra + ']';
}

async function executarAcaoMassa(tipo){
  const selecionados = obterItensSelecionados();
  if (!selecionados.length) {
    setStatus('Selecione ao menos uma cobrança Pix para continuar.', true);
    return;
  }

  let elegiveis = [];
  let bloqueados = [];
  let endpoint = '';
  let titulo = '';
  let descricao = '';
  let textoConfirmar = '';
  let sucesso = '';

  if (tipo === 'inutilizar') {
    elegiveis = selecionados.filter((i) => !i.conciliada && !i.inutilizada);
    const conciliados = selecionados.filter((i) => i.conciliada);
    const jaInutilizados = selecionados.filter((i) => i.inutilizada);
    bloqueados = selecionados.filter((i) => i.conciliada || i.inutilizada);
    endpoint = '/api/pix/cobrancas/inutilizar-lote';
    titulo = 'Confirmar inutilização em massa';
    descricao = 'Digite sua senha para inutilizar ' + elegiveis.length + ' cobrança(ões) Pix selecionada(s).';
    textoConfirmar = 'Inutilizar';
    if (!elegiveis.length) {
      const partes = [resumoSelecaoProblemas('conciliada(s)', conciliados), resumoSelecaoProblemas('já inutilizada(s)', jaInutilizados)].filter(Boolean);
      setStatus('Nenhum item selecionado pode ser inutilizado. ' + (partes.join(' | ') || 'Selecione cobranças não conciliadas e não inutilizadas.'), true);
      return;
    }
    const avisos = [resumoSelecaoProblemas('conciliada(s), não serão inutilizadas', conciliados), resumoSelecaoProblemas('já inutilizada(s)', jaInutilizados)].filter(Boolean);
    if (avisos.length) {
      const okAviso = window.confirm('Alguns itens marcados não podem ser inutilizados:\n- ' + avisos.join('\n- ') + '\n\nDeseja continuar apenas com os itens válidos?');
      if (!okAviso) { setStatus('Ação cancelada.', true); return; }
    } else {
      const ok = window.confirm('Inutilizar ' + elegiveis.length + ' cobrança(s) Pix selecionada(s)? Itens conciliados não serão alterados.');
      if (!ok) { setStatus('Ação cancelada.', true); return; }
    }
    sucesso = 'Inutilização concluída.';
  } else {
    elegiveis = selecionados.filter((i) => i.inutilizada);
    const naoInutilizados = selecionados.filter((i) => !i.inutilizada);
    bloqueados = naoInutilizados;
    endpoint = '/api/pix/cobrancas/desfazer-inutilizacao-lote';
    titulo = 'Confirmar desfazer inutilização em massa';
    descricao = 'Digite sua senha para desfazer a inutilização de ' + elegiveis.length + ' cobrança(s) Pix selecionada(s).';
    textoConfirmar = 'Desfazer inutilização';
    if (!elegiveis.length) {
      setStatus('Nenhum item selecionado está inutilizado para desfazer. ' + resumoSelecaoProblemas('não inutilizada(s)', naoInutilizados), true);
      return;
    } if (naoInutilizados.length) {
      const okAviso = window.confirm('Alguns itens marcados não estão inutilizados:\n- ' + resumoSelecaoProblemas('não inutilizada(s)', naoInutilizados) + '\n\nDeseja continuar apenas com os itens válidos?');
      if (!okAviso) { setStatus('Ação cancelada.', true); return; }
    } else {
      const ok = window.confirm('Desfazer a inutilização de ' + elegiveis.length + ' cobrança(ões) Pix selecionada(s)? Elas voltarão a aparecer na conciliação.');
      if (!ok) { setStatus('Ação cancelada.', true); return; }
    }
    sucesso = 'Inutilização desfeita com sucesso.';
  }

  const senha = await pedirSenhaAcao(titulo, descricao, textoConfirmar);
  if (!senha) { setStatus('Ação cancelada. A senha não foi informada.', true); return; }

  const btnInut = el('btnInutilizarSelecionados');
  const btnDesf = el('btnDesfazerSelecionados');
  if (btnInut) btnInut.disabled = true;
  if (btnDesf) btnDesf.disabled = true;
  try {
    const ids = elegiveis.map((i) => String(i.id));
    const r = await api(endpoint, { method:'POST', body: JSON.stringify({ ids: ids, senhaConfirmacao: senha }) });
    const ignorados = bloqueados.length;
    const detalhe = tipo === 'inutilizar'
      ? (String(r.inutilizados || 0) + ' inutilizada(s)' + (ignorados ? ', ' + ignorados + ' não elegível(eis) ignorada(s)' : ''))
      : (String(r.desfeitos || 0) + ' com inutilização desfeita' + (ignorados ? ', ' + ignorados + ' não elegível(eis) ignorada(s)' : ''));
    setStatus(sucesso + ' ' + detalhe + '.');
    estadoValidacao.selecionados.clear();
    await carregar();
  } catch (e) {
    setStatus(e.message, true);
  } finally {
    if (btnInut) btnInut.disabled = false;
    if (btnDesf) btnDesf.disabled = false;
  }
}

async function carregar(){
  setStatus('Carregando cobranças Pix...');
  const params = new URLSearchParams();
  params.set('limite', '300');
  const di = (el('filtroDataInicialValidacao')?.value || '').trim();
  const df = (el('filtroDataFinalValidacao')?.value || '').trim();
  const statusConciliacao = (el('filtroStatusConciliacaoValidacao')?.value || 'TODOS').trim();
  if (di) params.set('dataInicial', di);
  if (df) params.set('dataFinal', df);
  params.set('statusConciliacao', statusConciliacao);
  const r = await api('/api/pix/cobrancas/validacao' + '?' + params.toString());
  const lista = Array.isArray(r.cobrancas) ? r.cobrancas : [];
  renderLista(lista);
  const resumoPeriodo = r.resumo || {};
  const conciliadas = Number(resumoPeriodo.conciliadas ?? lista.filter(x=>x.conciliada).length);
  const pendentes = Number(resumoPeriodo.naoConciliadas ?? lista.filter(x=>!x.conciliada && !x.inutilizada).length);
  const inutilizadas = Number(resumoPeriodo.inutilizadas ?? lista.filter(x=>x.inutilizada).length);
  const total = Number(resumoPeriodo.total ?? lista.length);
  const resumo = el('resumoValidacao');
  if (resumo) resumo.textContent = 'Periodo - Total: ' + total + ' | Conciliadas: ' + conciliadas + ' | Nao conciliadas: ' + pendentes + ' | Inutilizadas: ' + inutilizadas;
  atualizarContadorSelecionados();
  setStatus('Lista atualizada.');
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
  const btnAplicar = el('btnAplicarFiltroValidacao'); if (btnAplicar) btnAplicar.addEventListener('click', function(){ carregar().catch(function(e){ setStatus(e.message,true); }); });
  const btnLimpar = el('btnLimparFiltroValidacao'); if (btnLimpar) btnLimpar.addEventListener('click', function(){ const a=el('filtroDataInicialValidacao'); const b=el('filtroDataFinalValidacao'); const s=el('filtroStatusConciliacaoValidacao'); if(a) a.value=''; if(b) b.value=''; if(s) s.value='TODOS'; carregar().catch(function(e){ setStatus(e.message,true); }); });
  const btnAtualizar = el('btnAtualizarValidacao'); if (btnAtualizar) btnAtualizar.addEventListener('click', function(){ carregar().catch(function(e){ setStatus(e.message,true); }); });
  const btnSair = el('botaoSair'); if (btnSair && !btnSair.__sairBound) { btnSair.__sairBound = true; btnSair.addEventListener('click', sair); }
  const btnHard = el('botaoHardRefresh'); if (btnHard && !btnHard.__hardRefreshBound) { btnHard.__hardRefreshBound = true; btnHard.addEventListener('click', hardRefresh); }
  const btnInut = el('btnInutilizarSelecionados'); if (btnInut) btnInut.addEventListener('click', function(){ executarAcaoMassa('inutilizar').catch(function(e){ setStatus(e.message,true); }); });
  const btnDesf = el('btnDesfazerSelecionados'); if (btnDesf) btnDesf.addEventListener('click', function(){ executarAcaoMassa('desfazer').catch(function(e){ setStatus(e.message,true); }); });
  const checkTodos = el('checkSelecionarTodosVisiveis'); if (checkTodos) checkTodos.addEventListener('change', function(){ alternarSelecionarTodosVisiveis(!!checkTodos.checked); });
  try { await carregar(); } catch(e){ setStatus(e.message,true); }
})();
