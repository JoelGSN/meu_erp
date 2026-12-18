export const migracao005Fase2FinanceiroCompleto = {
  versao: 5,
  nome: 'fase2_financeiro_completo',
  async up({ run, all }) {
    const colunasBancos = new Set((await all('PRAGMA table_info(bancos_cadastrados)')).map((c) => c.name));
    if (!colunasBancos.has('saldo_inicial_centavos')) {
      await run('ALTER TABLE bancos_cadastrados ADD COLUMN saldo_inicial_centavos INTEGER NOT NULL DEFAULT 0');
    }
    if (!colunasBancos.has('data_saldo_inicial')) {
      await run('ALTER TABLE bancos_cadastrados ADD COLUMN data_saldo_inicial TEXT');
    }

    await run(`
      CREATE TABLE IF NOT EXISTS bancos_movimentacoes (
        id TEXT PRIMARY KEY,
        banco_id TEXT NOT NULL,
        tipo TEXT NOT NULL CHECK (tipo IN ('ENTRADA', 'SAIDA', 'TRANSFERENCIA_ENTRADA', 'TRANSFERENCIA_SAIDA', 'ESTORNO_ENTRADA', 'ESTORNO_SAIDA')),
        efeito INTEGER NOT NULL CHECK (efeito IN (-1, 1)),
        valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
        data_movimentacao TEXT NOT NULL,
        descricao TEXT NOT NULL,
        forma_pagamento TEXT,
        documento TEXT,
        grupo_caixa_id TEXT,
        eh_transferencia_interna INTEGER NOT NULL DEFAULT 0 CHECK (eh_transferencia_interna IN (0, 1)),
        transferencia_id TEXT,
        origem_modulo TEXT NOT NULL DEFAULT 'MANUAL',
        origem_id TEXT,
        operacao_id TEXT NOT NULL UNIQUE,
        payload_hash TEXT NOT NULL,
        usuario_id TEXT,
        usuario_nome TEXT,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (banco_id) REFERENCES bancos_cadastrados(id) ON DELETE RESTRICT,
        FOREIGN KEY (grupo_caixa_id) REFERENCES grupos_caixa(id) ON DELETE RESTRICT
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_bancos_mov_banco_data ON bancos_movimentacoes(banco_id, data_movimentacao DESC, criado_em DESC)');
    await run('CREATE INDEX IF NOT EXISTS idx_bancos_mov_origem ON bancos_movimentacoes(origem_modulo, origem_id)');
    await run('CREATE INDEX IF NOT EXISTS idx_bancos_mov_transf ON bancos_movimentacoes(transferencia_id)');
    await run(`
      CREATE TRIGGER IF NOT EXISTS trg_bancos_movimentacoes_sem_update
      BEFORE UPDATE ON bancos_movimentacoes BEGIN
        SELECT RAISE(ABORT, 'Movimentações bancárias são imutáveis.');
      END
    `);
    await run(`
      CREATE TRIGGER IF NOT EXISTS trg_bancos_movimentacoes_sem_delete
      BEFORE DELETE ON bancos_movimentacoes BEGIN
        SELECT RAISE(ABORT, 'Movimentações bancárias não podem ser excluídas.');
      END
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS bancos_transferencias (
        id TEXT PRIMARY KEY,
        banco_origem_id TEXT NOT NULL,
        banco_destino_id TEXT NOT NULL,
        valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
        data_transferencia TEXT NOT NULL,
        descricao TEXT NOT NULL,
        observacoes TEXT,
        operacao_id TEXT NOT NULL UNIQUE,
        payload_hash TEXT NOT NULL,
        usuario_id TEXT NOT NULL,
        usuario_nome TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (banco_origem_id) REFERENCES bancos_cadastrados(id) ON DELETE RESTRICT,
        FOREIGN KEY (banco_destino_id) REFERENCES bancos_cadastrados(id) ON DELETE RESTRICT,
        CHECK (banco_origem_id <> banco_destino_id)
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_bancos_transf_data ON bancos_transferencias(data_transferencia DESC)');

    await run(`
      CREATE TABLE IF NOT EXISTS contas_receber_codigos (
        codigo INTEGER PRIMARY KEY AUTOINCREMENT,
        reservado_em TEXT NOT NULL
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS contas_receber (
        id TEXT PRIMARY KEY,
        codigo INTEGER NOT NULL UNIQUE,
        operacao_criacao_id TEXT NOT NULL UNIQUE,
        payload_hash TEXT NOT NULL,
        origem TEXT NOT NULL DEFAULT 'MANUAL' CHECK (origem IN ('MANUAL', 'COBRANCA_PIX', 'PEDIDO_VENDA', 'OUTRA_ORIGEM')),
        cliente_id TEXT,
        sacado TEXT NOT NULL,
        cobranca_pix_id TEXT,
        documento_origem TEXT,
        numero_documento TEXT,
        categoria_id TEXT,
        centro_custo_id TEXT,
        grupo_caixa_id TEXT,
        condicao_pagamento_id TEXT,
        condicao_pagamento_nome TEXT,
        descricao TEXT NOT NULL,
        data_emissao TEXT NOT NULL,
        data_competencia TEXT NOT NULL,
        data_lancamento TEXT NOT NULL,
        valor_original_centavos INTEGER NOT NULL CHECK (valor_original_centavos > 0),
        desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
        acrescimo_centavos INTEGER NOT NULL DEFAULT 0 CHECK (acrescimo_centavos >= 0),
        valor_reconhecido_centavos INTEGER NOT NULL CHECK (valor_reconhecido_centavos > 0),
        status TEXT NOT NULL DEFAULT 'EM_ABERTO' CHECK (status IN ('EM_ABERTO', 'PARCIALMENTE_RECEBIDO', 'RECEBIDO', 'CANCELADO')),
        observacoes TEXT,
        cancelamento_justificativa TEXT,
        usuario_id TEXT NOT NULL,
        usuario_nome TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        FOREIGN KEY (codigo) REFERENCES contas_receber_codigos(codigo) ON DELETE RESTRICT,
        FOREIGN KEY (cobranca_pix_id) REFERENCES cobrancas_pix(id) ON DELETE RESTRICT,
        FOREIGN KEY (centro_custo_id) REFERENCES centros_custo(id) ON DELETE RESTRICT,
        FOREIGN KEY (grupo_caixa_id) REFERENCES grupos_caixa(id) ON DELETE RESTRICT
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_contas_receber_status ON contas_receber(status, data_emissao DESC)');
    await run('CREATE INDEX IF NOT EXISTS idx_contas_receber_pix ON contas_receber(cobranca_pix_id)');
    await run('CREATE INDEX IF NOT EXISTS idx_contas_receber_cliente ON contas_receber(cliente_id)');
    await run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_contas_receber_pix_ativa
      ON contas_receber(cobranca_pix_id)
      WHERE cobranca_pix_id IS NOT NULL AND status <> 'CANCELADO'
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS contas_receber_parcelas (
        id TEXT PRIMARY KEY,
        conta_id TEXT NOT NULL,
        numero INTEGER NOT NULL,
        total_parcelas INTEGER NOT NULL,
        vencimento TEXT NOT NULL,
        valor_original_centavos INTEGER NOT NULL CHECK (valor_original_centavos >= 0),
        juros_centavos INTEGER NOT NULL DEFAULT 0 CHECK (juros_centavos >= 0),
        multa_centavos INTEGER NOT NULL DEFAULT 0 CHECK (multa_centavos >= 0),
        desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
        status TEXT NOT NULL DEFAULT 'EM_ABERTO' CHECK (status IN ('EM_ABERTO', 'PARCIALMENTE_RECEBIDO', 'RECEBIDO', 'CANCELADO')),
        criado_em TEXT NOT NULL,
        UNIQUE(conta_id, numero),
        FOREIGN KEY (conta_id) REFERENCES contas_receber(id) ON DELETE RESTRICT
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_contas_receber_parcelas_venc ON contas_receber_parcelas(vencimento, status)');

    await run(`
      CREATE TABLE IF NOT EXISTS contas_receber_recebimentos (
        id TEXT PRIMARY KEY,
        parcela_id TEXT NOT NULL,
        tipo TEXT NOT NULL CHECK (tipo IN ('RECEBIMENTO', 'ESTORNO')),
        recebimento_original_id TEXT,
        operacao_id TEXT NOT NULL UNIQUE,
        payload_hash TEXT NOT NULL,
        data_recebimento TEXT NOT NULL,
        valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
        forma_pagamento TEXT NOT NULL,
        conta_bancaria_id TEXT,
        documento TEXT,
        juros_centavos INTEGER NOT NULL DEFAULT 0,
        multa_centavos INTEGER NOT NULL DEFAULT 0,
        desconto_centavos INTEGER NOT NULL DEFAULT 0,
        observacoes TEXT,
        usuario_id TEXT NOT NULL,
        usuario_nome TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (parcela_id) REFERENCES contas_receber_parcelas(id) ON DELETE RESTRICT,
        FOREIGN KEY (recebimento_original_id) REFERENCES contas_receber_recebimentos(id) ON DELETE RESTRICT,
        FOREIGN KEY (conta_bancaria_id) REFERENCES bancos_cadastrados(id) ON DELETE RESTRICT
      )
    `);
    await run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_contas_receber_estorno_unico
      ON contas_receber_recebimentos(recebimento_original_id)
      WHERE tipo = 'ESTORNO'
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_contas_receber_rec_parcela ON contas_receber_recebimentos(parcela_id, criado_em)');
    await run(`
      CREATE TRIGGER IF NOT EXISTS trg_contas_receber_rec_sem_update
      BEFORE UPDATE ON contas_receber_recebimentos BEGIN
        SELECT RAISE(ABORT, 'Registros de recebimentos são imutáveis.');
      END
    `);
    await run(`
      CREATE TRIGGER IF NOT EXISTS trg_contas_receber_rec_sem_delete
      BEFORE DELETE ON contas_receber_recebimentos BEGIN
        SELECT RAISE(ABORT, 'Registros de recebimentos não podem ser excluídos.');
      END
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS contas_receber_historico (
        id TEXT PRIMARY KEY,
        conta_id TEXT NOT NULL,
        evento TEXT NOT NULL,
        registro_tipo TEXT NOT NULL,
        registro_id TEXT,
        dados_anteriores TEXT,
        dados_novos TEXT,
        justificativa TEXT,
        usuario_id TEXT NOT NULL,
        usuario_nome TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (conta_id) REFERENCES contas_receber(id) ON DELETE RESTRICT
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_contas_receber_hist_conta ON contas_receber_historico(conta_id, criado_em DESC)');
    await run(`
      CREATE TRIGGER IF NOT EXISTS trg_contas_receber_hist_sem_update
      BEFORE UPDATE ON contas_receber_historico BEGIN
        SELECT RAISE(ABORT, 'Histórico financeiro é imutável.');
      END
    `);
    await run(`
      CREATE TRIGGER IF NOT EXISTS trg_contas_receber_hist_sem_delete
      BEFORE DELETE ON contas_receber_historico BEGIN
        SELECT RAISE(ABORT, 'Histórico financeiro não pode ser excluído.');
      END
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS fluxo_caixa_lancamentos (
        id TEXT PRIMARY KEY,
        origem_evento_chave TEXT NOT NULL UNIQUE,
        tipo TEXT NOT NULL CHECK (tipo IN ('ENTRADA', 'SAIDA')),
        data_movimento TEXT NOT NULL,
        valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
        descricao TEXT NOT NULL,
        conta_bancaria_id TEXT,
        grupo_caixa_id TEXT,
        centro_custo_id TEXT,
        origem_modulo TEXT NOT NULL,
        origem_id TEXT,
        eh_estorno INTEGER NOT NULL DEFAULT 0 CHECK (eh_estorno IN (0, 1)),
        usuario_id TEXT,
        usuario_nome TEXT,
        criado_em TEXT NOT NULL,
        FOREIGN KEY (conta_bancaria_id) REFERENCES bancos_cadastrados(id) ON DELETE RESTRICT,
        FOREIGN KEY (grupo_caixa_id) REFERENCES grupos_caixa(id) ON DELETE RESTRICT,
        FOREIGN KEY (centro_custo_id) REFERENCES centros_custo(id) ON DELETE RESTRICT
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_fluxo_caixa_data_tipo ON fluxo_caixa_lancamentos(data_movimento, tipo)');
    await run('CREATE INDEX IF NOT EXISTS idx_fluxo_caixa_origem ON fluxo_caixa_lancamentos(origem_modulo, origem_id)');
    await run('CREATE INDEX IF NOT EXISTS idx_fluxo_caixa_banco ON fluxo_caixa_lancamentos(conta_bancaria_id, data_movimento)');
  },
};
