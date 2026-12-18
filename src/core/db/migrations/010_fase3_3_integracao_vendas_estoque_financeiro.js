export const migracao010IntegracaoVendasEstoqueFinanceiro = {
  versao: 10,
  nome: 'fase3_3_integracao_vendas_estoque_financeiro',
  async up({ run, all }) {
    // 1. Reconstrução coordenada de pedidos_venda e pedidos_venda_itens (preservando dados e FKs)
    await run(`
      CREATE TABLE IF NOT EXISTS pedidos_venda_nova (
        id TEXT PRIMARY KEY,
        codigo INTEGER NOT NULL UNIQUE,
        operacao_id TEXT NOT NULL UNIQUE,
        orcamento_id TEXT,
        cliente_id TEXT NOT NULL,
        condicao_pagamento_id TEXT NOT NULL,
        deposito_id TEXT,
        status TEXT NOT NULL DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'CONFIRMADO', 'FATURADO', 'CANCELADO')),
        previsao_entrega_em TEXT,
        subtotal_centavos INTEGER NOT NULL CHECK (subtotal_centavos >= 0),
        desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
        valor_total_centavos INTEGER NOT NULL CHECK (valor_total_centavos >= 0),
        observacoes TEXT,
        confirmado_por TEXT,
        confirmado_em TEXT,
        faturado_por TEXT,
        faturado_em TEXT,
        conta_receber_id TEXT,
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
        FOREIGN KEY (condicao_pagamento_id) REFERENCES condicoes_pagamento(id) ON DELETE RESTRICT,
        FOREIGN KEY (deposito_id) REFERENCES depositos(id) ON DELETE RESTRICT
      )
    `);

    await run(`
      INSERT INTO pedidos_venda_nova
      (id, codigo, operacao_id, orcamento_id, cliente_id, condicao_pagamento_id, deposito_id, status,
       previsao_entrega_em, subtotal_centavos, desconto_centavos, valor_total_centavos, observacoes,
       confirmado_por, confirmado_em, faturado_por, faturado_em, conta_receber_id,
       cancelado_por, cancelado_em, cancelamento_justificativa, criado_por, criado_por_nome, criado_em, atualizado_em)
      SELECT
       id, codigo, operacao_id, orcamento_id, cliente_id, condicao_pagamento_id, NULL, status,
       previsao_entrega_em, subtotal_centavos, desconto_centavos, valor_total_centavos, observacoes,
       confirmado_por, confirmado_em, NULL, NULL, NULL,
       cancelado_por, cancelado_em, cancelamento_justificativa, criado_por, criado_por_nome, criado_em, atualizado_em
      FROM pedidos_venda
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS pedidos_venda_itens_nova (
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
        FOREIGN KEY (pedido_id) REFERENCES pedidos_venda_nova(id) ON DELETE CASCADE,
        FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
      )
    `);

    await run(`
      INSERT INTO pedidos_venda_itens_nova
      (id, pedido_id, produto_id, codigo_produto, nome_produto, unidade_medida,
       quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos, observacoes, criado_em)
      SELECT
       id, pedido_id, produto_id, codigo_produto, nome_produto, unidade_medida,
       quantidade_micros, valor_unitario_centavos, desconto_centavos, total_centavos, observacoes, criado_em
      FROM pedidos_venda_itens
    `);

    await run('DROP TABLE pedidos_venda_itens');
    await run('DROP TABLE pedidos_venda');
    await run('ALTER TABLE pedidos_venda_nova RENAME TO pedidos_venda');
    await run('ALTER TABLE pedidos_venda_itens_nova RENAME TO pedidos_venda_itens');

    await run('CREATE INDEX IF NOT EXISTS idx_pedidos_venda_cliente ON pedidos_venda(cliente_id)');
    await run('CREATE INDEX IF NOT EXISTS idx_pedidos_venda_status_data ON pedidos_venda(status, criado_em DESC)');
    await run('CREATE INDEX IF NOT EXISTS idx_pedidos_venda_itens_ped ON pedidos_venda_itens(pedido_id)');
    await run('CREATE UNIQUE INDEX IF NOT EXISTS ux_pedidos_venda_orcamento ON pedidos_venda(orcamento_id) WHERE orcamento_id IS NOT NULL');

    // 2. Tabela de reservas de estoque vinculadas aos itens de pedido
    await run(`
      CREATE TABLE IF NOT EXISTS estoque_reservas (
        id TEXT PRIMARY KEY,
        pedido_id TEXT NOT NULL,
        pedido_item_id TEXT NOT NULL,
        produto_id TEXT NOT NULL,
        deposito_id TEXT NOT NULL,
        unidade_medida TEXT NOT NULL,
        quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0),
        status TEXT NOT NULL DEFAULT 'ATIVA' CHECK (status IN ('ATIVA', 'LIBERADA', 'CONSUMIDA')),
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        FOREIGN KEY (pedido_id) REFERENCES pedidos_venda(id) ON DELETE RESTRICT,
        FOREIGN KEY (pedido_item_id) REFERENCES pedidos_venda_itens(id) ON DELETE RESTRICT,
        FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT,
        FOREIGN KEY (deposito_id) REFERENCES depositos(id) ON DELETE RESTRICT
      )
    `);

    await run('CREATE INDEX IF NOT EXISTS idx_estoque_reservas_saldo ON estoque_reservas(produto_id, deposito_id, status)');
    await run('CREATE INDEX IF NOT EXISTS idx_estoque_reservas_pedido ON estoque_reservas(pedido_id, status)');
    await run("CREATE UNIQUE INDEX IF NOT EXISTS ux_estoque_reservas_item_ativa ON estoque_reservas(pedido_item_id) WHERE status = 'ATIVA'");

    // 3. Vínculo entre Contas a Receber e Pedidos de Venda (com unicidade parcial para títulos não cancelados)
    const colsCr = new Set((await all('PRAGMA table_info(contas_receber)')).map((c) => c.name));
    if (!colsCr.has('pedido_venda_id')) {
      await run('ALTER TABLE contas_receber ADD COLUMN pedido_venda_id TEXT');
    }
    await run("CREATE UNIQUE INDEX IF NOT EXISTS ux_contas_receber_pedido_venda ON contas_receber(pedido_venda_id) WHERE pedido_venda_id IS NOT NULL AND status <> 'CANCELADO'");
  },
};
