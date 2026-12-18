import { confirmarSenhaProprietario, usuarioTemPermissaoEspecial } from '../auth/auth.js';
import { get, run } from '../core/db.js';

export function ipDoReq(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').slice(0, 120);
}

export function exigirPermissaoEspecial(nome) {
  return (req, res, next) => (
    usuarioTemPermissaoEspecial(req.usuarioAutenticado, nome)
      ? next()
      : res.status(403).json({ ok: false, error: 'Acesso negado para esta operação.' })
  );
}

export function exigirAlgumaPermissaoEspecial(nomes) {
  return (req, res, next) => (
    nomes.some((nome) => usuarioTemPermissaoEspecial(req.usuarioAutenticado, nome))
      ? next()
      : res.status(403).json({ ok: false, error: 'Acesso negado para esta operação.' })
  );
}

export async function exigirConfirmacaoSenha(req, res, mensagem) {
  const senha = String(req.body?.senhaConfirmacao || req.headers['x-confirm-password'] || '');
  if (!senha) {
    res.status(400).json({ ok: false, error: mensagem || 'Confirme sua senha para continuar.' });
    return false;
  }
  await confirmarSenhaProprietario(req.usuarioAutenticado.id, senha);
  return true;
}

export async function obterConfiguracao(chave, padrao = null) {
  const row = await get('SELECT valor FROM configuracoes_sistema WHERE chave = ? LIMIT 1', [chave]);
  return row ? row.valor : padrao;
}

export async function salvarConfiguracao(chave, valor) {
  const agora = new Date().toISOString();
  await run(
    `INSERT INTO configuracoes_sistema (chave, valor, atualizado_em) VALUES (?, ?, ?)
     ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor, atualizado_em=excluded.atualizado_em`,
    [chave, String(valor), agora]
  );
}
