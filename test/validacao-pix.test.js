import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const diretorioTeste = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-validacao-pix-'));
process.env.API_BANCO_SQLITE_PATH = path.join(diretorioTeste, 'teste.sqlite');
process.env.TZ = 'America/Sao_Paulo';

let executarConsulta;
let run;
let closeDb;

before(async () => {
  const banco = await import('../src/core/db.js');
  ({ run, closeDb } = banco);
  await banco.aplicarMigracoesTeste();
  await banco.initDb();
  ({ listarCobrancasParaValidacaoPix: executarConsulta } = await import('../src/pix/bancoInterPix.js'));

  const cobrancas = [
    ['pendente-18h', 2, 'PENDENTE', '2026-11-29T21:41:55.000Z'],
    ['pendente-23h', 1, 'PENDENTE', '2026-11-30T02:54:54.000Z'],
    ['conciliada', 3, 'PENDENTE', '2026-11-30T01:30:00.000Z'],
    ['inutilizada', 4, 'INUTILIZADA', '2026-11-30T01:45:00.000Z'],
    ['fora-do-dia', 5, 'PENDENTE', '2026-11-30T03:00:01.000Z'],
  ];
  for (const [id, valor, status, criadoEm] of cobrancas) {
    await run(`INSERT INTO cobrancas_pix (id, valor, status, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, ?)`, [id, valor, status, criadoEm, criadoEm]);
  }
  await run(`INSERT INTO conciliacoes (id, grupo_numero, criado_em) VALUES (?, ?, ?)`, ['grupo-teste', 1, '2026-11-30T01:35:00.000Z']);
  await run(`INSERT INTO conciliacao_itens (id, conciliacao_id, lado, referencia_id, valor, criado_em)
    VALUES (?, ?, 'COBRANCA', ?, ?, ?)`, ['vinculo-teste', 'grupo-teste', 'conciliada', 3, '2026-11-30T01:35:00.000Z']);
});

after(async () => {
  if (closeDb) await closeDb();
  fs.rmSync(diretorioTeste, { recursive: true, force: true });
});

test('validação Pix: período local inclui o fim da noite e exclui o dia seguinte', async () => {
  const resultado = await executarConsulta({ dataInicial: '2026-11-29', dataFinal: '2026-11-29' });
  assert.equal(resultado.cobrancas.length, 4);
  assert.deepEqual(resultado.resumo, { total: 4, conciliadas: 1, naoConciliadas: 2, inutilizadas: 1 });
  assert.ok(resultado.cobrancas.some((item) => item.id === 'pendente-23h'));
  assert.ok(!resultado.cobrancas.some((item) => item.id === 'fora-do-dia'));
});

test('validação Pix: filtros usam vínculo de conciliação e status de inutilização', async () => {
  const periodo = { dataInicial: '2026-11-29', dataFinal: '2026-11-29' };
  const naoConciliados = await executarConsulta({ ...periodo, statusConciliacao: 'NAO_CONCILIADOS' });
  assert.deepEqual(naoConciliados.cobrancas.map((item) => item.id).sort(), ['pendente-18h', 'pendente-23h']);
  assert.equal(naoConciliados.resumo.total, 4);

  const conciliados = await executarConsulta({ ...periodo, statusConciliacao: 'CONCILIADOS' });
  assert.deepEqual(conciliados.cobrancas.map((item) => item.id), ['conciliada']);

  const inutilizados = await executarConsulta({ ...periodo, statusConciliacao: 'INUTILIZADOS' });
  assert.deepEqual(inutilizados.cobrancas.map((item) => item.id), ['inutilizada']);

  await assert.rejects(
    executarConsulta({ ...periodo, statusConciliacao: 'PAGO' }),
    (erro) => erro.status === 400
  );
});
