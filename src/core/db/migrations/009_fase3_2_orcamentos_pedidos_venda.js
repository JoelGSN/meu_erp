export const migracao009OrcamentosPedidosVenda = {
  versao: 9,
  nome: 'fase3_2_orcamentos_pedidos_venda',
  async up({ run }) {
    await run(`
      CREATE TABLE IF NOT EXISTS orcamentos_venda_codigos (
        codigo INTEGER PRIMARY KEY AUTOINCREMENT,
        reservado_em TEXT NOT NULL
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS orcamentos_venda (
        id TEXT PRIMARY KEY,
        codigo INTEGER NOT NULL UNIQUE,
        operacao_id TEXT NOT NULL UNIQUE,
        cliente_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'APROVADO', 'CONVERTIDO', 'CANCELADO')),
        validade_em TEXT,
        subtotal_centavos INTEGER NOT NULL CHECK (subtotal_centavos >= 0),
        desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
        valor_total_centavos INTEGER NOT NULL CHECK (valor_total_centavos >= 0),
        observacoes TEXT,
        pedido_venda_id TEXT,
        aprovado_por TEXT,
        aprovado_em TEXT,
        convertido_por TEXT,
        convertido_em TEXT,
        cancelado_por TEXT,
        cancelado_em TEXT,
        cancelamento_justificativa TEXT,
        criado_por TEXT NOT NULL,
        criado_por_nome TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        FOREIGN KEY (codigo) REFERENCES orcamentos_venda_codigos(codigo) ON DELETE RESTRICT,
        FOREIGN KEY (cliente_id) REFERENCES clientes(id) ON DELETE RESTRICT
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS orcamentos_venda_itens (
        id TEXT PRIMARY KEY,
        orcamento_id TEXT NOT NULL,
        produto_id TEXT NOT NULL,
        codigo_produto TEXT NOT NULL,
        nome_produto TEXT NOT NULL,
        unidade_medida TEXT NOT NULL,
        quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0),
        valor_unitario_centavos INTEGER NOT NULL CHECK (valor_unitario_centavos >= 0),
        desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
        total_centavos INTEGER NOT NULL CHECK (total_centavos >= 0),
        observacoes TEXT,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (orcamento_id) REFERENCES orcamentos_venda(id) ON DELETE CASCADE,
        FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS pedidos_venda_codigos (
        codigo INTEGER PRIMARY KEY AUTOINCREMENT,
        reservado_em TEXT NOT NULL
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS pedidos_venda (
        id TEXT PRIMARY KEY,
        codigo INTEGER NOT NULL UNIQUE,
        operacao_id TEXT NOT NULL UNIQUE,
        orcamento_id TEXT,
        cliente_id TEXT NOT NULL,
        condicao_pagamento_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'CONFIRMADO', 'CANCELADO')),
        previsao_entrega_em TEXT,
        subtotal_centavos INTEGER NOT NULL CHECK (subtotal_centavos >= 0),
        desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
        valor_total_centavos INTEGER NOT NULL CHECK (valor_total_centavos >= 0),
        observacoes TEXT,
        confirmado_por TEXT,
        confirmado_em TEXT,
        cancelado_por TEXT,
        cancelado_em TEXT,
        cancelamento_justificativa TEXT,
        criado_por TEXT NOT NULL,
        criado_por_nome TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        FOREIGN KEY (codigo) REFERENCES pedidos_venda_codigos(codigo) ON DELETE RESTRICT,
        FOREIGN KEY (orcamento_id) REFERENCES orcamentos_venda(id) ON DELETE RESTRICT,
        FOREIGN KEY (cliente_id) REFERENCES clientes(id) ON DELETE RESTRICT,
        FOREIGN KEY (condicao_pagamento_id) REFERENCES condicoes_pagamento(id) ON DELETE RESTRICT
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS pedidos_venda_itens (
        id TEXT PRIMARY KEY,
        pedido_id TEXT NOT NULL,
        produto_id TEXT NOT NULL,
        codigo_produto TEXT NOT NULL,
        nome_produto TEXT NOT NULL,
        unidade_medida TEXT NOT NULL,
        quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0),
        valor_unitario_centavos INTEGER NOT NULL CHECK (valor_unitario_centavos >= 0),
        desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
        total_centavos INTEGER NOT NULL CHECK (total_centavos >= 0),
        observacoes TEXT,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (pedido_id) REFERENCES pedidos_venda(id) ON DELETE CASCADE,
        FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS vendas_historico (
        id TEXT PRIMARY KEY,
        entidade TEXT NOT NULL,
        entidade_id TEXT NOT NULL,
        evento TEXT NOT NULL,
        dados_json TEXT,
        usuario_id TEXT,
        usuario_nome TEXT,
        permissao_utilizada TEXT,
        criado_em TEXT NOT NULL
      )
    `);

    await run('CREATE INDEX IF NOT EXISTS idx_orcamentos_venda_cliente ON orcamentos_venda(cliente_id)');
    await run('CREATE INDEX IF NOT EXISTS idx_orcamentos_venda_status_data ON orcamentos_venda(status, criado_em DESC)');
    await run('CREATE INDEX IF NOT EXISTS idx_orcamentos_venda_itens_orc ON orcamentos_venda_itens(orcamento_id)');
    await run('CREATE INDEX IF NOT EXISTS idx_pedidos_venda_cliente ON pedidos_venda(cliente_id)');
    await run('CREATE INDEX IF NOT EXISTS idx_pedidos_venda_status_data ON pedidos_venda(status, criado_em DESC)');
    await run('CREATE INDEX IF NOT EXISTS idx_pedidos_venda_itens_ped ON pedidos_venda_itens(pedido_id)');
    await run('CREATE UNIQUE INDEX IF NOT EXISTS ux_pedidos_venda_orcamento ON pedidos_venda(orcamento_id) WHERE orcamento_id IS NOT NULL');
    await run('CREATE INDEX IF NOT EXISTS idx_vendas_historico_entidade ON vendas_historico(entidade, entidade_id, criado_em DESC)');
  },
};
