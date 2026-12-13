const CHAVE_SESSAO = 'api_banco_sessao_token';
function el(id){ return document.getElementById(id); }
function token(){ return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessao(){ sessionStorage.removeItem(CHAVE_SESSAO); }
function setStatus(msg, erro){ const n=el('statusConciliacao'); if(!n) return; n.textContent=msg||''; n.style.color=erro ? 'var(--bad)' : 'var(--muted)'; }
function fmtMoeda(v){ return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(v||0)); }
function fmtData(iso){ if(!iso) return '-'; const d=new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR'); }

async function api(path, options={}){
  const headers = { 'Content-Type':'application/json', ...(options.headers||{}) };
  const t = token(); if (t) headers['x-session-token'] = t;
  const resp = await fetch(path,{...options, headers});
  const data = await resp.json().catch(()=>({}));
  if(!resp.ok){
    if(resp.status===401){ limparSessao(); window.location.replace('/login.html'); }
    if(resp.status===403){ alert(data.error || 'Acesso negado para este modulo.'); window.location.replace('/index.html'); }
    throw new Error(data.error || 'Erro na requisicao.');
  }
  return data;
}

function gruposLabel(vinculos){
  const nums = Array.from(new Set((vinculos||[]).map(v=>Number(v.grupo)).filter(Boolean))).sort((a,b)=>a-b);
  return nums.map(n=>`<span class="tag-grupo">${n}</span>`).join('');
}

function renderExtrato(lista){
  const tbody = el('tbodyExtrato');
  if(!lista.length){ tbody.innerHTML='<tr><td colspan="5" style="color:var(--muted)">Sem lancamentos.</td></tr>'; return; }
  tbody.innerHTML = lista.map(t=>{
    const marcado = (t.conciliacoes||[]).length>0;
    return `<tr class="${marcado?'linha-conciliada':''}">
      <td><input type="checkbox" class="ck-extrato" value="${t.id}" data-valor="${t.valor}"></td>
      <td>${gruposLabel(t.conciliacoes) || '-'}</td>
      <td style="font-size:11px">${fmtData(t.data)}</td>
      <td>${(t.descricao||'-')}</td>
      <td>${fmtMoeda(t.valor)}</td>
    </tr>`;
  }).join('');
}

function renderPix(lista){
  const tbody = el('tbodyPix');
  if(!lista.length){ tbody.innerHTML='<tr><td colspan="6" style="color:var(--muted)">Sem cobrancas.</td></tr>'; return; }
  tbody.innerHTML = lista.map(c=>{
    const marcado = (c.conciliacoes||[]).length>0;
    return `<tr class="${marcado?'linha-conciliada':''}">
      <td><input type="checkbox" class="ck-pix" value="${c.id}" data-valor="${c.valor}"></td>
      <td>${gruposLabel(c.conciliacoes) || '-'}</td>
      <td>${c.cobrarDe || '-'}</td>
      <td>${c.descricao || '-'}</td>
      <td>${fmtMoeda(c.valor)}</td>
      <td style="font-size:11px">${c.status || '-'}</td>
    </tr>`;
  }).join('');
}

function coletarSelecionados(selector){
  return Array.from(document.querySelectorAll(selector+':checked')).map(i=>i.value);
}

async function carregar(){
  setStatus('Carregando conciliacao...');
  const r = await api('/api/conciliacao/lancamentos?limite=300');
  renderExtrato(Array.isArray(r.extrato)?r.extrato:[]);
  renderPix(Array.isArray(r.pix)?r.pix:[]);
  const resumo = await api('/api/conciliacao/resumo');
  const t = (resumo && resumo.resumo && resumo.resumo.totais) ? resumo.resumo.totais : {};
  el('kpiCriados').textContent = String(t.pixCriados ?? '-');
  el('kpiConciliados').textContent = String(t.pixConciliados ?? '-');
  el('kpiPendentes').textContent = String(t.pixPendentes ?? '-');
  el('kpiCreditos').textContent = String(t.creditosExtratoSemVinculo ?? '-');
  const difs = ((resumo && resumo.resumo && resumo.resumo.diferencasValor) || []);
  const sem = ((resumo && resumo.resumo && resumo.resumo.semCorrespondencia) || []).length;
  const pend = ((resumo && resumo.resumo && resumo.resumo.pendentes) || []).slice(0,5).map(p=>`${p.cobrarDe||p.id} (${fmtMoeda(p.valor)})`).join(', ');
  el('painelDivergencias').innerHTML = `
    <div><strong>Diferencas de valor por grupo:</strong> ${difs.length ? difs.map(d=>`Grupo ${d.grupo}: extrato ${fmtMoeda(d.totalExtrato)} x pix ${fmtMoeda(d.totalPix)} (dif ${fmtMoeda(d.diferenca)})`).join(' | ') : 'nenhuma'}</div>
    <div style="margin-top:6px"><strong>Pix sem correspondencia no extrato:</strong> ${sem}</div>
    <div style="margin-top:6px"><strong>Pendentes (amostra):</strong> ${pend || 'nenhum'}</div>`;
  setStatus('Conciliacao atualizada.');
}

async function conciliar(){
  const grupoNumero = Number(el('grupoNumero').value || 0);
  const extratoIds = coletarSelecionados('.ck-extrato');
  const cobrancaIds = coletarSelecionados('.ck-pix');
  if(!grupoNumero || grupoNumero < 1) return setStatus('Informe um numero de grupo valido (1,2,3...).', true);
  if(!extratoIds.length && !cobrancaIds.length) return setStatus('Selecione ao menos uma linha do extrato ou de cobrancas Pix.', true);
  let senha = null;
  if (typeof window.pedirSenhaModal === 'function') senha = await window.pedirSenhaModal({ titulo:'Confirmar conciliacao', descricao:`Digite sua senha para marcar o grupo ${grupoNumero}.`, textoConfirmar:'Conciliar' });
  else senha = window.prompt('Digite sua senha para confirmar:');
  if(!senha) return setStatus('Acao cancelada.');
  try{
    await api('/api/conciliacao/conciliar', { method:'POST', body: JSON.stringify({ grupoNumero, extratoIds, cobrancaIds, senhaConfirmacao: senha }) });
    setStatus(`Grupo ${grupoNumero} conciliado com sucesso.`);
    await carregar();
  }catch(e){ setStatus(e.message, true); }
}

async function desfazer(){
  const grupo = Number(el('grupoDesfazer').value || 0);
  if(!grupo || grupo < 1) return setStatus('Informe o grupo para desfazer.', true);
  let senha = null;
  if (typeof window.pedirSenhaModal === 'function') senha = await window.pedirSenhaModal({ titulo:'Desfazer conciliacao', descricao:`Digite sua senha para desfazer o grupo ${grupo}.`, textoConfirmar:'Desfazer' });
  else senha = window.prompt('Digite sua senha para confirmar:');
  if(!senha) return setStatus('Acao cancelada.');
  try{
    await api(`/api/conciliacao/grupo/${encodeURIComponent(grupo)}/desfazer`, { method:'POST', body: JSON.stringify({ senhaConfirmacao: senha }) });
    setStatus(`Grupo ${grupo} desfeito.`);
    await carregar();
  }catch(e){ setStatus(e.message, true); }
}

async function sair(){ try{ await api('/api/auth/logout',{method:'POST'});}catch(_){} limparSessao(); window.location.replace('/login.html'); }
async function hardRefresh(){ try{ if('caches' in window){ const ks=await caches.keys(); await Promise.all(ks.map(k=>caches.delete(k))); } }catch(_){} const u=new URL(location.href); u.searchParams.set('_hr',Date.now().toString()); location.replace(u.toString()); }

(async function init(){
  if(!token()){ window.location.replace('/login.html'); return; }
  try { await api('/api/auth/me'); } catch { return; }
  el('btnConciliar').addEventListener('click', conciliar);
  el('btnAtualizarConciliacao').addEventListener('click', carregar);
  el('btnDesfazerConciliacao').addEventListener('click', desfazer);
  el('botaoSair').addEventListener('click', sair);
  el('botaoHardRefresh').addEventListener('click', hardRefresh);
  await carregar();
})();
