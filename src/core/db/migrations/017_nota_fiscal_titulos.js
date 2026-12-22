export const migracao017NotaFiscalTitulos = {
  versao: 17,
  nome: 'nota_fiscal_titulos',
  async up({ all, run }) {
    const colsCr = new Set((await all('PRAGMA table_info(contas_receber)')).map((c) => c.name));
    if (!colsCr.has('numero_nf')) {
      await run('ALTER TABLE contas_receber ADD COLUMN numero_nf TEXT');
    }
    if (!colsCr.has('serie_nf')) {
      await run('ALTER TABLE contas_receber ADD COLUMN serie_nf TEXT');
    }
    await run('CREATE INDEX IF NOT EXISTS idx_contas_receber_numero_nf ON contas_receber(numero_nf) WHERE numero_nf IS NOT NULL');
    await run('CREATE INDEX IF NOT EXISTS idx_contas_pagar_documento_numero ON contas_pagar(documento_numero) WHERE documento_numero IS NOT NULL');
  },
};
