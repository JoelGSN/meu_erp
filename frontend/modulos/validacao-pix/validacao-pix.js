const CHAVE_SESSAO = 'api_banco_sessao_token';
function el(id){ return document.getElementById(id); }
function token(){ return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessao(){ try { sessionStorage.removeItem(CHAVE_SESSAO); } catch (_) {} try { localStorage.removeItem(CHAVE_SESSAO); } catch (_) {} }
function setStatus(msg, erro){ const n=el('statusValidacao'); if(!n) return; n.textContent=msg||''; n.style.color=erro ? 'var(--bad)' : 'var(--muted)'; }
function fmtMoeda(v){ return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(v||0)); }
function fmtData(iso){ if(!iso) return '-'; const d=new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR'); }
function esc(v){ return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

async function api(path, options={}){
  const headers = { 'Content-Type':'application/json', ...(options.headers||{}) };
  const t = token(); if (t) headers['x-session-token'] = t;
  const resp = await fetch(path,{...options, headers});
  const data = await resp.json().catch(()=>({}));
  if(!resp.ok){
    if(resp.status===401){ limparSessao(); window.location.replace('/login.html'); }
    if(resp.status===403){ alert(data.error || 'Acesso negado para este módulo.'); window.location.replace('/menu.html'); }
    throw new Error(data.error || 'Erro na requisição.');
  }
  return data;
}

function tagConciliacao(item){
  if (item.inutilizada) return '<span class="tag tag-inutil">Inutilizada</span>';
  if (item.conciliada) {
    const grupos = (item.gruposConciliacao || []).map(n=>'<span class="tag-grupo">'+n+'</span>').join('');
    return '<span class="tag tag-ok">Conciliada</span> ' + (grupos || '');
  }
  return '<span class="tag tag-pendente">Não conciliada</span>';
}

function renderLista(lista){
  const tbody = el('tbodyValidacaoPix');
  if(!tbody) return;
  if(!lista.length){ tbody.innerHTML = '<tr><td colspan="7" class="muted">Nenhuma cobrança Pix encontrada para o filtro.</td></tr>'; return; }
  tbody.innerHTML = lista.map(item => {
    const acao = item.podeInutilizar
      ? '<button class="sec acao-inutilizar" data-inutilizar="' + esc(item.id) + '" type="button">Inutilizar</button>'
      : '<span class="muted">-</span>';
    const statusTxt = item.inutilizada ? 'Inutilizada' : (item.status || '-');
    return '<tr>' +
      '<td style="font-size:12px">' + esc(fmtData(item.criadoEm)) + '</td>' +
      '<td>' + esc(item.cobrarDe || '-') + '</td>' +
      '<td title="' + esc(item.descricao || '-') + '">' + esc(item.descricao || '-') + '</td>' +
      '<td>' + fmtMoeda(item.valor) + '</td>' +
      '<td>' + esc(statusTxt) + '</td>' +
      '<td>' + tagConciliacao(item) + '</td>' +
      '<td>' + acao + '</td>' +
    '</tr>';
  }).join('');

  tbody.querySelectorAll('[data-inutilizar]').forEach(btn => {
    btn.addEventListener('click', async function(){
      const id = btn.getAttribute('data-inutilizar');
      if(!id) return;
      const ok = window.confirm('Inutilizar esta cobrança Pix? Esta ação não desfaz conciliações existentes.');
      if(!ok) return;
      try {
        btn.disabled = true;
        await api('/api/pix/cobrancas/' + encodeURIComponent(id) + '/inutilizar', { method:'POST', body: JSON.stringify({}) });
        setStatus('Cobrança Pix inutilizada com sucesso.');
        await carregar();
      } catch (e) {
        setStatus(e.message, true);
        btn.disabled = false;
      }
    });
  });
}

async function carregar(){
  setStatus('Carregando cobranças Pix...');
  const params = new URLSearchParams();
  params.set('limite', '300');
  const di = (el('filtroDataInicialValidacao')?.value || '').trim();
  const df = (el('filtroDataFinalValidacao')?.value || '').trim();
  if (di) params.set('dataInicial', di);
  if (df) params.set('dataFinal', df);
  const r = await api('/api/pix/cobrancas/validacao?' + params.toString());
  const lista = Array.isArray(r.cobrancas) ? r.cobrancas : [];
  renderLista(lista);
  const conciliadas = lista.filter(x=>x.conciliada).length;
  const pendentes = lista.filter(x=>!x.conciliada && !x.inutilizada).length;
  const inutilizadas = lista.filter(x=>x.inutilizada).length;
  const resumo = el('resumoValidacao');
  if (resumo) resumo.textContent = 'Total: ' + lista.length + ' | Conciliadas: ' + conciliadas + ' | Não conciliadas: ' + pendentes + ' | Inutilizadas: ' + inutilizadas;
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
  const btnLimpar = el('btnLimparFiltroValidacao'); if (btnLimpar) btnLimpar.addEventListener('click', function(){ const a=el('filtroDataInicialValidacao'); const b=el('filtroDataFinalValidacao'); if(a) a.value=''; if(b) b.value=''; carregar().catch(function(e){ setStatus(e.message,true); }); });
  const btnAtualizar = el('btnAtualizarValidacao'); if (btnAtualizar) btnAtualizar.addEventListener('click', function(){ carregar().catch(function(e){ setStatus(e.message,true); }); });
  const btnSair = el('botaoSair'); if (btnSair && !btnSair.__sairBound) { btnSair.__sairBound = true; btnSair.addEventListener('click', sair); }
  const btnHard = el('botaoHardRefresh'); if (btnHard && !btnHard.__hardRefreshBound) { btnHard.__hardRefreshBound = true; btnHard.addEventListener('click', hardRefresh); }
  try { await carregar(); } catch(e){ setStatus(e.message,true); }
})();
