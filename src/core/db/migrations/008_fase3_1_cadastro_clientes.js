export const migracao008CadastroClientes = {
  versao: 8,
  nome: 'fase3_1_cadastro_clientes',
  async up({ run }) {
    await run(`
      CREATE TABLE IF NOT EXISTS clientes_codigos (
        codigo INTEGER PRIMARY KEY AUTOINCREMENT,
        reservado_em TEXT NOT NULL
      )
    `);

    await run(`
      CREATE TABLE IF NOT EXISTS clientes (
        id TEXT PRIMARY KEY,
        codigo INTEGER NOT NULL UNIQUE,
        tipo_pessoa TEXT NOT NULL CHECK (tipo_pessoa IN ('F', 'J')),
        cpf TEXT UNIQUE,
        cnpj TEXT UNIQUE,
        nome_sistema TEXT NOT NULL,
        nome_completo TEXT,
        razao_social TEXT,
        nome_fantasia TEXT,
        situacao_cadastral TEXT,
        inscricao_estadual TEXT,
        telefone TEXT,
        email TEXT,
        cep TEXT,
        logradouro TEXT,
        numero TEXT,
        complemento TEXT,
        bairro TEXT,
        municipio TEXT,
        uf TEXT,
        observacoes TEXT,
        ativo INTEGER NOT NULL DEFAULT 1 CHECK (ativo IN (0, 1)),
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        FOREIGN KEY (codigo) REFERENCES clientes_codigos(codigo) ON DELETE RESTRICT,
        CHECK (
          (tipo_pessoa = 'F' AND cpf IS NOT NULL AND cnpj IS NULL)
          OR
          (tipo_pessoa = 'J' AND cnpj IS NOT NULL AND cpf IS NULL)
        )
      )
    `);

    await run('CREATE INDEX IF NOT EXISTS idx_clientes_nome_sistema ON clientes(nome_sistema COLLATE NOCASE)');
    await run('CREATE INDEX IF NOT EXISTS idx_clientes_tipo_pessoa ON clientes(tipo_pessoa)');
    await run('CREATE INDEX IF NOT EXISTS idx_clientes_ativo ON clientes(ativo)');
  },
};
