/*
  ARQUIVO: frontend/js/bancoInterPixRecebimento.js
  Tela de Recebimento Pix (protegida por login).
  - Senha confirmada no momento de gerar cobrança (não fica visível).
  - Fechar QR Code limpa QR/copia-e-cola/link/estado.
  - Hard Refresh limpa tudo sensível e recarrega.
  - Sem token de API exposto na tela.
*/

const CHAVE_SESSAO = 'api_banco_sessao_token';
const CHAVE_MSG_WHATS = 'api_banco_pix_msg_whatsapp';
const MSG_PADRAO_WHATS = 'Olá! Segue a cobrança Pix.';
const formatadorMoedaBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const estadoPix = { cobrancas: [], filtroHistorico: 'todos', ultimaCobranca: null, bancosCadastrados: [] };

function pegarElemento(id) { return document.getElementById(id); }
function clonarTemplate(id) { return pegarElemento(id).content.cloneNode(true); }
function definirTexto(raiz, campo, valor) {
  raiz.querySelector(`[data-field="${campo}"]`).textContent = valor ?? '';
}
function definirStatus(elemento, mensagem, tipo = '') {
  elemento.textContent = mensagem;
  elemento.classList.toggle('erro', tipo === 'erro');
  elemento.classList.toggle('aviso', tipo === 'aviso');
}
function mostrarStatusQr(container, mensagem, tipo) {
  const status = clonarTemplate('templateStatusPix');
  definirStatus(status.querySelector('.status'), mensagem, tipo);
  container.replaceChildren(status);
}
function criarFundoQr() {
  const fundo = document.createElement('div');
  fundo.className = 'qr-fundo';
  return fundo;
}
function formatarMoeda(v) { return formatadorMoedaBRL.format(Number(v || 0)); }
function formatarDataHoraBR(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR');
}
function statusConcluido(status) {
  const s = String(status || '').trim().toUpperCase();
  return ['COMPLETED', 'PAID', 'CONCLUIDA', 'CONCLUIDO', 'SETTLED', 'RECEIVED'].includes(s);
}

function getSessaoToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal() { try { sessionStorage.removeItem(CHAVE_SESSAO); } catch(_){} try { localStorage.removeItem(CHAVE_SESSAO); } catch(_){} }

async function chamarApi(caminho, opcoes = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opcoes.headers || {}) };
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resposta = await fetch(caminho, { ...opcoes, headers });
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) {
    if (resposta.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
    if (resposta.status === 403) {
      const msg = 'Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.';
      if (typeof window.mostrarModalAcessoNegado === 'function') window.mostrarModalAcessoNegado(msg);
      else { window.alert(msg); window.location.replace('/menu.html'); }
      throw new Error('Acesso negado.');
    }
    throw new Error(dados.error || 'Erro na requisição');
  }
  return dados;
}

async function copiarTextoComFeedback(texto, rotulo, statusEl) {
  const valor = String(texto || '').trim();
  if (!valor) { if (statusEl) statusEl.textContent = `${rotulo} não disponível.`; return false; }
  try { await navigator.clipboard.writeText(valor); }
  catch {
    const a = document.createElement('textarea'); a.value = valor; a.className = 'campo-copia-temporario';
    document.body.appendChild(a); a.select(); document.execCommand('copy'); document.body.removeChild(a);
  }
  if (statusEl) statusEl.textContent = `${rotulo} copiado!`;
  return true;
}

function pareceImagemQrCode(valor) {
  const t = String(valor || '').trim();
  if (!t) return false;
  if (t.startsWith('data:image/')) return true;
  if (/^https?:\/\//i.test(t) && /\.(png|jpg|jpeg|gif|svg|webp)(\?|#|$)/i.test(t)) return true;
  return /^[A-Za-z0-9+/=\s]+$/.test(t) && t.replace(/\s+/g,'').length > 500 && !t.startsWith('000201');
}

function renderizarQrCodeVisual(container, cobranca) {
  const copiaECola = String(cobranca?.pixCopiaECola || '').trim();
  const qrCodePix = String(cobranca?.qrCodePix || '').trim();
  const legado = Boolean(cobranca?.legadoNaoOficial || cobranca?.meioPagamentoOficial === 'LEGADO_NAO_OFICIAL');
  if (legado) return mostrarStatusQr(container, 'QR Code local legado identificado. Não é cobrança oficial da Pluggy.', 'aviso');
  const fonteQr = copiaECola || qrCodePix;
  if (!fonteQr) return mostrarStatusQr(container, 'Código Pix copia e cola não disponível para gerar o QR Code.', 'aviso');

  if (pareceImagemQrCode(fonteQr) && !fonteQr.startsWith('000201')) {
    const src = fonteQr.startsWith('data:image/') || /^https?:\/\//i.test(fonteQr) ? fonteQr : `data:image/png;base64,${fonteQr.replace(/\s+/g,'')}`;
    const imagem = clonarTemplate('templateImagemQr');
    imagem.querySelector('.qr-imagem').src = src;
    container.replaceChildren(imagem);
    return;
  }
  try {
    if (typeof qrcode !== 'function') throw new Error('Biblioteca de QR Code não carregada.');
    const qr = qrcode(0, 'M');
    qr.addData(fonteQr);
    qr.make();
    const quantidade = qr.getModuleCount();
    const tamanho = 520;
    const escala = Math.floor(tamanho / (quantidade + 8));
    const margemPx = Math.floor((tamanho - quantidade * escala) / 2);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = tamanho;
    canvas.className = 'qr-canvas';
    const contexto = canvas.getContext('2d');
    if (!contexto) throw new Error('Não foi possível preparar a imagem do QR Code.');
    contexto.fillStyle = '#ffffff';
    contexto.fillRect(0, 0, tamanho, tamanho);
    contexto.fillStyle = '#000000';
    for (let linha = 0; linha < quantidade; linha += 1) {
      for (let coluna = 0; coluna < quantidade; coluna += 1) {
        if (qr.isDark(linha, coluna)) {
          contexto.fillRect(margemPx + coluna * escala, margemPx + linha * escala, escala, escala);
        }
      }
    }
    const fundo = criarFundoQr();
    fundo.append(canvas);
    container.replaceChildren(fundo);
  } catch (erro) {
    console.warn('Falha ao renderizar QR Code Pix.', erro && erro.message ? erro.message : erro);
    mostrarStatusQr(container, 'Não foi possível renderizar o QR Code. Use o código Pix copia e cola.', 'erro');
  }
}

function obterMensagemPadraoWhats() {
  const salvo = localStorage.getItem(CHAVE_MSG_WHATS);
  return (salvo && salvo.trim()) ? salvo : MSG_PADRAO_WHATS;
}

function salvarMensagemPadraoWhats(valor) {
  localStorage.setItem(CHAVE_MSG_WHATS, String(valor || ''));
}

function normalizarTelefoneWhats(valor) {
  let digitos = String(valor || '').replace(/\D/g, '');
  if (!digitos) return '';
  if (digitos.startsWith('00')) digitos = digitos.slice(2);
  if (digitos.startsWith('0')) digitos = digitos.replace(/^0+/, '');
  if (digitos.length === 10 || digitos.length === 11) digitos = '55' + digitos;
  return digitos;
}

function telefoneWhatsValido(digitos) {
  if (!/^55\d{10,11}$/.test(digitos)) return false;
  const ddd = Number(digitos.slice(2, 4));
  return ddd >= 11 && ddd <= 99;
}

function montarMensagemWhats() {
  const cobranca = estadoPix.ultimaCobranca;
  const padrao = (pegarElemento('whatsMensagemPadrao')?.value || '').trim() || MSG_PADRAO_WHATS;
  const linhas = [padrao, ''];
  if (cobranca) {
    if (cobranca.cobrarDe) linhas.push(`Nome do Cliente: ${cobranca.cobrarDe}`);
    if (cobranca.valor !== undefined && cobranca.valor !== null && cobranca.valor !== '') linhas.push(`Valor: ${formatarMoeda(cobranca.valor)}`);
    const nome = String(cobranca?.bancoUtilizado?.nomeBanco || '').trim();
    if (nome) linhas.push(`Recebedor/Banco: ${nome}`);
    const chave = cobranca?.chavePixUtilizada || {};
    const chaveTxt = [chave.apelido, chave.tipo ? `[${chave.tipo}]` : '', chave.chaveMascarada].filter(Boolean).join(' ').trim();
    if (chaveTxt) linhas.push(`Chave Pix: ${chaveTxt}`);
    if (cobranca.descricao) linhas.push(`Descrição: ${cobranca.descricao}`);
    const copia = String(cobranca.pixCopiaECola || '').trim();
    if (copia) { linhas.push('', 'Pix copia e cola:', copia); }
    const link = String(cobranca.linkPagamento || '').trim();
    if (link) { linhas.push('', `Link de pagamento: ${link}`); }
    linhas.push('', 'QR Code: anexo/imagem (baixe o QR Code na tela e anexe no WhatsApp).');
  } else {
    linhas.push('Gere um QR Code Pix na tela para incluir os dados da cobrança.');
  }
  return linhas.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function atualizarPreviewWhats() {
  const preview = pegarElemento('whatsPreviewMensagem');
  if (preview) preview.value = montarMensagemWhats();
}

function obterElementoQrVisual() {
  const container = pegarElemento('ultimoQrVisualPix');
  if (!container) return null;
  return container.querySelector('canvas, img, svg');
}

function carregarImagem(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function obterQrCodePngBlob() {
  const elQr = obterElementoQrVisual();
  if (!elQr) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 520;
  canvas.height = 520;
  const ctx = canvas.getContext('2d');
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--cor-branco').trim() || '#ffffff';
  ctx.fillRect(0, 0, 520, 520);

  if (elQr.tagName.toLowerCase() === 'canvas') {
    ctx.drawImage(elQr, 0, 0, 520, 520);
  } else if (elQr.tagName.toLowerCase() === 'img') {
    const img = await carregarImagem(elQr.src);
    ctx.drawImage(img, 0, 0, 520, 520);
  } else if (elQr.tagName.toLowerCase() === 'svg') {
    const xml = new XMLSerializer().serializeToString(elQr);
    const blobSvg = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blobSvg);
    try {
      const img = await carregarImagem(url);
      ctx.drawImage(img, 0, 0, 520, 520);
    } finally {
      URL.revokeObjectURL(url);
    }
  } else {
    return null;
  }

  return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function obterImagemQrDataUrl() {
  const elQr = obterElementoQrVisual();
  if (!elQr) return '';
  if (elQr.tagName.toLowerCase() === 'img' && elQr.src) return elQr.src;
  if (elQr.tagName.toLowerCase() === 'canvas') return elQr.toDataURL('image/png');
  if (elQr.tagName.toLowerCase() === 'svg') {
    const xml = new XMLSerializer().serializeToString(elQr);
    const svg64 = btoa(unescape(encodeURIComponent(xml)));
    return 'data:image/svg+xml;base64,' + svg64;
  }
  return '';
}

async function baixarQrCodeWhats() {
  const status = pegarElemento('statusWhats');
  try {
    const blob = await obterQrCodePngBlob();
    if (!blob) { if (status) definirStatus(status,'Nenhum QR Code visual disponível para baixar. Gere o QR Code primeiro.','erro'); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'qr-code-pix.png';
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
    if (status) definirStatus(status,'QR Code baixado. Anexe a imagem no WhatsApp antes de enviar.');
  } catch (_) {
    if (status) definirStatus(status,'Não foi possível baixar o QR Code automaticamente.','erro');
  }
}

async function copiarQrCodeWhats() {
  const status = pegarElemento('statusWhats');
  try {
    const blob = await obterQrCodePngBlob();
    if (!blob) { if (status) definirStatus(status,'Nenhum QR Code visual disponivel para copiar. Gere o QR Code primeiro.','erro'); return; }
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined' || !navigator.clipboard.write) {
      if (status) definirStatus(status,'Seu navegador não permite copiar imagem automaticamente. Clique em "Baixar QR Code" e anexe no WhatsApp.','aviso');
      return;
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    if (status) definirStatus(status,'QR Code copiado. No WhatsApp, cole com Ctrl+V ou anexe a imagem na conversa.');
  } catch (_) {
    if (status) definirStatus(status,'Não foi possível copiar a imagem do QR Code. Use "Baixar QR Code" e anexe no WhatsApp.','aviso');
  }
}

function enviarWhatsApp() {
  const status = pegarElemento('statusWhats');
  const telEl = pegarElemento('whatsTelefone');
  const digitos = normalizarTelefoneWhats(telEl?.value || '');
  if (!digitos) { if (status) definirStatus(status,'Informe o telefone do destinatário (com DDD).','erro'); telEl?.focus(); return; }
  if (!telefoneWhatsValido(digitos)) { if (status) definirStatus(status,'Telefone inválido. Use DDD + número (ex.: 11999999999). O DDI 55 será aplicado automaticamente quando necessário.','erro'); telEl?.focus(); return; }
  const msg = montarMensagemWhats();
  atualizarPreviewWhats();
  const url = `https://wa.me/${digitos}?text=${encodeURIComponent(msg)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
  if (status) definirStatus(status,'WhatsApp aberto em nova aba. Se necessário, anexe o QR Code baixado.');
}

function limparQrCodeTela() {
  estadoPix.ultimaCobranca = null;
  const area = pegarElemento('areaUltimoQrPix');
  if (area) { area.hidden = true; area.dataset.copia = ''; area.dataset.link = ''; }
  pegarElemento('ultimoQrMetaPix').replaceChildren();
  const uso = pegarElemento('ultimoQrUsoCadastro'); if (uso) uso.replaceChildren();
  pegarElemento('ultimoQrVisualPix').replaceChildren();
  pegarElemento('ultimoQrCopiaColaPix').value = '';
  pegarElemento('ultimoQrLinkInfo').replaceChildren();
  pegarElemento('ultimoQrVazio').hidden = false;
  atualizarPreviewWhats();
  const st = pegarElemento('statusWhats'); if (st) definirStatus(st, '');
}

function renderizarUltimoQrCode(cobranca) {
  const area = pegarElemento('areaUltimoQrPix');
  if (!cobranca) { limparQrCodeTela(); return; }

  estadoPix.ultimaCobranca = cobranca;
  const copiaECola = String(cobranca.pixCopiaECola || '').trim();
  const qrCodePix = String(cobranca.qrCodePix || '').trim();
  const link = String(cobranca.linkPagamento || '').trim();
  const aviso = String(cobranca.avisoPagamento || '').trim();
  const legado = Boolean(cobranca.legadoNaoOficial || cobranca.meioPagamentoOficial === 'LEGADO_NAO_OFICIAL');

  const metadados = clonarTemplate('templateMetaQr');
  definirTexto(metadados, 'id', cobranca.id || '-');
  definirTexto(metadados, 'valor', formatarMoeda(cobranca.valor));
  definirTexto(metadados, 'status', cobranca.status || '-');
  definirTexto(metadados, 'descricao', cobranca.descricao || '-');
  pegarElemento('ultimoQrMetaPix').replaceChildren(metadados);
  const banco = cobranca.bancoUtilizado || {};
  const chave = cobranca.chavePixUtilizada || {};
  const uso = pegarElemento('ultimoQrUsoCadastro');
  if (uso) {
    const informacoesUso = clonarTemplate('templateUsoQr');
    definirTexto(informacoesUso, 'banco', banco.nomeBanco ? `${banco.nomeBanco}${banco.ispb ? ` (ISPB ${banco.ispb})` : ''}` : '-');
    const chaveTexto = [chave.apelido || '-', chave.tipo ? `[${chave.tipo}]` : '', chave.chaveMascarada ? `- ${chave.chaveMascarada}` : ''].filter(Boolean).join(' ');
    definirTexto(informacoesUso, 'chave', chaveTexto);
    uso.replaceChildren(informacoesUso);
  }
  if (legado) {
    renderizarQrCodeVisual(pegarElemento('ultimoQrVisualPix'), { ...cobranca, legadoNaoOficial: true });
    pegarElemento('ultimoQrCopiaColaPix').value = 'QR Code local legado não oficial. Não usar.';
  } else if (copiaECola || qrCodePix) {
    renderizarQrCodeVisual(pegarElemento('ultimoQrVisualPix'), { ...cobranca, pixCopiaECola: copiaECola || qrCodePix, qrCodePix });
    pegarElemento('ultimoQrCopiaColaPix').value = copiaECola || qrCodePix;
  } else if (link) {
    mostrarStatusQr(pegarElemento('ultimoQrVisualPix'), 'QR Code não retornado. Use o link oficial.');
    pegarElemento('ultimoQrCopiaColaPix').value = 'QR Code/copia-e-cola não disponível. Use o link oficial.';
  } else {
    mostrarStatusQr(pegarElemento('ultimoQrVisualPix'), 'Meio de pagamento oficial indisponível.', 'erro');
    pegarElemento('ultimoQrCopiaColaPix').value = 'Meio de pagamento indisponível.';
  }

  const informacoesLink = clonarTemplate('templateInfoLinkQr');
  const linkElement = informacoesLink.querySelector('[data-field="link"]');
  linkElement.hidden = !link;
  if (link) linkElement.href = link;
  const avisoElement = informacoesLink.querySelector('[data-field="aviso"]');
  avisoElement.hidden = !aviso;
  avisoElement.textContent = aviso;
  const vazioElement = informacoesLink.querySelector('[data-field="vazio"]');
  vazioElement.hidden = Boolean(link || aviso);
  vazioElement.textContent = 'Link de pagamento não disponível.';
  pegarElemento('ultimoQrLinkInfo').replaceChildren(informacoesLink);

  area.dataset.copia = copiaECola || qrCodePix;
  area.dataset.link = link;
  area.hidden = false;
  pegarElemento('ultimoQrVazio').hidden = true;
  atualizarPreviewWhats();
}

function obterCobrancasFiltradas() {
  const lista = Array.isArray(estadoPix.cobrancas) ? estadoPix.cobrancas : [];
  if (estadoPix.filtroHistorico === 'nao_concluidos') return lista.filter(c => !statusConcluido(c.status) && !c.concluidoEm);
  if (estadoPix.filtroHistorico === 'finalizados') return lista.filter(c => statusConcluido(c.status) || c.concluidoEm);
  return lista;
}

function renderizarHistorico() {
  const tbody = pegarElemento('tabelaHistoricoPix') || pegarElemento('tabelaHistricoPix');
  if (!tbody) return;
  const lista = obterCobrancasFiltradas();
  if (!lista.length) {
    const linha = clonarTemplate('templateLinhaVaziaPix');
    const celula = linha.querySelector('td'); celula.colSpan = 6; celula.textContent = 'Nenhum registro.';
    tbody.replaceChildren(linha); return;
  }
  const linhas = lista.map(cobranca => {
    const linha = clonarTemplate('templateLinhaHistoricoPix');
    definirTexto(linha, 'id', cobranca.id || '-');
    definirTexto(linha, 'cobrarDe', cobranca.cobrarDe || '-');
    definirTexto(linha, 'criadoEm', formatarDataHoraBR(cobranca.criadoEm));
    definirTexto(linha, 'status', cobranca.status || '-');
    definirTexto(linha, 'valor', formatarMoeda(cobranca.valor));
    definirTexto(linha, 'concluidoEm', cobranca.concluidoEm ? formatarDataHoraBR(cobranca.concluidoEm) : '-');
    return linha;
  });
  tbody.replaceChildren(...linhas);
}

async function carregarCobrancasPix({ silencioso = false } = {}) {
  const status = pegarElemento('statusPix');
  try {
    const r = await chamarApi('/api/pix/cobrancas?limite=20');
    estadoPix.cobrancas = Array.isArray(r.cobrancas) ? r.cobrancas : [];
    renderizarHistorico();
    return estadoPix.cobrancas;
  } catch (e) {
    if (!silencioso && status) status.textContent = `Erro ao carregar cobranças: ${e.message}`;
    return [];
  }
}

function atualizarLogoBancoTopo(banco) {
  const img = pegarElemento('logoBancoTopo');
  if (!img) return;
  const logoUrl = banco && banco.logoUrl ? String(banco.logoUrl) : '';
  if (logoUrl) {
    img.src = logoUrl;
    img.alt = banco?.nomeBanco ? `Logo ${banco.nomeBanco}` : 'Logo do banco';
    img.classList.add('visivel');
  } else {
    img.removeAttribute('src');
    img.alt = '';
    img.classList.remove('visivel');
  }
}

function atualizarLogoPeloSelectBanco() {
  const sel = pegarElemento('selectBancoQr');
  const id = sel ? String(sel.value || '') : '';
  const banco = estadoPix.bancosCadastrados.find(b => b.id === id) || null;
  atualizarLogoBancoTopo(banco);
}

async function carregarCadastrosParaQr() {
  try {
    const [rb, rc] = await Promise.all([
      chamarApi('/api/cadastros/bancos'),
      chamarApi('/api/cadastros/chaves-pix'),
    ]);
    const bancos = Array.isArray(rb.bancos) ? rb.bancos : [];
    const chaves = Array.isArray(rc.chaves) ? rc.chaves : [];
    estadoPix.bancosCadastrados = bancos;
    const selB = pegarElemento('selectBancoQr');
    const selC = pegarElemento('selectChavePixQr');
    if (selB) {
      const options = [clonarTemplate('templateOpcaoPix')];
      const first = options[0].querySelector('option'); first.value = ''; first.textContent = 'Selecione um banco...';
      bancos.forEach(banco => { const option = clonarTemplate('templateOpcaoPix').querySelector('option'); option.value = banco.id; option.textContent = `${banco.nomeBanco} (ISPB ${banco.ispb})`; options.push(option); });
      selB.replaceChildren(...options);
    }
    if (selC) {
      const options = [clonarTemplate('templateOpcaoPix')];
      const first = options[0].querySelector('option'); first.value = ''; first.textContent = 'Selecione uma chave Pix...';
      chaves.forEach(chave => { const option = clonarTemplate('templateOpcaoPix').querySelector('option'); option.value = chave.id; option.textContent = `${chave.apelido} [${chave.tipo}] - ${chave.chaveMascarada}`; options.push(option); });
      selC.replaceChildren(...options);
    }
    atualizarLogoPeloSelectBanco();
    return { bancos, chaves };
  } catch (e) {
    console.warn('Falha ao carregar cadastros para QR', e?.message);
    estadoPix.bancosCadastrados = [];
    atualizarLogoBancoTopo(null);
    return { bancos: [], chaves: [] };
  }
}

async function criarCobrancaPix() {
  const status = pegarElemento('statusPix');
  const valor = Number(pegarElemento('pixValor').value);
  const descricao = (pegarElemento('pixDescricao').value || '').trim();
  const cobrarDe = (pegarElemento('pixCobrarDe')?.value || '').trim();
  const bancoId = (pegarElemento('selectBancoQr')?.value || '').trim();
  const chavePixId = (pegarElemento('selectChavePixQr')?.value || '').trim();
  if (!bancoId) { definirStatus(status,'Selecione um banco cadastrado para gerar o QR Code.','erro'); return; }
  if (!chavePixId) { definirStatus(status,'Selecione uma chave Pix cadastrada para gerar o QR Code.','erro'); return; }
  if (!Number.isFinite(valor) || valor <= 0) { definirStatus(status,'Informe um valor válido maior que zero.','erro'); return; }

  const senha = await window.pedirSenhaModal({
    titulo: 'Confirmar geracao de QR Code',
    descricao: 'Digite sua senha para gerar a cobranca Pix.',
    textoConfirmar: 'Gerar QR Code'
  });
  if (!senha) { definirStatus(status,'Geração cancelada. A senha não foi informada.'); return; }

  definirStatus(status,'Confirmando senha e gerando cobrança...');
  try {
    const r = await chamarApi('/api/pix/cobrancas', {
      method: 'POST',
      body: JSON.stringify({ valor, descricao, cobrarDe, bancoId, chavePixId, senhaConfirmacao: senha }),
    });
    const cobranca = r.cobranca || {};
    renderizarUltimoQrCode(cobranca);
    await carregarCobrancasPix({ silencioso: true });
    if (cobranca.id) renderizarUltimoQrCode(cobranca);
    definirStatus(status,`Cobrança criada. Status: ${cobranca.status || '-'}${cobranca.avisoPagamento ? ' ' + cobranca.avisoPagamento : ''}`);
  } catch (e) {
    definirStatus(status,`Erro ao gerar QR Code: ${e.message}`,'erro');
  }
}

async function registrarOuObterRecebedorPix() {
  const status = pegarElemento('statusRecebedor');
  status.textContent = 'Cadastrando/obtendo recebedor...';
  try {
    const r = await chamarApi('/api/pix/recebedor', { method: 'POST', body: '{}' });
    status.textContent = `Recebedor OK. recipientId: ${r.recipientId || '-'} (origem: ${r.origem || '-'})`;
  } catch (e) { definirStatus(status,`Erro no recebedor: ${e.message}`,'erro'); }
}

function alternarHistorico() {
  const p = pegarElemento('painelHistoricoPix') || pegarElemento('painelHistricoPix');
  p.hidden = !p.hidden;
  if (!p.hidden) renderizarHistorico();
}

function definirFiltroHistorico(filtro) {
  estadoPix.filtroHistorico = filtro;
  renderizarHistorico();
  const mapa = { todos:'filtroHistoricoTodos', nao_concluidos:'filtroHistoricoNaoConcluidos', finalizados:'filtroHistoricoFinalizados' };
  Object.entries(mapa).forEach(([k,id]) => { const n=pegarElemento(id); if(n) n.classList.toggle('filtro-historico-selecionado', k===filtro); });
}

async function hardRefreshSeguro() {
  limparQrCodeTela();
  estadoPix.cobrancas = [];
  estadoPix.filtroHistorico = 'todos';
  ['pixValor','pixDescricao','pixCobrarDe'].forEach(id => { const n=pegarElemento(id); if(n) n.value=''; });
  pegarElemento('statusPix').textContent = 'Limpando dados da tela...';
  pegarElemento('statusRecebedor').textContent = '';
  const ph = pegarElemento('painelHistoricoPix') || pegarElemento('painelHistricoPix'); if (ph) ph.hidden = true;
  renderizarHistorico();
  try {
    if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); }
    if ('serviceWorker' in navigator) { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())); }
  } catch (_) {}
  const url = new URL(window.location.href);
  url.searchParams.set('_hr', Date.now().toString());
  window.location.replace(url.toString());
}

async function sair(evento) {
  if (evento && typeof evento.preventDefault === 'function') evento.preventDefault();
  const token = getSessaoToken();
  try { sessionStorage.removeItem(CHAVE_SESSAO); localStorage.removeItem(CHAVE_SESSAO); } catch (_) {}
  limparSessaoLocal();
  limparQrCodeTela();
  try {
    if (token) {
      const ctrl = new AbortController();
      const timer = setTimeout(function () { ctrl.abort(); }, 1500);
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-session-token': token }, keepalive: true, signal: ctrl.signal }).catch(function () {}).finally(function () { clearTimeout(timer); });
    }
  } catch (_) {}
  window.location.replace('/login.html');
}

async function garantirAutenticacao() {
  if (!getSessaoToken()) { window.location.replace('/login.html'); return false; }
  try {
    const st = await chamarApi('/api/auth/status');
    if (!st.sessaoValida) { limparSessaoLocal(); window.location.replace('/login.html'); return false; }
    return true;
  } catch { limparSessaoLocal(); window.location.replace('/login.html'); return false; }
}

function configurarEventos() {
  pegarElemento('botaoCriarCobrancaPix').addEventListener('click', criarCobrancaPix);
  pegarElemento('botaoFecharQr').addEventListener('click', () => { limparQrCodeTela(); pegarElemento('statusPix').textContent = 'QR Code fechado e limpo.'; });
  pegarElemento('botaoRegistrarRecebedorPix').addEventListener('click', registrarOuObterRecebedorPix);
  const btnHist = pegarElemento('botaoAlternarHistorico') || pegarElemento('botaoAlternarHistrico');
  if (btnHist && !btnHist.__bound) { btnHist.__bound = true; btnHist.addEventListener('click', alternarHistorico); }
  pegarElemento('filtroHistoricoTodos').addEventListener('click', () => definirFiltroHistorico('todos'));
  pegarElemento('filtroHistoricoNaoConcluidos').addEventListener('click', () => definirFiltroHistorico('nao_concluidos'));
  pegarElemento('filtroHistoricoFinalizados').addEventListener('click', () => definirFiltroHistorico('finalizados'));
  pegarElemento('btnCopiarCopiaColaUltimo').addEventListener('click', () => copiarTextoComFeedback(pegarElemento('areaUltimoQrPix')?.dataset?.copia, 'Pix copia e cola', pegarElemento('statusPix')));
  pegarElemento('btnCopiarLinkUltimo').addEventListener('click', () => copiarTextoComFeedback(pegarElemento('areaUltimoQrPix')?.dataset?.link, 'Link', pegarElemento('statusPix')));
  pegarElemento('botaoHardRefresh').addEventListener('click', hardRefreshSeguro);
  const msgPadrao = pegarElemento('whatsMensagemPadrao');
  if (msgPadrao) msgPadrao.addEventListener('input', () => { salvarMensagemPadraoWhats(msgPadrao.value); atualizarPreviewWhats(); });
  pegarElemento('btnCopiarMensagemWhats')?.addEventListener('click', () => copiarTextoComFeedback(montarMensagemWhats(), 'Mensagem WhatsApp', pegarElemento('statusWhats')));
  pegarElemento('btnBaixarQrWhats')?.addEventListener('click', baixarQrCodeWhats);
  pegarElemento('btnCopiarQrWhats')?.addEventListener('click', copiarQrCodeWhats);
  pegarElemento('btnEnviarWhats')?.addEventListener('click', enviarWhatsApp);
  pegarElemento('selectBancoQr')?.addEventListener('change', atualizarLogoPeloSelectBanco);
  const btnSair = pegarElemento('botaoSair'); if (btnSair && !btnSair.__sairBound) { btnSair.__sairBound = true; btnSair.addEventListener('click', sair); }
}

(async function iniciar() {
  if (!pegarElemento('botaoCriarCobrancaPix')) return;
  configurarEventos();
  const ok = await garantirAutenticacao();
  if (!ok) return;
  limparQrCodeTela();
  definirFiltroHistorico('todos');
  const msgPadrao = pegarElemento('whatsMensagemPadrao');
  if (msgPadrao) msgPadrao.value = obterMensagemPadraoWhats();
  atualizarPreviewWhats();
  await carregarCadastrosParaQr();
  await carregarCobrancasPix({ silencioso: true });
})();
