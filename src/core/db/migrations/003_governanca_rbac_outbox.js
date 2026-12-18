export const migracao003GovernancaRbacOutbox = {
  versao: 3,
  nome: 'governanca_rbac_e_outbox_eventos',
  async up({ run }) {
    await run(`
      CREATE TABLE IF NOT EXISTS perfis (
        id TEXT PRIMARY KEY,
        codigo TEXT NOT NULL UNIQUE,
        nome TEXT NOT NULL,
        setor TEXT NOT NULL DEFAULT 'GERAL',
        descricao TEXT,
        ativo INTEGER NOT NULL DEFAULT 1 CHECK (ativo IN (0, 1)),
        sistema INTEGER NOT NULL DEFAULT 0 CHECK (sistema IN (0, 1)),
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS permissoes (
        codigo TEXT PRIMARY KEY,
        modulo TEXT NOT NULL,
        descricao TEXT NOT NULL,
        criado_em TEXT NOT NULL
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS perfis_permissoes (
        perfil_id TEXT NOT NULL,
        permissao_codigo TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        PRIMARY KEY (perfil_id, permissao_codigo),
        FOREIGN KEY (perfil_id) REFERENCES perfis(id) ON DELETE CASCADE,
        FOREIGN KEY (permissao_codigo) REFERENCES permissoes(codigo) ON DELETE CASCADE
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS usuarios_perfis (
        usuario_id TEXT NOT NULL,
        perfil_id TEXT NOT NULL,
        atribuido_por TEXT,
        criado_em TEXT NOT NULL,
        PRIMARY KEY (usuario_id, perfil_id),
        FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
        FOREIGN KEY (perfil_id) REFERENCES perfis(id) ON DELETE CASCADE
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS usuarios_permissoes_alcada (
        id TEXT PRIMARY KEY,
        usuario_id TEXT NOT NULL,
        permissao_codigo TEXT NOT NULL,
        efeito TEXT NOT NULL DEFAULT 'CONCEDER' CHECK (efeito IN ('CONCEDER', 'REVOGAR')),
        limite_valor_centavos INTEGER CHECK (limite_valor_centavos IS NULL OR limite_valor_centavos >= 0),
        requer_aprovacao INTEGER NOT NULL DEFAULT 0 CHECK (requer_aprovacao IN (0, 1)),
        atualizado_por TEXT,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        UNIQUE (usuario_id, permissao_codigo),
        FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
        FOREIGN KEY (permissao_codigo) REFERENCES permissoes(codigo) ON DELETE CASCADE
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS usuarios_permissoes_historico (
        id TEXT PRIMARY KEY,
        usuario_id TEXT NOT NULL,
        usuario_username TEXT NOT NULL,
        alterado_por_id TEXT,
        alterado_por_username TEXT,
        tipo_alteracao TEXT NOT NULL,
        antes_json TEXT,
        depois_json TEXT,
        motivo TEXT,
        criado_em TEXT NOT NULL
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_usuarios_perm_hist_usuario ON usuarios_permissoes_historico(usuario_id, criado_em DESC)');

    await run(`
      CREATE TABLE IF NOT EXISTS outbox_eventos (
        id TEXT PRIMARY KEY,
        chave_idempotencia TEXT NOT NULL UNIQUE,
        tipo TEXT NOT NULL,
        entidade_tipo TEXT,
        entidade_id TEXT,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE', 'PROCESSANDO', 'PROCESSADO', 'ERRO', 'FALHA_DEFINITIVA')),
        tentativas INTEGER NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
        max_tentativas INTEGER NOT NULL DEFAULT 5 CHECK (max_tentativas >= 1),
        proxima_tentativa_em TEXT NOT NULL,
        ultima_tentativa_em TEXT,
        processado_em TEXT,
        erro_mensagem TEXT,
        criado_em TEXT NOT NULL
      )
    `);
    await run('CREATE INDEX IF NOT EXISTS idx_outbox_status_prox ON outbox_eventos(status, proxima_tentativa_em, criado_em)');
    await run('CREATE INDEX IF NOT EXISTS idx_outbox_entidade ON outbox_eventos(entidade_tipo, entidade_id)');
  },
};
