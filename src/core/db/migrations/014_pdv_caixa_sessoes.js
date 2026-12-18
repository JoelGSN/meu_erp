export const migracao014PdvCaixaSessoes = {
  versao: 14,
  nome: 'pdv_caixa_sessoes',
  async up({ run }) {
    await run(`
      CREATE TABLE IF NOT EXISTS pdv_caixas (
        id TEXT PRIMARY KEY,
        operador_id TEXT,
        operador_username TEXT,
        operador_nome TEXT,
        conta_bancaria_id TEXT,
        valor_abertura_centavos INTEGER NOT NULL DEFAULT 0,
        total_vendas_centavos INTEGER NOT NULL DEFAULT 0,
        total_vendas_dinheiro_centavos INTEGER NOT NULL DEFAULT 0,
        total_vendas_outros_centavos INTEGER NOT NULL DEFAULT 0,
        saldo_esperado_dinheiro_centavos INTEGER NOT NULL DEFAULT 0,
        saldo_esperado_total_centavos INTEGER NOT NULL DEFAULT 0,
        valor_informado_dinheiro_centavos INTEGER,
        diferenca_centavos INTEGER,
        observacoes_abertura TEXT,
        observacoes_fechamento TEXT,
        status TEXT NOT NULL DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'FECHADO')),
        aberto_em TEXT NOT NULL,
        fechado_em TEXT
      )
    `);
    await run(`
      CREATE TABLE IF NOT EXISTS pdv_caixa_vendas (
        id TEXT PRIMARY KEY,
        caixa_id TEXT NOT NULL,
        pedido_id TEXT NOT NULL,
        forma_pagamento TEXT NOT NULL,
        valor_centavos INTEGER NOT NULL DEFAULT 0,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (caixa_id) REFERENCES pdv_caixas(id) ON DELETE CASCADE,
        FOREIGN KEY (pedido_id) REFERENCES pedidos_venda(id) ON DELETE CASCADE
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_pdv_caixas_status ON pdv_caixas(status, aberto_em)');
    await run('CREATE INDEX IF NOT EXISTS idx_pdv_caixa_vendas_caixa ON pdv_caixa_vendas(caixa_id)');
  },
};
