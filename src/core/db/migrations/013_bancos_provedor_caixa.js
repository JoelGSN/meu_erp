export const migracao013BancosProvedorCaixa = {
  versao: 13,
  nome: 'bancos_provedor_caixa',
  semForeignKeys: true,
  async up({ get, all, run }) {
    const tabela = await get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bancos_cadastrados'");
    if (!tabela?.sql || String(tabela.sql).includes("'caixa'")) return;

    const colunas = new Set((await all('PRAGMA table_info(bancos_cadastrados)')).map((c) => c.name));
    const temSaldoInicial = colunas.has('saldo_inicial_centavos');
    const temDataSaldo = colunas.has('data_saldo_inicial');

    await run(`
        CREATE TABLE bancos_cadastrados_novo (
          id TEXT PRIMARY KEY,
          provedor TEXT NOT NULL DEFAULT 'pluggy' CHECK (provedor IN ('pluggy', 'mercadopago', 'caixa')),
          nome_identificacao TEXT,
          ambiente TEXT NOT NULL DEFAULT 'PRODUCAO' CHECK (ambiente IN ('SANDBOX', 'PRODUCAO')),
          ativa INTEGER NOT NULL DEFAULT 1 CHECK (ativa IN (0, 1)),
          nome_banco TEXT NOT NULL,
          item_id TEXT,
          agencia TEXT NOT NULL,
          conta TEXT NOT NULL,
          tipo_conta TEXT NOT NULL DEFAULT 'CHECKING_ACCOUNT',
          nome_titular TEXT NOT NULL,
          documento TEXT NOT NULL,
          documento_mascarado TEXT NOT NULL,
          ispb TEXT NOT NULL,
          cidade_recebedor TEXT NOT NULL DEFAULT 'SAO PAULO',
          payment_institution_id TEXT NOT NULL,
          instituicao_nome_pluggy TEXT,
          recipient_id TEXT,
          logo_url TEXT,
          client_id_enc TEXT,
          client_secret_enc TEXT,
          access_token_enc TEXT,
          public_key TEXT,
          webhook_secret_enc TEXT,
          saldo_inicial_centavos INTEGER NOT NULL DEFAULT 0,
          data_saldo_inicial TEXT,
          criado_em TEXT NOT NULL,
          atualizado_em TEXT NOT NULL
        )
      `);
      await run(`
        INSERT INTO bancos_cadastrados_novo (
          id, provedor, nome_identificacao, ambiente, ativa, nome_banco, item_id, agencia, conta, tipo_conta,
          nome_titular, documento, documento_mascarado, ispb, cidade_recebedor, payment_institution_id,
          instituicao_nome_pluggy, recipient_id, logo_url, client_id_enc, client_secret_enc, access_token_enc,
          public_key, webhook_secret_enc, saldo_inicial_centavos, data_saldo_inicial, criado_em, atualizado_em
        )
        SELECT
          id, COALESCE(provedor, 'pluggy'), COALESCE(nome_identificacao, nome_banco), COALESCE(ambiente, 'PRODUCAO'),
          COALESCE(ativa, 1), nome_banco, item_id, agencia, conta, tipo_conta,
          nome_titular, documento, documento_mascarado, ispb, cidade_recebedor, payment_institution_id,
          instituicao_nome_pluggy, recipient_id, logo_url, client_id_enc, client_secret_enc, access_token_enc,
          public_key, webhook_secret_enc,
          ${temSaldoInicial ? 'COALESCE(saldo_inicial_centavos, 0)' : '0'},
          ${temDataSaldo ? 'data_saldo_inicial' : 'NULL'},
          criado_em, atualizado_em
        FROM bancos_cadastrados
      `);
      await run('DROP TABLE bancos_cadastrados');
      await run('ALTER TABLE bancos_cadastrados_novo RENAME TO bancos_cadastrados');
      await run('CREATE INDEX IF NOT EXISTS idx_bancos_cadastrados_ispb ON bancos_cadastrados(ispb)');
  },
};
