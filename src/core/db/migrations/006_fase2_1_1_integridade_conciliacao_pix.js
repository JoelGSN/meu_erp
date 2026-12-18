export const migracao006IntegridadeConciliacaoPix = {
  versao: 6,
  nome: 'fase2_1_1_integridade_conciliacao_pix',
  async up({ run, all }) {
    const duplicados = await all(`
      SELECT lado, referencia_id, COUNT(*) AS qtd
      FROM conciliacao_itens
      GROUP BY lado, referencia_id
      HAVING COUNT(*) > 1
    `);
    if (duplicados.length > 0) {
      throw new Error(`Existem ${duplicados.length} vínculos duplicados em conciliacao_itens que impedem a criação do índice único.`);
    }

    await run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_conciliacao_itens_lado_ref
      ON conciliacao_itens(lado, referencia_id)
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS pix_sincronizacao_divergencias (
        id TEXT PRIMARY KEY,
        cobranca_pix_id TEXT NOT NULL,
        conta_receber_id TEXT,
        banco_id TEXT,
        motivo TEXT NOT NULL,
        detalhes TEXT,
        valor_pix_centavos INTEGER,
        valor_titulo_saldo_centavos INTEGER,
        status TEXT NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE', 'RESOLVIDA')),
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        FOREIGN KEY (cobranca_pix_id) REFERENCES cobrancas_pix(id) ON DELETE RESTRICT
      )
    `);
    await run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_pix_divergencia_pendente
      ON pix_sincronizacao_divergencias(cobranca_pix_id)
      WHERE status = 'PENDENTE'
    `);
  },
};
