/*
  ============================================================
  ARQUIVO: src/middleware/autenticarBancoInter.js
  ============================================================
  PARA QUE SERVE?
  - Proteger rotas privadas da API do Banco Inter.
  - Aceitar token via "x-api-token" ou "Authorization: Bearer <token>".
  - Comparar o token com crypto.timingSafeEqual (evita timing attack).

  REGRAS DE SEGURANÇA:
  - Nunca expor token, segredo ou stack trace em resposta/log.
  - Se API_ACESSO_TOKEN não estiver definido, bloquear acesso com resposta clara.
*/

import crypto from 'node:crypto';
import { obterConfigAcessoApiBancoInter } from '../config/bancoInterConfig.js';

// Extrai token do header x-api-token ou Authorization: Bearer <token>.
function extrairTokenRequisicao(req) {
  const headerToken = req.headers?.['x-api-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }

  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) return match[1].trim();
  }

  return '';
}

// Compara tokens em tempo constante.
function tokensIguais(tokenRecebido, tokenEsperado) {
  const a = Buffer.from(String(tokenRecebido || ''), 'utf8');
  const b = Buffer.from(String(tokenEsperado || ''), 'utf8');

  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    const dummy = b.length > 0 ? b : Buffer.from([0]);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }

  return crypto.timingSafeEqual(a, b);
}

/*
  MIDDLEWARE: autenticarBancoInter
  - Se token esperado não configurado: 503 seguro.
  - Se token ausente/inválido: 401 seguro.
*/
export function autenticarBancoInter(req, res, next) {
  const { tokenAcesso } = obterConfigAcessoApiBancoInter();

  if (!tokenAcesso) {
    return res.status(503).json({
      ok: false,
      error: 'Acesso à API não configurado. Defina API_ACESSO_TOKEN no .env.',
    });
  }

  const tokenRecebido = extrairTokenRequisicao(req);
  if (!tokensIguais(tokenRecebido, tokenAcesso)) {
    return res.status(401).json({
      ok: false,
      error: 'Não autorizado.',
    });
  }

  return next();
}
