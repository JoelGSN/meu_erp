export const migracao007CorretivaConciliacaoPix = {
  versao: 7,
  nome: 'fase2_1_1_corretiva_conciliacao_pix',
  async up({ run, all }) {
    await run(`
      CREATE TABLE IF NOT EXISTS conciliacoes_historico (
        id TEXT PRIMARY KEY,
        grupo_numero INTEGER NOT NULL,
        conciliacao_id TEXT NOT NULL,
        evento TEXT NOT NULL CHECK (evento IN ('DESFEITA')),
        motivo TEXT,
        dados_json TEXT NOT NULL,
        usuario_id TEXT,
        usuario_nome TEXT,
        criado_em TEXT NOT NULL
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_conciliacoes_hist_grupo ON conciliacoes_historico(grupo_numero, criado_em DESC)');
    await run(`
      CREATE TRIGGER IF NOT EXISTS trg_conciliacoes_hist_sem_update
      BEFORE UPDATE ON conciliacoes_historico BEGIN
        SELECT RAISE(ABORT, 'Histórico de conciliação é imutável.');
      END
    `);
    await run(`
      CREATE TRIGGER IF NOT EXISTS trg_conciliacoes_hist_sem_delete
      BEFORE DELETE ON conciliacoes_historico BEGIN
        SELECT RAISE(ABORT, 'Histórico de conciliação não pode ser excluído.');
      END
    `);

    const colsDiv = new Set((await all('PRAGMA table_info(pix_sincronizacao_divergencias)')).map((c) => c.name));
    if (!colsDiv.has('tentativas')) {
      await run('ALTER TABLE pix_sincronizacao_divergencias ADD COLUMN tentativas INTEGER NOT NULL DEFAULT 1');
    }
    if (!colsDiv.has('ultima_tentativa_em')) {
      await run('ALTER TABLE pix_sincronizacao_divergencias ADD COLUMN ultima_tentativa_em TEXT');
    }
    if (!colsDiv.has('resultado_ultima_tentativa')) {
      await run('ALTER TABLE pix_sincronizacao_divergencias ADD COLUMN resultado_ultima_tentativa TEXT');
    }
    if (!colsDiv.has('resolucao_tipo')) {
      await run('ALTER TABLE pix_sincronizacao_divergencias ADD COLUMN resolucao_tipo TEXT');
    }
  },
};
