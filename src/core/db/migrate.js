import 'dotenv/config';
import { aplicarMigracoesExplicitamente, closeDb } from '../db.js';

const args = new Set(process.argv.slice(2));
const confirmarProducao = args.has('--confirmar-producao');

try {
  const res = await aplicarMigracoesExplicitamente({ confirmarProducao });
  const aplicadasTexto = res.aplicadas.length
    ? res.aplicadas.map((m) => `${m.versao} (${m.nome})`).join(', ')
    : 'nenhuma (banco já atualizado)';
  console.log(
    JSON.stringify(
      {
        ok: true,
        destino: res.destino,
        aplicadas: aplicadasTexto,
        totalRegistradas: res.totalRegistradas,
        integrityCheck: res.integridade.mensagens,
        foreignKeyErrors: res.fkErrosCount,
      },
      null,
      2
    )
  );
  await closeDb();
  process.exit(0);
} catch (erro) {
  console.error(`[migrate-erro] ${erro?.message || erro}`);
  try {
    await closeDb();
  } catch {}
  process.exit(1);
}
