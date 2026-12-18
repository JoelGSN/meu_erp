import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { AppError } from '../core/erros.js';

function texto(v, max = 500) {
  return String(v ?? '').trim().slice(0, max);
}

function hashPayload(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function dataValida(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim());
}

export function converterParaCentavos(valor, nomeCampo = 'Valor', { permitirZero = false } = {}) {
  if (typeof valor === 'number' && Number.isInteger(valor) && Math.abs(valor) >= 0 && arguments[2]?.emCentavos) {
    return valor;
  }
  const limpo = String(valor ?? '').trim().replace(/\s+/g, '').replace(/[R$]/g, '');
  if (!limpo) throw new AppError(`${nomeCampo} obrigatório.`, 400);
  const norm = limpo.includes(',') ? limpo.replace(/\./g, '').replace(',', '.') : limpo;
  if (!/^-?\d+(\.\d{1,2})?$/.test(norm)) {
    throw new AppError(`${nomeCampo} inválido.`, 400);
  }
  const centavos = Math.round(Number(norm) * 100);
  if (!Number.isSafeInteger(centavos) || (!permitirZero && centavos <= 0) || (permitirZero && centavos < 0)) {
    throw new AppError(`${nomeCampo} deve ser ${permitirZero ? 'maior ou igual a zero' : 'maior que zero'}.`, 400);
  }
  return centavos;
}

function usuarioNome(u) {
  return u?.nomeExibicao || u?.username || 'sistema';
}

export async function listarContasBancariasComSaldo() {
  const bancos = await all(`
    SELECT
      b.id,
      b.provedor,
      COALESCE(NULLIF(TRIM(b.nome_identificacao), ''), b.nome_banco) AS nome,
      b.nome_banco,
      b.ambiente,
      b.ativa,
      b.agencia,
      b.conta,
      b.tipo_conta,
      b.saldo_inicial_centavos,
      b.data_saldo_inicial,
      COALESCE((
        SELECT SUM(CASE WHEN m.efeito = 1 THEN m.valor_centavos ELSE 0 END)
        FROM bancos_movimentacoes m
        WHERE m.banco_id = b.id
      ), 0) AS total_entradas_centavos,
      COALESCE((
        SELECT SUM(CASE WHEN m.efeito = -1 THEN m.valor_centavos ELSE 0 END)
        FROM bancos_movimentacoes m
        WHERE m.banco_id = b.id
      ), 0) AS total_saidas_centavos
    FROM bancos_cadastrados b
    ORDER BY b.ativa DESC, nome COLLATE NOCASE ASC
  `);

  return bancos.map((b) => {
    const saldoInicial = Number(b.saldo_inicial_centavos || 0);
    const entradas = Number(b.total_entradas_centavos || 0);
    const saidas = Number(b.total_saidas_centavos || 0);
    const saldoAtual = saldoInicial + entradas - saidas;
    return {
      id: b.id,
      provedor: b.provedor,
      nome: b.nome,
      nomeBanco: b.nome_banco,
      ambiente: b.ambiente,
      ativa: Number(b.ativa) === 1,
      agencia: b.agencia,
      conta: b.conta,
      tipoConta: b.tipo_conta,
      saldoInicialCentavos: saldoInicial,
      dataSaldoInicial: b.data_saldo_inicial || null,
      totalEntradasCentavos: entradas,
      totalSaidasCentavos: saidas,
      saldoAtualCentavos: saldoAtual,
      saldoAtual: saldoAtual / 100,
    };
  });
}

export async function definirSaldoInicialBanco(bancoId, payload, u) {
  const id = texto(bancoId, 80);
  const banco = await get('SELECT id, saldo_inicial_centavos FROM bancos_cadastrados WHERE id = ?', [id]);
  if (!banco) throw new AppError('Conta bancária não encontrada.', 404);

  const saldoCentavos = payload?.saldoInicialCentavos !== undefined
    ? Number(payload.saldoInicialCentavos)
    : converterParaCentavos(payload?.saldoInicial ?? '0', 'Saldo inicial', { permitirZero: true });
  if (!Number.isSafeInteger(saldoCentavos) || saldoCentavos < 0) {
    throw new AppError('Saldo inicial inválido.', 400);
  }
  const dataSaldo = texto(payload?.dataSaldoInicial, 10) || new Date().toISOString().slice(0, 10);
  if (!dataValida(dataSaldo)) throw new AppError('Data do saldo inicial inválida.', 400);

  const ts = new Date().toISOString();
  await run(
    'UPDATE bancos_cadastrados SET saldo_inicial_centavos = ?, data_saldo_inicial = ?, atualizado_em = ? WHERE id = ?',
    [saldoCentavos, dataSaldo, ts, id]
  );

  const contas = await listarContasBancariasComSaldo();
  return contas.find((c) => c.id === id);
}

const TIPOS_MOV = new Set([
  'ENTRADA', 'SAIDA', 'TRANSFERENCIA_ENTRADA', 'TRANSFERENCIA_SAIDA', 'ESTORNO_ENTRADA', 'ESTORNO_SAIDA',
]);

export async function registrarMovimentacaoBancariaInterna({
  bancoId,
  tipo,
  valorCentavos,
  dataMovimentacao,
  descricao,
  formaPagamento = null,
  documento = null,
  grupoCaixaId = null,
  ehTransferenciaInterna = 0,
  transferenciaId = null,
  origemModulo = 'MANUAL',
  origemId = null,
  operacaoId,
  usuario = null,
}) {
  const bId = texto(bancoId, 80);
  if (!bId) throw new AppError('Conta bancária obrigatória.', 400);
  const banco = await get('SELECT id FROM bancos_cadastrados WHERE id = ?', [bId]);
  if (!banco) throw new AppError('Conta bancária não encontrada.', 404);

  const tipoNorm = texto(tipo, 40).toUpperCase();
  if (!TIPOS_MOV.has(tipoNorm)) throw new AppError('Tipo de movimentação bancária inválido.', 400);

  const val = Number(valorCentavos);
  if (!Number.isSafeInteger(val) || val <= 0) throw new AppError('Valor da movimentação deve ser maior que zero.', 400);

  const data = texto(dataMovimentacao, 10) || new Date().toISOString().slice(0, 10);
  if (!dataValida(data)) throw new AppError('Data da movimentação inválida.', 400);

  const desc = texto(descricao, 300);
  if (desc.length < 3) throw new AppError('Descrição da movimentação obrigatória.', 400);

  const opId = texto(operacaoId, 160);
  if (!opId) throw new AppError('Identificador de operação obrigatório.', 400);

  const efeito = (tipoNorm === 'ENTRADA' || tipoNorm === 'TRANSFERENCIA_ENTRADA' || tipoNorm === 'ESTORNO_ENTRADA') ? 1 : -1;
  const gCaixaId = texto(grupoCaixaId, 80) || null;
  if (gCaixaId) {
    const gc = await get('SELECT id FROM grupos_caixa WHERE id = ?', [gCaixaId]);
    if (!gc) throw new AppError('Grupo de caixa não encontrado.', 404);
  }

  const bodyHash = hashPayload({
    bancoId: bId,
    tipo: tipoNorm,
    valorCentavos: val,
    data,
    desc,
    ehTransferenciaInterna: Number(ehTransferenciaInterna) ? 1 : 0,
    transferenciaId: texto(transferenciaId, 80) || null,
    origemModulo: texto(origemModulo, 60),
    origemId: texto(origemId, 80) || null,
  });

  const existente = await get('SELECT id, payload_hash FROM bancos_movimentacoes WHERE operacao_id = ?', [opId]);
  if (existente) {
    if (existente.payload_hash !== bodyHash) {
      throw new AppError('Operação bancária já utilizada com dados diferentes.', 409);
    }
    return { repetido: true, movimentacaoId: existente.id };
  }

  const movId = crypto.randomUUID();
  const ts = new Date().toISOString();
  await run(
    `INSERT INTO bancos_movimentacoes
     (id, banco_id, tipo, efeito, valor_centavos, data_movimentacao, descricao, forma_pagamento, documento,
      grupo_caixa_id, eh_transferencia_interna, transferencia_id, origem_modulo, origem_id, operacao_id, payload_hash,
      usuario_id, usuario_nome, criado_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      movId,
      bId,
      tipoNorm,
      efeito,
      val,
      data,
      desc,
      texto(formaPagamento, 40) || null,
      texto(documento, 120) || null,
      gCaixaId,
      Number(ehTransferenciaInterna) ? 1 : 0,
      texto(transferenciaId, 80) || null,
      texto(origemModulo, 60) || 'MANUAL',
      texto(origemId, 80) || null,
      opId,
      bodyHash,
      usuario?.id || null,
      usuarioNome(usuario),
      ts,
    ]
  );

  return { repetido: false, movimentacaoId: movId };
}

export async function registrarMovimentacaoBancariaManual(payload, u) {
  const opId = texto(payload?.operacaoId, 120);
  if (!opId) throw new AppError('Identificador de operação obrigatório.', 400);
  const tipo = texto(payload?.tipo, 30).toUpperCase();
  if (tipo !== 'ENTRADA' && tipo !== 'SAIDA') {
    throw new AppError('Para lançamento manual informe tipo ENTRADA ou SAIDA.', 400);
  }
  const valorCentavos = payload?.valorCentavos !== undefined
    ? Number(payload.valorCentavos)
    : converterParaCentavos(payload?.valor, 'Valor');

  return withTransaction(async () => {
    const res = await registrarMovimentacaoBancariaInterna({
      bancoId: payload?.bancoId,
      tipo,
      valorCentavos,
      dataMovimentacao: payload?.dataMovimentacao,
      descricao: payload?.descricao,
      formaPagamento: payload?.formaPagamento,
      documento: payload?.documento,
      grupoCaixaId: payload?.grupoCaixaId,
      ehTransferenciaInterna: 0,
      origemModulo: 'MANUAL',
      operacaoId: opId,
      usuario: u,
    });

    if (!res.repetido) {
      const mov = await get('SELECT * FROM bancos_movimentacoes WHERE id = ?', [res.movimentacaoId]);
      const chaveFluxo = `MOV_MANUAL:${mov.id}`;
      await run(
        `INSERT OR IGNORE INTO fluxo_caixa_lancamentos
         (id, origem_evento_chave, tipo, data_movimento, valor_centavos, descricao, conta_bancaria_id, grupo_caixa_id,
          centro_custo_id, origem_modulo, origem_id, eh_estorno, usuario_id, usuario_nome, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'BANCOS_MANUAL', ?, 0, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          chaveFluxo,
          tipo,
          mov.data_movimentacao,
          mov.valor_centavos,
          mov.descricao,
          mov.banco_id,
          mov.grupo_caixa_id,
          mov.id,
          u?.id || null,
          usuarioNome(u),
          new Date().toISOString(),
        ]
      );
    }
    return res;
  });
}

export async function transferirEntreContasBancarias(payload, u) {
  const opId = texto(payload?.operacaoId, 120);
  if (!opId) throw new AppError('Identificador de operação obrigatório.', 400);
  const bancoOrigemId = texto(payload?.bancoOrigemId, 80);
  const bancoDestinoId = texto(payload?.bancoDestinoId, 80);
  if (!bancoOrigemId || !bancoDestinoId) throw new AppError('Informe conta de origem e conta de destino.', 400);
  if (bancoOrigemId === bancoDestinoId) throw new AppError('Conta de origem e destino devem ser diferentes.', 400);

  const valorCentavos = payload?.valorCentavos !== undefined
    ? Number(payload.valorCentavos)
    : converterParaCentavos(payload?.valor, 'Valor da transferência');
  const dataTransferencia = texto(payload?.dataTransferencia, 10) || new Date().toISOString().slice(0, 10);
  if (!dataValida(dataTransferencia)) throw new AppError('Data da transferência inválida.', 400);
  const descricao = texto(payload?.descricao, 300) || 'Transferência entre contas próprias';
  const observacoes = texto(payload?.observacoes, 1000) || null;

  const bodyHash = hashPayload({ bancoOrigemId, bancoDestinoId, valorCentavos, dataTransferencia, descricao, observacoes });

  return withTransaction(async () => {
    const existente = await get('SELECT id, payload_hash FROM bancos_transferencias WHERE operacao_id = ?', [opId]);
    if (existente) {
      if (existente.payload_hash !== bodyHash) throw new AppError('Operação de transferência já utilizada com dados diferentes.', 409);
      return { repetido: true, transferenciaId: existente.id };
    }

    const origem = await get("SELECT id, COALESCE(NULLIF(TRIM(nome_identificacao), ''), nome_banco) AS nome FROM bancos_cadastrados WHERE id = ?", [bancoOrigemId]);
    const destino = await get("SELECT id, COALESCE(NULLIF(TRIM(nome_identificacao), ''), nome_banco) AS nome FROM bancos_cadastrados WHERE id = ?", [bancoDestinoId]);
    if (!origem) throw new AppError('Conta bancária de origem não encontrada.', 404);
    if (!destino) throw new AppError('Conta bancária de destino não encontrada.', 404);

    const transferenciaId = crypto.randomUUID();
    const ts = new Date().toISOString();
    await run(
      `INSERT INTO bancos_transferencias
       (id, banco_origem_id, banco_destino_id, valor_centavos, data_transferencia, descricao, observacoes,
        operacao_id, payload_hash, usuario_id, usuario_nome, criado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [transferenciaId, bancoOrigemId, bancoDestinoId, valorCentavos, dataTransferencia, descricao, observacoes, opId, bodyHash, u.id, usuarioNome(u), ts]
    );

    await registrarMovimentacaoBancariaInterna({
      bancoId: bancoOrigemId,
      tipo: 'TRANSFERENCIA_SAIDA',
      valorCentavos,
      dataMovimentacao: dataTransferencia,
      descricao: `${descricao} (para ${destino.nome})`,
      ehTransferenciaInterna: 1,
      transferenciaId,
      origemModulo: 'TRANSFERENCIA_BANCARIA',
      origemId: transferenciaId,
      operacaoId: `${opId}#SAIDA`,
      usuario: u,
    });

    await registrarMovimentacaoBancariaInterna({
      bancoId: bancoDestinoId,
      tipo: 'TRANSFERENCIA_ENTRADA',
      valorCentavos,
      dataMovimentacao: dataTransferencia,
      descricao: `${descricao} (de ${origem.nome})`,
      ehTransferenciaInterna: 1,
      transferenciaId,
      origemModulo: 'TRANSFERENCIA_BANCARIA',
      origemId: transferenciaId,
      operacaoId: `${opId}#ENTRADA`,
      usuario: u,
    });

    return { repetido: false, transferenciaId };
  });
}

export async function listarMovimentacoesBancarias(filtros = {}) {
  const where = [];
  const params = [];
  if (filtros.bancoId) { where.push('m.banco_id = ?'); params.push(texto(filtros.bancoId, 80)); }
  if (filtros.tipo) { where.push('m.tipo = ?'); params.push(texto(filtros.tipo, 40).toUpperCase()); }
  if (filtros.dataInicial) { where.push('m.data_movimentacao >= ?'); params.push(texto(filtros.dataInicial, 10)); }
  if (filtros.dataFinal) { where.push('m.data_movimentacao <= ?'); params.push(texto(filtros.dataFinal, 10)); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limite = Math.min(Math.max(Number(filtros.limite) || 200, 1), 1000);

  const movimentacoes = await all(
    `SELECT
       m.*,
       COALESCE(NULLIF(TRIM(b.nome_identificacao), ''), b.nome_banco) AS banco_nome,
       gc.nome AS grupo_caixa_nome
     FROM bancos_movimentacoes m
     JOIN bancos_cadastrados b ON b.id = m.banco_id
     LEFT JOIN grupos_caixa gc ON gc.id = m.grupo_caixa_id
     ${whereSql}
     ORDER BY m.data_movimentacao DESC, m.criado_em DESC
     LIMIT ?`,
    [...params, limite]
  );

  const transferencias = await all(
    `SELECT
       t.*,
       COALESCE(NULLIF(TRIM(bo.nome_identificacao), ''), bo.nome_banco) AS banco_origem_nome,
       COALESCE(NULLIF(TRIM(bd.nome_identificacao), ''), bd.nome_banco) AS banco_destino_nome
     FROM bancos_transferencias t
     JOIN bancos_cadastrados bo ON bo.id = t.banco_origem_id
     JOIN bancos_cadastrados bd ON bd.id = t.banco_destino_id
     ORDER BY t.data_transferencia DESC, t.criado_em DESC
     LIMIT 100`
  );

  return {
    movimentacoes: movimentacoes.map((m) => ({
      ...m,
      ehTransferenciaInterna: Number(m.eh_transferencia_interna) === 1,
      valor: Number(m.valor_centavos || 0) / 100,
    })),
    transferencias: transferencias.map((t) => ({
      ...t,
      valor: Number(t.valor_centavos || 0) / 100,
    })),
  };
}
