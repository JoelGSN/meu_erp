export const migracao015PdvVendaNumero = {
  versao: 15,
  nome: 'pdv_venda_numero',
  async up({ all, run }) {
    const cols = new Set((await all('PRAGMA table_info(pedidos_venda)')).map((c) => c.name));
    if (!cols.has('codigo_pdv_numero')) {
      await run('ALTER TABLE pedidos_venda ADD COLUMN codigo_pdv_numero INTEGER');
    }
    if (!cols.has('codigo_pdv_formatado')) {
      await run('ALTER TABLE pedidos_venda ADD COLUMN codigo_pdv_formatado TEXT');
    }
    await run(`
      CREATE TABLE IF NOT EXISTS pdv_venda_codigos (
        chave TEXT PRIMARY KEY,
        ultimo_codigo INTEGER NOT NULL DEFAULT 0
      )
    `);
    await run(`INSERT OR IGNORE INTO pdv_venda_codigos (chave, ultimo_codigo) VALUES ('PDV', 0)`);
    await run(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_pedidos_venda_codigo_pdv
       ON pedidos_venda(codigo_pdv_numero)
       WHERE codigo_pdv_numero IS NOT NULL`
    );
  },
};
