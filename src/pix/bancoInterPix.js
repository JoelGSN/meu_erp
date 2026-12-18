/*
  ============================================================
  ARQUIVO: src/bancoInterPix.js
  ============================================================
  PARA QUE SERVE?
  Recebimento Pix via Pluggy Payments usando cadastro salvo no SQLite.
  - Banco e Chave Pix vêm do cadastro (selecionados na geração do QR).
  - Sem chave Pix fixa hardcoded no fluxo de QR Code.
  - Não expõe segredos/tokens/documentos completos em logs/respostas.
*/

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { all, get, run } from '../core/db.js';
import {
  obterConfigPixRecebedorBancoInter,
} from '../config/bancoInterConfig.js';
import {
  obterCredenciaisBancoPorId,
  obterCredenciaisBancoPadrao,
} from './cadastrosPixBancos.js';
import { sincronizarCobrancaPixConfirmada } from '../financeiro/contasReceber.js';

const PLUGGY_API_BASE = 'https://api.pluggy.ai';
const ENDPOINT_INSTITUICOES_RECIPIENTS = '/payments/recipients/institutions';

// Cache em memória dos tokens Pluggy por conta/credencial (evita autenticar a cada request).
const cacheTokensPluggy = new Map();

const __dirnamePix = path.dirname(fileURLToPath(import.meta.url));
const CAMINHO_ENV_API_BANCO = path.resolve(__dirnamePix, '../..', '.env');

// Cria erro com status HTTP seguro para o middleware de erro.
function criarErroSeguro(mensagem, status = 400, detalhesPublicos) {
  const erro = new Error(mensagem);
  erro.status = status;
  if (detalhesPublicos && typeof detalhesPublicos === 'object') {
    erro.detalhesPublicos = detalhesPublicos;
  }
  return erro;
}

// Normaliza resposta paginada ou lista simples da Pluggy.
function extrairListaPaginada(resposta) {
  if (Array.isArray(resposta?.results)) return resposta.results;
  if (Array.isArray(resposta?.items)) return resposta.items;
  if (Array.isArray(resposta)) return resposta;
  return [];
}

// Atualiza apenas uma chave no .env sem tocar em outros valores/segredos.
function atualizarEnvApiBanco(chave, valor) {
  const caminhoEnv = CAMINHO_ENV_API_BANCO;
  if (!fs.existsSync(caminhoEnv)) return { atualizado: false, motivo: 'env_ausente' };

  const conteudo = fs.readFileSync(caminhoEnv, 'utf8');
  const linhas = conteudo.replace(/\r\n/g, '\n').split('\n');
  const regex = new RegExp(`^${chave}=.*$`);
  let alterado = false;
  const novasLinhas = linhas.map((linha) => {
    if (regex.test(linha)) {
      alterado = true;
      return `${chave}=${valor}`;
    }
    return linha;
  });
  if (!alterado) novasLinhas.push(`${chave}=${valor}`);

  const novoConteudo = novasLinhas.join('\n').replace(/\n$/, '') + '\n';
  if (novoConteudo === conteudo) return { atualizado: false, motivo: 'sem_mudanca' };
  fs.writeFileSync(caminhoEnv, novoConteudo, 'utf8');
  return { atualizado: true, motivo: 'ok' };
}

// Faz request JSON na API da Pluggy com tratamento de erro seguro.
async function chamarApiPluggy(caminho, { method = 'GET', apiKey, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (apiKey) headers['X-API-KEY'] = apiKey;

  const resposta = await fetch(`${PLUGGY_API_BASE}${caminho}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const texto = await resposta.text();
  let dados = null;
  try {
    dados = texto ? JSON.parse(texto) : null;
  } catch {
    dados = null;
  }

  if (!resposta.ok) {
    const mensagem = dados?.message || dados?.error || `Falha na API Pluggy (${resposta.status}).`;
    throw criarErroSeguro(mensagem, resposta.status >= 400 && resposta.status < 500 ? resposta.status : 502);
  }

  return dados;
}

/*
  FUNÇÃO: autenticarPluggyPagamentos
  - Busca credenciais diretamente da conta bancária no SQLite (ou objeto em memória no cadastro).
  - Usa accessToken (API Key) quando informado; fallback: autentica em POST /auth com clientId/clientSecret.
  - Retorna apiKey para usar em X-API-KEY. Nunca expõe segredo.
*/
export async function autenticarPluggyPagamentos(credenciaisOuBancoId = null) {
  let credenciais = null;
  if (credenciaisOuBancoId && typeof credenciaisOuBancoId === 'object') {
    credenciais = credenciaisOuBancoId;
  } else if (typeof credenciaisOuBancoId === 'string' && credenciaisOuBancoId.trim()) {
    credenciais = await obterCredenciaisBancoPorId(credenciaisOuBancoId.trim());
  } else {
    credenciais = await obterCredenciaisBancoPadrao();
  }

  const accessToken = String(credenciais?.accessToken || '').trim();
  const clientId = String(credenciais?.clientId || '').trim();
  const clientSecret = String(credenciais?.clientSecret || '').trim();
  const cacheKey = String(credenciais?.id || clientId || 'padrao');

  const agora = Date.now();
  const emCache = cacheTokensPluggy.get(cacheKey);
  if (emCache && emCache.apiKey && emCache.expiresAt - 30_000 > agora && !accessToken) {
    return emCache.apiKey;
  }

  if (accessToken) {
    cacheTokensPluggy.set(cacheKey, { apiKey: accessToken, expiresAt: agora + 55 * 60 * 1000 });
    return accessToken;
  }

  if (!clientId || !clientSecret) {
    throw criarErroSeguro(
      'Credenciais da conta bancária não configuradas. Cadastre Client ID/Client Secret ou Access Token na conta bancária.',
      503
    );
  }

  const dados = await chamarApiPluggy('/auth', {
    method: 'POST',
    body: { clientId, clientSecret },
  });

  const apiKey = dados?.apiKey;
  if (!apiKey || typeof apiKey !== 'string') {
    throw criarErroSeguro('Não foi possível autenticar na Pluggy Payments.', 502);
  }

  cacheTokensPluggy.set(cacheKey, { apiKey, expiresAt: agora + 110 * 60 * 1000 });
  return apiKey;
}

/*
  Consulta instituições Pluggy por ISPB (genérico, sem hardcode de banco).
*/
export async function consultarInstituicaoPorIspbPluggy(ispb, apiKeyFornecida) {
  const apiKey = apiKeyFornecida || await autenticarPluggyPagamentos();
  const config = obterConfigPixRecebedorBancoInter();
  const ambiente = Boolean(config.sandbox) ? 'sandbox' : 'producao';
  const ispbAlvo = String(ispb || '').replace(/\D/g, '').padStart(8, '0');
  if (!/^\d{8}$/.test(ispbAlvo)) throw criarErroSeguro('ISPB inválido. Informe 8 dígitos numéricos.', 400);

  let page = 1, totalPaginas = 1;
  while (page <= totalPaginas) {
    let resposta;
    try {
      resposta = await chamarApiPluggy(`${ENDPOINT_INSTITUICOES_RECIPIENTS}?page=${page}&pageSize=200`, { method: 'GET', apiKey });
    } catch (erro) {
      const status = Number(erro?.status) || 502;
      throw criarErroSeguro(`Falha ao consultar instituições na Pluggy (ISPB ${ispbAlvo}). ${erro.message || ''}`.trim(), status >= 400 && status < 500 ? status : 502);
    }
    const lista = extrairListaPaginada(resposta);
    const encontrado = lista.find((item) => String(item?.ispb || item?.compe || '').replace(/\D/g, '') === ispbAlvo);
    if (encontrado?.id) {
      return { localizado: true, paymentInstitutionId: String(encontrado.id), ispb: ispbAlvo, nome: encontrado?.name || null, endpoint: `GET ${ENDPOINT_INSTITUICOES_RECIPIENTS}`, ambiente };
    }
    const total = Number(resposta?.total);
    const pageSize = Number(resposta?.pageSize || 200);
    totalPaginas = Number.isFinite(total) && Number.isFinite(pageSize) && pageSize > 0 ? Math.max(1, Math.ceil(total / pageSize)) : (lista.length === 200 ? page + 1 : page);
    if (!Number.isFinite(total) && lista.length < 200) break;
    page += 1;
  }
  throw criarErroSeguro(`Instituição não localizada na Pluggy para o ISPB ${ispbAlvo}. Verifique o ISPB.`, 400);
}

// Compatibilidade: nome antigo, sem ISPB hardcoded fixo no código de consulta.
export async function consultarInstituicaoBancoInterPluggy(apiKeyFornecida) {
  const config = obterConfigPixRecebedorBancoInter();
  const ispb = String(config?.ispb || '').replace(/\D/g, '');
  if (!ispb) throw criarErroSeguro('ISPB nǜo configurado para consulta de institui��ǜo.', 400);
  return consultarInstituicaoPorIspbPluggy(ispb, apiKeyFornecida);
}

async function resolverOuCriarRecebedorPorBanco(banco, apiKeyFornecida) {
  if (!banco) throw criarErroSeguro('Selecione um banco cadastrado para gerar o QR Code.', 400);
  const apiKey = apiKeyFornecida || await autenticarPluggyPagamentos();
  const recipientExistente = String(banco.recipient_id || '').trim();
  if (recipientExistente) return { recipientId: recipientExistente, origem: 'cadastro', banco };

  const inst = await consultarInstituicaoPorIspbPluggy(banco.ispb, apiKey);
  const payload = {
    name: normalizarTextoEmv(banco.nome_titular || banco.nome_banco || 'RECEBEDOR', 60) || 'RECEBEDOR',
    taxNumber: String(banco.documento || '').replace(/\D/g, ''),
    paymentInstitutionId: inst.paymentInstitutionId,
    isDefault: false,
    account: {
      type: String(banco.tipo_conta || 'CHECKING_ACCOUNT').toUpperCase(),
      branch: String(banco.agencia || '').replace(/\D/g, ''),
      number: String(banco.conta || '').replace(/\D/g, ''),
    },
  };
  const criado = await chamarApiPluggy('/payments/recipients', { method: 'POST', apiKey, body: payload });
  const recipientId = String(criado?.id || '').trim();
  if (!recipientId) throw criarErroSeguro('A Pluggy não retornou o ID do recebedor.', 502);
  try {
    await run('UPDATE bancos_cadastrados SET recipient_id = ?, payment_institution_id = ?, instituicao_nome_pluggy = COALESCE(?, instituicao_nome_pluggy), atualizado_em = ? WHERE id = ?', [recipientId, inst.paymentInstitutionId, inst.nome, new Date().toISOString(), banco.id]);
  } catch { /* não impede fluxo; cadastro já tem resolução pré-salva */ }
  return { recipientId, origem: 'pluggy', banco: { ...banco, recipient_id: recipientId, payment_institution_id: inst.paymentInstitutionId } };
}

/*
  Compatibilidade legada (.env). Novo fluxo de QR usa banco+chave cadastrados.
*/
export async function obterOuCriarRecebedorPixBancoInter({ bancoId } = {}) {
  if (bancoId) {
    const banco = await get('SELECT * FROM bancos_cadastrados WHERE id = ?', [String(bancoId)]);
    if (!banco) throw criarErroSeguro('Banco cadastrado não encontrado.', 404);
    const r = await resolverOuCriarRecebedorPorBanco(banco);
    return { recipientId: r.recipientId, origem: r.origem, bancoId: banco.id, nomeBanco: banco.nome_banco };
  }
  const config = obterConfigPixRecebedorBancoInter();
  if (config.recipientId) {
    return { recipientId: config.recipientId, origem: 'env', tipoCadastro: 'existente', configuradoNoEnv: true, mensagem: 'Recebedor jǭ configurado no .env (compatibilidade).' };
  }
  const apiKey = await autenticarPluggyPagamentos();
  const ispb = String(config.ispb || '').replace(/\D/g, '');
  if (!ispb) throw criarErroSeguro('ISPB nǜo configurado para o recebedor legado (.env).', 400);
  const inst = await consultarInstituicaoPorIspbPluggy(ispb, apiKey);
  const payload = {
    name: normalizarTextoEmv(config?.recebedorNome || config?.titularNome || 'RECEBEDOR', 25) || 'RECEBEDOR',
    taxNumber: String(config.titularDocumento || '').replace(/\D/g, ''),
    paymentInstitutionId: inst.paymentInstitutionId,
    isDefault: true,
    account: { type: config.tipoConta || 'CHECKING_ACCOUNT', branch: String(config.agencia || '').replace(/\D/g, ''), number: String(config.conta || '').replace(/\D/g, '') },
  };
  const recebedor = await chamarApiPluggy('/payments/recipients', { method: 'POST', apiKey, body: payload });
  const recipientId = String(recebedor?.id || '').trim();
  if (!recipientId) throw criarErroSeguro('A Pluggy não retornou o ID do recebedor.', 502);
  return { recipientId, origem: 'pluggy', tipoCadastro: 'agencia-conta', configuradoNoEnv: false, mensagem: `Recebedor criado. Para reutilizar, fixe BANCO_INTER_PIX_RECIPIENT_ID=${recipientId}` };
}

// Remove espaços/quebras para facilitar detecção de formato.
function limparTexto(valor) {
  return typeof valor === 'string' ? valor.trim() : '';
}

// Heurística: detecta se o valor parece imagem/base64/data URL.
function pareceImagemQrCode(valor) {
  const texto = limparTexto(valor);
  if (!texto) return false;
  if (texto.startsWith('data:image/')) return true;
  if (texto.startsWith('http://') || texto.startsWith('https://')) return /\.(png|jpg|jpeg|gif|svg|webp)(\?|#|$)/i.test(texto);
  // Base64 "cru" de imagem costuma ser longo; evitamos falso positivo em EMV.
  return /^[A-Za-z0-9+/=\s]+$/.test(texto) && texto.replace(/\s+/g, '').length > 500 && !texto.startsWith('000201');
}

// Heurística: detecta se parece payload EMV/BR Code Pix copia-e-cola.
function parecePixCopiaECola(valor) {
  const texto = limparTexto(valor);
  if (!texto) return false;
  if (pareceImagemQrCode(texto)) return false;
  // EMV BR Code Pix normalmente começa com "000201" e contém "BR.GOV.BCB.PIX".
  if (texto.startsWith('000201')) return true;
  if (texto.toUpperCase().includes('BR.GOV.BCB.PIX')) return true;
  return false;
}

// Busca recursiva por campos de QR/copia-e-cola em objetos aninhados.
function encontrarCampoPix(obj, chaves, matcher) {
  if (!obj || typeof obj !== 'object') return '';
  for (const [chave, valor] of Object.entries(obj)) {
    if (typeof valor === 'string' && chaves.includes(chave.toLowerCase()) && matcher(valor)) {
      return valor.trim();
    }
  }
  for (const valor of Object.values(obj)) {
    if (valor && typeof valor === 'object') {
      const achado = encontrarCampoPix(valor, chaves, matcher);
      if (achado) return achado;
    }
  }
  return '';
}

/*
  Extrai campos de QR Code e Pix copia-e-cola da resposta da Pluggy.
  Estratégia defensiva: tenta campos conhecidos e aliases comuns.
  - pixQrCode (documentado) pode vir como texto EMV ou imagem; tratamos ambos.
*/
function extrairDadosQrPixDaRespostaPluggy(pluggyReq) {
  const chavesQr = ['pixqrcode', 'qrcode', 'qr_code', 'qr', 'pixqr', 'brcode', 'emv', 'pixcopiaecola', 'copypaste', 'pixcopyandpaste'];
  const chavesCopia = ['pixcopiaecola', 'copypaste', 'copyandpaste', 'pixcopyandpaste', 'emv', 'brcode', 'pixemv', 'payload'];

  let qrCodePix = limparTexto(pluggyReq?.pixQrCode)
    || encontrarCampoPix(pluggyReq, chavesQr, (v) => parecePixCopiaECola(v) || pareceImagemQrCode(v));

  let pixCopiaECola = limparTexto(pluggyReq?.pixCopyPaste)
    || limparTexto(pluggyReq?.copyPaste)
    || encontrarCampoPix(pluggyReq, chavesCopia, parecePixCopiaECola);

  // Se veio só um campo, reaproveita quando o formato permitir.
  if (!pixCopiaECola && parecePixCopiaECola(qrCodePix)) pixCopiaECola = qrCodePix;
  if (!qrCodePix && parecePixCopiaECola(pixCopiaECola)) qrCodePix = pixCopiaECola;

  return {
    qrCodePix: qrCodePix || null,
    pixCopiaECola: pixCopiaECola || null,
  };
}

/*
  =========================
  BR CODE (EMVCo) - Gera��ǜo local de Pix copia-e-cola
  =========================
  Padrǜo BACEN/EMV: ID(2) + TAM(2) + VALOR. Tamanhos sempre calculados dinamicamente.
*/
function emvCampo(id, valor) {
  const texto = String(valor ?? '');
  // EMV usa tamanho com 2 d��gitos; se passar de 99, limita para manter formato TLV vǭlido.
  const valorSeguro = texto.length > 99 ? texto.slice(0, 99) : texto;
  const tamanho = String(valorSeguro.length).padStart(2, '0');
  return `${id}${tamanho}${valorSeguro}`;
}

function limitarSemCortarPalavra(texto, maxLen) {
  const normalizado = String(texto || '').trim();
  if (normalizado.length <= maxLen) return normalizado;
  const cortado = normalizado.slice(0, maxLen);
  const ultimoEspaco = cortado.lastIndexOf(' ');
  if (ultimoEspaco > 0) return cortado.slice(0, ultimoEspaco).trim();
  return cortado.trim();
}

function normalizarTextoEmv(texto, maxLen, { cortarPalavra = false } = {}) {
  const limpo = String(texto || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // remove acentos
    .replace(/[^A-Za-z0-9 ]/g, ' ') // conjunto simples e seguro para BR Code
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase(); // padrão EMVCo/BACEN: maiúsculas (ex.: cidade)

  if (limpo.length <= maxLen) return limpo;
  if (cortarPalavra) return limpo.slice(0, maxLen).trim();
  return limitarSemCortarPalavra(limpo, maxLen);
}

function normalizarTxid(txid, { estaticoLocal = false } = {}) {
  // QR estático local (sem cobrança dinâmica registrada na API Pix do PSP): txid padrão BACEN é "***".
  if (estaticoLocal) return '***';
  const limpo = String(txid || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 25);
  if (!limpo) return '***';
  return limpo.padEnd(25, '0');
}

// CRC16-CCITT (padrǜo BR Code): poly 0x1021, init 0xFFFF, sem refin/refout/xorout.
function calcularCrc16Ccitt(payloadCom6304) {
  const bytes = Buffer.from(String(payloadCom6304 ?? ''), 'utf8');
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

// Valida estrutura m��nima e CRC do BR Code (CRC calculado sobre payload + "6304").
function validarBrCodePix(brCode) {
  const texto = String(brCode || '').trim();
  if (!texto || !texto.startsWith('000201')) return false;
  if (!/6304[A-Fa-f0-9]{4}$/.test(texto)) return false;
  const payloadCom6304 = texto.slice(0, -4); // inclui ...6304
  const crcInformado = texto.slice(-4).toUpperCase();
  return crcInformado === calcularCrc16Ccitt(payloadCom6304);
}

function gerarPixCopiaEColaBrCode({ chavePix, valor, descricao, nomeRecebedor, cidadeRecebedor, txid, pointOfInitiationMethod = '11', estaticoLocal = true }) {
  const chave = String(chavePix || '').trim();
  if (!chave) return null;

  // Nome atǸ 25 e cidade atǸ 15; cidade nǜo corta palavra no meio. Maiǧsculas via normalizarTextoEmv.
  const nome = normalizarTextoEmv(nomeRecebedor, 25, { cortarPalavra: true }) || 'RECEBEDOR';
  const cidade = normalizarTextoEmv(cidadeRecebedor, 15, { cortarPalavra: false }) || 'SAO PAULO';
  const valorNum = Number(valor);
  const valorFmt = Number.isFinite(valorNum) && valorNum > 0 ? valorNum.toFixed(2) : '';
  // QR estǭtico local: txid "62070503***" (Tag 62.05 = "***"), padrǜo BACEN/EMVCo.
  const txidSeguro = normalizarTxid(txid, { estaticoLocal });

  // Tag 26 (Merchant Account Information): GUI + chave Pix.
  let mai = emvCampo('00', 'br.gov.bcb.pix'); // 0014br.gov.bcb.pix
  mai += emvCampo('01', chave);

  let payload = '';
  payload += emvCampo('00', '01'); // Payload Format Indicator
  // QR estǭtico local: Tag 01 = "11" (010211).
  const poi = String(pointOfInitiationMethod || (estaticoLocal ? '11' : '')).trim();
  if (poi === '11' || poi === '12') payload += emvCampo('01', poi);
  payload += emvCampo('26', mai);
  payload += emvCampo('52', '0000'); // Merchant Category Code
  payload += emvCampo('53', '986');  // Moeda BRL
  if (valorFmt) payload += emvCampo('54', valorFmt); // Valor com 2 casas decimais
  payload += emvCampo('58', 'BR');
  payload += emvCampo('59', nome);
  payload += emvCampo('60', cidade);
  payload += emvCampo('62', emvCampo('05', txidSeguro)); // Tag 62.05: "***" no estǭtico local
  payload += '6304'; // CRC placeholder

  // CRC16-CCITT (0x1021, init 0xFFFF, 4 hex maiǧsculos) sobre <payload_completo>6304
  const crc = calcularCrc16Ccitt(payload);
  const brCode = payload + crc;
  return validarBrCodePix(brCode) ? brCode : null;
}


const STATUS_PAGAMENTO_CONFIRMADO_PLUGGY = new Set(['COMPLETED']);
const STATUS_ESTORNO_PLUGGY = new Set(['REFUND_IN_PROGRESS', 'REFUNDED', 'REFUND_ERROR']);
const STATUS_TERMINAL_NAO_CONFIRMADO_PLUGGY = new Set(['ERROR', 'EXPIRED', 'CANCELED']);

function normalizarStatusPluggy(status) {
  return String(status || '').trim().toUpperCase();
}

function statusCobrancaConcluido(status) {
  const s = normalizarStatusPluggy(status);
  return STATUS_PAGAMENTO_CONFIRMADO_PLUGGY.has(s) || STATUS_ESTORNO_PLUGGY.has(s) || STATUS_TERMINAL_NAO_CONFIRMADO_PLUGGY.has(s);
}

function statusPagamentoConfirmado(status) {
  return STATUS_PAGAMENTO_CONFIRMADO_PLUGGY.has(normalizarStatusPluggy(status));
}

function valorMonetarioIgual(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isFinite(na) || !Number.isFinite(nb)) return false;
  return Math.round(na * 100) === Math.round(nb * 100);
}

function obterDataConclusaoCobranca(pluggyReq, status, concluidoEmExistente) {
  if (concluidoEmExistente) return concluidoEmExistente;
  if (!statusPagamentoConfirmado(status)) return null;
  // Não usar updatedAt/new Date() como prova de liquidação sem evidência documental.
  const candidatos = [pluggyReq?.completedAt, pluggyReq?.paidAt, pluggyReq?.settledAt];
  for (const c of candidatos) {
    const txt = String(c || '').trim();
    if (txt && !Number.isNaN(new Date(txt).getTime())) return txt;
  }
  return null; // PENDENTE DE COMPROVAÇÃO: data exata de liquidação não fornecida.
}

function avaliarConfirmacaoFinanceiraPluggy({ pluggyReq, existente, idEsperado }) {
  const status = normalizarStatusPluggy(pluggyReq?.status);
  const idResposta = String(pluggyReq?.id || '').trim();
  const recipientResposta = String(pluggyReq?.recipient?.id || pluggyReq?.recipientId || '').trim();
  const valorResposta = Number(pluggyReq?.amount);
  const valorEsperado = Number(existente?.valor);
  const recipientEsperado = String(existente?.recipient_id || existente?.recipientId || '').trim();
  const divergencias = [];

  if (!idResposta || idResposta !== String(idEsperado || '').trim()) divergencias.push('id_divergente');
  if (!Number.isFinite(valorResposta) || !valorMonetarioIgual(valorResposta, valorEsperado)) divergencias.push('valor_divergente');
  if (recipientEsperado && recipientResposta && recipientEsperado !== recipientResposta) divergencias.push('recipient_divergente');
  if (pluggyReq?.errorDetail) divergencias.push('error_detail_presente');
  if (STATUS_ESTORNO_PLUGGY.has(status)) divergencias.push('estado_estorno');

  const confirmado = statusPagamentoConfirmado(status) && divergencias.length === 0;
  return {
    status,
    confirmado,
    divergencias,
    motivoNaoConfirmado: confirmado ? null : (divergencias[0] || (statusPagamentoConfirmado(status) ? 'nao_comprovado' : 'status_nao_confirmado')),
  };
}

function limparTextoSeguro(valor) {
  const txt = String(valor ?? '').trim();
  return txt || null;
}

function detectarOrigemMeioPagamento({ payload, existente }) {
  const payloadFlag = payload?.pixCopiaEColaGeradoLocalmente === true
    || String(payload?.origemMeioPagamento || '').toUpperCase() === 'LEGADO_LOCAL';
  const existenteFlag = String(existente?.origem_meio_pagamento || '').toUpperCase() === 'LEGADO_LOCAL';
  if (payloadFlag || existenteFlag) return 'LEGADO_LOCAL';
  if (limparTextoSeguro(payload?.pixQrCode) || limparTextoSeguro(payload?.pixCopiaECola) || limparTextoSeguro(payload?.paymentUrl)) {
    return 'PLUGGY_OFICIAL';
  }
  return String(existente?.origem_meio_pagamento || '').trim() || 'DESCONHECIDA';
}

function resolverCampoPreservando(campo, valorNovo, valorExistente, { permitirLimpezaExplicita = false } = {}) {
  if (campo && Object.prototype.hasOwnProperty.call(campo, 'value')) {
    if (campo.clear === true && permitirLimpezaExplicita) return null;
    if (campo.value === undefined) return valorExistente ?? null;
    if (campo.value === null) return valorExistente ?? null; // null não apaga automaticamente
    return campo.value;
  }
  if (valorNovo === undefined) return valorExistente ?? null; // omitido: preserva
  if (valorNovo === null) return valorExistente ?? null; // null: preserva por segurança
  if (valorNovo === '') return permitirLimpezaExplicita ? null : (valorExistente ?? null);
  return valorNovo;
}

// Salva/atualiza cobrança Pix com upsert seguro (não apaga campos válidos por omissão/null).
async function salvarCobrancaRecebimentoPixNoBanco(cobranca, opcoes = {}) {
  const existente = await get(
    `SELECT id, recipient_id, valor, descricao, status, link_pagamento, qr_code_pix, pix_copia_e_cola,
            payload_json, criado_em, atualizado_em, concluido_em, origem_meio_pagamento,
            status_confirmacao_financeira, confirmado_em, confirmacao_fonte,
            banco_id, banco_nome, chave_pix_id, chave_pix_apelido, chave_pix_tipo, chave_pix_identificacao, cobrar_de
       FROM cobrancas_pix WHERE id = ?`,
    [cobranca.id]
  );

  const permitirLimpezaExplicita = opcoes.permitirLimpezaExplicita === true;
  const criadoEm = existente?.criado_em || cobranca.criadoEm || new Date().toISOString();
  const atualizadoEm = cobranca.atualizadoEm || new Date().toISOString();
  const linkPagamento = resolverCampoPreservando(cobranca.linkPagamentoCampo, cobranca.linkPagamento, existente?.link_pagamento, { permitirLimpezaExplicita });
  const qrCodePix = resolverCampoPreservando(cobranca.qrCodePixCampo, cobranca.qrCodePix, existente?.qr_code_pix, { permitirLimpezaExplicita });
  const pixCopiaECola = resolverCampoPreservando(cobranca.pixCopiaEColaCampo, cobranca.pixCopiaECola, existente?.pix_copia_e_cola, { permitirLimpezaExplicita });
  const origemMeioPagamento = limparTextoSeguro(cobranca.origemMeioPagamento) || detectarOrigemMeioPagamento({ payload: cobranca.payloadOrigem, existente });
  const statusConfirmacao = limparTextoSeguro(cobranca.statusConfirmacaoFinanceira) || existente?.status_confirmacao_financeira || null;
  const confirmadoEm = limparTextoSeguro(cobranca.confirmadoEm) || existente?.confirmado_em || null;
  const confirmacaoFonte = limparTextoSeguro(cobranca.confirmacaoFonte) || existente?.confirmacao_fonte || null;

  const concluidoEmNovo = limparTextoSeguro(cobranca.concluidoEm);
  const concluidoEm = concluidoEmNovo || existente?.concluido_em || null;
  const statusNovo = limparTextoSeguro(cobranca.status);
  const statusExistente = limparTextoSeguro(existente?.status);
  // Proteção contra regressão: não rebaixar confirmação já registrada sem fundamento explícito.
  const status = (existente?.concluido_em && !concluidoEmNovo && !opcoes.permitirRegressaoStatus)
    ? (statusExistente || statusNovo)
    : (statusNovo ?? statusExistente);

  const bancoId = cobranca.bancoId ?? existente?.banco_id ?? null;
  const bancoNome = cobranca.bancoNome ?? existente?.banco_nome ?? null;
  const chavePixId = cobranca.chavePixId ?? existente?.chave_pix_id ?? null;
  const chavePixApelido = cobranca.chavePixApelido ?? existente?.chave_pix_apelido ?? null;
  const chavePixTipo = cobranca.chavePixTipo ?? existente?.chave_pix_tipo ?? null;
  const chavePixIdentificacao = cobranca.chavePixIdentificacao ?? existente?.chave_pix_identificacao ?? null;
  const cobrarDe = cobranca.cobrarDe ?? existente?.cobrar_de ?? null;

  await run(
    `
      INSERT INTO cobrancas_pix (
        id, recipient_id, valor, descricao, status, link_pagamento, qr_code_pix, pix_copia_e_cola,
        payload_json, criado_em, atualizado_em, concluido_em, origem_meio_pagamento,
        status_confirmacao_financeira, confirmado_em, confirmacao_fonte,
        banco_id, banco_nome, chave_pix_id, chave_pix_apelido, chave_pix_tipo, chave_pix_identificacao, cobrar_de
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        recipient_id = COALESCE(excluded.recipient_id, cobrancas_pix.recipient_id),
        valor = CASE WHEN excluded.valor IS NULL THEN cobrancas_pix.valor ELSE excluded.valor END,
        descricao = COALESCE(excluded.descricao, cobrancas_pix.descricao),
        status = COALESCE(excluded.status, cobrancas_pix.status),
        link_pagamento = excluded.link_pagamento,
        qr_code_pix = excluded.qr_code_pix,
        pix_copia_e_cola = excluded.pix_copia_e_cola,
        payload_json = COALESCE(excluded.payload_json, cobrancas_pix.payload_json),
        atualizado_em = excluded.atualizado_em,
        concluido_em = CASE
          WHEN excluded.concluido_em IS NOT NULL AND excluded.concluido_em <> '' THEN excluded.concluido_em
          ELSE cobrancas_pix.concluido_em
        END,
        origem_meio_pagamento = COALESCE(excluded.origem_meio_pagamento, cobrancas_pix.origem_meio_pagamento),
        status_confirmacao_financeira = COALESCE(excluded.status_confirmacao_financeira, cobrancas_pix.status_confirmacao_financeira),
        confirmado_em = COALESCE(excluded.confirmado_em, cobrancas_pix.confirmado_em),
        confirmacao_fonte = COALESCE(excluded.confirmacao_fonte, cobrancas_pix.confirmacao_fonte),
        banco_id = COALESCE(excluded.banco_id, cobrancas_pix.banco_id),
        banco_nome = COALESCE(excluded.banco_nome, cobrancas_pix.banco_nome),
        chave_pix_id = COALESCE(excluded.chave_pix_id, cobrancas_pix.chave_pix_id),
        chave_pix_apelido = COALESCE(excluded.chave_pix_apelido, cobrancas_pix.chave_pix_apelido),
        chave_pix_tipo = COALESCE(excluded.chave_pix_tipo, cobrancas_pix.chave_pix_tipo),
        chave_pix_identificacao = COALESCE(excluded.chave_pix_identificacao, cobrancas_pix.chave_pix_identificacao),
        cobrar_de = COALESCE(excluded.cobrar_de, cobrancas_pix.cobrar_de)
    `,
    [
      cobranca.id,
      cobranca.recipientId ?? existente?.recipient_id ?? null,
      Number.isFinite(Number(cobranca.valor)) ? Number(cobranca.valor) : existente?.valor ?? 0,
      cobranca.descricao ?? existente?.descricao ?? null,
      status,
      linkPagamento,
      qrCodePix,
      pixCopiaECola,
      cobranca.payloadJson ?? existente?.payload_json ?? '{}',
      criadoEm,
      atualizadoEm,
      concluidoEm,
      origemMeioPagamento,
      statusConfirmacao,
      confirmadoEm,
      confirmacaoFonte,
      bancoId, bancoNome, chavePixId, chavePixApelido, chavePixTipo, chavePixIdentificacao, cobrarDe,
    ]
  );

  return { ...existente, id: cobranca.id, link_pagamento: linkPagamento, qr_code_pix: qrCodePix, pix_copia_e_cola: pixCopiaECola, status, concluido_em: concluidoEm, origem_meio_pagamento: origemMeioPagamento, status_confirmacao_financeira: statusConfirmacao, confirmado_em: confirmadoEm, confirmacao_fonte: confirmacaoFonte, banco_id: bancoId, banco_nome: bancoNome, chave_pix_id: chavePixId, chave_pix_apelido: chavePixApelido, chave_pix_tipo: chavePixTipo, chave_pix_identificacao: chavePixIdentificacao, cobrar_de: cobrarDe, criado_em: criadoEm, atualizado_em: atualizadoEm };
}

function normalizarCobrancaRecebimentoPix(pluggyReq, existente = null) {
  const { qrCodePix, pixCopiaECola } = extrairDadosQrPixDaRespostaPluggy(pluggyReq);
  const origemMeioPagamento = detectarOrigemMeioPagamento({ payload: pluggyReq, existente });
  const qrFinal = qrCodePix || existente?.qr_code_pix || null;
  const copiaFinal = pixCopiaECola || existente?.pix_copia_e_cola || null;
  return {
    id: String(pluggyReq?.id || existente?.id || ''),
    recipientId: pluggyReq?.recipient?.id || pluggyReq?.recipientId || existente?.recipient_id || null,
    valor: Number(pluggyReq?.amount ?? existente?.valor ?? 0),
    descricao: pluggyReq?.description ?? existente?.descricao ?? null,
    status: pluggyReq?.status ?? existente?.status ?? null,
    linkPagamento: pluggyReq?.paymentUrl ?? existente?.link_pagamento ?? null,
    qrCodePix: qrFinal,
    pixCopiaECola: copiaFinal,
    legadoNaoOficial: false,
    origemMeioPagamento,
    bancoId: existente?.banco_id || null,
    bancoNome: existente?.banco_nome || null,
    chavePixId: existente?.chave_pix_id || null,
    chavePixApelido: existente?.chave_pix_apelido || null,
    chavePixTipo: existente?.chave_pix_tipo || null,
    chavePixIdentificacao: existente?.chave_pix_identificacao || null,
    cobrarDe: existente?.cobrar_de || pluggyReq?.cobrarDe || null,
    payload: pluggyReq ?? null,
  };
}

function mascararIdentificacaoChavePix(tipo, chave) {
  const t = String(tipo || '').toUpperCase().trim();
  const c = String(chave || '').trim();
  if (t === 'CPF') {
    const d = c.replace(/\D/g, '');
    return d.length === 11 ? `***.${d.slice(3,6)}.${d.slice(6,9)}-**` : '***';
  }
  if (t === 'EMAIL') {
    const [u, dom] = c.split('@');
    return dom ? `${(u || '').slice(0,2)}***@${dom}` : c;
  }
  if (t === 'TELEFONE') {
    const d = c.replace(/\D/g, '');
    return d.length >= 4 ? `+********${d.slice(-4)}` : c;
  }
  return c;
}

/*
  FUNÇÃO: criarCobrancaRecebimentoPixBancoInter
  - Cria cobrança usando Banco + Chave Pix cadastrados no SQLite (selecionados no frontend).
  - Nunca usa chave Pix fixa hardcoded no código.
*/
export async function criarCobrancaRecebimentoPixBancoInter({ valor, descricao, cobrarDe, bancoId, chavePixId, recipientId: recipientIdInformado, modoPluggy = false } = {}) {
  const valorNumero = Number(valor);
  if (!Number.isFinite(valorNumero) || valorNumero <= 0) {
    throw criarErroSeguro('Informe um valor válido maior que zero para a cobrança de recebimento Pix.', 400);
  }

  const bancoIdTxt = String(bancoId || '').trim();
  const chavePixIdTxt = String(chavePixId || '').trim();
  if (!bancoIdTxt) throw criarErroSeguro('Selecione um banco cadastrado para gerar o QR Code.', 400);
  if (!chavePixIdTxt) throw criarErroSeguro('Selecione uma chave Pix cadastrada para gerar o QR Code.', 400);

  const banco = await get('SELECT * FROM bancos_cadastrados WHERE id = ?', [bancoIdTxt]);
  if (!banco) throw criarErroSeguro('Banco selecionado não foi encontrado. Atualize o cadastro e tente novamente.', 400);
  const chavePix = await get('SELECT * FROM chaves_pix WHERE id = ?', [chavePixIdTxt]);
  if (!chavePix) throw criarErroSeguro('Chave Pix selecionada não foi encontrada. Atualize o cadastro e tente novamente.', 400);

  const config = obterConfigPixRecebedorBancoInter();
  const cobrarDeLimpo = String(cobrarDe || '').trim().slice(0, 120) || null;
  let criada = null;
  let existente = null;
  let normalizada = null;
  let geradoLocalFlag = false;

  if (!modoPluggy) {
    // Modo OFFLINE/LOCAL: gera BR Code sem chamar API de pagamentos da Pluggy.
    const chavePixValor = String(chavePix.chave || '').trim();
    if (!chavePixValor) throw criarErroSeguro('A chave Pix selecionada nao possui valor cadastrado.', 400);
    const idLocal = crypto.randomUUID();
    const emvGerado = gerarPixCopiaEColaBrCode({
      chavePix: chavePixValor,
      valor: valorNumero,
      descricao: descricao ? String(descricao).slice(0, 140) : 'Recebimento Pix',
      nomeRecebedor: banco.nome_titular || banco.nome_banco || 'RECEBEDOR',
      cidadeRecebedor: banco.cidade_recebedor || 'SAO PAULO',
      txid: '***',
      pointOfInitiationMethod: '11',
      estaticoLocal: true,
    });
    if (!emvGerado) throw criarErroSeguro('Nao foi possivel gerar o Pix copia e cola local. Revise os dados do banco/chave.', 400);
    geradoLocalFlag = true;
    criada = { id: idLocal, status: 'LOCAL_CRIADA', amount: valorNumero, description: descricao ? String(descricao).slice(0, 140) : 'Recebimento Pix', pixQrCode: emvGerado, pixCopiaECola: emvGerado, pixCopiaEColaGeradoLocalmente: true, origemMeioPagamento: 'BR_CODE_LOCAL', modo: 'OFFLINE_LOCAL' };
    existente = null;
    normalizada = normalizarCobrancaRecebimentoPix(criada, null);
    normalizada.id = idLocal;
    normalizada.pixCopiaECola = emvGerado;
    normalizada.qrCodePix = emvGerado;
    normalizada.status = 'LOCAL_CRIADA';
    normalizada.valor = valorNumero;
    normalizada.descricao = descricao ? String(descricao).slice(0, 140) : 'Recebimento Pix';
    normalizada.origemMeioPagamento = 'BR_CODE_LOCAL';
    normalizada.cobrarDe = cobrarDeLimpo;
  } else {
    const apiKey = await autenticarPluggyPagamentos(banco.id);

    let recipientId = String(recipientIdInformado || '').trim();
    if (!recipientId) {
      const resolvido = await resolverOuCriarRecebedorPorBanco(banco, apiKey);
      recipientId = resolvido.recipientId;
    }

    const payloadCriacao = {
      amount: valorNumero,
      description: descricao ? String(descricao).slice(0, 140) : 'Recebimento Pix',
      recipientId,
      isSandbox: Boolean(config.sandbox),
    };

    try {
      criada = await chamarApiPluggy('/payments/requests', {
        method: 'POST',
        apiKey,
        body: payloadCriacao,
      });
    } catch (erro) {
      const msg = String(erro?.message || '');
      if (/payment initiation api|subscription level|cannot use payment initiation/i.test(msg)) {
        throw criarErroSeguro('A criacao Pix via Pluggy esta bloqueada pelo plano atual (Payment Initiation API). Desative o modo Pluggy nas Opcoes para usar o Pix copia e cola offline/local.', 402);
      }
      throw erro;
    }

    if (criada?.id) {
      existente = await get('SELECT * FROM cobrancas_pix WHERE id = ?', [String(criada.id)]);
    }
    normalizada = normalizarCobrancaRecebimentoPix(criada, existente);
    if (!normalizada.id) {
      throw criarErroSeguro('A Pluggy nao retornou o ID da cobranca de recebimento Pix.', 502);
    }

    if (!normalizada.pixCopiaECola && !normalizada.qrCodePix && !normalizada.legadoNaoOficial) {
      try {
        const consultada = await chamarApiPluggy(`/payments/requests/${encodeURIComponent(normalizada.id)}`, { method: 'GET', apiKey });
        if (consultada && typeof consultada === 'object') {
          criada = { ...criada, ...consultada };
          existente = await get('SELECT * FROM cobrancas_pix WHERE id = ?', [normalizada.id]);
          normalizada = normalizarCobrancaRecebimentoPix(criada, existente);
        }
      } catch {}
    }

    // Fallback: gera BR Code local usando a chave Pix cadastrada (sem hardcode/env fixo).
    if (!normalizada.pixCopiaECola && !pareceImagemQrCode(normalizada.qrCodePix)) {
      const chavePixValor = String(chavePix.chave || '').trim();
      if (chavePixValor) {
        const emvGerado = gerarPixCopiaEColaBrCode({
          chavePix: chavePixValor,
          valor: normalizada.valor,
          descricao: normalizada.descricao,
          nomeRecebedor: banco.nome_titular || 'RECEBEDOR',
          cidadeRecebedor: banco.cidade_recebedor || 'SAO PAULO',
          txid: '***',
          pointOfInitiationMethod: '11',
          estaticoLocal: true,
        });
        if (emvGerado) {
          normalizada.pixCopiaECola = emvGerado;
          normalizada.qrCodePix = emvGerado;
          criada = { ...(criada || {}), pixCopiaEColaGeradoLocalmente: true, pixCopiaECola: emvGerado };
          geradoLocalFlag = true;
        }
      }
    }
    normalizada.cobrarDe = cobrarDeLimpo;
  }

  const temQrOuCopiaCola = Boolean(normalizada.pixCopiaECola || normalizada.qrCodePix);
  const temLinkOficial = Boolean(normalizada.linkPagamento);
  const geradoLocal = geradoLocalFlag || Boolean(criada?.pixCopiaEColaGeradoLocalmente);
  let avisoPagamento = null;
  if (!temQrOuCopiaCola && temLinkOficial) avisoPagamento = 'A Pluggy não retornou QR Code Pix para esta cobrança. Use o link oficial de pagamento da Pluggy.';
  else if (!temQrOuCopiaCola && !temLinkOficial) {
    avisoPagamento = 'A Pluggy não retornou QR Code Pix nem link oficial de pagamento para esta cobrança.';
    console.warn('[api-banco-inter][pix] Cobrança sem meio de pagamento oficial', { cobrancaId: normalizada.id, status: normalizada.status });
  }

  const chavePixIdentificacao = mascararIdentificacaoChavePix(chavePix.tipo, chavePix.chave);
  const bancoUtilizado = { id: banco.id, nomeBanco: banco.nome_banco, itemId: banco.item_id, ispb: banco.ispb };
  const chavePixUtilizada = { id: chavePix.id, apelido: chavePix.apelido, tipo: String(chavePix.tipo || '').toUpperCase(), chaveMascarada: chavePixIdentificacao };

  const agoraIso = new Date().toISOString();
  const avaliacao = avaliarConfirmacaoFinanceiraPluggy({ pluggyReq: criada, existente: existente || normalizada, idEsperado: normalizada.id });
  const concluidoEm = avaliacao.confirmado ? obterDataConclusaoCobranca(criada, normalizada.status, existente?.concluido_em || null) : (existente?.concluido_em || null);
  await salvarCobrancaRecebimentoPixNoBanco({
    ...normalizada,
    cobrarDe: cobrarDeLimpo,
    bancoId: banco.id,
    bancoNome: banco.nome_banco,
    chavePixId: chavePix.id,
    chavePixApelido: chavePix.apelido,
    chavePixTipo: String(chavePix.tipo || '').toUpperCase(),
    chavePixIdentificacao,
    payloadJson: JSON.stringify(criada ?? {}),
    payloadOrigem: criada,
    origemMeioPagamento: geradoLocal ? 'BR_CODE_LOCAL' : normalizada.origemMeioPagamento,
    statusConfirmacaoFinanceira: avaliacao.confirmado ? 'CONFIRMADO' : (STATUS_ESTORNO_PLUGGY.has(avaliacao.status) ? avaliacao.status : 'NAO_CONFIRMADO'),
    confirmadoEm: avaliacao.confirmado ? (concluidoEm || existente?.confirmado_em || null) : (existente?.confirmado_em || null),
    confirmacaoFonte: avaliacao.confirmado ? 'PLUGGY_API' : (existente?.confirmacao_fonte || null),
    criadoEm: existente?.criado_em || agoraIso,
    atualizadoEm: agoraIso,
    concluidoEm,
  });

  if (avaliacao.confirmado) {
    await sincronizarCobrancaPixConfirmada({
      cobrancaPixId: normalizada.id,
      bancoId: bancoUtilizado?.id || existente?.banco_id || null,
      valorReais: normalizada.valor,
      descricao: normalizada.descricao,
      cobrarDe: cobrarDeLimpo || normalizada.cobrarDe,
      confirmadoEm: concluidoEm || agoraIso,
    });
  }

  return {
    id: normalizada.id,
    status: normalizada.status,
    linkPagamento: normalizada.linkPagamento,
    qrCodePix: normalizada.qrCodePix,
    pixCopiaECola: normalizada.pixCopiaECola,
    valor: normalizada.valor,
    descricao: normalizada.descricao,
    cobrarDe: normalizada.cobrarDe || existente?.cobrar_de || null,
    recipientId: normalizada.recipientId,
    legadoNaoOficial: false,
    meioPagamentoOficial: temQrOuCopiaCola ? (geradoLocal ? 'BR_CODE_LOCAL' : 'QR_CODE_PLUGGY') : (temLinkOficial ? 'PAYMENT_URL_PLUGGY' : 'INDISPONIVEL'),
    avisoPagamento,
    bancoUtilizado,
    chavePixUtilizada,
    criadoEm: existente?.criado_em || agoraIso,
    atualizadoEm: agoraIso,
    concluidoEm,
  };
}

/*
  FUNÇÃO: atualizarStatusCobrancaRecebimentoPixBancoInter
  - Consulta cobrança na Pluggy e atualiza SQLite.
*/
export async function atualizarStatusCobrancaRecebimentoPixBancoInter(idCobranca) {
  const id = String(idCobranca || '').trim();
  if (!id) throw criarErroSeguro('ID da cobrança de recebimento Pix é obrigatório.', 400);

  const apiKey = await autenticarPluggyPagamentos();
  const dados = await chamarApiPluggy(`/payments/requests/${encodeURIComponent(id)}`, {
    method: 'GET',
    apiKey,
  });

  const existente = await get('SELECT * FROM cobrancas_pix WHERE id = ?', [id]);
  const normalizada = normalizarCobrancaRecebimentoPix(dados, existente);
  const avaliacao = avaliarConfirmacaoFinanceiraPluggy({ pluggyReq: dados, existente: existente || normalizada, idEsperado: id });
  const agoraIso = new Date().toISOString();
  const concluidoEm = avaliacao.confirmado
    ? obterDataConclusaoCobranca(dados, normalizada.status, existente?.concluido_em || null)
    : (existente?.concluido_em || null);

  await salvarCobrancaRecebimentoPixNoBanco({
    ...normalizada,
    payloadJson: JSON.stringify(dados ?? {}),
    payloadOrigem: dados,
    origemMeioPagamento: normalizada.origemMeioPagamento,
    statusConfirmacaoFinanceira: avaliacao.confirmado ? 'CONFIRMADO' : (STATUS_ESTORNO_PLUGGY.has(avaliacao.status) ? avaliacao.status : (existente?.status_confirmacao_financeira || 'NAO_CONFIRMADO')),
    confirmadoEm: avaliacao.confirmado ? (concluidoEm || existente?.confirmado_em || null) : (existente?.confirmado_em || null),
    confirmacaoFonte: avaliacao.confirmado ? 'PLUGGY_API' : (existente?.confirmacao_fonte || null),
    criadoEm: existente?.criado_em || agoraIso,
    atualizadoEm: agoraIso,
    concluidoEm,
  });

  if (avaliacao.confirmado) {
    await sincronizarCobrancaPixConfirmada({
      cobrancaPixId: normalizada.id,
      bancoId: normalizada.bancoId || existente?.banco_id || null,
      valorReais: normalizada.valor,
      descricao: normalizada.descricao,
      cobrarDe: normalizada.cobrarDe || existente?.cobrar_de || '',
      confirmadoEm: concluidoEm || agoraIso,
    });
  }

  const temQrOuCopiaCola = Boolean(normalizada.pixCopiaECola || normalizada.qrCodePix);
  const temLinkOficial = Boolean(normalizada.linkPagamento);
  const geradoLocal = ['BR_CODE_LOCAL', 'LEGADO_LOCAL'].includes(String(normalizada.origemMeioPagamento || '').toUpperCase());
  let avisoPagamento = null;
  if (!temQrOuCopiaCola && temLinkOficial) {
    avisoPagamento = 'A Pluggy não retornou QR Code Pix para esta cobrança. Use o link oficial de pagamento da Pluggy.';
  } else if (!temQrOuCopiaCola && !temLinkOficial) {
    avisoPagamento = 'A Pluggy não retornou QR Code Pix nem link oficial de pagamento para esta cobrança.';
  }

  return {
    id: normalizada.id,
    status: normalizada.status,
    linkPagamento: normalizada.linkPagamento,
    qrCodePix: normalizada.qrCodePix,
    pixCopiaECola: normalizada.pixCopiaECola,
    valor: normalizada.valor,
    descricao: normalizada.descricao,
    cobrarDe: normalizada.cobrarDe || existente?.cobrar_de || null,
    recipientId: normalizada.recipientId,
    legadoNaoOficial: false,
    meioPagamentoOficial: temQrOuCopiaCola ? (geradoLocal ? 'BR_CODE_LOCAL' : 'QR_CODE_PLUGGY') : (temLinkOficial ? 'PAYMENT_URL_PLUGGY' : 'INDISPONIVEL'),
    avisoPagamento,
    bancoUtilizado: normalizada.bancoId ? { id: normalizada.bancoId, nomeBanco: normalizada.bancoNome } : null,
    chavePixUtilizada: normalizada.chavePixId ? { id: normalizada.chavePixId, apelido: normalizada.chavePixApelido, tipo: normalizada.chavePixTipo, chaveMascarada: normalizada.chavePixIdentificacao } : null,
    criadoEm: existente?.criado_em || agoraIso,
    atualizadoEm: agoraIso,
    concluidoEm,
  };
}

/*
  FUNÇÃO: listarCobrancasRecebimentoPixBancoInter
  - Lista cobranças de recebimento salvas localmente (SQLite).
*/
export async function listarCobrancasRecebimentoPixBancoInter(limite = 20) {
  const limiteNumero = Number(limite);
  const limiteSeguro = Number.isInteger(limiteNumero) ? Math.min(Math.max(limiteNumero, 1), 100) : 20;

  const linhas = await all(
    `
      SELECT id, recipient_id, valor, descricao, status, link_pagamento, qr_code_pix, pix_copia_e_cola, criado_em, atualizado_em, concluido_em, origem_meio_pagamento, payload_json,
             banco_id, banco_nome, chave_pix_id, chave_pix_apelido, chave_pix_tipo, chave_pix_identificacao, cobrar_de
      FROM cobrancas_pix
      WHERE COALESCE(UPPER(status), '') <> 'INUTILIZADA'
      ORDER BY datetime(criado_em) DESC
      LIMIT ?
    `,
    [limiteSeguro]
  );

  return linhas.map((linha) => {
    let payload = {};
    try { payload = JSON.parse(linha.payload_json || '{}'); } catch { payload = {}; }
    const qrCodePix = linha.qr_code_pix || null;
    const pixCopiaECola = linha.pix_copia_e_cola || null;
    const temQrOuCopiaCola = Boolean(qrCodePix || pixCopiaECola);
    const temLinkOficial = Boolean(linha.link_pagamento);
    const geradoLocal = String(linha.origem_meio_pagamento || '').toUpperCase() === 'BR_CODE_LOCAL'
      || String(linha.origem_meio_pagamento || '').toUpperCase() === 'LEGADO_LOCAL'
      || payload?.pixCopiaEColaGeradoLocalmente === true;
    let avisoPagamento = null;
    if (!temQrOuCopiaCola && temLinkOficial) avisoPagamento = 'A Pluggy não retornou QR Code Pix para esta cobrança. Use o link oficial de pagamento da Pluggy.';
    else if (!temQrOuCopiaCola && !temLinkOficial) avisoPagamento = 'Meio de pagamento indisponível para esta cobrança.';

    return {
      id: linha.id,
      recipientId: linha.recipient_id,
      valor: Number(linha.valor),
      descricao: linha.descricao,
      cobrarDe: linha.cobrar_de || null,
      status: linha.status,
      linkPagamento: linha.link_pagamento,
      qrCodePix,
      pixCopiaECola,
      legadoNaoOficial: false,
      meioPagamentoOficial: temQrOuCopiaCola ? (geradoLocal ? 'BR_CODE_LOCAL' : 'QR_CODE_PLUGGY') : (temLinkOficial ? 'PAYMENT_URL_PLUGGY' : 'INDISPONIVEL'),
      avisoPagamento,
      bancoUtilizado: linha.banco_id ? { id: linha.banco_id, nomeBanco: linha.banco_nome } : null,
      chavePixUtilizada: linha.chave_pix_id ? { id: linha.chave_pix_id, apelido: linha.chave_pix_apelido, tipo: linha.chave_pix_tipo, chaveMascarada: linha.chave_pix_identificacao } : null,
      criadoEm: linha.criado_em,
      atualizadoEm: linha.atualizado_em,
      concluidoEm: linha.concluido_em || null,
    };
  });
}

function normalizarDataFiltroValidacao(valor, fimDoDia = false) {
  const txt = String(valor || '').trim();
  if (!txt) return null;
  const partes = txt.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (partes) {
    const ano = Number(partes[1]);
    const mes = Number(partes[2]) - 1;
    const dia = Number(partes[3]);
    const data = fimDoDia ? new Date(ano, mes, dia, 23, 59, 59, 999) : new Date(ano, mes, dia, 0, 0, 0, 0);
    if (Number.isNaN(data.getTime()) || data.getFullYear() !== ano || data.getMonth() !== mes || data.getDate() !== dia) return null;
    return data.toISOString();
  }
  const d = new Date(txt);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export async function listarCobrancasParaValidacaoPix({ limite = 200, dataInicial = null, dataFinal = null, statusConciliacao = 'TODOS' } = {}) {
  const lim = Math.min(Math.max(Number(limite) || 200, 1), 500);
  const dtIni = normalizarDataFiltroValidacao(dataInicial, false);
  const dtFim = normalizarDataFiltroValidacao(dataFinal, true);
  const wherePeriodo = [];
  const paramsPeriodo = [];
  if (dtIni) { wherePeriodo.push('datetime(criado_em) >= datetime(?)'); paramsPeriodo.push(dtIni); }
  if (dtFim) { wherePeriodo.push('datetime(criado_em) <= datetime(?)'); paramsPeriodo.push(dtFim); }
  const wherePeriodoSql = wherePeriodo.length ? ('WHERE ' + wherePeriodo.join(' AND ')) : '';
  const statusFiltro = String(statusConciliacao || 'TODOS').trim().toUpperCase();
  const statusExpressao = {
    NAO_CONCILIADOS: `NOT EXISTS (
      SELECT 1 FROM conciliacao_itens ci
      JOIN conciliacoes c ON c.id = ci.conciliacao_id
      WHERE ci.lado = 'COBRANCA' AND ci.referencia_id = cobrancas_pix.id
    ) AND COALESCE(UPPER(cobrancas_pix.status), '') <> 'INUTILIZADA'`,
    CONCILIADOS: `EXISTS (
      SELECT 1 FROM conciliacao_itens ci
      JOIN conciliacoes c ON c.id = ci.conciliacao_id
      WHERE ci.lado = 'COBRANCA' AND ci.referencia_id = cobrancas_pix.id
    )`,
    INUTILIZADOS: `UPPER(COALESCE(cobrancas_pix.status, '')) = 'INUTILIZADA'`,
  };
  if (statusFiltro !== 'TODOS' && !statusExpressao[statusFiltro]) {
    const erro = new Error('Status da conciliação inválido.');
    erro.status = 400;
    throw erro;
  }
  const whereLista = [...wherePeriodo];
  if (statusExpressao[statusFiltro]) whereLista.push(statusExpressao[statusFiltro]);
  const whereListaSql = whereLista.length ? ('WHERE ' + whereLista.join(' AND ')) : '';
  const resumoLinha = await get(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN EXISTS (
        SELECT 1 FROM conciliacao_itens ci
        JOIN conciliacoes c ON c.id = ci.conciliacao_id
        WHERE ci.lado = 'COBRANCA' AND ci.referencia_id = cobrancas_pix.id
      ) THEN 1 ELSE 0 END) AS conciliadas,
      SUM(CASE WHEN COALESCE(UPPER(cobrancas_pix.status), '') <> 'INUTILIZADA' AND NOT EXISTS (
        SELECT 1 FROM conciliacao_itens ci
        JOIN conciliacoes c ON c.id = ci.conciliacao_id
        WHERE ci.lado = 'COBRANCA' AND ci.referencia_id = cobrancas_pix.id
      ) THEN 1 ELSE 0 END) AS naoConciliadas,
      SUM(CASE WHEN UPPER(COALESCE(status, '')) = 'INUTILIZADA' THEN 1 ELSE 0 END) AS inutilizadas
    FROM cobrancas_pix
    ${wherePeriodoSql}
  `, paramsPeriodo);
  const linhas = await all(`
    SELECT id, valor, descricao, cobrar_de, status, criado_em, atualizado_em, concluido_em,
           status_confirmacao_financeira, banco_nome, chave_pix_apelido, chave_pix_tipo, origem_meio_pagamento
    FROM cobrancas_pix
    ${whereListaSql}
    ORDER BY datetime(criado_em) DESC
    LIMIT ?
  `, [...paramsPeriodo, lim]);
  const vinculos = await all(`
    SELECT ci.referencia_id, c.grupo_numero
    FROM conciliacao_itens ci
    JOIN conciliacoes c ON c.id = ci.conciliacao_id
    WHERE ci.lado = 'COBRANCA'
  `);
  const mapa = new Map();
  for (const v of vinculos) {
    if (!mapa.has(v.referencia_id)) mapa.set(v.referencia_id, []);
    mapa.get(v.referencia_id).push(Number(v.grupo_numero));
  }
  const cobrancas = linhas.map((l) => {
    const grupos = Array.from(new Set((mapa.get(l.id) || []).filter(Boolean))).sort((a,b)=>a-b);
    const status = String(l.status || '').toUpperCase();
    const inutilizada = status === 'INUTILIZADA';
    return {
      id: l.id,
      valor: Number(l.valor || 0),
      descricao: l.descricao || null,
      cobrarDe: l.cobrar_de || null,
      status: l.status || null,
      criadoEm: l.criado_em || null,
      atualizadoEm: l.atualizado_em || null,
      concluidoEm: l.concluido_em || null,
      statusConfirmacao: l.status_confirmacao_financeira || null,
      bancoNome: l.banco_nome || null,
      chaveApelido: l.chave_pix_apelido || null,
      conciliada: grupos.length > 0,
      gruposConciliacao: grupos,
      inutilizada,
      podeInutilizar: !inutilizada && grupos.length === 0,
      podeDesfazerInutilizacao: inutilizada,
    };
  });
  return {
    cobrancas,
    resumo: {
      total: Number(resumoLinha?.total || 0),
      conciliadas: Number(resumoLinha?.conciliadas || 0),
      naoConciliadas: Number(resumoLinha?.naoConciliadas || 0),
      inutilizadas: Number(resumoLinha?.inutilizadas || 0),
    },
  };
}

export async function inutilizarCobrancaPix(idCobranca) {
  const id = String(idCobranca || '').trim();
  if (!id) { const e = new Error('Informe a cobrança Pix.'); e.status = 400; throw e; }
  const row = await get('SELECT id, status FROM cobrancas_pix WHERE id = ? LIMIT 1', [id]);
  if (!row) { const e = new Error('Cobrança Pix não encontrada.'); e.status = 404; throw e; }
  const statusAtual = String(row.status || '').toUpperCase();
  if (statusAtual === 'INUTILIZADA') { const e = new Error('Esta cobrança Pix já está inutilizada.'); e.status = 409; throw e; }
  const vinc = await get(`SELECT ci.id, c.grupo_numero FROM conciliacao_itens ci JOIN conciliacoes c ON c.id = ci.conciliacao_id WHERE ci.lado = 'COBRANCA' AND ci.referencia_id = ? LIMIT 1`, [id]);
  if (vinc) { const e = new Error('Não é possível inutilizar uma cobrança Pix já conciliada. Desfaça a conciliação antes.'); e.status = 409; throw e; }
  await run('UPDATE cobrancas_pix SET status = ?, atualizado_em = ? WHERE id = ?', ['INUTILIZADA', new Date().toISOString(), id]);
  return { ok: true, id, status: 'INUTILIZADA' };
}

export async function desfazerInutilizacaoCobrancaPix(idCobranca) {
  const id = String(idCobranca || '').trim();
  if (!id) { const e = new Error('Informe a cobrança Pix.'); e.status = 400; throw e; }
  const row = await get('SELECT id, status FROM cobrancas_pix WHERE id = ? LIMIT 1', [id]);
  if (!row) { const e = new Error('Cobrança Pix não encontrada.'); e.status = 404; throw e; }
  const statusAtual = String(row.status || '').toUpperCase();
  if (statusAtual !== 'INUTILIZADA') { const e = new Error('Esta cobrança Pix não está inutilizada.'); e.status = 409; throw e; }
  await run('UPDATE cobrancas_pix SET status = ?, atualizado_em = ? WHERE id = ?', ['PENDENTE', new Date().toISOString(), id]);
  return { ok: true, id, status: 'PENDENTE' };
}

export async function inutilizarCobrancasPixEmLote(ids = []) {
  const lista = Array.isArray(ids) ? [...new Set(ids.map((v) => String(v || '').trim()).filter(Boolean))] : [];
  if (lista.length === 0) { const e = new Error('Selecione ao menos uma cobrança Pix.'); e.status = 400; throw e; }
  const resultado = { ok: true, solicitados: lista.length, inutilizados: 0, jaInutilizados: 0, conciliados: 0, naoEncontrados: 0, idsInutilizados: [] };
  for (const id of lista) {
    const row = await get('SELECT id, status FROM cobrancas_pix WHERE id = ? LIMIT 1', [id]);
    if (!row) { resultado.naoEncontrados += 1; continue; }
    const statusAtual = String(row.status || '').toUpperCase();
    if (statusAtual === 'INUTILIZADA') { resultado.jaInutilizados += 1; continue; }
    const vinc = await get(`SELECT ci.id FROM conciliacao_itens ci JOIN conciliacoes c ON c.id = ci.conciliacao_id WHERE ci.lado = 'COBRANCA' AND ci.referencia_id = ? LIMIT 1`, [id]);
    if (vinc) { resultado.conciliados += 1; continue; }
    await run('UPDATE cobrancas_pix SET status = ?, atualizado_em = ? WHERE id = ?', ['INUTILIZADA', new Date().toISOString(), id]);
    resultado.inutilizados += 1;
    resultado.idsInutilizados.push(id);
  }
  if (resultado.inutilizados === 0) {
    const partes = [];
    if (resultado.conciliados > 0) partes.push(resultado.conciliados + ' conciliada(s)');
    if (resultado.jaInutilizados > 0) partes.push(resultado.jaInutilizados + ' já inutilizada(s)');
    if (resultado.naoEncontrados > 0) partes.push(resultado.naoEncontrados + ' não encontrada(s)');
    const detalhe = partes.length ? ' (' + partes.join(', ') + ')' : '';
    const e = new Error('Nenhuma cobrança Pix válida foi selecionada para inutilização' + detalhe + '.');
    e.status = 409;
    e.detalhes = resultado;
    throw e;
  }
  return resultado;
}

export async function desfazerInutilizacaoCobrancasPixEmLote(ids = []) {
  const lista = Array.isArray(ids) ? [...new Set(ids.map((v) => String(v || '').trim()).filter(Boolean))] : [];
  if (lista.length === 0) { const e = new Error('Selecione ao menos uma cobrança Pix.'); e.status = 400; throw e; }
  const resultado = { ok: true, solicitados: lista.length, desfeitos: 0, naoInutilizados: 0, naoEncontrados: 0, idsDesfeitos: [] };
  for (const id of lista) {
    const row = await get('SELECT id, status FROM cobrancas_pix WHERE id = ? LIMIT 1', [id]);
    if (!row) { resultado.naoEncontrados += 1; continue; }
    const statusAtual = String(row.status || '').toUpperCase();
    if (statusAtual !== 'INUTILIZADA') { resultado.naoInutilizados += 1; continue; }
    await run('UPDATE cobrancas_pix SET status = ?, atualizado_em = ? WHERE id = ?', ['PENDENTE', new Date().toISOString(), id]);
    resultado.desfeitos += 1;
    resultado.idsDesfeitos.push(id);
  }
  if (resultado.desfeitos === 0) {
    const partes = [];
    if (resultado.naoInutilizados > 0) partes.push(resultado.naoInutilizados + ' não inutilizada(s)');
    if (resultado.naoEncontrados > 0) partes.push(resultado.naoEncontrados + ' não encontrada(s)');
    const detalhe = partes.length ? ' (' + partes.join(', ') + ')' : '';
    const e = new Error('Nenhuma cobrança Pix válida foi selecionada para desfazer a inutilização' + detalhe + '.');
    e.status = 409;
    e.detalhes = resultado;
    throw e;
  }
  return resultado;
}

/*
  FUNÇÃO: sincronizarStatusCobrancasPendentesPixBancoInter
  - Percorre cobranças salvas; se já concluída, não consulta API.
  - Se pendente, consulta na Pluggy e persiste status/concluido_em.
*/
export async function sincronizarStatusCobrancasPendentesPixBancoInter() {
  const linhas = await all(
    `SELECT id, status, concluido_em FROM cobrancas_pix ORDER BY datetime(criado_em) DESC`
  );

  let consultadas = 0;
  let jaConcluidas = 0;
  let atualizadas = 0;
  const erros = [];

  for (const linha of linhas) {
    if (statusCobrancaConcluido(linha.status) || linha.concluido_em) {
      jaConcluidas += 1;
      continue;
    }
    try {
      await atualizarStatusCobrancaRecebimentoPixBancoInter(linha.id);
      consultadas += 1;
      atualizadas += 1;
    } catch (erro) {
      consultadas += 1;
      erros.push({ id: linha.id, mensagem: erro?.message || 'Falha ao atualizar cobrança.' });
    }
  }

  return { total: linhas.length, consultadas, jaConcluidas, atualizadas, erros };
}

/*
  FUNÇÃO: gerarCobrancaRecebimentoPixComAtualizacaoInteligente
  - Antes de criar nova cobrança, atualiza apenas pendentes.
  - Depois cria a cobrança e retorna o resumo da sincronização.
*/
export async function gerarCobrancaRecebimentoPixComAtualizacaoInteligente(dados) {
  const modoPluggy = Boolean(dados?.modoPluggy);
  const sincronizacao = modoPluggy ? await sincronizarStatusCobrancasPendentesPixBancoInter() : { total: 0, consultadas: 0, jaConcluidas: 0, atualizadas: 0, erros: [], ignorado: 'modo_offline_local' };
  const cobranca = await criarCobrancaRecebimentoPixBancoInter(dados);
  return { cobranca, sincronizacao };
}

// Aliases de compatibilidade (nomes antigos) para não quebrar imports existentes.
export const criarCobrancaPixBancoInter = criarCobrancaRecebimentoPixBancoInter;
export const atualizarStatusCobrancaPixBancoInter = atualizarStatusCobrancaRecebimentoPixBancoInter;
export const listarCobrancasPixBancoInter = listarCobrancasRecebimentoPixBancoInter;
