/*
  Middleware: exige sessao autenticada.
  - Aceita x-session-token / Authorization Bearer.
  - Anexa usuario + flags em req.usuarioAutenticado.
  - Compatibilidade: aceita API_ACESSO_TOKEN do .env como fallback tecnico.
*/
import crypto from 'node:crypto';
import { extrairTokenSessao, validarSessaoPorToken } from '../auth/auth.js';
import { obterConfigAcessoApiBancoInter } from '../config/bancoInterConfig.js';

function tokensIguais(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || bb.length === 0 || ba.length !== bb.length) {
    const dummy = bb.length > 0 ? bb : Buffer.from([0]);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

function extrairApiToken(req) {
  const h = req.headers?.['x-api-token'];
  if (typeof h === 'string' && h.trim()) return h.trim();
  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

export async function autenticarSessao(req, res, next) {
  try {
    const tokenSessao = extrairTokenSessao(req);
    if (tokenSessao) {
      const sessao = await validarSessaoPorToken(tokenSessao);
      if (sessao) {
        req.usuarioAutenticado = {
          id: sessao.usuarioId,
          username: sessao.username,
          perfil: sessao.usuario?.perfil,
          nomeExibicao: sessao.usuario?.nomeExibicao,
          flags: sessao.usuario?.flags || {},
          alcadas: sessao.usuario?.alcadas || {},
          perfisRbac: sessao.usuario?.perfisRbac || [],
        };
        req.sessaoAutenticada = { id: sessao.sessaoId, expiraEm: sessao.expiraEm };
        return next();
      }
    }

    const apiToken = extrairApiToken(req);
    const { tokenAcesso } = obterConfigAcessoApiBancoInter();
    if (tokenAcesso && apiToken && tokensIguais(apiToken, tokenAcesso)) {
      req.usuarioAutenticado = {
        id: 'api-token',
        username: 'api-token',
        perfil: 'PROPRIETARIO',
        nomeExibicao: 'API Token',
        flags: { flag_extrato: true, flag_recebimento: true, flag_cadastros: true, flag_opcoes: true, flag_conciliacao: true, flag_validacao_pix: true },
      };
      return next();
    }

    return res.status(401).json({ ok: false, error: 'Autenticacao necessaria. Faca login.' });
  } catch {
    return res.status(500).json({ ok: false, error: 'Erro interno de autenticacao.' });
  }
}

export function exigirFlag(flagNome) {
  return (req, res, next) => {
    const u = req.usuarioAutenticado;
    if (!u) return res.status(401).json({ ok: false, error: 'Autenticacao necessaria.' });
    if (String(u.perfil) === 'PROPRIETARIO' || String(u.perfil) === 'ADMIN') return next();
    const flags = u.flags || {};
    if (Number(flags[flagNome]) === 1 || flags[flagNome] === true) return next();
    return res.status(403).json({ ok: false, error: 'Acesso negado para este modulo.' });
  };
}
