export const migracao016FiscalFechamentos = {
  versao: 16,
  nome: 'fiscal_fechamentos',
  async up({ run }) {
    await run(`
      CREATE TABLE IF NOT EXISTS fiscal_fechamentos (
        competencia TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('FECHADO', 'ABERTO')),
        fechado_por TEXT,
        fechado_por_nome TEXT,
        fechado_em TEXT,
        reaberto_por TEXT,
        reaberto_por_nome TEXT,
        reaberto_em TEXT,
        observacoes TEXT,
        resumo_json TEXT,
        atualizado_em TEXT NOT NULL
      )
    `);
    await run(`
      CREATE TABLE IF NOT EXISTS fiscal_fechamentos_historico (
        id TEXT PRIMARY KEY,
        competencia TEXT NOT NULL,
        evento TEXT NOT NULL CHECK (evento IN ('FECHADO', 'REABERTO')),
        justificativa TEXT,
        resumo_json TEXT,
        usuario_id TEXT,
        usuario_nome TEXT,
        criado_em TEXT NOT NULL
      )
    `);
  },
};
