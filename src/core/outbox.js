import crypto from 'node:crypto';
import { all, get, run } from './db.js';
import { AppError } from './erros.js';

export const LEASE_PADRAO_OUTBOX_MS = 5 * 60 * 1000;

const handlers = new Map();
let workerTimer = null;
let workerAtivo = false;
let cicloEmExecucao = null;

export function registrarHandlerOutbox(tipo, fn) {
  const chave = String(tipo || '').trim().toUpperCase();
  if (!chave || typeof fn !== 'function') throw new Error('Tipo e função obrigatórios para handler Outbox.');
  handlers.set(chave, fn);
}

export function removerHandlerOutbox(tipo) {
  handlers.delete(String(tipo || '').trim().toUpperCase());
}

export async function registrarEventoOutbox({
  chaveIdempotencia,
  tipo,
  entidadeTipo = null,
  entidadeId = null,
  payload = {},
  maxTentativas = 5,
}) {
  const chave = String(chaveIdempotencia || '').trim().slice(0, 180);
  const tipoNorm = String(tipo || '').trim().toUpperCase().slice(0, 80);
  if (!chave) throw new AppError('chaveIdempotencia obrigatória para evento Outbox.', 400);
  if (!tipoNorm) throw new AppError('tipo obrigatório para evento Outbox.', 400);

  const id = crypto.randomUUID();
  const agora = new Date().toISOString();
  const maxTent = Math.min(Math.max(Number.parseInt(maxTentativas, 10) || 5, 1), 20);
  const payloadJson = JSON.stringify(payload ?? {});

  const res = await run(
    `INSERT OR IGNORE INTO outbox_eventos
     (id, chave_idempotencia, tipo, entidade_tipo, entidade_id, payload_json, status, tentativas, max_tentativas, proxima_tentativa_em, criado_em)
     VALUES (?, ?, ?, ?, ?, ?, 'PENDENTE', 0, ?, ?, ?)`,
    [id, chave, tipoNorm, entidadeTipo ? String(entidadeTipo).slice(0, 80) : null, entidadeId ? String(entidadeId).slice(0, 120) : null, payloadJson, maxTent, agora, agora]
  );

  const evento = await get('SELECT * FROM outbox_eventos WHERE chave_idempotencia = ?', [chave]);
  return { evento, duplicado: Number(res.changes || 0) === 0 };
}

export async function recuperarEventosOutboxExpirados(agoraIso = new Date().toISOString()) {
  const res = await run(
    `UPDATE outbox_eventos
     SET status = CASE WHEN tentativas >= max_tentativas THEN 'FALHA_DEFINITIVA' ELSE 'ERRO' END,
         token_processamento = NULL,
         lease_expira_em = NULL,
         erro_mensagem = COALESCE(erro_mensagem, 'Lease expirado durante processamento anterior.'),
         proxima_tentativa_em = ?
     WHERE status = 'PROCESSANDO'
       AND lease_expira_em IS NOT NULL
       AND lease_expira_em <= ?`,
    [agoraIso, agoraIso]
  );
  return Number(res.changes || 0);
}

export async function renovarLeaseEventoOutbox({ id, token, leaseMs = LEASE_PADRAO_OUTBOX_MS }) {
  const agoraMs = Date.now();
  const agora = new Date(agoraMs).toISOString();
  const novoLease = new Date(agoraMs + Math.max(100, Number(leaseMs) || LEASE_PADRAO_OUTBOX_MS)).toISOString();
  const res = await run(
    `UPDATE outbox_eventos
     SET lease_expira_em = ?
     WHERE id = ?
       AND status = 'PROCESSANDO'
       AND token_processamento = ?
       AND lease_expira_em IS NOT NULL
       AND lease_expira_em > ?`,
    [novoLease, id, token, agora]
  );
  return { renovado: Number(res.changes || 0) > 0, leaseExpiraEm: novoLease };
}

export async function processarOutboxPendente({
  limite = 20,
  ignorarAgenda = false,
  leaseMs = LEASE_PADRAO_OUTBOX_MS,
  heartbeatMs = null,
} = {}) {
  const lim = Math.min(Math.max(Number.parseInt(limite, 10) || 20, 1), 100);
  const leaseDuracaoMs = Math.max(100, Number(leaseMs) || LEASE_PADRAO_OUTBOX_MS);
  const hbIntervaloMs = heartbeatMs === 0
    ? 0
    : Math.max(25, Number(heartbeatMs) || Math.floor(leaseDuracaoMs / 3));

  const agoraRecuperacao = new Date().toISOString();
  const recuperados = await recuperarEventosOutboxExpirados(agoraRecuperacao);

  const agora = new Date().toISOString();
  const candidatos = await all(
    `SELECT * FROM outbox_eventos
     WHERE status IN ('PENDENTE', 'ERRO')
       AND tentativas < max_tentativas
       ${ignorarAgenda ? '' : 'AND proxima_tentativa_em <= ?'}
     ORDER BY criado_em ASC
     LIMIT ?`,
    ignorarAgenda ? [lim] : [agora, lim]
  );

  const resumo = {
    recuperados,
    analisados: candidatos.length,
    processados: 0,
    falhas: 0,
    ignoradosConcorrencia: 0,
    ignoradosLeasePerdido: 0,
  };

  for (const cand of candidatos) {
    const inicioMs = Date.now();
    const tentativaEm = new Date(inicioMs).toISOString();
    const leaseExpiraEm = new Date(inicioMs + leaseDuracaoMs).toISOString();
    const token = crypto.randomUUID();

    const claim = await run(
      `UPDATE outbox_eventos
       SET status = 'PROCESSANDO',
           token_processamento = ?,
           tentativas = tentativas + 1,
           ultima_tentativa_em = ?,
           lease_expira_em = ?
       WHERE id = ?
         AND status IN ('PENDENTE', 'ERRO')
         AND tentativas < max_tentativas`,
      [token, tentativaEm, leaseExpiraEm, cand.id]
    );
    if (Number(claim.changes || 0) === 0) {
      resumo.ignoradosConcorrencia += 1;
      continue;
    }

    const atualizado = await get('SELECT * FROM outbox_eventos WHERE id = ?', [cand.id]);
    const handler = handlers.get(String(atualizado.tipo || '').toUpperCase());

    const abortController = new AbortController();
    let leasePerdido = false;
    let hbTimer = null;
    let hbAtivo = true;
    let hbEmCurso = false;

    const agendarHeartbeat = () => {
      if (!hbAtivo || hbIntervaloMs <= 0) return;
      hbTimer = setTimeout(async () => {
        if (!hbAtivo || hbEmCurso) return;
        hbEmCurso = true;
        try {
          const r = await renovarLeaseEventoOutbox({ id: atualizado.id, token, leaseMs: leaseDuracaoMs });
          if (!r.renovado) {
            leasePerdido = true;
            hbAtivo = false;
            abortController.abort();
            return;
          }
        } catch {
          // Mantém próxima checagem se erro transitório; se o lease vencer, será recusado.
        } finally {
          hbEmCurso = false;
        }
        agendarHeartbeat();
      }, hbIntervaloMs);
      hbTimer.unref?.();
    };

    const pararHeartbeat = () => {
      hbAtivo = false;
      if (hbTimer) {
        clearTimeout(hbTimer);
        hbTimer = null;
      }
    };

    agendarHeartbeat();

    try {
      if (!handler) {
        throw new AppError(`Handler não registrado para o tipo "${atualizado.tipo}".`, 500);
      }

      let payload = {};
      try { payload = JSON.parse(atualizado.payload_json || '{}'); } catch {}

      await handler({
        evento: atualizado,
        payload,
        tokenProcessamento: token,
        signal: abortController.signal,
        verificarLeaseAtivo: () => !leasePerdido && !abortController.signal.aborted,
      });

      const agoraFim = new Date().toISOString();
      const fin = await run(
        `UPDATE outbox_eventos
         SET status = 'PROCESSADO',
             processado_em = ?,
             erro_mensagem = NULL,
             token_processamento = NULL,
             lease_expira_em = NULL
         WHERE id = ?
           AND status = 'PROCESSANDO'
           AND token_processamento = ?
           AND lease_expira_em IS NOT NULL
           AND lease_expira_em > ?`,
        [agoraFim, atualizado.id, token, agoraFim]
      );
      if (Number(fin.changes || 0) === 0) {
        resumo.ignoradosLeasePerdido += 1;
      } else {
        resumo.processados += 1;
      }
    } catch (erro) {
      const tentativasAtuais = Number(atualizado.tentativas || 1);
      const maxTent = Number(atualizado.max_tentativas || 5);
      const esgotou = tentativasAtuais >= maxTent;
      const atrasoMs = Math.min(3600000, Math.pow(2, Math.max(0, tentativasAtuais - 1)) * 10000);
      const agoraErro = new Date().toISOString();
      const proxima = new Date(Date.now() + atrasoMs).toISOString();
      const updErro = await run(
        `UPDATE outbox_eventos
         SET status = ?,
             proxima_tentativa_em = ?,
             erro_mensagem = ?,
             token_processamento = NULL,
             lease_expira_em = NULL
         WHERE id = ?
           AND status = 'PROCESSANDO'
           AND token_processamento = ?
           AND lease_expira_em IS NOT NULL
           AND lease_expira_em > ?`,
        [esgotou ? 'FALHA_DEFINITIVA' : 'ERRO', proxima, String(erro?.message || erro).slice(0, 500), atualizado.id, token, agoraErro]
      );
      if (Number(updErro.changes || 0) === 0) {
        resumo.ignoradosLeasePerdido += 1;
      } else {
        resumo.falhas += 1;
      }
    } finally {
      pararHeartbeat();
    }
  }

  return resumo;
}

export async function listarEventosOutbox({ status = '', tipo = '', limite = 100 } = {}) {
  const lim = Math.min(Math.max(Number.parseInt(limite, 10) || 100, 1), 300);
  const where = [];
  const params = [];
  if (status) { where.push('status = ?'); params.push(String(status).trim().toUpperCase()); }
  if (tipo) { where.push('tipo = ?'); params.push(String(tipo).trim().toUpperCase()); }
  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return all(`SELECT * FROM outbox_eventos ${sqlWhere} ORDER BY criado_em DESC LIMIT ?`, [...params, lim]);
}

export async function reprocessarEventoOutbox(id) {
  const ev = await get('SELECT * FROM outbox_eventos WHERE id = ?', [String(id || '').trim()]);
  if (!ev) throw new AppError('Evento Outbox não encontrado.', 404);
  if (ev.status === 'PROCESSADO') throw new AppError('Evento já foi processado.', 409);
  const agora = new Date().toISOString();
  if (ev.status === 'PROCESSANDO' && ev.lease_expira_em && ev.lease_expira_em > agora) {
    throw new AppError('Evento está em processamento com lease ainda válido.', 409);
  }
  await run(
    `UPDATE outbox_eventos
     SET status = 'PENDENTE',
         tentativas = 0,
         proxima_tentativa_em = ?,
         erro_mensagem = NULL,
         token_processamento = NULL,
         lease_expira_em = NULL
     WHERE id = ?
       AND status <> 'PROCESSADO'
       AND (status <> 'PROCESSANDO' OR lease_expira_em IS NULL OR lease_expira_em <= ?)`,
    [agora, ev.id, agora]
  );
  return get('SELECT * FROM outbox_eventos WHERE id = ?', [ev.id]);
}

export function iniciarWorkerOutbox({
  intervaloMs = 5000,
  leaseMs = LEASE_PADRAO_OUTBOX_MS,
  onCicloExtra = null,
} = {}) {
  if (workerAtivo) return false;
  workerAtivo = true;
  const intervalo = Math.max(50, Number(intervaloMs) || 5000);

  const agendarProximo = () => {
    if (!workerAtivo) return;
    workerTimer = setTimeout(async () => {
      if (!workerAtivo) return;
      if (!cicloEmExecucao) {
        cicloEmExecucao = (async () => {
          try {
            await processarOutboxPendente({ leaseMs });
            if (typeof onCicloExtra === 'function') await onCicloExtra();
          } catch (err) {
            console.error('[outbox-worker] falha no ciclo:', err?.message || err);
          } finally {
            cicloEmExecucao = null;
          }
        })();
        await cicloEmExecucao;
      }
      agendarProximo();
    }, intervalo);
    workerTimer.unref?.();
  };

  agendarProximo();
  return true;
}

export async function pararWorkerOutbox() {
  workerAtivo = false;
  if (workerTimer) {
    clearTimeout(workerTimer);
    workerTimer = null;
  }
  if (cicloEmExecucao) {
    try { await cicloEmExecucao; } catch {}
  }
}
