import path from 'node:path';
import { Router } from 'express';
import {
  listarUsuarios, criarUsuario, atualizarUsuario, alterarStatusUsuario, removerUsuario,
  listarAuditoria, registrarAuditoria, encerrarTodasSessoes,
} from '../auth/auth.js';
import { exigirFlag } from '../middleware/autenticarSessao.js';
import {
  gerarBackupBanco, listarMigracoesAplicadas, obterEstatisticasBanco, verificarIntegridadeBanco,
} from '../core/db.js';
import {
  atualizarPerfilRbac, criarPerfilRbac, listarHistoricoPermissoesRbac,
  listarPerfisRbac, listarPermissoesCatalogo, obterGovernancaUsuario, salvarGovernancaUsuario,
} from '../auth/rbac.js';
import { listarEventosOutbox, processarOutboxPendente, reprocessarEventoOutbox } from '../core/outbox.js';
import { exigirConfirmacaoSenha, ipDoReq, obterConfiguracao, salvarConfiguracao } from './helpers.js';

export function criarRouterOpcoes() {
  const router = Router();

  router.get('/api/opcoes/me', exigirFlag('flag_opcoes'), async (req, res) => {
    res.json({ ok: true, usuario: req.usuarioAutenticado || null });
  });
  router.get('/api/opcoes/usuarios', exigirFlag('flag_opcoes'), async (_req, res, next) => {
    try { res.json({ ok: true, usuarios: await listarUsuarios() }); } catch (e) { next(e); }
  });
  router.post('/api/opcoes/usuarios', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para criar usuario.')) return;
      const usuario = await criarUsuario(req.body || {}, req.usuarioAutenticado);
      res.status(201).json({ ok: true, usuario });
    } catch (e) { next(e); }
  });
  router.put('/api/opcoes/usuarios/:id', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para editar usuario.')) return;
      const usuario = await atualizarUsuario(req.params.id, req.body || {}, req.usuarioAutenticado);
      res.json({ ok: true, usuario });
    } catch (e) { next(e); }
  });
  router.patch('/api/opcoes/usuarios/:id/status', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para alterar o status do usuario.')) return;
      const usuario = await alterarStatusUsuario(req.params.id, req.body?.ativo, req.usuarioAutenticado);
      res.json({ ok: true, usuario });
    } catch (e) { next(e); }
  });
  router.delete('/api/opcoes/usuarios/:id', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para remover usuario.')) return;
      const r = await removerUsuario(req.params.id, req.usuarioAutenticado);
      res.json(r);
    } catch (e) { next(e); }
  });
  router.get('/api/opcoes/auditoria', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try { res.json({ ok: true, logs: await listarAuditoria({ limite: req.query?.limite || 200 }) }); } catch (e) { next(e); }
  });
  router.post('/api/opcoes/sessoes/encerrar-todas', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para encerrar as sessoes.')) return;
      await encerrarTodasSessoes();
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'SESSOES_ENCERRADAS', detalhe: 'Todas as sessoes encerradas', ip: ipDoReq(req) });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.get('/api/opcoes/configuracoes', exigirFlag('flag_opcoes'), async (_req, res, next) => {
    try {
      const pixPluggyAtivo = (await obterConfiguracao('pix_pluggy_ativo', '0')) === '1';
      res.json({ ok: true, configuracoes: { pixPluggyAtivo } });
    } catch (e) { next(e); }
  });
  router.post('/api/opcoes/configuracoes', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para salvar configuracoes.')) return;
      const pixPluggyAtivo = req.body?.pixPluggyAtivo ? '1' : '0';
      await salvarConfiguracao('pix_pluggy_ativo', pixPluggyAtivo);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'CONFIG_ALTERADA', detalhe: `pix_pluggy_ativo=${pixPluggyAtivo}`, ip: ipDoReq(req) });
      res.json({ ok: true, configuracoes: { pixPluggyAtivo: pixPluggyAtivo === '1' } });
    } catch (e) { next(e); }
  });

  router.get('/api/opcoes/banco/integridade', exigirFlag('flag_opcoes'), async (_req, res, next) => {
    try {
      const [integridade, estatisticas, migracoes] = await Promise.all([
        verificarIntegridadeBanco(),
        obterEstatisticasBanco(),
        listarMigracoesAplicadas(),
      ]);
      res.json({ ok: true, integridade, estatisticas, migracoes });
    } catch (e) { next(e); }
  });

  router.post('/api/opcoes/banco/backup', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      const backup = await gerarBackupBanco();
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id,
        username: req.usuarioAutenticado?.username,
        acao: 'BANCO_BACKUP_GERADO',
        detalhe: `Backup gerado (${backup.tamanhoBytes} bytes)`,
        ip: ipDoReq(req),
      });
      res.status(201).json({ ok: true, backup });
    } catch (e) { next(e); }
  });

  router.post('/api/opcoes/banco/backup/download', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para baixar o backup do banco.')) return;
      const backup = await gerarBackupBanco();
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id,
        username: req.usuarioAutenticado?.username,
        acao: 'BANCO_BACKUP_BAIXADO',
        detalhe: `Backup baixado (${backup.tamanhoBytes} bytes)`,
        ip: ipDoReq(req),
      });
      res.download(backup.arquivo, path.basename(backup.arquivo));
    } catch (e) { next(e); }
  });

  /* ===== Governança RBAC ===== */
  router.get('/api/opcoes/rbac/permissoes', exigirFlag('flag_opcoes'), async (_req, res, next) => {
    try { res.json({ ok: true, permissoes: await listarPermissoesCatalogo() }); } catch (e) { next(e); }
  });
  router.get('/api/opcoes/rbac/perfis', exigirFlag('flag_opcoes'), async (_req, res, next) => {
    try { res.json({ ok: true, perfis: await listarPerfisRbac() }); } catch (e) { next(e); }
  });
  router.post('/api/opcoes/rbac/perfis', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para criar perfil de acesso.')) return;
      const perfil = await criarPerfilRbac(req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'RBAC_PERFIL_CRIADO', detalhe: `${perfil.codigo} (${perfil.setor})`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, perfil });
    } catch (e) { next(e); }
  });
  router.put('/api/opcoes/rbac/perfis/:id', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para atualizar perfil de acesso.')) return;
      const perfil = await atualizarPerfilRbac(req.params.id, req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'RBAC_PERFIL_ATUALIZADO', detalhe: `${perfil.codigo} (${perfil.setor})`, ip: ipDoReq(req) });
      res.json({ ok: true, perfil });
    } catch (e) { next(e); }
  });
  router.get('/api/opcoes/rbac/usuarios/:id', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try { res.json({ ok: true, governanca: await obterGovernancaUsuario(req.params.id) }); } catch (e) { next(e); }
  });
  router.put('/api/opcoes/rbac/usuarios/:id/governanca', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para salvar perfis e alçadas do usuário.')) return;
      const governanca = await salvarGovernancaUsuario(req.params.id, req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'RBAC_GOVERNANCA_ATUALIZADA', detalhe: `Usuário ${governanca.usuario.username}`, ip: ipDoReq(req) });
      res.json({ ok: true, governanca });
    } catch (e) { next(e); }
  });
  router.get('/api/opcoes/rbac/historico', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try { res.json({ ok: true, historico: await listarHistoricoPermissoesRbac({ usuarioId: req.query?.usuarioId || null, limite: req.query?.limite || 100 }) }); } catch (e) { next(e); }
  });

  /* ===== Outbox de Eventos ===== */
  router.get('/api/opcoes/outbox', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try { res.json({ ok: true, eventos: await listarEventosOutbox({ status: req.query?.status, tipo: req.query?.tipo, limite: req.query?.limite || 100 }) }); } catch (e) { next(e); }
  });
  router.post('/api/opcoes/outbox/processar', exigirFlag('flag_opcoes'), async (_req, res, next) => {
    try { res.json({ ok: true, resumo: await processarOutboxPendente() }); } catch (e) { next(e); }
  });
  router.post('/api/opcoes/outbox/:id/reprocessar', exigirFlag('flag_opcoes'), async (req, res, next) => {
    try { res.json({ ok: true, evento: await reprocessarEventoOutbox(req.params.id) }); } catch (e) { next(e); }
  });

  return router;
}
