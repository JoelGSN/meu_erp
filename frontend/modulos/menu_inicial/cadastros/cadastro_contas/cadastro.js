/*
  frontend/js/bancoInterCadastro.js
  Tela de cadastro (Chaves Pix / Bancos) - CRUD via API, com sessão obrigatória.
*/
const CHAVE_SESSAO = 'api_banco_sessao_token';
const el = (id) => document.getElementById(id);

function getSessaoToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal() { try { sessionStorage.removeItem(CHAVE_SESSAO); } catch(_){} try { localStorage.removeItem(CHAVE_SESSAO); } catch(_){} }
function setStatus(id, msg, erro) { const n = el(id); if (!n) return; n.textContent = msg || ''; n.classList.toggle('erro', Boolean(erro)); }
function clonarTemplate(id) { return el(id).content.cloneNode(true); }
function definirTexto(raiz, campo, valor) { raiz.querySelector(`[data-field="${campo}"]`).textContent = valor ?? ''; }
function mostrarLinhaVazia(tbody, colunas, mensagem) {
  const linha = clonarTemplate('templateLinhaVaziaCadastro');
  const celula = linha.querySelector('td');
  celula.colSpan = colunas;
  celula.textContent = mensagem;
  tbody.replaceChildren(linha);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
    if (resp.status === 403) {
      const msg = 'Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.';
      if (typeof window.mostrarModalAcessoNegado === 'function') window.mostrarModalAcessoNegado(msg);
      else { window.alert(msg); window.location.replace('/menu.html'); }
      throw new Error('Acesso negado.');
    }
    throw new Error(data.error || 'Erro na requisição.');
  }
  return data;
}

async function garantirAutenticacao() {
  if (!getSessaoToken()) { window.location.replace('/login.html'); return false; }
  try { const st = await api('/api/auth/status'); if (!st.sessaoValida) { limparSessaoLocal(); window.location.replace('/login.html'); return false; } return true; }
  catch { limparSessaoLocal(); window.location.replace('/login.html'); return false; }
}

const AJUDA_CHAVE = {
  EMAIL: 'Formato E-mail: nome@dominio.com (sem espaços).',
  TELEFONE: 'Formato Telefone (E.164): +55 + DDD + número (ex.: +5521968775665), sem espaços ou traços.',
  CPF: 'Formato CPF: 11 dígitos numéricos (ex.: 11663056781), sem pontos ou traços.',
  ALEATORIA: 'Formato Aleatória: UUID xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx.',
};
const PLACEHOLDER_CHAVE = {
  EMAIL: 'nome@dominio.com',
  TELEFONE: '+5521968775665',
  CPF: '11663056781',
  ALEATORIA: 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx',
};

function atualizarAjudaChave() {
  const tipo = (el('pixTipo').value || 'EMAIL').toUpperCase();
  el('pixAjudaFormato').textContent = AJUDA_CHAVE[tipo] || '';
  el('pixChave').placeholder = PLACEHOLDER_CHAVE[tipo] || '';
  if (tipo === 'CPF' && el('chavePixIdEdicao').value) {
    el('pixChave').placeholder = 'Deixe em branco para manter CPF atual';
  }
}

function limparFormChave() {
  el('chavePixIdEdicao').value = '';
  el('pixApelido').value = '';
  el('pixTipo').value = 'EMAIL';
  el('pixChave').value = '';
  el('btnSalvarChavePix').textContent = 'Salvar chave Pix';
  atualizarAjudaChave();
}

let logoArquivoSelecionado = null;
let logoUrlAtualEdicao = null;
let logoRemovidaNaEdicao = false;

function atualizarPreviewLogoBanco(src) {
  const wrap = el('bancoLogoPreviewWrap');
  const img = el('bancoLogoPreview');
  if (!wrap || !img) return;
  if (src) {
    img.src = src;
    wrap.hidden = false;
  } else {
    img.removeAttribute('src');
    wrap.hidden = true;
  }
}

function limparLogoBancoForm() {
  logoArquivoSelecionado = null;
  logoUrlAtualEdicao = null;
  logoRemovidaNaEdicao = false;
  const input = el('bancoLogo');
  if (input) input.value = '';
  atualizarPreviewLogoBanco('');
}

function atualizarCamposProvedor() {
  const provedor = (el('bancoProvedor')?.value || 'pluggy').toLowerCase();
  const ehCaixa = provedor === 'caixa';
  const blocoPluggy = el('blocoCredenciaisPluggy');
  const blocoMp = el('blocoCredenciaisMercadoPago');
  const blocoTitulo = el('blocoCredenciaisTitulo');
  const blocoCaixa = el('blocoInfoCaixa');
  if (blocoPluggy) blocoPluggy.hidden = provedor !== 'pluggy';
  if (blocoMp) blocoMp.hidden = provedor !== 'mercadopago';
  if (blocoTitulo) blocoTitulo.hidden = ehCaixa;
  if (blocoCaixa) blocoCaixa.hidden = !ehCaixa;
  if (ehCaixa && !el('bancoIdEdicao')?.value) {
    if (el('bancoTipoConta')) el('bancoTipoConta').value = 'CAIXA';
    if (el('bancoNome') && !el('bancoNome').value.trim()) el('bancoNome').value = 'Caixa Interno';
    if (el('bancoNomeIdentificacao') && !el('bancoNomeIdentificacao').value.trim()) el('bancoNomeIdentificacao').value = 'Caixa (Dinheiro em Mãos)';
  }
}

function limparFormBanco() {
  el('bancoIdEdicao').value = '';
  ['bancoNome','bancoNomeIdentificacao','bancoItemId','bancoAgencia','bancoConta','bancoTitular','bancoDocumento','bancoIspb','bancoCidade','bancoClientId','bancoClientSecret','bancoAccessToken','bancoWebhookSecret','bancoPublicKey'].forEach(id => { if (el(id)) el(id).value = ''; });
  if (el('bancoProvedor')) el('bancoProvedor').value = 'pluggy';
  if (el('bancoAmbiente')) el('bancoAmbiente').value = 'PRODUCAO';
  if (el('bancoAtiva')) el('bancoAtiva').value = '1';
  el('bancoTipoConta').value = 'CHECKING_ACCOUNT';
  el('bancoCidade').value = 'SAO PAULO';
  el('btnSalvarBanco').textContent = 'Salvar banco';
  el('bancoDocumento').placeholder = 'Somente números (CPF 11 / CNPJ 14)';
  if (el('bancoClientId')) el('bancoClientId').placeholder = 'Client ID da conta/integração';
  if (el('bancoClientSecret')) el('bancoClientSecret').placeholder = 'Client Secret da conta/integração';
  if (el('bancoAccessToken')) el('bancoAccessToken').placeholder = 'APP_USR-... (Access Token)';
  if (el('bancoWebhookSecret')) el('bancoWebhookSecret').placeholder = 'Assinatura secreta do webhook';
  atualizarCamposProvedor();
  limparLogoBancoForm();
}

function renderChaves(chaves) {
  const tbody = el('tabelaChavesPix');
  if (!Array.isArray(chaves) || chaves.length === 0) {
    mostrarLinhaVazia(tbody, 4, 'Nenhuma chave cadastrada.'); return;
  }
  const linhas = chaves.map(chave => {
    const linha = clonarTemplate('templateChavePix');
    definirTexto(linha, 'apelido', chave.apelido || '-');
    definirTexto(linha, 'tipo', chave.tipo || '-');
    definirTexto(linha, 'chave', chave.chaveMascarada || '-');
    linha.querySelector('[data-action="editar"]').dataset.id = chave.id;
    linha.querySelector('[data-action="remover"]').dataset.id = chave.id;
    return linha;
  });
  tbody.replaceChildren(...linhas);

  tbody.querySelectorAll('[data-action="editar"]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.id;
    const c = chaves.find(x => x.id === id); if (!c) return;
    el('chavePixIdEdicao').value = c.id;
    el('pixApelido').value = c.apelido || '';
    el('pixTipo').value = c.tipo || 'EMAIL';
    el('pixChave').value = (c.tipo === 'CPF') ? '' : (c.chaveMascarada || '');
    if (c.tipo === 'CPF') el('pixChave').placeholder = 'Deixe em branco para manter CPF atual';
    el('btnSalvarChavePix').textContent = 'Salvar alterações da chave';
    atualizarAjudaChave();
    setStatus('statusChavePix', `Editando chave "${c.apelido}". CPF não é exibido completo por segurança.`);
  }));
  tbody.querySelectorAll('[data-action="remover"]').forEach(btn => btn.addEventListener('click', async () => {
    const id = btn.dataset.id;
    const c = chaves.find(x => x.id === id);
    if (!c) return;
    const senha = await window.pedirSenhaModal({
      titulo: 'Confirmar remocao de chave Pix',
      descricao: `Digite sua senha para remover a chave "${c.apelido}".`,
      textoConfirmar: 'Remover'
    });
    if (!senha) { setStatus('statusChavePix', 'Remocao cancelada. A senha nao foi informada.'); return; }
    try {
      await api(`/api/cadastros/chaves-pix/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ senhaConfirmacao: senha }) });
      setStatus('statusChavePix', 'Chave Pix removida.');
      await carregarChaves();
    } catch (e) { setStatus('statusChavePix', e.message, true); }
  }));
}

function renderBancos(bancos) {
  const tbody = el('tabelaBancos');
  if (!Array.isArray(bancos) || bancos.length === 0) {
    mostrarLinhaVazia(tbody, 5, 'Nenhum banco cadastrado.'); return;
  }
  const linhas = bancos.map(banco => {
    const linha = clonarTemplate('templateBanco');
    const rotuloProv = banco.provedor === 'mercadopago' ? 'Mercado Pago' : (banco.provedor === 'caixa' ? 'Caixa' : 'Pluggy');
    const rotuloStatus = banco.ativa === false ? ' · Inativa' : '';
    definirTexto(linha, 'nome', `${banco.nomeIdentificacao || banco.nomeBanco || '-'} [${rotuloProv}${rotuloStatus}]`);
    definirTexto(linha, 'instituicao', banco.instituicaoNomePluggy || '');
    definirTexto(linha, 'agenciaConta', banco.provedor === 'caixa' ? 'Caixa Interno' : `Ag ${banco.agencia || '-'} / C ${banco.conta || '-'}`);
    definirTexto(linha, 'titular', banco.nomeTitular || '-');
    definirTexto(linha, 'documento', banco.documentoMascarado || '***');
    definirTexto(linha, 'ispb', banco.provedor === 'caixa' ? 'CAIXA' : `ISPB ${banco.ispb || '-'}`);
    definirTexto(linha, 'item', banco.itemId ? `Item: ${banco.itemId}` : (banco.provedor === 'mercadopago' ? 'Mercado Pago' : (banco.provedor === 'caixa' ? 'Dinheiro em Mãos' : '-')));
    const logo = linha.querySelector('[data-field="logo"]');
    const logoVazio = linha.querySelector('.banco-logo-vazio');
    if (banco.logoUrl) {
      logo.src = banco.logoUrl;
      logo.alt = `Logo ${banco.nomeBanco || 'banco'}`;
      logo.hidden = false;
    } else {
      logoVazio.hidden = false;
    }
    linha.querySelector('[data-action="editar"]').dataset.id = banco.id;
    linha.querySelector('[data-action="remover"]').dataset.id = banco.id;
    return linha;
  });
  tbody.replaceChildren(...linhas);

  tbody.querySelectorAll('[data-action="editar"]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.id;
    const b = bancos.find(x => x.id === id); if (!b) return;
    el('bancoIdEdicao').value = b.id;
    if (el('bancoProvedor')) el('bancoProvedor').value = b.provedor || 'pluggy';
    if (el('bancoAmbiente')) el('bancoAmbiente').value = b.ambiente || 'PRODUCAO';
    if (el('bancoAtiva')) el('bancoAtiva').value = b.ativa === false ? '0' : '1';
    if (el('bancoNomeIdentificacao')) el('bancoNomeIdentificacao').value = b.nomeIdentificacao || '';
    atualizarCamposProvedor();
    el('bancoNome').value = b.nomeBanco || '';
    el('bancoItemId').value = b.itemId || '';
    el('bancoAgencia').value = b.agencia || '';
    el('bancoConta').value = b.conta || '';
    el('bancoTipoConta').value = b.tipoConta || 'CHECKING_ACCOUNT';
    el('bancoTitular').value = b.nomeTitular || '';
    el('bancoDocumento').value = '';
    el('bancoDocumento').placeholder = `Deixe em branco para manter (${b.documentoMascarado || 'documento atual'})`;
    el('bancoIspb').value = b.ispb || '';
    el('bancoCidade').value = b.cidadeRecebedor || 'SAO PAULO';
    if (el('bancoClientId')) {
      el('bancoClientId').value = '';
      el('bancoClientId').placeholder = b.possuiClientId ? 'Deixe em branco para manter (configurado)' : 'Client ID da conta/integração';
    }
    if (el('bancoClientSecret')) {
      el('bancoClientSecret').value = '';
      el('bancoClientSecret').placeholder = b.possuiClientSecret ? 'Deixe em branco para manter (configurado)' : 'Client Secret da conta/integração';
    }
    if (el('bancoAccessToken')) {
      el('bancoAccessToken').value = '';
      el('bancoAccessToken').placeholder = b.possuiAccessToken ? 'Deixe em branco para manter (configurado)' : 'Token direto, se aplicável';
    }
    if (el('bancoWebhookSecret')) {
      el('bancoWebhookSecret').value = '';
      el('bancoWebhookSecret').placeholder = b.possuiWebhookSecret ? 'Deixe em branco para manter (configurado)' : 'Segredo para validar webhooks';
    }
    if (el('bancoPublicKey')) el('bancoPublicKey').value = b.publicKey || '';
    logoArquivoSelecionado = null;
    logoUrlAtualEdicao = b.logoUrl || null;
    logoRemovidaNaEdicao = false;
    const inputLogo = el('bancoLogo'); if (inputLogo) inputLogo.value = '';
    atualizarPreviewLogoBanco(b.logoUrl || '');
    el('btnSalvarBanco').textContent = 'Salvar alterações do banco';
    setStatus('statusBanco', `Editando banco "${b.nomeBanco}". Documento atual protegido por máscara.`);
  }));
  tbody.querySelectorAll('[data-action="remover"]').forEach(btn => btn.addEventListener('click', async () => {
    const id = btn.dataset.id;
    const b = bancos.find(x => x.id === id);
    if (!b) return;
    const senha = await window.pedirSenhaModal({
      titulo: 'Confirmar remocao de banco',
      descricao: `Digite sua senha para remover o banco "${b.nomeBanco}".`,
      textoConfirmar: 'Remover'
    });
    if (!senha) { setStatus('statusBanco', 'Remocao cancelada. A senha nao foi informada.'); return; }
    try {
      await api(`/api/cadastros/bancos/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ senhaConfirmacao: senha }) });
      setStatus('statusBanco', 'Banco removido.');
      await carregarBancos();
    } catch (e) { setStatus('statusBanco', e.message, true); }
  }));
}

async function carregarChaves() {
  try { const r = await api('/api/cadastros/chaves-pix'); renderChaves(r.chaves || []); }
  catch (e) { setStatus('statusChavePix', e.message, true); }
}
async function carregarBancos() {
  try { const r = await api('/api/cadastros/bancos'); renderBancos(r.bancos || []); }
  catch (e) { setStatus('statusBanco', e.message, true); }
}

async function salvarChavePix() {
  const id = el('chavePixIdEdicao').value.trim();
  const payload = { apelido: el('pixApelido').value, tipo: el('pixTipo').value, chave: el('pixChave').value };
  const senha = await window.pedirSenhaModal({
    titulo: id ? 'Confirmar edicao de chave Pix' : 'Confirmar cadastro de chave Pix',
    descricao: 'Digite sua senha para confirmar esta acao.',
    textoConfirmar: id ? 'Salvar alteracoes' : 'Cadastrar'
  });
  if (!senha) { setStatus('statusChavePix', 'Acao cancelada. A senha nao foi informada.'); return; }
  setStatus('statusChavePix', id ? 'Validando senha e salvando alteracoes...' : 'Validando senha e cadastrando chave Pix...');
  try {
    const body = JSON.stringify({ ...payload, senhaConfirmacao: senha });
    if (id) await api(`/api/cadastros/chaves-pix/${encodeURIComponent(id)}`, { method: 'PUT', body });
    else await api('/api/cadastros/chaves-pix', { method: 'POST', body });
    setStatus('statusChavePix', id ? 'Chave Pix atualizada com sucesso.' : 'Chave Pix cadastrada com sucesso.');
    limparFormChave();
    await carregarChaves();
  } catch (e) { setStatus('statusChavePix', e.message, true); }
}

async function enviarLogoBanco(senha) {
  if (!logoArquivoSelecionado) return null;
  const fd = new FormData();
  fd.append('senhaConfirmacao', senha);
  fd.append('logo', logoArquivoSelecionado);
  const headers = {};
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resp = await fetch('/api/cadastros/bancos/logo', { method: 'POST', headers, body: fd });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
    if (resp.status === 403) {
      const msg = 'Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.';
      if (typeof window.mostrarModalAcessoNegado === 'function') window.mostrarModalAcessoNegado(msg);
      else { window.alert(msg); window.location.replace('/menu.html'); }
      throw new Error('Acesso negado.');
    }
    throw new Error(data.error || 'Erro ao enviar a logo.');
  }
  return data.logoUrl || null;
}

async function salvarBanco() {
  const id = el('bancoIdEdicao').value.trim();
  const payload = {
    provedor: el('bancoProvedor')?.value || 'pluggy',
    ambiente: el('bancoAmbiente')?.value || 'PRODUCAO',
    ativa: el('bancoAtiva')?.value !== '0',
    nomeIdentificacao: el('bancoNomeIdentificacao')?.value || '',
    nomeBanco: el('bancoNome').value,
    itemId: el('bancoItemId').value,
    agencia: el('bancoAgencia').value,
    conta: el('bancoConta').value,
    tipoConta: el('bancoTipoConta').value,
    nomeTitular: el('bancoTitular').value,
    documento: el('bancoDocumento').value,
    ispb: el('bancoIspb').value,
    cidadeRecebedor: el('bancoCidade').value || 'SAO PAULO',
    clientId: el('bancoClientId')?.value || '',
    clientSecret: el('bancoClientSecret')?.value || '',
    accessToken: el('bancoAccessToken')?.value || '',
    webhookSecret: el('bancoWebhookSecret')?.value || '',
    publicKey: el('bancoPublicKey')?.value || '',
  };
  const senha = await window.pedirSenhaModal({
    titulo: id ? 'Confirmar edicao de banco' : 'Confirmar cadastro de banco',
    descricao: 'Digite sua senha para confirmar esta acao.',
    textoConfirmar: id ? 'Salvar alteracoes' : 'Cadastrar'
  });
  if (!senha) { setStatus('statusBanco', 'Acao cancelada. A senha nao foi informada.'); return; }
  setStatus('statusBanco', id ? 'Validando senha e resolvendo dados na Pluggy...' : 'Validando senha e resolvendo dados na Pluggy...');
  try {
    let logoUrl;
    if (logoArquivoSelecionado) logoUrl = await enviarLogoBanco(senha);
    else if (logoRemovidaNaEdicao) logoUrl = null;
    else if (id) logoUrl = logoUrlAtualEdicao;

    const bodyObj = { ...payload, senhaConfirmacao: senha };
    if (logoUrl !== undefined) bodyObj.logoUrl = logoUrl;
    const body = JSON.stringify(bodyObj);
    if (id) await api(`/api/cadastros/bancos/${encodeURIComponent(id)}`, { method: 'PUT', body });
    else await api('/api/cadastros/bancos', { method: 'POST', body });
    setStatus('statusBanco', id ? 'Banco atualizado com sucesso (resolucao automatica concluida).' : 'Banco cadastrado com sucesso (resolucao automatica concluida).');
    limparFormBanco();
    await carregarBancos();
  } catch (e) { setStatus('statusBanco', e.message, true); }
}

async function hardRefreshSeguro() {
  try {
    if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); }
    if ('serviceWorker' in navigator) { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())); }
  } catch (_) {}
  const url = new URL(window.location.href); url.searchParams.set('_hr', Date.now().toString());
  window.location.replace(url.toString());
}
async function sair(evento) {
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

function configurarEventos() {
  el('pixTipo').addEventListener('change', atualizarAjudaChave);
  el('btnSalvarChavePix').addEventListener('click', salvarChavePix);
  el('btnCancelarEdicaoChave').addEventListener('click', () => { limparFormChave(); setStatus('statusChavePix', 'Edição cancelada.'); });
  el('btnSalvarBanco').addEventListener('click', salvarBanco);
  el('bancoProvedor')?.addEventListener('change', atualizarCamposProvedor);
  el('btnCancelarEdicaoBanco').addEventListener('click', () => { limparFormBanco(); setStatus('statusBanco', 'Edição cancelada.'); });
  const inputLogo = el('bancoLogo');
  if (inputLogo) inputLogo.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setStatus('statusBanco', 'A logo deve ter no máximo 2 MB.', true); inputLogo.value = ''; return; }
    const tipos = ['image/png','image/jpeg','image/webp','image/svg+xml'];
    if (!tipos.includes(file.type)) { setStatus('statusBanco', 'Tipo de imagem inválido. Use PNG, JPEG, WEBP ou SVG.', true); inputLogo.value = ''; return; }
    logoArquivoSelecionado = file;
    logoRemovidaNaEdicao = false;
    const reader = new FileReader();
    reader.onload = () => atualizarPreviewLogoBanco(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
  const btnRemLogo = el('btnRemoverLogoBanco');
  if (btnRemLogo) btnRemLogo.addEventListener('click', () => {
    logoArquivoSelecionado = null;
    logoRemovidaNaEdicao = true;
    logoUrlAtualEdicao = null;
    const i = el('bancoLogo'); if (i) i.value = '';
    atualizarPreviewLogoBanco('');
  });
  el('botaoHardRefresh').addEventListener('click', hardRefreshSeguro);
  const btnSair = el('botaoSair'); if (btnSair && !btnSair.__sairBound) { btnSair.__sairBound = true; btnSair.addEventListener('click', sair); }
}

(async function iniciar() {
  if (!el('btnSalvarChavePix')) return;
  configurarEventos();
  const ok = await garantirAutenticacao();
  if (!ok) return;
  atualizarAjudaChave();
  limparFormBanco();
  await Promise.all([carregarChaves(), carregarBancos()]);
})();
