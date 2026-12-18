export const migracao002FundacaoDocumentosIndices = {
  versao: 2,
  nome: 'fundacao_documentos_e_indices_estoque',
  async up({ run }) {
    await run(`
      CREATE TABLE IF NOT EXISTS documentos_anexos (
        id TEXT PRIMARY KEY,
        entidade_tipo TEXT NOT NULL,
        entidade_id TEXT NOT NULL,
        categoria TEXT NOT NULL DEFAULT 'GERAL',
        nome_original TEXT NOT NULL,
        nome_armazenado TEXT NOT NULL,
        caminho_relativo TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        tamanho_bytes INTEGER NOT NULL CHECK (tamanho_bytes > 0),
        sha256 TEXT NOT NULL,
        criado_por TEXT,
        criado_por_nome TEXT,
        criado_em TEXT NOT NULL
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_documentos_anexos_entidade ON documentos_anexos(entidade_tipo, entidade_id, criado_em DESC)');
    await run('CREATE INDEX IF NOT EXISTS idx_documentos_anexos_sha256 ON documentos_anexos(sha256)');
    await run('CREATE INDEX IF NOT EXISTS idx_mov_estoque_prod_un_dep ON movimentacoes_estoque(produto_id, unidade_medida, deposito_id)');
  },
};
