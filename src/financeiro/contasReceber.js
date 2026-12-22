import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { AppError } from '../core/erros.js';
import { registrarEventoOutbox } from '../core/outbox.js';
import { converterParaCentavos } from './bancosMovimentacoes.js';
import { verificarPeriodoFiscalAberto } from '../fiscal/spedFiscal.js';

function erro(mensagem, status = 400) {
  return new AppError(mensagem, status);
}

function texto(v, max = 500) {
  return String(v ?? '').trim().slice(0, max);
}

function novoId() {
  return crypto.randomUUID();
}

function agora() {
  return new Date().toISOString();
}

function hojeIso() {
  return new Date().toISOString().slice(0, 10);
}

function normalizarNumeroNf(v) {
  const s = String(v ?? '').trim().replace(/^NF[-\s]?E?\s*/i, '').replace(/\s+/g, '');
  if (!s) return null;
  if (!/^\d{1,9}$/.test(s)) throw new AppError('Número da NF inválido: informe somente dígitos (até 9).', 400);
  return s.padStart(6, '0');
}

async function validarNfDuplicadaCR(numeroNf, serieNf, ignorarId) {
  if (!numeroNf) return;
  const dup = await get(
    `SELECT printf('CR%06d', codigo) AS numero FROM contas_receber
     WHERE numero_nf = ? AND COALESCE(serie_nf,'') = COALESCE(?, '') AND status <> 'CANCELADO' AND id <> COALESCE(?, '')
     LIMIT 1`,
    [numeroNf, serieNf, ignorarId]
  );
  if (dup) throw new AppError(`NF ${numeroNf}${serieNf ? `/${serieNf}` : ''} já vinculada ao título ${dup.numero}.`, 409);
}

export async function definirNotaFiscalContaReceber(idConta, payload = {}, u) {
  const numeroNf = normalizarNumeroNf(payload?.numeroNf);
  const serieNf = texto(payload?.serieNf, 10) || null;
  return withTransaction(async () => {
    const conta = await get('SELECT id, status FROM contas_receber WHERE id = ?', [texto(idConta, 80)]);
    if (!conta) throw erro('Título não encontrado.', 404);
    if (conta.status === 'CANCELADO') throw erro('Título cancelado não pode receber NF.', 409);
    await validarNfDuplicadaCR(numeroNf, serieNf, conta.id);
    await run('UPDATE contas_receber SET numero_nf = ?, serie_nf = ?, atualizado_em = ? WHERE id = ?', [numeroNf, numeroNf ? serieNf : null, agora(), conta.id]);
    return obterContaReceber(conta.id);
  });
}

function dataValida(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim());
}

function somarDias(iso, dias) {
  const [a, m, d] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d + Number(dias || 0)));
  return dt.toISOString().slice(0, 10);
}

function hash(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function usuarioNome(u) {
  return u?.nomeExibicao || u?.username || 'sistema';
}

function gerarParcelas(valorTotalCentavos, { quantidadeParcelas, primeiroVencimento, intervaloDias, parcelasInformadas }) {
  if (Array.isArray(parcelasInformadas) && parcelasInformadas.length) {
    if (parcelasInformadas.length > 120) throw erro('Máximo de 120 parcelas permitido.');
    const lista = parcelasInformadas.map((p, idx) => {
      const vencimento = texto(p?.vencimento, 10);
      if (!dataValida(vencimento)) throw erro(`Vencimento inválido na parcela ${idx + 1}.`);
      const valorCentavos = p?.valorCentavos !== undefined
        ? Number(p.valorCentavos)
        : converterParaCentavos(p?.valor, `Valor da parcela ${idx + 1}`);
      if (!Number.isSafeInteger(valorCentavos) || valorCentavos <= 0) {
        throw erro(`Valor inválido na parcela ${idx + 1}.`);
      }
      return { numero: idx + 1, vencimento, valorCentavos };
    });
    const soma = lista.reduce((s, p) => s + p.valorCentavos, 0);
    if (soma !== valorTotalCentavos) {
      throw erro('A soma das parcelas deve corresponder exatamente ao valor reconhecido.');
    }
    return lista;
  }

  const qtd = Number(quantidadeParcelas || 1);
  if (!Number.isInteger(qtd) || qtd < 1 || qtd > 120) {
    throw erro('Quantidade de parcelas deve ser entre 1 e 120.');
  }
  const inicio = texto(primeiroVencimento, 10) || hojeIso();
  if (!dataValida(inicio)) throw erro('Data do primeiro vencimento inválida.');
  const passo = Number(intervaloDias ?? 30);
  if (!Number.isInteger(passo) || passo < 0 || passo > 365) {
    throw erro('Intervalo entre parcelas inválido.');
  }

  const base = Math.floor(valorTotalCentavos / qtd);
  const resto = valorTotalCentavos - base * qtd;
  return Array.from({ length: qtd }, (_, i) => ({
    numero: i + 1,
    vencimento: somarDias(inicio, i * passo),
    valorCentavos: base + (i === qtd - 1 ? resto : 0),
  }));
}

async function historico(contaId, evento, registroTipo, registroId, anterior, novo, justificativa, u) {
  await run(
    `INSERT INTO contas_receber_historico
     (id, conta_id, evento, registro_tipo, registro_id, dados_anteriores, dados_novos, justificativa, usuario_id, usuario_nome, criado_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      novoId(),
      contaId,
      evento,
      registroTipo,
      registroId || null,
      anterior ? JSON.stringify(anterior) : null,
      novo ? JSON.stringify(novo) : null,
      justificativa || null,
      u?.id || 'sistema',
      usuarioNome(u),
      agora(),
    ]
  );
}

const SQL_PARCELA_CR = `
  SELECT p.*, c.status AS conta_status,
    COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
              FROM contas_receber_recebimentos r WHERE r.parcela_id=p.id), 0) AS recebido_centavos,
    (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos -
      COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                FROM contas_receber_recebimentos r WHERE r.parcela_id=p.id), 0)
    ) AS saldo_centavos
  FROM contas_receber_parcelas p
  JOIN contas_receber c ON c.id = p.conta_id
`;

async function atualizarStatusContaReceber(contaId) {
  const conta = await get('SELECT * FROM contas_receber WHERE id = ?', [contaId]);
  if (!conta || conta.status === 'CANCELADO') return;

  const parcelas = await all(`${SQL_PARCELA_CR} WHERE p.conta_id = ?`, [contaId]);
  let pagas = 0;
  let parciais = 0;
  for (const p of parcelas) {
    const recebido = Number(p.recebido_centavos || 0);
    const saldo = Number(p.saldo_centavos || 0);
    let st = 'EM_ABERTO';
    if (saldo <= 0) {
      st = 'RECEBIDO';
      pagas += 1;
    } else if (recebido > 0) {
      st = 'PARCIALMENTE_RECEBIDO';
      parciais += 1;
    }
    if (p.status !== st) {
      await run('UPDATE contas_receber_parcelas SET status = ? WHERE id = ?', [st, p.id]);
    }
  }

  let novoStatus = 'EM_ABERTO';
  if (parcelas.length > 0 && pagas === parcelas.length) novoStatus = 'RECEBIDO';
  else if (pagas > 0 || parciais > 0) novoStatus = 'PARCIALMENTE_RECEBIDO';

  await run('UPDATE contas_receber SET status = ?, atualizado_em = ? WHERE id = ?', [novoStatus, agora(), contaId]);
}

export async function obterContaReceber(idConta) {
  const c = await get(
    `SELECT c.*, printf('CR%06d', c.codigo) AS numero,
       cc.nome AS centro_custo_nome,
       gc.nome AS grupo_caixa_nome,
       cp.descricao AS pix_descricao, cp.status AS pix_status
     FROM contas_receber c
     LEFT JOIN centros_custo cc ON cc.id = c.centro_custo_id
     LEFT JOIN grupos_caixa gc ON gc.id = c.grupo_caixa_id
     LEFT JOIN cobrancas_pix cp ON cp.id = c.cobranca_pix_id
     WHERE c.id = ?`,
    [idConta]
  );
  if (!c) throw erro('Título de Contas a Receber não encontrado.', 404);

  const parcelas = await all(`${SQL_PARCELA_CR} WHERE p.conta_id = ? ORDER BY p.numero ASC`, [idConta]);
  const recebimentos = await all(
    `SELECT r.*, p.numero AS parcela_numero,
       COALESCE(NULLIF(TRIM(b.nome_identificacao), ''), b.nome_banco) AS banco_nome
     FROM contas_receber_recebimentos r
     JOIN contas_receber_parcelas p ON p.id = r.parcela_id
     LEFT JOIN bancos_cadastrados b ON b.id = r.conta_bancaria_id
     WHERE p.conta_id = ?
     ORDER BY r.criado_em DESC`,
    [idConta]
  );
  const hist = await all('SELECT * FROM contas_receber_historico WHERE conta_id = ? ORDER BY criado_em DESC', [idConta]);

  const hoje = hojeIso();
  const recebidoCentavos = parcelas.reduce((s, p) => s + Number(p.recebido_centavos || 0), 0);
  const saldoCentavos = parcelas.reduce((s, p) => s + Math.max(0, Number(p.saldo_centavos || 0)), 0);
  const temAtraso = c.status !== 'CANCELADO' && c.status !== 'RECEBIDO'
    && parcelas.some((p) => Number(p.saldo_centavos || 0) > 0 && p.vencimento < hoje);

  return {
    ...c,
    recebido_centavos: recebidoCentavos,
    saldo_centavos: saldoCentavos,
    atrasada: temAtraso,
    status_exibicao: temAtraso ? 'VENCIDO' : c.status,
    parcelas: parcelas.map((p) => ({
      ...p,
      atrasada: c.status !== 'CANCELADO' && Number(p.saldo_centavos || 0) > 0 && p.vencimento < hoje,
    })),
    recebimentos,
    historico: hist,
  };
}

export async function listarContasReceber(filtros = {}) {
  const whereSemStatus = ['1=1'];
  const paramsSemStatus = [];
  if (filtros.titulo) {
    const tit = texto(filtros.titulo, 40).toUpperCase();
    const codNum = Number(tit.replace(/^CR0*/i, ''));
    if (Number.isInteger(codNum) && codNum > 0) {
      whereSemStatus.push("(printf('CR%06d', c.codigo) LIKE ? OR c.codigo = ?)");
      paramsSemStatus.push(`%${tit}%`, codNum);
    } else {
      whereSemStatus.push("printf('CR%06d', c.codigo) LIKE ?");
      paramsSemStatus.push(`%${tit}%`);
    }
  }
  if (filtros.busca) {
    const q = `%${texto(filtros.busca, 120)}%`;
    whereSemStatus.push("(COALESCE(c.numero_nf,'') LIKE ? OR printf('CR%06d', c.codigo) LIKE ? OR c.sacado LIKE ? OR c.descricao LIKE ? OR COALESCE(c.numero_documento,'') LIKE ?)");
    paramsSemStatus.push(q, q, q, q, q);
  }
  if (filtros.nf) {
    whereSemStatus.push("COALESCE(c.numero_nf,'') LIKE ?");
    paramsSemStatus.push(`%${normalizarNumeroNf(filtros.nf) || texto(filtros.nf, 20)}%`);
  }
  if (filtros.origem) {
    whereSemStatus.push('c.origem = ?');
    paramsSemStatus.push(texto(filtros.origem, 40).toUpperCase());
  }
  if (filtros.dataInicial) { whereSemStatus.push('p.vencimento >= ?'); paramsSemStatus.push(texto(filtros.dataInicial, 10)); }
  if (filtros.dataFinal) { whereSemStatus.push('p.vencimento <= ?'); paramsSemStatus.push(texto(filtros.dataFinal, 10)); }

  const where = [...whereSemStatus];
  const params = [...paramsSemStatus];
  const statusFiltro = texto(filtros.status || '', 30).toUpperCase();
  if (statusFiltro && statusFiltro !== 'TODOS' && statusFiltro !== 'VENCIDO') {
    where.push('c.status = ?');
    params.push(statusFiltro);
  }

  const rows = await all(
    `SELECT c.*, printf('CR%06d', c.codigo) AS numero,
       CASE WHEN cl.codigo IS NOT NULL THEN printf('CLI%06d', cl.codigo) ELSE NULL END AS cliente_codigo,
       CASE WHEN cp.codigo IS NOT NULL THEN printf('CP%06d', cp.codigo) ELSE NULL END AS condicao_pagamento_codigo,
       COALESCE(NULLIF(TRIM(c.condicao_pagamento_nome), ''), cp.nome) AS condicao_pagamento_nome,
       cc.nome AS centro_custo_nome, gc.nome AS grupo_caixa_nome,
       COUNT(p.id) AS total_parcelas,
       MIN(CASE WHEN p.status IN ('EM_ABERTO','PARCIALMENTE_RECEBIDO') THEN p.vencimento END) AS proximo_vencimento,
       COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                 FROM contas_receber_recebimentos r JOIN contas_receber_parcelas pp ON pp.id=r.parcela_id WHERE pp.conta_id=c.id), 0) AS recebido_centavos,
       COALESCE(SUM(CASE WHEN c.status='CANCELADO' THEN 0 ELSE (p.valor_original_centavos+p.juros_centavos+p.multa_centavos-p.desconto_centavos) END), 0) AS total_devido_centavos
     FROM contas_receber c
     LEFT JOIN clientes cl ON cl.id = c.cliente_id
     LEFT JOIN condicoes_pagamento cp ON cp.id = c.condicao_pagamento_id
     LEFT JOIN centros_custo cc ON cc.id = c.centro_custo_id
     LEFT JOIN grupos_caixa gc ON gc.id = c.grupo_caixa_id
     LEFT JOIN contas_receber_parcelas p ON p.conta_id = c.id
     WHERE ${where.join(' AND ')}
     GROUP BY c.id
     ORDER BY c.codigo DESC`,
    params
  );

  const hoje = hojeIso();
  const contas = rows
    .map((r) => {
      const recebido = Number(r.recebido_centavos || 0);
      const saldo = r.status === 'CANCELADO' ? 0 : Math.max(0, Number(r.total_devido_centavos || 0) - recebido);
      const vencida = r.status !== 'CANCELADO' && r.status !== 'RECEBIDO' && !!r.proximo_vencimento && r.proximo_vencimento < hoje;
      return {
        ...r,
        recebido_centavos: recebido,
        saldo_centavos: saldo,
        vencida,
        status_exibicao: vencida ? 'VENCIDO' : r.status,
      };
    })
    .filter((r) => (filtros.status === 'VENCIDO' ? r.vencida : true));

  const parcelasVencidasResumo = await all(
    `SELECT p.vencimento,
       (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos -
        COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                  FROM contas_receber_recebimentos r WHERE r.parcela_id=p.id), 0)) AS saldo_centavos
     FROM contas_receber_parcelas p
     JOIN contas_receber c ON c.id = p.conta_id
     WHERE c.status <> 'CANCELADO'`
  );

  const parcelasRows = await all(
    `SELECT p.*, c.codigo, printf('CR%06d', c.codigo) AS conta_numero, c.sacado, c.descricao, c.status AS conta_status,
       COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                 FROM contas_receber_recebimentos r WHERE r.parcela_id=p.id), 0) AS recebido_centavos,
       (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos -
        COALESCE((SELECT SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END)
                  FROM contas_receber_recebimentos r WHERE r.parcela_id=p.id), 0)) AS saldo_centavos
     FROM contas_receber_parcelas p
     JOIN contas_receber c ON c.id = p.conta_id
     WHERE ${whereSemStatus.join(' AND ')}
     ORDER BY p.vencimento ASC, c.codigo ASC, p.numero ASC`,
    paramsSemStatus
  );

  const parcelas = parcelasRows
    .map((r) => {
      const recebido = Number(r.recebido_centavos || 0);
      const devido = Number(r.valor_original_centavos || 0) + Number(r.juros_centavos || 0) + Number(r.multa_centavos || 0) - Number(r.desconto_centavos || 0);
      const saldo = r.conta_status === 'CANCELADO' ? 0 : Math.max(0, Number(r.saldo_centavos || 0));
      const vencida = r.conta_status !== 'CANCELADO' && r.status !== 'RECEBIDO' && saldo > 0 && !!r.vencimento && r.vencimento < hoje;
      return {
        ...r,
        recebido_centavos: recebido,
        valor_devido_centavos: devido,
        saldo_centavos: saldo,
        vencida,
        status_exibicao: r.conta_status === 'CANCELADO' ? 'CANCELADO' : (vencida ? 'VENCIDO' : r.status),
      };
    })
    .filter((r) => {
      if (!statusFiltro || statusFiltro === 'TODOS') return true;
      if (statusFiltro === 'VENCIDO') return r.vencida;
      return r.status_exibicao === statusFiltro;
    });

  const resumo = {
    totalTitulos: contas.length,
    emAbertoCentavos: contas.filter((c) => c.status !== 'CANCELADO').reduce((s, c) => s + Number(c.saldo_centavos || 0), 0),
    vencidoCentavos: parcelasVencidasResumo.filter((p) => Number(p.saldo_centavos || 0) > 0 && p.vencimento < hoje).reduce((s, p) => s + Number(p.saldo_centavos || 0), 0),
    recebidoCentavos: contas.reduce((s, c) => s + Number(c.recebido_centavos || 0), 0),
  };

  return { contas, parcelas, resumo };
}

export async function criarContaReceber(payload, u) {
  const opId = texto(payload?.operacaoId, 120);
  if (!opId) throw erro('Identificador de operação obrigatório.');
  await verificarPeriodoFiscalAberto(payload?.dataCompetencia || payload?.dataEmissao);

  const origem = texto(payload?.origem, 40).toUpperCase() || 'MANUAL';
  if (!['MANUAL', 'COBRANCA_PIX', 'PEDIDO_VENDA', 'OUTRA_ORIGEM'].includes(origem)) {
    throw erro('Origem de lançamento inválida.');
  }

  const sacado = texto(payload?.sacado, 200);
  if (sacado.length < 2) throw erro('Informe o nome do pagador/sacado.');
  const descricao = texto(payload?.descricao, 300);
  if (descricao.length < 3) throw erro('Informe a descrição do título.');

  const dataEmissao = texto(payload?.dataEmissao, 10) || hojeIso();
  const dataCompetencia = texto(payload?.dataCompetencia, 10) || `${dataEmissao.slice(0, 7)}-01`;
  const dataLancamento = hojeIso();
  if (!dataValida(dataEmissao) || !dataValida(dataCompetencia)) throw erro('Datas inválidas.');

  const valorOriginal = payload?.valorOriginalCentavos !== undefined
    ? Number(payload.valorOriginalCentavos)
    : converterParaCentavos(payload?.valorOriginal, 'Valor original');
  const desconto = payload?.descontoCentavos !== undefined
    ? Number(payload.descontoCentavos)
    : converterParaCentavos(payload?.desconto || '0', 'Desconto', { permitirZero: true });
  const acrescimo = payload?.acrescimoCentavos !== undefined
    ? Number(payload.acrescimoCentavos)
    : converterParaCentavos(payload?.acrescimo || '0', 'Acréscimo', { permitirZero: true });

  const valorReconhecido = valorOriginal - desconto + acrescimo;
  if (!Number.isSafeInteger(valorReconhecido) || valorReconhecido <= 0) {
    throw erro('Valor líquido a receber deve ser maior que zero.');
  }

  const parcelas = gerarParcelas(valorReconhecido, {
    quantidadeParcelas: payload?.quantidadeParcelas || 1,
    primeiroVencimento: payload?.primeiroVencimento || dataEmissao,
    intervaloDias: payload?.intervaloDias ?? 30,
    parcelasInformadas: payload?.parcelas,
  });

  const cobrancaPixId = texto(payload?.cobrancaPixId, 80) || null;
  const pedidoVendaId = texto(payload?.pedidoVendaId, 80) || null;
  const centroCustoId = texto(payload?.centroCustoId, 80) || null;
  const grupoCaixaId = texto(payload?.grupoCaixaId, 80) || null;
  const documentoOrigem = texto(payload?.documentoOrigem, 40) || null;
  const numeroDocumento = texto(payload?.numeroDocumento, 80) || null;
  const numeroNf = normalizarNumeroNf(payload?.numeroNf);
  const serieNf = texto(payload?.serieNf, 10) || null;
  const observacoes = texto(payload?.observacoes, 1000) || null;

  const bodyHash = hash({
    origem, sacado, cobrancaPixId, pedidoVendaId, documentoOrigem, numeroDocumento,
    centroCustoId, grupoCaixaId, descricao, dataEmissao, dataCompetencia,
    valorOriginal, desconto, acrescimo, parcelas,
    ...(numeroNf ? { numeroNf, serieNf } : {}),
  });

  return withTransaction(async () => {
    const existente = await get('SELECT id, payload_hash FROM contas_receber WHERE operacao_criacao_id = ?', [opId]);
    if (existente) {
      if (existente.payload_hash !== bodyHash) throw erro('Operação já utilizada com dados diferentes.', 409);
      return obterContaReceber(existente.id);
    }

    if (cobrancaPixId) {
      const pix = await get('SELECT id FROM cobrancas_pix WHERE id = ?', [cobrancaPixId]);
      if (!pix) throw erro('Cobrança Pix informada não encontrada.', 404);
      const dupPix = await get("SELECT id FROM contas_receber WHERE cobranca_pix_id = ? AND status <> 'CANCELADO'", [cobrancaPixId]);
      if (dupPix) throw erro('Esta cobrança Pix já possui título ativo em Contas a Receber.', 409);
    }
    if (pedidoVendaId) {
      const ped = await get('SELECT id FROM pedidos_venda WHERE id = ?', [pedidoVendaId]);
      if (!ped) throw erro('Pedido de venda informado não encontrado.', 404);
      const dupPed = await get("SELECT id FROM contas_receber WHERE pedido_venda_id = ? AND status <> 'CANCELADO'", [pedidoVendaId]);
      if (dupPed) throw erro('Este pedido de venda já possui título ativo em Contas a Receber.', 409);
    }
    if (centroCustoId && !(await get('SELECT id FROM centros_custo WHERE id = ?', [centroCustoId]))) {
      throw erro('Centro de custo não encontrado.', 404);
    }
    if (grupoCaixaId && !(await get('SELECT id FROM grupos_caixa WHERE id = ?', [grupoCaixaId]))) {
      throw erro('Grupo de caixa não encontrado.', 404);
    }
    await validarNfDuplicadaCR(numeroNf, serieNf, null);

    const ts = agora();
    const codRes = await run('INSERT INTO contas_receber_codigos (reservado_em) VALUES (?)', [ts]);
    const codigo = codRes.lastID;
    const idConta = novoId();

    await run(
      `INSERT INTO contas_receber
       (id, codigo, operacao_criacao_id, payload_hash, origem, cliente_id, sacado, cobranca_pix_id, pedido_venda_id,
        documento_origem, numero_documento, numero_nf, serie_nf, centro_custo_id, grupo_caixa_id, condicao_pagamento_id, condicao_pagamento_nome,
        descricao, data_emissao, data_competencia, data_lancamento, valor_original_centavos, desconto_centavos,
        acrescimo_centavos, valor_reconhecido_centavos, status, observacoes, usuario_id, usuario_nome, criado_em, atualizado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'EM_ABERTO', ?, ?, ?, ?, ?)`,
      [
        idConta, codigo, opId, bodyHash, origem, texto(payload?.clienteId, 80) || null, sacado, cobrancaPixId, pedidoVendaId,
        documentoOrigem, numeroDocumento, numeroNf, serieNf, centroCustoId, grupoCaixaId,
        texto(payload?.condicaoPagamentoId, 80) || null, texto(payload?.condicaoPagamentoNome, 120) || null,
        descricao, dataEmissao, dataCompetencia, dataLancamento,
        valorOriginal, desconto, acrescimo, valorReconhecido, observacoes,
        u.id, usuarioNome(u), ts, ts,
      ]
    );

    for (const p of parcelas) {
      await run(
        `INSERT INTO contas_receber_parcelas
         (id, conta_id, numero, total_parcelas, vencimento, valor_original_centavos, juros_centavos, multa_centavos, desconto_centavos, status, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 'EM_ABERTO', ?)`,
        [novoId(), idConta, p.numero, parcelas.length, p.vencimento, p.valorCentavos, ts]
      );
    }

    await historico(idConta, 'TITULO_CRIADO', 'CONTA_RECEBER', idConta, null, {
      numero: `CR${String(codigo).padStart(6, '0')}`,
      sacado,
      valorReconhecidoCentavos: valorReconhecido,
      parcelas: parcelas.length,
    }, null, u);

    return obterContaReceber(idConta);
  });
}

async function processarRecebimentoParcela({ idConta, idParcela, opId, payload, u }) {
  const valor = payload?.valorCentavos !== undefined
    ? Number(payload.valorCentavos)
    : converterParaCentavos(payload?.valor, 'Valor recebido');
  const forma = texto(payload?.formaPagamento, 30).toUpperCase() || 'PIX';
  if (!['PIX', 'TRANSFERENCIA', 'BOLETO', 'CARTAO', 'DINHEIRO', 'OUTRO'].includes(forma)) {
    throw erro('Forma de recebimento inválida.');
  }
  const juros = payload?.jurosCentavos !== undefined
    ? Number(payload.jurosCentavos)
    : converterParaCentavos(payload?.juros || '0', 'Juros', { permitirZero: true });
  const multa = payload?.multaCentavos !== undefined
    ? Number(payload.multaCentavos)
    : converterParaCentavos(payload?.multa || '0', 'Multa', { permitirZero: true });
  const desconto = payload?.descontoCentavos !== undefined
    ? Number(payload.descontoCentavos)
    : converterParaCentavos(payload?.desconto || '0', 'Desconto', { permitirZero: true });

  const data = texto(payload?.dataRecebimento, 10) || hojeIso();
  if (!dataValida(data)) throw erro('Data de recebimento inválida.');

  const contaBancariaId = texto(payload?.contaBancariaId, 80) || null;
  if (contaBancariaId) {
    const banco = await get('SELECT id, ativa FROM bancos_cadastrados WHERE id = ?', [contaBancariaId]);
    if (!banco) throw erro('Conta bancária de destino não encontrada.', 404);
    if (Number(banco.ativa) !== 1) throw erro('Conta bancária de destino está inativa.', 409);
  }

  const bodyHash = hash({
    idConta, idParcela, valor, forma, data, contaBancariaId,
    documento: texto(payload?.documento, 120), juros, multa, desconto,
    observacoes: texto(payload?.observacoes, 1000),
  });

  const antigo = await get('SELECT id, payload_hash FROM contas_receber_recebimentos WHERE operacao_id = ?', [opId]);
  if (antigo) {
    if (antigo.payload_hash !== bodyHash) throw erro('Operação já processada com dados diferentes.', 409);
    return { repetido: true, recebimentoId: antigo.id };
  }

  const parcela = await get(`${SQL_PARCELA_CR} WHERE p.id = ? AND c.id = ?`, [idParcela, idConta]);
  if (!parcela) throw erro('Parcela não encontrada.', 404);
  if (parcela.conta_status === 'CANCELADO' || parcela.status === 'CANCELADO') {
    throw erro('Título cancelado não pode receber baixa.', 409);
  }

  const saldoComEncargos = Number(parcela.saldo_centavos) + juros + multa - desconto;
  if (saldoComEncargos < 0) throw erro('Desconto não pode superar o saldo da parcela.');
  if (valor > saldoComEncargos) throw erro('O valor recebido não pode superar o saldo da parcela.');

  if (juros > 0 || multa > 0 || desconto > 0) {
    await run(
      'UPDATE contas_receber_parcelas SET juros_centavos=juros_centavos+?, multa_centavos=multa_centavos+?, desconto_centavos=desconto_centavos+? WHERE id=?',
      [juros, multa, desconto, idParcela]
    );
  }

  const recebimentoId = novoId();
  const ts = agora();
  await run(
    `INSERT INTO contas_receber_recebimentos
     (id, parcela_id, tipo, recebimento_original_id, operacao_id, payload_hash, data_recebimento, valor_centavos,
      forma_pagamento, conta_bancaria_id, documento, juros_centavos, multa_centavos, desconto_centavos, observacoes,
      usuario_id, usuario_nome, criado_em)
     VALUES (?, ?, 'RECEBIMENTO', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      recebimentoId, idParcela, opId, bodyHash, data, valor, forma, contaBancariaId,
      texto(payload?.documento, 120) || null, juros, multa, desconto,
      texto(payload?.observacoes, 1000) || null, u.id, usuarioNome(u), ts,
    ]
  );

  await atualizarStatusContaReceber(idConta);

  const contaInfo = await get(
    "SELECT codigo, sacado, descricao, centro_custo_id, grupo_caixa_id FROM contas_receber WHERE id = ?",
    [idConta]
  );

  await historico(idConta, 'RECEBIMENTO_REGISTRADO', 'RECEBIMENTO', recebimentoId, null, {
    parcelaId: idParcela,
    valorCentavos: valor,
    forma,
    dataEfetiva: data,
    contaBancariaId,
  }, null, u);

  await registrarEventoOutbox({
    chaveIdempotencia: `RECEBIMENTO_EFETIVADO:${recebimentoId}`,
    tipo: 'RECEBIMENTO_EFETIVADO',
    entidadeTipo: 'CONTA_RECEBER_RECEBIMENTO',
    entidadeId: recebimentoId,
    payload: {
      recebimentoId,
      contaId: idConta,
      numeroTitulo: `CR${String(contaInfo.codigo).padStart(6, '0')}`,
      parcelaId: idParcela,
      parcelaNumero: parcela.numero,
      valorCentavos: valor,
      dataRecebimento: data,
      formaPagamento: forma,
      contaBancariaId,
      documento: texto(payload?.documento, 120) || null,
      grupoCaixaId: contaInfo.grupo_caixa_id || null,
      centroCustoId: contaInfo.centro_custo_id || null,
      descricao: `Recebimento CR${String(contaInfo.codigo).padStart(6, '0')} (${contaInfo.sacado}) - Parcela ${parcela.numero}`,
      usuarioId: u.id,
      usuarioNome: usuarioNome(u),
    },
  });

  return { repetido: false, recebimentoId };
}

export async function registrarRecebimento(idConta, idParcela, payload, u) {
  const op = texto(payload?.operacaoId, 120);
  if (!op) throw erro('Identificador de operação obrigatório.');
  return withTransaction(async () => {
    await verificarPeriodoFiscalAberto(payload?.dataRecebimento);
    const res = await processarRecebimentoParcela({ idConta, idParcela, opId: op, payload, u });
    return { ...res, conta: await obterContaReceber(idConta) };
  });
}

export async function estornarRecebimento(idConta, idRecebimento, payload, u) {
  const op = texto(payload?.operacaoId, 120);
  const justificativa = texto(payload?.justificativa, 1000);
  if (!op || !justificativa) throw erro('Informe identificador da operação e justificativa do estorno.');

  return withTransaction(async () => {
    const existente = await get('SELECT id, payload_hash FROM contas_receber_recebimentos WHERE operacao_id = ?', [op]);
    const bodyHash = hash({ idConta, idRecebimento, justificativa });
    if (existente) {
      if (existente.payload_hash !== bodyHash) throw erro('Operação já utilizada com dados diferentes.', 409);
      return { repetido: true, conta: await obterContaReceber(idConta) };
    }

    const original = await get(
      `SELECT r.*, p.numero AS parcela_numero, c.codigo, c.sacado, c.centro_custo_id, c.grupo_caixa_id
       FROM contas_receber_recebimentos r
       JOIN contas_receber_parcelas p ON p.id = r.parcela_id
       JOIN contas_receber c ON c.id = p.conta_id
       WHERE r.id = ? AND p.conta_id = ? AND r.tipo = 'RECEBIMENTO'`,
      [idRecebimento, idConta]
    );
    if (!original) throw erro('Recebimento original não encontrado.', 404);
    if (await get("SELECT id FROM contas_receber_recebimentos WHERE recebimento_original_id = ? AND tipo = 'ESTORNO'", [idRecebimento])) {
      throw erro('Este recebimento já foi estornado.', 409);
    }

    const estornoId = novoId();
    const ts = agora();
    const dataEstorno = hojeIso();
    await run(
      `INSERT INTO contas_receber_recebimentos
       (id, parcela_id, tipo, recebimento_original_id, operacao_id, payload_hash, data_recebimento, valor_centavos,
        forma_pagamento, conta_bancaria_id, documento, juros_centavos, multa_centavos, desconto_centavos, observacoes,
        usuario_id, usuario_nome, criado_em)
       VALUES (?, ?, 'ESTORNO', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        estornoId, original.parcela_id, idRecebimento, op, bodyHash, dataEstorno,
        original.valor_centavos, original.forma_pagamento, original.conta_bancaria_id, original.documento,
        original.juros_centavos, original.multa_centavos, original.desconto_centavos,
        `Estorno do recebimento ${idRecebimento}: ${justificativa}`,
        u.id, usuarioNome(u), ts,
      ]
    );

    await atualizarStatusContaReceber(idConta);
    await historico(idConta, 'RECEBIMENTO_ESTORNADO', 'RECEBIMENTO', idRecebimento,
      { valorCentavos: original.valor_centavos },
      { estornoId, valorCentavos: original.valor_centavos },
      justificativa, u);

    await registrarEventoOutbox({
      chaveIdempotencia: `RECEBIMENTO_ESTORNADO:${estornoId}`,
      tipo: 'RECEBIMENTO_ESTORNADO',
      entidadeTipo: 'CONTA_RECEBER_ESTORNO',
      entidadeId: estornoId,
      payload: {
        estornoId,
        recebimentoOriginalId: idRecebimento,
        contaId: idConta,
        numeroTitulo: `CR${String(original.codigo).padStart(6, '0')}`,
        parcelaId: original.parcela_id,
        parcelaNumero: original.parcela_numero,
        valorCentavos: Number(original.valor_centavos),
        dataEstorno,
        formaPagamento: original.forma_pagamento,
        contaBancariaId: original.conta_bancaria_id || null,
        grupoCaixaId: original.grupo_caixa_id || null,
        centroCustoId: original.centro_custo_id || null,
        descricao: `Estorno recebimento CR${String(original.codigo).padStart(6, '0')} (${original.sacado})`,
        usuarioId: u.id,
        usuarioNome: usuarioNome(u),
      },
    });

    return { repetido: false, estornoId, conta: await obterContaReceber(idConta) };
  });
}

export async function cancelarContaReceber(idConta, justificativa, u) {
  const motivo = texto(justificativa, 1000);
  if (motivo.length < 5) throw erro('Justificativa de cancelamento obrigatória.');
  return withTransaction(async () => {
    const conta = await get('SELECT * FROM contas_receber WHERE id = ?', [idConta]);
    if (!conta) throw erro('Título não encontrado.', 404);
    await verificarPeriodoFiscalAberto(conta.data_competencia || conta.data_emissao);
    if (conta.status === 'CANCELADO') throw erro('Título já cancelado.', 409);

    if (conta.pedido_venda_id) {
      const ped = await get('SELECT id, status, conta_receber_id FROM pedidos_venda WHERE id = ?', [conta.pedido_venda_id]);
      if (!ped) {
        throw erro('Pedido de venda vinculado ao título não encontrado; cancelamento direto bloqueado.', 409);
      }
      if (ped.conta_receber_id && ped.conta_receber_id !== conta.id) {
        throw erro('Divergência no vínculo bidirecional entre pedido e título financeiro.', 409);
      }
      if (ped.status === 'FATURADO') {
        throw erro('Título vinculado a pedido de venda faturado não pode ser cancelado diretamente.', 409);
      }
    }

    const liquido = await get(
      `SELECT COALESCE(SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END), 0) AS valor
       FROM contas_receber_recebimentos r JOIN contas_receber_parcelas p ON p.id=r.parcela_id WHERE p.conta_id=?`,
      [idConta]
    );
    if (Number(liquido?.valor || 0) > 0) {
      throw erro('Estorne os recebimentos antes de cancelar o título.', 409);
    }

    const ts = agora();
    await run("UPDATE contas_receber SET status='CANCELADO', cancelamento_justificativa=?, atualizado_em=? WHERE id=?", [motivo, ts, idConta]);
    await run("UPDATE contas_receber_parcelas SET status='CANCELADO' WHERE conta_id=?", [idConta]);
    await historico(idConta, 'TITULO_CANCELADO', 'CONTA_RECEBER', idConta, { status: conta.status }, { status: 'CANCELADO' }, motivo, u);
    return obterContaReceber(idConta);
  });
}

function separarDescricaoDocumentoCR(descricao, numeroDocumento) {
  const descOriginal = texto(descricao, 500);
  let doc = texto(numeroDocumento, 120);
  let descLimpa = descOriginal;

  if (doc) {
    const escaped = doc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const reDoc = new RegExp(`(?:\\s*[-:|]?\\s*)${escaped}\\s*$`, 'i');
    if (reDoc.test(descLimpa)) {
      descLimpa = descLimpa.replace(reDoc, '').trim();
    }
  }

  const m = descLimpa.match(/^(.*?)\s*(?:[-:|]\s*)?\b((?:PDV|PV|NF|NFE|CR|CP|OC|OS)\d{3,}[A-Z0-9-]*)\s*$/i);
  if (m) {
    if (!doc) doc = m[2].toUpperCase();
    descLimpa = m[1].trim();
  }

  return {
    descricao: descLimpa || descOriginal,
    numero_documento: doc || null,
  };
}

export async function listarRelatorioContasReceber(filtros = {}) {
  const tipo = texto(filtros.tipo, 40).toUpperCase() || 'EM_ABERTO';
  if (tipo === 'EM_ABERTO' || tipo === 'VENCIDAS' || tipo === 'RECEBIDAS') {
    const f = { ...filtros };
    if (tipo === 'VENCIDAS') f.status = 'VENCIDO';
    if (tipo === 'EM_ABERTO') f.status = 'EM_ABERTO';
    if (tipo === 'RECEBIDAS') f.status = 'RECEBIDO';
    const base = await listarContasReceber(f);
    const linhas = base.contas.map((c) => {
      const sep = separarDescricaoDocumentoCR(c.descricao, c.numero_documento);
      return { ...c, descricao: sep.descricao, numero_documento: sep.numero_documento };
    });
    return { tipo, linhas, total: linhas.reduce((s, c) => s + Number(c.valor_reconhecido_centavos || 0) / 100, 0) };
  }

  if (tipo === 'RECEBIMENTOS_PERIODO') {
    const where = ["r.tipo = 'RECEBIMENTO'", "NOT EXISTS (SELECT 1 FROM contas_receber_recebimentos est WHERE est.recebimento_original_id = r.id AND est.tipo = 'ESTORNO')"];
    const params = [];
    if (filtros.dataInicial) { where.push('r.data_recebimento >= ?'); params.push(texto(filtros.dataInicial, 10)); }
    if (filtros.dataFinal) { where.push('r.data_recebimento <= ?'); params.push(texto(filtros.dataFinal, 10)); }
    if (filtros.busca) {
      const qb = `%${texto(filtros.busca, 120)}%`;
      where.push("(COALESCE(c.numero_nf,'') LIKE ? OR printf('CR%06d', c.codigo) LIKE ? OR c.sacado LIKE ? OR c.descricao LIKE ? OR COALESCE(c.numero_documento,'') LIKE ?)");
      params.push(qb, qb, qb, qb, qb);
    }
    const rows = await all(
      `SELECT r.id, printf('CR%06d', c.codigo) AS titulo, c.numero_nf, c.serie_nf,
         CASE WHEN cl.codigo IS NOT NULL THEN printf('CLI%06d', cl.codigo) ELSE NULL END AS cliente_codigo,
         c.sacado, c.descricao, c.numero_documento, p.numero AS parcela,
         r.data_recebimento AS dataEfetiva, r.valor_centavos / 100.0 AS valor,
         r.forma_pagamento AS forma, r.usuario_nome AS usuario
       FROM contas_receber_recebimentos r
       JOIN contas_receber_parcelas p ON p.id = r.parcela_id
       JOIN contas_receber c ON c.id = p.conta_id
       LEFT JOIN clientes cl ON cl.id = c.cliente_id
       WHERE ${where.join(' AND ')}
       ORDER BY r.data_recebimento DESC`,
      params
    );
    const linhas = rows.map((r) => {
      const sep = separarDescricaoDocumentoCR(r.descricao, r.numero_documento);
      return { ...r, descricao: sep.descricao, numero_documento: sep.numero_documento };
    });
    return { tipo, linhas, total: linhas.reduce((s, r) => s + Number(r.valor || 0), 0) };
  }

  throw erro('Tipo de relatório inválido.');
}

export function exportarRelatorioContasReceberCsv(rel) {
  const esc = (v) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
  const fmtMoedaCsv = (v) => Number(v || 0).toFixed(2).replace('.', ',');
  const fmtDataBrCsv = (v) => {
    if (v == null || v === '') return '';
    const s = String(v).trim();
    const mDate = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (mDate) return `${mDate[3]}/${mDate[2]}/${mDate[1]}`;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
      const dt = new Date(s);
      if (!Number.isNaN(dt.getTime())) {
        return new Intl.DateTimeFormat('pt-BR', {
          timeZone: 'America/Sao_Paulo',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        }).format(dt).replace(',', '');
      }
    }
    return v;
  };
  const linhas = rel?.linhas || [];
  if (!linhas.length) return '\uFEFF"Sem registros"\r\n';

  const formatarLinhaCsv = (row) => {
    const out = {};
    for (const [k, val] of Object.entries(row)) {
      if (k === 'cliente_id') {
        out.cliente_codigo = row.cliente_codigo || '';
        continue;
      }
      if (k === 'cliente_codigo') {
        if (!('cliente_codigo' in out)) out.cliente_codigo = val || '';
        continue;
      }
      if (k === 'condicao_pagamento_id') {
        out.condicao_pagamento_codigo = row.condicao_pagamento_codigo || '';
        continue;
      }
      if (k === 'condicao_pagamento_codigo') {
        if (!('condicao_pagamento_codigo' in out)) out.condicao_pagamento_codigo = val || '';
        continue;
      }
      if (k === 'sacado') {
        out.cliente = val ?? '';
        continue;
      }
      if (k.endsWith('_centavos')) {
        const novoNome = k.slice(0, -'_centavos'.length);
        out[novoNome] = fmtMoedaCsv(Number(val || 0) / 100);
        continue;
      }
      if (k === 'valor') {
        out.valor = fmtMoedaCsv(val);
        continue;
      }
      out[k] = fmtDataBrCsv(val);
    }
    return out;
  };

  const linhasFmt = linhas.map(formatarLinhaCsv).map((row) => {
    const prioridade = ['numero_nf', 'serie_nf', 'numero', 'titulo'];
    const ordenado = {};
    for (const k of prioridade) if (k in row) ordenado[k] = row[k];
    for (const [k, v] of Object.entries(row)) if (!(k in ordenado)) ordenado[k] = v;
    return ordenado;
  });
  const chaves = Object.keys(linhasFmt[0]);
  const cabecalho = chaves.map(esc).join(';');
  const corpo = linhasFmt.map((row) => chaves.map((k) => esc(row[k])).join(';'));
  return `\uFEFF${[cabecalho, ...corpo].join('\r\n')}`;
}

async function registrarDivergenciaPix({
  pixId,
  contaReceberId = null,
  bancoId = null,
  motivo,
  detalhes,
  valorPixCentavos = null,
  valorTituloSaldoCentavos = null,
}) {
  const ts = agora();
  const existente = await get(
    "SELECT id FROM pix_sincronizacao_divergencias WHERE cobranca_pix_id = ? AND status = 'PENDENTE' LIMIT 1",
    [pixId]
  );
  if (existente) {
    await run(
      `UPDATE pix_sincronizacao_divergencias
       SET conta_receber_id = ?, banco_id = ?, motivo = ?, detalhes = ?,
           valor_pix_centavos = ?, valor_titulo_saldo_centavos = ?,
           tentativas = COALESCE(tentativas, 1) + 1,
           ultima_tentativa_em = ?, resultado_ultima_tentativa = ?, atualizado_em = ?
       WHERE id = ?`,
      [contaReceberId, bancoId, motivo, detalhes, valorPixCentavos, valorTituloSaldoCentavos, ts, `DIVERGENTE:${motivo}`, ts, existente.id]
    );
    return existente.id;
  }
  const id = novoId();
  await run(
    `INSERT INTO pix_sincronizacao_divergencias
     (id, cobranca_pix_id, conta_receber_id, banco_id, motivo, detalhes, valor_pix_centavos, valor_titulo_saldo_centavos,
      status, tentativas, ultima_tentativa_em, resultado_ultima_tentativa, criado_em, atualizado_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDENTE', 1, ?, ?, ?, ?)`,
    [id, pixId, contaReceberId, bancoId, motivo, detalhes, valorPixCentavos, valorTituloSaldoCentavos, ts, `DIVERGENTE:${motivo}`, ts, ts]
  );
  return id;
}

export async function sincronizarCobrancaPixConfirmada({
  cobrancaPixId,
  bancoId = null,
  valorReais = 0,
  descricao = '',
  cobrarDe = '',
  confirmadoEm = null,
} = {}) {
  const pixId = texto(cobrancaPixId, 80);
  if (!pixId) throw erro('ID da cobrança Pix obrigatório para sincronização.');

  const valorCentavos = Math.round(Number(valorReais || 0) * 100);
  if (!Number.isSafeInteger(valorCentavos) || valorCentavos <= 0) {
    throw erro('Valor da cobrança Pix inválido para reconhecimento financeiro.');
  }

  const dataConf = String(confirmadoEm || '').slice(0, 10);
  const dataEfetiva = dataValida(dataConf) ? dataConf : hojeIso();
  const usuarioSistema = { id: 'sistema-pix', username: 'sistema-pix', nomeExibicao: 'Integração Pix' };

  return withTransaction(async () => {
    const bancoIdLimpo = texto(bancoId, 80) || null;
    const banco = bancoIdLimpo
      ? await get('SELECT id, ativa FROM bancos_cadastrados WHERE id = ?', [bancoIdLimpo])
      : null;
    if (!banco || Number(banco.ativa) !== 1) {
      await registrarDivergenciaPix({
        pixId,
        bancoId: bancoIdLimpo,
        motivo: !banco ? 'CONTA_BANCARIA_AUSENTE_OU_INVALIDA' : 'CONTA_BANCARIA_INATIVA',
        detalhes: !banco
          ? 'Cobrança Pix confirmada sem conta bancária válida cadastrada.'
          : 'Cobrança Pix confirmada vinculada a conta bancária inativa.',
        valorPixCentavos: valorCentavos,
      });
      return {
        sincronizado: false,
        divergencia: true,
        motivo: !banco ? 'CONTA_BANCARIA_AUSENTE_OU_INVALIDA' : 'CONTA_BANCARIA_INATIVA',
        contaId: null,
        recebimentoId: null,
      };
    }

    const opRec = `PIX_CR_REC:${pixId}`;
    const jaPorOp = await get('SELECT id, parcela_id FROM contas_receber_recebimentos WHERE operacao_id = ?', [opRec]);
    if (jaPorOp) {
      const pExist = await get('SELECT conta_id FROM contas_receber_parcelas WHERE id = ?', [jaPorOp.parcela_id]);
      return { sincronizado: true, repetido: true, divergencia: false, contaId: pExist?.conta_id || null, recebimentoId: jaPorOp.id };
    }

    let conta = await get(
      "SELECT id, status FROM contas_receber WHERE cobranca_pix_id = ? AND status <> 'CANCELADO' LIMIT 1",
      [pixId]
    );

    if (!conta) {
      const cancelada = await get(
        "SELECT id FROM contas_receber WHERE cobranca_pix_id = ? AND status = 'CANCELADO' ORDER BY criado_em DESC LIMIT 1",
        [pixId]
      );
      if (cancelada) {
        await registrarDivergenciaPix({
          pixId,
          contaReceberId: cancelada.id,
          bancoId: banco.id,
          motivo: 'TITULO_CANCELADO',
          detalhes: 'O título vinculado a esta cobrança Pix encontra-se cancelado.',
          valorPixCentavos: valorCentavos,
          valorTituloSaldoCentavos: 0,
        });
        return { sincronizado: false, divergencia: true, motivo: 'TITULO_CANCELADO', contaId: cancelada.id, recebimentoId: null };
      }

      const ts = agora();
      const opTitulo = `PIX_CR_TITULO:${pixId}`;
      const existenteOp = await get('SELECT id, status FROM contas_receber WHERE operacao_criacao_id = ?', [opTitulo]);
      if (existenteOp) {
        conta = existenteOp;
      } else {
        const sacado = texto(cobrarDe, 200) || 'Pagador Pix';
        const desc = texto(descricao, 300) || `Recebimento Pix ${pixId}`;
        const bodyHash = hash({ origem: 'COBRANCA_PIX', pixId, sacado, desc, valorCentavos, dataEfetiva });
        const codRes = await run('INSERT INTO contas_receber_codigos (reservado_em) VALUES (?)', [ts]);
        const idConta = novoId();
        await run(
          `INSERT INTO contas_receber
           (id, codigo, operacao_criacao_id, payload_hash, origem, cliente_id, sacado, cobranca_pix_id,
            documento_origem, numero_documento, centro_custo_id, grupo_caixa_id, condicao_pagamento_id, condicao_pagamento_nome,
            descricao, data_emissao, data_competencia, data_lancamento, valor_original_centavos, desconto_centavos,
            acrescimo_centavos, valor_reconhecido_centavos, status, observacoes, usuario_id, usuario_nome, criado_em, atualizado_em)
           VALUES (?, ?, ?, ?, 'COBRANCA_PIX', NULL, ?, ?, 'PIX', ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, 0, 0, ?, 'EM_ABERTO', ?, ?, ?, ?, ?)`,
          [
            idConta, codRes.lastID, opTitulo, bodyHash, sacado, pixId, pixId, desc,
            dataEfetiva, `${dataEfetiva.slice(0, 7)}-01`, hojeIso(),
            valorCentavos, valorCentavos, 'Gerado automaticamente pela confirmação Pix.',
            usuarioSistema.id, usuarioSistema.nomeExibicao, ts, ts,
          ]
        );
        await run(
          `INSERT INTO contas_receber_parcelas
           (id, conta_id, numero, total_parcelas, vencimento, valor_original_centavos, juros_centavos, multa_centavos, desconto_centavos, status, criado_em)
           VALUES (?, ?, 1, 1, ?, ?, 0, 0, 0, 'EM_ABERTO', ?)`,
          [novoId(), idConta, dataEfetiva, valorCentavos, ts]
        );
        await historico(idConta, 'TITULO_CRIADO_PIX', 'CONTA_RECEBER', idConta, null, { cobrancaPixId: pixId, valorCentavos }, null, usuarioSistema);
        conta = { id: idConta, status: 'EM_ABERTO' };
      }
    }

    const parcelas = await all(`${SQL_PARCELA_CR} WHERE p.conta_id = ? ORDER BY p.numero ASC`, [conta.id]);
    const saldoTotalCentavos = parcelas.reduce((s, p) => s + Math.max(0, Number(p.saldo_centavos || 0)), 0);

    if (saldoTotalCentavos <= 0 || conta.status === 'RECEBIDO') {
      const totaisRec = await get(
        `SELECT
           COALESCE(SUM(CASE WHEN r.tipo='RECEBIMENTO' THEN r.valor_centavos ELSE -r.valor_centavos END), 0) AS total_recebido_centavos,
           MAX(CASE WHEN r.operacao_id = ? THEN 1 ELSE 0 END) AS possui_pix_auto
         FROM contas_receber_recebimentos r
         JOIN contas_receber_parcelas p ON p.id = r.parcela_id
         WHERE p.conta_id = ?`,
        [opRec, conta.id]
      );
      const totalRecebidoCentavos = Number(totaisRec?.total_recebido_centavos || 0);
      if (totalRecebidoCentavos !== valorCentavos) {
        await registrarDivergenciaPix({
          pixId,
          contaReceberId: conta.id,
          bancoId: banco.id,
          motivo: 'BAIXA_MANUAL_VALOR_DIVERGENTE',
          detalhes: `Título já liquidado por ${totalRecebidoCentavos} centavos, diferente do Pix confirmado (${valorCentavos} centavos).`,
          valorPixCentavos: valorCentavos,
          valorTituloSaldoCentavos: totalRecebidoCentavos,
        });
        return {
          sincronizado: false,
          divergencia: true,
          motivo: 'BAIXA_MANUAL_VALOR_DIVERGENTE',
          contaId: conta.id,
          recebimentoId: null,
        };
      }
      const resolucaoTipo = Number(totaisRec?.possui_pix_auto || 0) === 1 ? 'AUTOMATICA' : 'MANUAL_COMPATIVEL';
      const tsRes = agora();
      await run(
        `UPDATE pix_sincronizacao_divergencias
         SET status = 'RESOLVIDA', resolucao_tipo = ?, ultima_tentativa_em = ?,
             resultado_ultima_tentativa = ?, atualizado_em = ?
         WHERE cobranca_pix_id = ? AND status = 'PENDENTE'`,
        [
          resolucaoTipo,
          tsRes,
          resolucaoTipo === 'MANUAL_COMPATIVEL' ? 'Regularizado manualmente pelo valor integral do Pix.' : 'Resolvido automaticamente.',
          tsRes,
          pixId,
        ]
      );
      return { sincronizado: true, repetido: true, divergencia: false, resolucaoTipo, contaId: conta.id, recebimentoId: null };
    }

    const parcelasEmAberto = parcelas.filter((p) => Number(p.saldo_centavos || 0) > 0);
    if (parcelas.length > 1 && parcelasEmAberto.length !== 1) {
      await registrarDivergenciaPix({
        pixId,
        contaReceberId: conta.id,
        bancoId: banco.id,
        motivo: 'PARCELAMENTO_INCOMPATIVEL',
        detalhes: `Título possui ${parcelas.length} parcelas (${parcelasEmAberto.length} em aberto) sem associação específica à parcela.`,
        valorPixCentavos: valorCentavos,
        valorTituloSaldoCentavos: saldoTotalCentavos,
      });
      return { sincronizado: false, divergencia: true, motivo: 'PARCELAMENTO_INCOMPATIVEL', contaId: conta.id, recebimentoId: null };
    }

    const parcelaAlvo = parcelasEmAberto[0];
    const saldoAlvo = Number(parcelaAlvo.saldo_centavos || 0);
    if (valorCentavos !== saldoAlvo) {
      await registrarDivergenciaPix({
        pixId,
        contaReceberId: conta.id,
        bancoId: banco.id,
        motivo: 'VALOR_DIVERGENTE',
        detalhes: `Valor confirmado no Pix (${valorCentavos} centavos) difere do saldo devido (${saldoAlvo} centavos).`,
        valorPixCentavos: valorCentavos,
        valorTituloSaldoCentavos: saldoAlvo,
      });
      return { sincronizado: false, divergencia: true, motivo: 'VALOR_DIVERGENTE', contaId: conta.id, recebimentoId: null };
    }

    const res = await processarRecebimentoParcela({
      idConta: conta.id,
      idParcela: parcelaAlvo.id,
      opId: opRec,
      payload: {
        valorCentavos,
        formaPagamento: 'PIX',
        dataRecebimento: dataEfetiva,
        contaBancariaId: banco.id,
        documento: pixId,
        observacoes: 'Baixa automática por confirmação Pix.',
      },
      u: usuarioSistema,
    });
    const tsRes = agora();
    await run(
      `UPDATE pix_sincronizacao_divergencias
       SET status = 'RESOLVIDA', resolucao_tipo = 'AUTOMATICA', ultima_tentativa_em = ?,
           resultado_ultima_tentativa = 'Baixa automática efetivada com sucesso.', atualizado_em = ?
       WHERE cobranca_pix_id = ? AND status = 'PENDENTE'`,
      [tsRes, tsRes, pixId]
    );
    return { sincronizado: true, repetido: res.repetido, divergencia: false, contaId: conta.id, recebimentoId: res.recebimentoId };
  });
}

export async function listarDivergenciasPix(filtros = {}) {
  const where = ['1=1'];
  const params = [];
  if (filtros.status && filtros.status !== 'TODOS') {
    where.push('d.status = ?');
    params.push(texto(filtros.status, 30).toUpperCase());
  }
  if (filtros.dataInicial) {
    where.push('date(d.criado_em) >= date(?)');
    params.push(texto(filtros.dataInicial, 10));
  }
  if (filtros.dataFinal) {
    where.push('date(d.criado_em) <= date(?)');
    params.push(texto(filtros.dataFinal, 10));
  }
  const divergencias = await all(
    `SELECT d.*,
       cp.valor AS pix_valor, cp.descricao AS pix_descricao, cp.cobrar_de AS pix_cobrar_de,
       cp.status_confirmacao_financeira AS pix_confirmacao, cp.concluido_em AS pix_concluido_em,
       CASE WHEN cr.id IS NOT NULL THEN printf('CR%06d', cr.codigo) ELSE NULL END AS numero_titulo,
       cr.status AS titulo_status,
       COALESCE(NULLIF(TRIM(b.nome_identificacao), ''), b.nome_banco) AS banco_nome
     FROM pix_sincronizacao_divergencias d
     JOIN cobrancas_pix cp ON cp.id = d.cobranca_pix_id
     LEFT JOIN contas_receber cr ON cr.id = d.conta_receber_id
     LEFT JOIN bancos_cadastrados b ON b.id = COALESCE(d.banco_id, cp.banco_id)
     WHERE ${where.join(' AND ')}
     ORDER BY CASE WHEN d.status = 'PENDENTE' THEN 0 ELSE 1 END, d.atualizado_em DESC`,
    params
  );
  return { divergencias };
}

export async function reprocessarDivergenciaPix(idDivergencia, u) {
  const id = texto(idDivergencia, 80);
  if (!id) throw erro('ID da divergência obrigatório.');

  return withTransaction(async () => {
    const div = await get('SELECT * FROM pix_sincronizacao_divergencias WHERE id = ?', [id]);
    if (!div) throw erro('Divergência Pix não encontrada.', 404);
    if (String(div.status || '').toUpperCase() === 'RESOLVIDA') {
      throw erro('Esta divergência Pix já foi resolvida e não pode ser reprocessada.', 409);
    }

    const cobranca = await get('SELECT * FROM cobrancas_pix WHERE id = ?', [div.cobranca_pix_id]);
    if (!cobranca) throw erro('Cobrança Pix vinculada não encontrada.', 404);
    if (String(cobranca.status_confirmacao_financeira || '').toUpperCase() !== 'CONFIRMADO') {
      throw erro('Cobrança Pix não possui confirmação bancária válida para efetivação.', 409);
    }

    const resultado = await sincronizarCobrancaPixConfirmada({
      cobrancaPixId: cobranca.id,
      bancoId: cobranca.banco_id,
      valorReais: cobranca.valor,
      descricao: cobranca.descricao || '',
      cobrarDe: cobranca.cobrar_de || '',
      confirmadoEm: cobranca.concluido_em || cobranca.confirmado_em || cobranca.atualizado_em,
    });

    if (resultado.contaId) {
      await historico(
        resultado.contaId,
        'DIVERGENCIA_PIX_REPROCESSADA',
        'PIX_DIVERGENCIA',
        id,
        null,
        { cobrancaPixId: cobranca.id, resultado },
        null,
        u
      );
    }

    const atualizada = await get('SELECT * FROM pix_sincronizacao_divergencias WHERE id = ?', [id]);
    return { resultado, divergencia: atualizada };
  });
}
