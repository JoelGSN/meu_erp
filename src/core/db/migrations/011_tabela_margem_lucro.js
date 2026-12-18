export const migracao011TabelaMargemLucro = {
  versao: 11,
  nome: 'tabela_margem_lucro',
  async up({ run }) {
    await run(`
      CREATE TABLE IF NOT EXISTS produtos_margens_lucro (
        produto_id TEXT PRIMARY KEY,
        preco_base_manual_centavos INTEGER CHECK (preco_base_manual_centavos IS NULL OR preco_base_manual_centavos > 0),
        margem_percentual REAL NOT NULL CHECK (margem_percentual >= 0),
        atualizado_por TEXT NOT NULL,
        atualizado_por_nome TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS produtos_margens_historico (
        id TEXT PRIMARY KEY,
        produto_id TEXT NOT NULL,
        custo_base_centavos INTEGER NOT NULL CHECK (custo_base_centavos > 0),
        origem_custo TEXT NOT NULL CHECK (origem_custo IN ('NOTAS_ENTRADA', 'MANUAL')),
        qtd_notas_utilizadas INTEGER NOT NULL DEFAULT 0 CHECK (qtd_notas_utilizadas >= 0),
        margem_percentual_anterior REAL,
        margem_percentual_nova REAL NOT NULL CHECK (margem_percentual_nova >= 0),
        preco_venda_centavos INTEGER NOT NULL CHECK (preco_venda_centavos > 0),
        usuario_id TEXT NOT NULL,
        usuario_nome TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
      )
    `);

    await run('CREATE INDEX IF NOT EXISTS idx_produtos_margens_hist_prod ON produtos_margens_historico (produto_id, criado_em DESC)');
  },
};
