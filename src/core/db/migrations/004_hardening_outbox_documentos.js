export const migracao004HardeningOutboxDocumentos = {
  versao: 4,
  nome: 'hardening_outbox_lease_e_documentos_exclusao',
  async up({ run, all }) {
    const colsOutbox = new Set((await all('PRAGMA table_info(outbox_eventos)')).map((c) => c.name));
    if (!colsOutbox.has('token_processamento')) {
      await run('ALTER TABLE outbox_eventos ADD COLUMN token_processamento TEXT');
    }
    if (!colsOutbox.has('lease_expira_em')) {
      await run('ALTER TABLE outbox_eventos ADD COLUMN lease_expira_em TEXT');
    }
    await run('CREATE INDEX IF NOT EXISTS idx_outbox_processando_lease ON outbox_eventos(status, lease_expira_em)');

    const agora = new Date().toISOString();
    await run(
      `UPDATE outbox_eventos
       SET status = CASE WHEN tentativas >= max_tentativas THEN 'FALHA_DEFINITIVA' ELSE 'ERRO' END,
           erro_mensagem = COALESCE(erro_mensagem, 'Recuperado na migração 004 (registro sem lease).'),
           proxima_tentativa_em = ?
       WHERE status = 'PROCESSANDO' AND lease_expira_em IS NULL`,
      [agora]
    );

    const colsDocs = new Set((await all('PRAGMA table_info(documentos_anexos)')).map((c) => c.name));
    if (!colsDocs.has('status')) {
      await run("ALTER TABLE documentos_anexos ADD COLUMN status TEXT NOT NULL DEFAULT 'ATIVO' CHECK (status IN ('ATIVO', 'PENDENTE_EXCLUSAO', 'ERRO_EXCLUSAO'))");
    }
    if (!colsDocs.has('excluido_em')) {
      await run('ALTER TABLE documentos_anexos ADD COLUMN excluido_em TEXT');
    }
    if (!colsDocs.has('excluido_por')) {
      await run('ALTER TABLE documentos_anexos ADD COLUMN excluido_por TEXT');
    }
    if (!colsDocs.has('erro_exclusao')) {
      await run('ALTER TABLE documentos_anexos ADD COLUMN erro_exclusao TEXT');
    }
    await run('CREATE INDEX IF NOT EXISTS idx_documentos_anexos_status ON documentos_anexos(status, excluido_em)');
  },
};
