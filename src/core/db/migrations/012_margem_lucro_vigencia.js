export const migracao012MargemLucroVigencia = {
  versao: 12,
  nome: 'margem_lucro_vigencia',
  async up({ run, all }) {
    const colsMargem = await all('PRAGMA table_info(produtos_margens_lucro)');
    const nomesMargem = new Set(colsMargem.map((c) => c.name));
    if (!nomesMargem.has('margem_programada_percentual')) {
      await run('ALTER TABLE produtos_margens_lucro ADD COLUMN margem_programada_percentual REAL');
    }
    if (!nomesMargem.has('data_vigencia_programada')) {
      await run('ALTER TABLE produtos_margens_lucro ADD COLUMN data_vigencia_programada TEXT');
    }

    const colsHist = await all('PRAGMA table_info(produtos_margens_historico)');
    const nomesHist = new Set(colsHist.map((c) => c.name));
    if (!nomesHist.has('data_vigencia')) {
      await run('ALTER TABLE produtos_margens_historico ADD COLUMN data_vigencia TEXT');
    }
  },
};
