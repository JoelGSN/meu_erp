import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { registrarEventoOutbox } from '../core/outbox.js';
import { verificarPeriodoFiscalAberto } from '../fiscal/spedFiscal.js';

const erro = (mensagem, status = 400, codigo = '') => Object.assign(new Error(mensagem), { status, ...(codigo ? { codigo } : {}) });
const texto = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const novoId = () => crypto.randomUUID();
const agora = () => new Date().toISOString();
const hash = (valor) => crypto.createHash('sha256').update(JSON.stringify(valor)).digest('hex');

export function dinheiroCentavos(valor, nome = 'Valor') {
  let s = String(valor ?? '').trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) throw erro(`${nome}: informe um valor válido com até 2 casas decimais.`);
  const [a, b = ''] = s.split('.');
  const n = BigInt(a) * 100n + BigInt((b + '00').slice(0, 2));
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw erro(`${nome} excede o limite permitido.`);
  return Number(n);
}

function dataValida(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s)
    && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
    && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

function usuarioNome(u) {
  return u?.nomeExibicao || u?.username || 'Usuário';
}

async function historico(contaId, event, registroTipo, registroId, antes, depois, justificativa, u) {
  await run(
    `INSERT INTO contas_pagar_historico (id,conta_id,evento,registro_tipo,registro_id,dados_anteriores,dados_novos,justificativa,usuario_id,usuario_nome,criado_em)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [novoId(), contaId, event, registroTipo, registroId || null, antes ? JSON.stringify(antes) : null, depois ? JSON.stringify(depois) : null, justificativa || null, u.id, usuarioNome(u), agora()]
  );
}

function serializarValor(row) {
  return {
    ...row,
    valorOriginal: row.valor_original_centavos / 100,
    valorAtualizado: row.valor_atualizado_centavos / 100,
    valorPago: row.valor_pago_centavos / 100,
    saldoAberto: row.saldo_centavos / 100,
  };
}

const SQL_PARCELA = `SELECT p.*, c.codigo AS conta_codigo, c.id AS conta_id, c.descricao, c.origem, c.fornecedor_id,
  c.favorecido, c.documento_numero, c.documento_origem, c.centro_custo_id, c.categoria_id, c.data_emissao,
  c.data_lancamento, c.situacao_conferencia, c.status AS conta_status,
  f.nome_sistema AS fornecedor, cc.nome AS centro_custo, cat.nome AS categoria,
  (p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos) AS valor_atualizado_centavos,
  COALESCE((SELECT SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END) FROM contas_pagar_pagamentos pg WHERE pg.parcela_id=p.id),0) AS valor_pago_centavos,
  MAX(0,(p.valor_original_centavos + p.juros_centavos + p.multa_centavos - p.desconto_centavos)-COALESCE((SELECT SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END) FROM contas_pagar_pagamentos pg WHERE pg.parcela_id=p.id),0)) AS saldo_centavos
  FROM contas_pagar_parcelas p JOIN contas_pagar c ON c.id=p.conta_id
  LEFT JOIN fornecedores f ON f.id=c.fornecedor_id LEFT JOIN centros_custo cc ON cc.id=c.centro_custo_id LEFT JOIN categorias_despesa cat ON cat.id=c.categoria_id`;

async function obterResumoParcelas(contaId) {
  return all(`${SQL_PARCELA} WHERE p.conta_id=? ORDER BY p.numero`, [contaId]);
}

async function atualizarStatusConta(contaId) {
  const conta = await get('SELECT status FROM contas_pagar WHERE id=?', [contaId]);
  if (!conta || conta.status === 'CANCELADO') return;
  const ps = await obterResumoParcelas(contaId);
  const total = ps.reduce((s, p) => s + p.valor_atualizado_centavos, 0);
  const pago = ps.reduce((s, p) => s + p.valor_pago_centavos, 0);
  const novo = ps.length && pago >= total ? 'PAGO' : pago > 0 ? 'PARCIALMENTE_PAGO' : 'EM_ABERTO';
  await run('UPDATE contas_pagar SET status=?,atualizado_em=? WHERE id=?', [novo, agora(), contaId]);
  for (const p of ps) {
    const status = p.saldo_centavos <= 0 ? 'PAGO' : p.valor_pago_centavos > 0 ? 'PARCIALMENTE_PAGO' : 'EM_ABERTO';
    if (status !== p.status) await run('UPDATE contas_pagar_parcelas SET status=? WHERE id=?', [status, p.id]);
  }
}

async function calcularValorEsperadoRecebimentos(recebimentoIds) {
  let totalCentavos = 0;
  for (const recId of recebimentoIds) {
    const itens = await all(
      `SELECT ri.quantidade_micros AS qtdRec, oi.quantidade_micros AS qtdItem, oi.total_centavos AS totalItem
       FROM recebimentos_compra_itens ri
       JOIN ordens_compra_itens oi ON oi.id = ri.ordem_item_id
       WHERE ri.recebimento_id = ?`,
      [recId]
    );
    for (const it of itens) {
      totalCentavos += Math.round((Number(it.totalItem) * Number(it.qtdRec)) / Number(it.qtdItem || 1));
    }
  }
  return totalCentavos;
}

async function criarContaPagarInterno(payload, u) {
  const operacaoId = texto(payload?.operacaoId, 120);
  if (!operacaoId) throw erro('Identificador de operação obrigatório.');
  await verificarPeriodoFiscalAberto(payload?.dataCompetencia || payload?.dataEmissao || payload?.dataLancamento);
  const origem = String(payload?.origem || 'MANUAL').toUpperCase();
  if (!['MANUAL', 'ORDEM_DE_COMPRA', 'OUTRA_ORIGEM'].includes(origem)) throw erro('Origem de lançamento inválida.');
  const descricao = texto(payload?.descricao, 240);
  if (!descricao) throw erro('Informe a descrição da obrigação.');

  let fornecedorId = texto(payload?.fornecedorId, 80) || null;
  let favorecido = texto(payload?.favorecido, 180) || null;
  let ordemId = texto(payload?.ordemCompraId, 80) || null;
  let centroId = texto(payload?.centroCustoId, 80) || null;
  const condicaoPagamentoId = texto(payload?.condicaoPagamentoId, 80) || null;
  const recebimentoIds = [...new Set([
    ...(Array.isArray(payload?.recebimentoIds) ? payload.recebimentoIds : []),
    ...(payload?.recebimentoId ? [payload.recebimentoId] : []),
  ].map((x) => texto(x, 80)).filter(Boolean))];

  if (condicaoPagamentoId) {
    const cond = await get("SELECT id FROM condicoes_pagamento WHERE id=? AND status='ATIVA'", [condicaoPagamentoId]);
    if (!cond) throw erro('Condição de pagamento inválida ou inativa.', 409);
  }

  let valorEsperadoRecebimentos = null;
  if (recebimentoIds.length > 0) {
    if (!texto(payload?.documentoNumero, 120)) throw erro('Informe o número da Nota Fiscal para reconhecer a obrigação.');
    if (!dataValida(texto(payload?.dataEmissao, 10))) throw erro('Informe a data de emissão da Nota Fiscal.');
    let fornecedorComum = null;
    let ordemComum = null;
    for (const recId of recebimentoIds) {
      const rec = await get(
        `SELECT r.id, r.ordem_id, r.estornado_em, o.fornecedor_id, o.centro_custo_id
         FROM recebimentos_compra r JOIN ordens_compra o ON o.id = r.ordem_id
         WHERE r.id = ? LIMIT 1`,
        [recId]
      );
      if (!rec) throw erro('Recebimento informado não foi encontrado.', 404);
      if (rec.estornado_em) throw erro('Não é possível faturar um recebimento estornado.', 409);
      const jaFaturado = await get(
        `SELECT c.id FROM contas_pagar c
         LEFT JOIN contas_pagar_recebimentos cr ON cr.conta_id = c.id
         WHERE (c.recebimento_id = ? OR cr.recebimento_id = ?) AND c.status <> 'CANCELADO' LIMIT 1`,
        [recId, recId]
      );
      if (jaFaturado) throw erro('Um dos recebimentos selecionados já possui título financeiro ativo.', 409);
      if (!fornecedorComum) fornecedorComum = rec.fornecedor_id;
      else if (fornecedorComum !== rec.fornecedor_id) throw erro('Todos os recebimentos de uma Nota Fiscal devem pertencer ao mesmo fornecedor.', 409);
      if (!ordemComum) ordemComum = rec.ordem_id;
      else if (ordemComum !== rec.ordem_id) ordemComum = 'MULTIPLAS';
      if (!centroId) centroId = rec.centro_custo_id;
    }
    if (fornecedorId && fornecedorId !== fornecedorComum) throw erro('O fornecedor deve ser o mesmo dos recebimentos selecionados.');
    fornecedorId = fornecedorComum;
    if (ordemComum && ordemComum !== 'MULTIPLAS') {
      if (ordemId && ordemId !== ordemComum) throw erro('A Ordem de Compra informada não corresponde aos recebimentos selecionados.');
      ordemId = ordemComum;
    }
    valorEsperadoRecebimentos = await calcularValorEsperadoRecebimentos(recebimentoIds);
  } else if (origem === 'ORDEM_DE_COMPRA') {
    if (!ordemId) throw erro('Selecione a Ordem de Compra documentada.');
    const ordem = await get("SELECT * FROM ordens_compra WHERE id=? AND status IN ('PARCIALMENTE_RECEBIDA','RECEBIDA')", [ordemId]);
    if (!ordem) throw erro('A obrigação só pode ser reconhecida após o primeiro recebimento físico e registro do documento.', 409);
    if (!texto(payload?.documentoNumero, 120)) throw erro('Informe o número do documento fiscal ou financeiro para reconhecer a obrigação.');
    if (fornecedorId && fornecedorId !== ordem.fornecedor_id) throw erro('O fornecedor deve ser o mesmo da Ordem de Compra.');
    fornecedorId = ordem.fornecedor_id;
    centroId = centroId || ordem.centro_custo_id;
    valorEsperadoRecebimentos = Number(ordem.total_centavos);
  } else if (ordemId) {
    throw erro('Somente lançamentos de Ordem de Compra podem ter vínculo com uma Ordem.');
  }

  if (!fornecedorId && !favorecido) throw erro('Selecione um fornecedor ou informe o nome do favorecido.');
  if (fornecedorId) {
    const f = await get('SELECT id, ativo FROM fornecedores WHERE id=?', [fornecedorId]);
    if (!f) throw erro('Fornecedor não encontrado.', 404);
    if (origem !== 'ORDEM_DE_COMPRA' && !recebimentoIds.length && Number(f.ativo) !== 1) {
      throw erro('Fornecedor inativo não pode ser usado em novo título.', 409);
    }
  }
  if (centroId) {
    const cc = await get("SELECT id FROM centros_custo WHERE id=? AND status='ATIVO'", [centroId]);
    if (!cc) throw erro('Centro de custo não encontrado ou inativo.', 409);
  }
  const categoriaId = texto(payload?.categoriaId, 80) || null;
  if (categoriaId && !await get("SELECT id FROM categorias_despesa WHERE id=? AND status='ATIVA'", [categoriaId])) {
    throw erro('Categoria financeira inválida ou inativa.');
  }

  const original = dinheiroCentavos(payload?.valorOriginal, 'Valor original');
  const desconto = dinheiroCentavos(payload?.desconto || '0', 'Desconto');
  const acrescimos = dinheiroCentavos(payload?.acrescimos || '0', 'Acréscimos');
  if (desconto > original) throw erro('O desconto não pode superar o valor original.');
  const reconhecido = dinheiroCentavos(payload?.valorReconhecido ?? ((original - desconto + acrescimos) / 100).toFixed(2), 'Valor reconhecido');
  if (original <= 0 || reconhecido <= 0) throw erro('O valor da obrigação deve ser maior que zero.');

  if (valorEsperadoRecebimentos !== null) {
    const comparado = payload?.valorOrdemComparado !== undefined
      ? dinheiroCentavos(payload.valorOrdemComparado)
      : valorEsperadoRecebimentos;
    if (comparado !== original && !texto(payload?.justificativaDivergencia, 1000)) {
      throw erro('Há divergência entre o valor dos recebimentos/Ordem e o valor da Nota Fiscal. Informe a justificativa da divergência.');
    }
  }

  const parcelas = Array.isArray(payload?.parcelas) && payload.parcelas.length
    ? payload.parcelas
    : [{ vencimento: payload?.vencimento, valor: (reconhecido / 100).toFixed(2) }];
  if (parcelas.length > 120) throw erro('Informe entre 1 e 120 parcelas.');
  const valores = parcelas.map((p, i) => ({
    numero: i + 1,
    vencimento: texto(p.vencimento, 10),
    valor: dinheiroCentavos(p.valor, `Parcela ${i + 1}`),
    juros: dinheiroCentavos(p.juros || '0'),
    multa: dinheiroCentavos(p.multa || '0'),
    desconto: dinheiroCentavos(p.desconto || '0'),
  }));
  if (valores.some((p) => !dataValida(p.vencimento))) throw erro('Informe vencimento válido para cada parcela.');
  if (valores.reduce((s, p) => s + p.valor, 0) !== reconhecido) {
    throw erro('A soma das parcelas deve corresponder ao valor reconhecido, em centavos.');
  }

  const usuarioConferidor =
    String(u?.perfil || '') === 'PROPRIETARIO' ||
    Boolean(u?.flags?.['fiscal.nf.lancar']) ||
    Boolean(u?.flags?.['financeiro.contas_pagar.conferir']);
  const requerConferencia = Boolean(payload?.exigeConferencia) || ((origem === 'ORDEM_DE_COMPRA' || recebimentoIds.length > 0) && !usuarioConferidor);
  const situacaoConferencia = requerConferencia ? 'PENDENTE_CONFERENCIA' : 'CONFERIDO';
  const docNum = texto(payload?.documentoNumero, 120) || null;
  const payloadHash = hash({
    origem, ordemId, recebimentoIds, fornecedorId, descricao, original, desconto, acrescimos, reconhecido, valores, documentoNumero: docNum,
  });

  return withTransaction(async () => {
    const existente = await get('SELECT id, payload_hash FROM contas_pagar WHERE operacao_id=?', [operacaoId]);
    if (existente) {
      if (existente.payload_hash !== payloadHash) throw erro('Identificador de operação já utilizado com dados diferentes.', 409);
      return obterContaPagar(existente.id);
    }

    if (fornecedorId && docNum) {
      const docDuplicado = await get(
        "SELECT id FROM contas_pagar WHERE fornecedor_id=? AND documento_numero=? AND status<>'CANCELADO' LIMIT 1",
        [fornecedorId, docNum]
      );
      if (docDuplicado) throw erro('Já existe um título ativo com este número de documento para este fornecedor.', 409);
    }

    const idConta = novoId();
    const ts = agora();
    const seq = await run('INSERT INTO contas_pagar_codigos (reservado_em) VALUES (?)', [ts]);
    try {
      await run(
        `INSERT INTO contas_pagar
         (id,codigo,operacao_id,payload_hash,fornecedor_id,favorecido,descricao,categoria_id,centro_custo_id,origem,
          ordem_compra_id,recebimento_id,documento_origem,documento_numero,data_emissao,data_competencia,data_lancamento,
          valor_original_centavos,desconto_centavos,acrescimos_centavos,valor_reconhecido_centavos,observacoes,status,
          situacao_conferencia,condicao_pagamento_id,conferido_por,conferido_por_nome,conferido_em,
          criado_por,criado_por_nome,criado_em,atualizado_em)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'EM_ABERTO',?,?,?,?,?,?,?,?,?)`,
        [
          idConta, seq.lastID, operacaoId, payloadHash, fornecedorId, favorecido, descricao, categoriaId, centroId, origem,
          ordemId, recebimentoIds.length === 1 ? recebimentoIds[0] : null,
          texto(payload?.documentoOrigem, 80) || null, docNum,
          texto(payload?.dataEmissao, 10) || null, texto(payload?.dataCompetencia, 10) || null,
          ts.slice(0, 10),
          original, desconto, acrescimos, reconhecido, texto(payload?.observacoes, 2000) || null,
          situacaoConferencia, condicaoPagamentoId,
          situacaoConferencia === 'CONFERIDO' ? u.id : null,
          situacaoConferencia === 'CONFERIDO' ? usuarioNome(u) : null,
          situacaoConferencia === 'CONFERIDO' ? ts : null,
          u.id, usuarioNome(u), ts, ts,
        ]
      );
    } catch (e) {
      if (String(e.code || '').includes('CONSTRAINT')) {
        throw erro('Documento ou obrigação já lançado para este fornecedor/Ordem.', 409);
      }
      throw e;
    }

    for (const recId of recebimentoIds) {
      await run(
        'INSERT INTO contas_pagar_recebimentos (id, conta_id, recebimento_id, criado_em) VALUES (?, ?, ?, ?)',
        [novoId(), idConta, recId, ts]
      );
    }

    const itensPayload = Array.isArray(payload?.itens) ? payload.itens : [];
    for (const item of itensPayload) {
      const descItem = texto(item?.descricaoItem || item?.produto, 240);
      if (!descItem) continue;
      const tipoFluxo = String(item?.tipoFluxo || 'DEBITO').trim().toUpperCase();
      if (!['CREDITO', 'DEBITO'].includes(tipoFluxo)) {
        throw erro('Tipo de fluxo do item deve ser CREDITO ou DEBITO.');
      }
      const itemCentroId = texto(item?.centroCustoId, 80) || centroId || null;
      if (itemCentroId) {
        const ccItem = await get('SELECT id FROM centros_custo WHERE id=?', [itemCentroId]);
        if (!ccItem) throw erro('Centro de custo informado no item não encontrado.', 404);
      }
      const grupoCaixaId = texto(item?.grupoCaixaId, 80) || null;
      if (grupoCaixaId) {
        const gc = await get('SELECT id, tipo FROM grupos_caixa WHERE id=?', [grupoCaixaId]);
        if (!gc) throw erro('Grupo de fluxo de caixa informado no item não encontrado.', 404);
        if (gc.tipo !== tipoFluxo) {
          throw erro(`O grupo de fluxo de caixa selecionado para "${descItem}" não pertence ao tipo ${tipoFluxo}.`);
        }
      }
      const qtdMicros = Number.isFinite(Number(item?.quantidadeMicros))
        ? Math.max(0, Math.round(Number(item.quantidadeMicros)))
        : Math.max(0, Math.round(Number(item?.quantidade || 0) * 1_000_000));
      const unitCentavos = Number.isFinite(Number(item?.valorUnitarioCentavos))
        ? Math.max(0, Math.round(Number(item.valorUnitarioCentavos)))
        : Math.max(0, Math.round(Number(item?.valorUnitario || 0) * 100));
      const subCentavos = Number.isFinite(Number(item?.subtotalCentavos))
        ? Math.max(0, Math.round(Number(item.subtotalCentavos)))
        : Math.round((qtdMicros * unitCentavos) / 1_000_000);
      await run(
        `INSERT INTO contas_pagar_itens
         (id, conta_id, recebimento_id, recebimento_item_id, produto_id, descricao_item,
          quantidade_micros, unidade_medida, valor_unitario_centavos, subtotal_centavos,
          categoria_produto_id, centro_custo_id, tipo_fluxo, grupo_caixa_id, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          novoId(), idConta,
          texto(item?.recebimentoId, 80) || null,
          texto(item?.recebimentoItemId, 80) || null,
          texto(item?.produtoId, 80) || null,
          descItem,
          qtdMicros,
          texto(item?.unidadeMedida || item?.unidade, 20) || null,
          unitCentavos,
          subCentavos,
          texto(item?.categoriaProdutoId, 80) || null,
          itemCentroId,
          tipoFluxo,
          grupoCaixaId,
          ts,
        ]
      );
    }

    for (const p of valores) {
      await run(
        `INSERT INTO contas_pagar_parcelas
         (id,conta_id,numero,total_parcelas,vencimento,valor_original_centavos,juros_centavos,multa_centavos,desconto_centavos,status,criado_em)
         VALUES (?,?,?,?,?,?,?,?,?,'EM_ABERTO',?)`,
        [novoId(), idConta, p.numero, valores.length, p.vencimento, p.valor, p.juros, p.multa, p.desconto, ts]
      );
    }

    await historico(
      idConta, 'TITULO_CRIADO', 'TITULO', idConta, null,
      {
        codigo: `CP${String(seq.lastID).padStart(6, '0')}`,
        origem, ordemId, recebimentoIds, fornecedorId, centroId,
        situacaoConferencia, valorOriginalCentavos: original, valorReconhecidoCentavos: reconhecido, parcelas: valores,
      },
      texto(payload?.justificativaDivergencia, 1000), u
    );
    return obterContaPagar(idConta);
  });
}

export async function conferirContaPagar(idConta, payload = {}, u) {
  return withTransaction(async () => {
    const conta = await get('SELECT * FROM contas_pagar WHERE id=?', [idConta]);
    if (!conta) throw erro('Conta a pagar não encontrada.', 404);
    if (conta.status === 'CANCELADO') throw erro('Título cancelado não pode ser conferido.', 409);
    if (conta.situacao_conferencia === 'CONFERIDO') throw erro('Este título já foi conferido.', 409);

    const parcelas = await obterResumoParcelas(idConta);
    if (!parcelas.length) throw erro('O título não possui parcelas válidas.', 409);
    const somaParcelas = parcelas.reduce((s, p) => s + Number(p.valor_original_centavos), 0);
    if (somaParcelas !== Number(conta.valor_reconhecido_centavos)) {
      throw erro('A soma das parcelas não fecha com o valor reconhecido.', 409);
    }
    if (!conta.fornecedor_id && !conta.favorecido) throw erro('Fornecedor ou favorecido obrigatório para conferência.', 409);
    if (conta.origem === 'ORDEM_DE_COMPRA' && !conta.documento_numero) {
      throw erro('Informe o número do documento fiscal antes de concluir a conferência.', 409);
    }

    const ts = agora();
    const obs = texto(payload?.observacoes, 1000) || null;
    await run(
      `UPDATE contas_pagar
       SET situacao_conferencia='CONFERIDO', conferido_por=?, conferido_por_nome=?, conferido_em=?, conferencia_observacao=?, atualizado_em=?
       WHERE id=?`,
      [u.id, usuarioNome(u), ts, obs, ts, idConta]
    );
    await historico(idConta, 'CONFERENCIA_REALIZADA', 'TITULO', idConta, { situacaoConferencia: conta.situacao_conferencia }, { situacaoConferencia: 'CONFERIDO', observacoes: obs }, obs, u);
    return obterContaPagar(idConta);
  });
}

export async function obterContaPagar(idConta) {
  const conta = await get(
    `SELECT c.*, printf('CP%06d',c.codigo) AS numero, f.nome_sistema AS fornecedor, cc.nome AS centro_custo, cat.nome AS categoria,
       o.codigo AS ordem_codigo, o.origem AS ordem_origem, cp.nome AS condicao_pagamento_nome
     FROM contas_pagar c
     LEFT JOIN fornecedores f ON f.id=c.fornecedor_id
     LEFT JOIN centros_custo cc ON cc.id=c.centro_custo_id
     LEFT JOIN categorias_despesa cat ON cat.id=c.categoria_id
     LEFT JOIN ordens_compra o ON o.id=c.ordem_compra_id
     LEFT JOIN condicoes_pagamento cp ON cp.id=c.condicao_pagamento_id
     WHERE c.id=?`,
    [idConta]
  );
  if (!conta) throw erro('Conta a pagar não encontrada.', 404);
  const parcelas = (await obterResumoParcelas(idConta)).map((p) => ({
    ...serializarValor(p),
    vencida: p.saldo_centavos > 0 && p.vencimento < new Date().toISOString().slice(0, 10),
  }));
  const pagamentos = await all(
    `SELECT pg.*, p.numero AS numero_parcela
     FROM contas_pagar_pagamentos pg JOIN contas_pagar_parcelas p ON p.id=pg.parcela_id
     WHERE p.conta_id=? ORDER BY pg.criado_em DESC`,
    [idConta]
  );
  const recebimentos = await all(
    `SELECT r.id, r.documento_tipo, r.documento_numero, r.data_emissao_nf, r.recebido_em, printf('OC%06d', o.codigo) AS ordem_numero
     FROM contas_pagar_recebimentos cr
     JOIN recebimentos_compra r ON r.id = cr.recebimento_id
     JOIN ordens_compra o ON o.id = r.ordem_id
     WHERE cr.conta_id = ?`,
    [idConta]
  );
  const itens = await all(
    `SELECT ci.*, cc.nome AS centro_custo_nome, cp.nome AS categoria_produto_nome, gc.nome AS grupo_caixa_nome
     FROM contas_pagar_itens ci
     LEFT JOIN centros_custo cc ON cc.id = ci.centro_custo_id
     LEFT JOIN categorias_produtos cp ON cp.id = ci.categoria_produto_id
     LEFT JOIN grupos_caixa gc ON gc.id = ci.grupo_caixa_id
     WHERE ci.conta_id = ?
     ORDER BY ci.criado_em ASC`,
    [idConta]
  );
  const historicoReg = await all('SELECT * FROM contas_pagar_historico WHERE conta_id=? ORDER BY criado_em DESC', [idConta]);
  const saldo = parcelas.reduce((s, p) => s + p.saldoAberto, 0);
  return { ...conta, saldoAberto: saldo, parcelas, pagamentos, recebimentos, itens, historico: historicoReg };
}

export function criarContaPagar(payload, u) {
  return criarContaPagarInterno(payload, u);
}

export async function obterContaPagarPorRecebimento(recebimentoId) {
  const row = await get(
    `SELECT c.id FROM contas_pagar c
     LEFT JOIN contas_pagar_recebimentos cr ON cr.conta_id = c.id
     WHERE (c.recebimento_id=? OR cr.recebimento_id=?) AND c.status<>'CANCELADO' LIMIT 1`,
    [recebimentoId, recebimentoId]
  );
  return row ? obterContaPagar(row.id) : null;
}

export async function listarRecebimentosPendentesNF() {
  const rows = await all(
    `SELECT r.id, r.ordem_id, printf('OC%06d', o.codigo) AS ordem_numero, o.fornecedor_id, f.nome_sistema AS fornecedor,
       o.centro_custo_id, cc.nome AS centro_custo, o.condicao_pagamento_id, o.condicao_pagamento, o.condicao_pagamento_vencimentos_json,
       r.documento_tipo, r.documento_numero, r.data_emissao_nf, r.recebido_em, r.recebido_por_nome
     FROM recebimentos_compra r
     JOIN ordens_compra o ON o.id = r.ordem_id
     JOIN fornecedores f ON f.id = o.fornecedor_id
     JOIN centros_custo cc ON cc.id = o.centro_custo_id
     WHERE r.estornado_em IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM contas_pagar c
         LEFT JOIN contas_pagar_recebimentos cr ON cr.conta_id = c.id
         WHERE (c.recebimento_id = r.id OR cr.recebimento_id = r.id) AND c.status <> 'CANCELADO'
       )
     ORDER BY r.recebido_em DESC`
  );
  return Promise.all(rows.map(async (r) => {
    const valorCentavos = await calcularValorEsperadoRecebimentos([r.id]);
    const itens = await all(
      `SELECT ri.id AS recebimentoItemId, ri.recebimento_id AS recebimentoId, p.id AS produtoId,
         printf('PROD%06d', p.codigo) AS codigoProduto, p.nome AS produto,
         ri.quantidade_micros AS quantidadeMicros,
         CAST(ri.quantidade_micros AS REAL)/1000000 AS quantidade, ri.unidade_medida AS unidade,
         COALESCE(oi.valor_unitario_centavos, 0) AS valorUnitarioCentavos,
         p.categoria_id AS categoriaProdutoId, cp.nome AS categoriaProdutoNome,
         COALESCE(cp.centro_custo_id, o.centro_custo_id) AS centroCustoId
       FROM recebimentos_compra_itens ri
       JOIN produtos p ON p.id = ri.produto_id
       JOIN recebimentos_compra rc ON rc.id = ri.recebimento_id
       JOIN ordens_compra o ON o.id = rc.ordem_id
       LEFT JOIN ordens_compra_itens oi ON oi.id = ri.ordem_item_id
       LEFT JOIN categorias_produtos cp ON cp.id = p.categoria_id
       WHERE ri.recebimento_id = ?`,
      [r.id]
    );
    return { ...r, valorEstimado: valorCentavos / 100, itens };
  }));
}

export async function listarContasPagar(filtros = {}) {
  const statusFiltro = String(filtros.status || '').toUpperCase();
  const incluirCancelados = filtros.incluirCancelados === '1' || statusFiltro === 'CANCELADO';
  const where = incluirCancelados ? [] : ["c.status<>'CANCELADO'"];
  const params = [];

  if (filtros.dataInicial) { where.push('p.vencimento>=?'); params.push(filtros.dataInicial); }
  if (filtros.dataFinal) { where.push('p.vencimento<=?'); params.push(filtros.dataFinal); }
  if (filtros.fornecedorId) { where.push('c.fornecedor_id=?'); params.push(filtros.fornecedorId); }
  if (filtros.centroCustoId) { where.push('c.centro_custo_id=?'); params.push(filtros.centroCustoId); }
  if (filtros.categoriaId) { where.push('c.categoria_id=?'); params.push(filtros.categoriaId); }
  if (filtros.origem) { where.push('c.origem=?'); params.push(filtros.origem); }
  if (filtros.conferencia && ['PENDENTE_CONFERENCIA', 'CONFERIDO'].includes(String(filtros.conferencia).toUpperCase())) {
    where.push('c.situacao_conferencia=?');
    params.push(String(filtros.conferencia).toUpperCase());
  }
  if (filtros.documento) { where.push('c.documento_numero LIKE ?'); params.push(`%${texto(filtros.documento, 80)}%`); }
  if (filtros.nf) {
    where.push(`UPPER(COALESCE(c.documento_origem,'')) LIKE 'NF%' AND c.documento_numero LIKE ?`);
    params.push(`%${texto(filtros.nf, 40).replace(/^NF[-\s]?E?\s*/i, '')}%`);
  }
  if (filtros.q) {
    const t = `%${texto(filtros.q, 100)}%`;
    where.push("(printf('CP%06d',c.codigo) LIKE ? OR c.descricao LIKE ? COLLATE NOCASE OR COALESCE(f.nome_sistema,c.favorecido,'') LIKE ? COLLATE NOCASE OR COALESCE(printf('OC%06d',o.codigo),'') LIKE ? OR (COALESCE(c.documento_origem,'') || ' ' || COALESCE(c.documento_numero,'')) LIKE ? COLLATE NOCASE OR EXISTS (SELECT 1 FROM contas_pagar_recebimentos cpr JOIN recebimentos_compra rc ON rc.id=cpr.recebimento_id WHERE cpr.conta_id=c.id AND (COALESCE(rc.documento_tipo,'') || ' ' || COALESCE(rc.documento_numero,'')) LIKE ? COLLATE NOCASE) OR EXISTS (SELECT 1 FROM recebimentos_compra rc WHERE rc.id=c.recebimento_id AND (COALESCE(rc.documento_tipo,'') || ' ' || COALESCE(rc.documento_numero,'')) LIKE ? COLLATE NOCASE))");
    params.push(t, t, t, t, t, t, t);
  }
  if (statusFiltro === 'CANCELADO') where.push("c.status='CANCELADO'");
  else if (statusFiltro === 'VENCIDO') where.push("c.status<>'CANCELADO' AND p.vencimento<date('now') AND saldo_centavos>0");
  else if (statusFiltro === 'EM_ABERTO') where.push("c.status<>'CANCELADO' AND saldo_centavos>0 AND p.vencimento>=date('now') AND valor_pago_centavos=0");
  else if (statusFiltro === 'PARCIALMENTE_PAGO') where.push("c.status<>'CANCELADO' AND valor_pago_centavos>0 AND saldo_centavos>0");
  else if (statusFiltro === 'PAGO') where.push("c.status<>'CANCELADO' AND saldo_centavos=0");

  const ordemMap = {
    vencimento: 'p.vencimento ASC, c.codigo ASC, p.numero ASC',
    fornecedor: 'COALESCE(f.nome_sistema, c.favorecido, "") COLLATE NOCASE ASC, p.vencimento ASC',
    valor: 'saldo_centavos DESC, p.vencimento ASC',
    lancamento: 'c.data_lancamento DESC, c.codigo DESC, p.numero ASC',
    situacao: 'p.status ASC, p.vencimento ASC',
  };
  const orderBy = ordemMap[String(filtros.ordenarPor || 'vencimento').toLowerCase()] || ordemMap.vencimento;
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = await all(
    `${SQL_PARCELA} LEFT JOIN ordens_compra o ON o.id=c.ordem_compra_id ${whereSql} ORDER BY ${orderBy}`,
    params
  );

  const hoje = new Date().toISOString().slice(0, 10);
  const addDias = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  const em7 = addDias(7);
  const em15 = addDias(15);
  const em30 = addDias(30);
  const inicioMes = `${hoje.slice(0, 7)}-01`;

  const parcelas = rows.map((p) => ({
    ...serializarValor(p),
    numero_nf: numeroNfDoTitulo(p.documento_origem, p.documento_numero),
    situacao: p.conta_status === 'CANCELADO'
      ? 'CANCELADO'
      : p.saldo_centavos <= 0
        ? 'PAGO'
        : p.valor_pago_centavos > 0
          ? 'PARCIALMENTE_PAGO'
          : p.vencimento < hoje
            ? 'VENCIDO'
            : 'EM_ABERTO',
  }));

  const ativas = parcelas.filter((p) => p.situacao !== 'CANCELADO');
  const totalPendente = ativas.reduce((s, p) => s + p.saldoAberto, 0);
  const totalVencido = ativas.filter((p) => p.saldo_centavos > 0 && p.vencimento < hoje).reduce((s, p) => s + p.saldoAberto, 0);
  const totalAVencer = ativas.filter((p) => p.saldo_centavos > 0 && p.vencimento >= hoje).reduce((s, p) => s + p.saldoAberto, 0);
  const totalAVencer7d = ativas.filter((p) => p.saldo_centavos > 0 && p.vencimento >= hoje && p.vencimento <= em7).reduce((s, p) => s + p.saldoAberto, 0);
  const totalAVencer15d = ativas.filter((p) => p.saldo_centavos > 0 && p.vencimento >= hoje && p.vencimento <= em15).reduce((s, p) => s + p.saldoAberto, 0);
  const totalAVencer30d = ativas.filter((p) => p.saldo_centavos > 0 && p.vencimento >= hoje && p.vencimento <= em30).reduce((s, p) => s + p.saldoAberto, 0);
  const totalPago = ativas.reduce((s, p) => s + p.valorPago, 0);

  const pagoMesRow = await get(
    `SELECT COALESCE(SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END), 0) AS total
     FROM contas_pagar_pagamentos pg
     WHERE pg.data_pagamento >= ? AND pg.data_pagamento <= ?`,
    [inicioMes, hoje]
  );

  const titulosEmAberto = new Set(ativas.filter((p) => p.saldo_centavos > 0).map((p) => p.conta_id)).size;
  const parcelasVencidas = ativas.filter((p) => p.saldo_centavos > 0 && p.vencimento < hoje).length;
  const titulosVencidos = new Set(ativas.filter((p) => p.saldo_centavos > 0 && p.vencimento < hoje).map((p) => p.conta_id)).size;
  const pendentesConferencia = new Set(ativas.filter((p) => p.situacao_conferencia === 'PENDENTE_CONFERENCIA').map((p) => p.conta_id)).size;

  const ids = [...new Set(parcelas.map((p) => p.conta_id))];
  const titulos = await Promise.all(ids.map((idConta) => obterCabecalhoConta(idConta)));

  return {
    parcelas,
    titulos,
    resumo: {
      totalEmAberto: totalPendente,
      totalVencido,
      totalAVencer,
      totalAVencer7d,
      totalAVencer15d,
      totalAVencer30d,
      totalPago,
      totalPagoMes: Number(pagoMesRow?.total || 0) / 100,
      quantidadeEmAberto: titulosEmAberto,
      quantidadeVencida: titulosVencidos,
      quantidadeParcelasVencidas: parcelasVencidas,
      quantidadePendenteConferencia: pendentesConferencia,
    },
  };
}

async function obterCabecalhoConta(idConta) {
  return get(
    `SELECT c.id, printf('CP%06d',c.codigo) AS numero, c.descricao, c.documento_numero, c.origem, c.status,
       c.situacao_conferencia, c.data_emissao, c.data_lancamento,
       f.nome_sistema AS fornecedor, c.favorecido, cc.nome AS centro_custo, cat.nome AS categoria,
       c.valor_original_centavos/100.0 AS valor_original
     FROM contas_pagar c
     LEFT JOIN fornecedores f ON f.id=c.fornecedor_id
     LEFT JOIN centros_custo cc ON cc.id=c.centro_custo_id
     LEFT JOIN categorias_despesa cat ON cat.id=c.categoria_id
     WHERE c.id=?`,
    [idConta]
  );
}

async function processarPagamentoParcela({ idConta, idParcela, opId, payload, u }) {
  const valor = dinheiroCentavos(payload?.valor, 'Valor pago');
  if (valor <= 0) throw erro('O pagamento deve ser maior que zero.');
  const forma = texto(payload?.formaPagamento, 40).toUpperCase();
  if (!['PIX', 'TRANSFERENCIA', 'BOLETO', 'CARTAO', 'DINHEIRO', 'DEBITO_AUTOMATICO', 'OUTRO'].includes(forma)) {
    throw erro('Selecione uma forma de pagamento válida.');
  }
  const juros = dinheiroCentavos(payload?.juros || '0', 'Juros');
  const multa = dinheiroCentavos(payload?.multa || '0', 'Multa');
  const desconto = dinheiroCentavos(payload?.desconto || '0', 'Desconto');
  const data = texto(payload?.dataPagamento, 10) || new Date().toISOString().slice(0, 10);
  if (!dataValida(data)) throw erro('Data de pagamento inválida.');

  const contaBancariaId = texto(payload?.contaBancariaId, 80) || null;
  if (contaBancariaId) {
    const banco = await get('SELECT id, ativa FROM bancos_cadastrados WHERE id = ?', [contaBancariaId]);
    if (!banco) throw erro('Conta bancária informada não encontrada.', 404);
    if (Number(banco.ativa) !== 1) throw erro('Conta bancária informada está inativa.', 409);
  }

  const hashPayload = hash({
    idConta, idParcela, valor, forma, data,
    documento: texto(payload?.documento, 120),
    contaBancariaId: contaBancariaId || '',
    juros, multa, desconto,
    observacoes: texto(payload?.observacoes, 1000),
  });

  const antigo = await get('SELECT id, payload_hash FROM contas_pagar_pagamentos WHERE operacao_id=?', [opId]);
  if (antigo) {
    if (antigo.payload_hash !== hashPayload) throw erro('Operação já processada com dados diferentes.', 409);
    return { repetido: true, pagamentoId: antigo.id };
  }

  const parcela = await get(`${SQL_PARCELA} WHERE p.id=? AND c.id=?`, [idParcela, idConta]);
  if (!parcela) throw erro('Parcela não encontrada.', 404);
  if (parcela.conta_status === 'CANCELADO' || parcela.status === 'CANCELADO') throw erro('Título cancelado não pode receber pagamento.', 409);
  if (parcela.situacao_conferencia !== 'CONFERIDO') throw erro('Título pendente de conferência financeira/fiscal não pode ser pago.', 409);

  const saldoComEncargos = Number(parcela.saldo_centavos) + juros + multa - desconto;
  if (saldoComEncargos < 0) throw erro('Desconto não pode superar o saldo da parcela.');
  if (valor > saldoComEncargos) throw erro('O pagamento não pode superar o saldo devido.');

  if (juros > 0 || multa > 0 || desconto > 0) {
    await run(
      'UPDATE contas_pagar_parcelas SET juros_centavos=juros_centavos+?, multa_centavos=multa_centavos+?, desconto_centavos=desconto_centavos+? WHERE id=?',
      [juros, multa, desconto, idParcela]
    );
  }

  const pagamentoId = novoId();
  const ts = agora();
  await run(
    `INSERT INTO contas_pagar_pagamentos
     (id,parcela_id,tipo,pagamento_original_id,operacao_id,payload_hash,data_pagamento,valor_centavos,forma_pagamento,
      conta_bancaria_id,documento,juros_centavos,multa_centavos,desconto_centavos,observacoes,usuario_id,usuario_nome,criado_em)
     VALUES (?,?,'PAGAMENTO',NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      pagamentoId, idParcela, opId, hashPayload, data, valor, forma,
      contaBancariaId, texto(payload?.documento, 120) || null,
      juros, multa, desconto, texto(payload?.observacoes, 1000) || null,
      u.id, usuarioNome(u), ts,
    ]
  );
  await atualizarStatusConta(idConta);
  await historico(idConta, 'PAGAMENTO_REGISTRADO', 'PAGAMENTO', pagamentoId, null, { parcelaId: idParcela, valorCentavos: valor, forma, pagamentoId, dataEfetiva: data, registradoEm: ts }, null, u);

  const contaInfo = await get(
    `SELECT c.codigo, c.favorecido, c.centro_custo_id, f.nome_sistema AS fornecedor_nome,
       (SELECT ci.grupo_caixa_id FROM contas_pagar_itens ci WHERE ci.conta_id=c.id AND ci.grupo_caixa_id IS NOT NULL LIMIT 1) AS grupo_caixa_id
     FROM contas_pagar c
     LEFT JOIN fornecedores f ON f.id=c.fornecedor_id
     WHERE c.id=?`,
    [idConta]
  );
  const numeroTitulo = `CP${String(contaInfo?.codigo || 0).padStart(6, '0')}`;
  await registrarEventoOutbox({
    chaveIdempotencia: `TITULO_PAGO:${pagamentoId}`,
    tipo: 'TITULO_PAGO',
    entidadeTipo: 'CONTA_PAGAR_PAGAMENTO',
    entidadeId: pagamentoId,
    payload: {
      pagamentoId,
      contaId: idConta,
      numeroTitulo,
      parcelaId: idParcela,
      parcelaNumero: parcela.numero,
      valorCentavos: valor,
      dataPagamento: data,
      formaPagamento: forma,
      contaBancariaId,
      documento: texto(payload?.documento, 120) || null,
      grupoCaixaId: contaInfo?.grupo_caixa_id || null,
      centroCustoId: contaInfo?.centro_custo_id || null,
      descricao: `Pagamento ${numeroTitulo} (${contaInfo?.fornecedor_nome || contaInfo?.favorecido || 'Fornecedor'}) - Parcela ${parcela.numero}`,
      usuarioId: u.id,
      usuarioNome: usuarioNome(u),
    },
  });

  return { repetido: false, pagamentoId };
}

export async function registrarPagamento(idConta, idParcela, payload, u) {
  const op = texto(payload?.operacaoId, 120);
  if (!op) throw erro('Identificador de operação obrigatório.');
  return withTransaction(async () => {
    await verificarPeriodoFiscalAberto(payload?.dataPagamento);
    const res = await processarPagamentoParcela({ idConta, idParcela, opId: op, payload, u });
    return { ...res, conta: await obterContaPagar(idConta) };
  });
}

export async function registrarPagamentoEmLote(payload, u) {
  const opBase = texto(payload?.operacaoId, 120);
  if (!opBase) throw erro('Identificador de operação obrigatório.');
  const itens = Array.isArray(payload?.itens) ? payload.itens : [];
  if (!itens.length) throw erro('Selecione ao menos uma parcela para o pagamento em lote.');

  const vistos = new Set();
  for (const item of itens) {
    const pid = texto(item?.parcelaId, 80);
    if (!pid || !texto(item?.contaId, 80)) throw erro('Dados incompletos de parcela no lote.');
    if (vistos.has(pid)) throw erro('Parcela duplicada no pagamento em lote.');
    vistos.add(pid);
  }

  return withTransaction(async () => {
    const resultados = [];
    for (let i = 0; i < itens.length; i += 1) {
      const it = itens[i];
      const opItem = `${opBase}#${it.parcelaId}`;
      const res = await processarPagamentoParcela({
        idConta: texto(it.contaId, 80),
        idParcela: texto(it.parcelaId, 80),
        opId: opItem,
        payload: {
          valor: it.valor,
          juros: it.juros || '0',
          multa: it.multa || '0',
          desconto: it.desconto || '0',
          dataPagamento: payload.dataPagamento,
          formaPagamento: payload.formaPagamento,
          contaBancariaId: payload.contaBancariaId,
          documento: payload.documento,
          observacoes: payload.observacoes,
        },
        u,
      });
      resultados.push({ contaId: it.contaId, parcelaId: it.parcelaId, ...res });
    }
    return {
      quantidade: resultados.length,
      repetido: resultados.every((r) => r.repetido),
      resultados,
    };
  });
}

export async function estornarPagamento(idConta, idPagamento, payload, u) {
  const op = texto(payload?.operacaoId, 120);
  const justificativa = texto(payload?.justificativa, 1000);
  if (!op || !justificativa) throw erro('Informe identificador da operação e justificativa do estorno.');
  return withTransaction(async () => {
    const existente = await get('SELECT id, payload_hash FROM contas_pagar_pagamentos WHERE operacao_id=?', [op]);
    const bodyHash = hash({ idConta, idPagamento, justificativa });
    if (existente) {
      if (existente.payload_hash !== bodyHash) throw erro('Operação já utilizada com dados diferentes.', 409);
      return { repetido: true, conta: await obterContaPagar(idConta) };
    }
    const original = await get(
      `SELECT pg.* FROM contas_pagar_pagamentos pg
       JOIN contas_pagar_parcelas p ON p.id=pg.parcela_id
       WHERE pg.id=? AND p.conta_id=? AND pg.tipo='PAGAMENTO'`,
      [idPagamento, idConta]
    );
    if (!original) throw erro('Pagamento original não encontrado.', 404);
    if (await get("SELECT id FROM contas_pagar_pagamentos WHERE pagamento_original_id=? AND tipo='ESTORNO'", [idPagamento])) {
      throw erro('Este pagamento já foi estornado.', 409);
    }
    const estornoId = novoId();
    const ts = agora();
    await run(
      `INSERT INTO contas_pagar_pagamentos
       (id,parcela_id,tipo,pagamento_original_id,operacao_id,payload_hash,data_pagamento,valor_centavos,forma_pagamento,
        conta_bancaria_id,documento,juros_centavos,multa_centavos,desconto_centavos,observacoes,usuario_id,usuario_nome,criado_em)
       VALUES (?,?,'ESTORNO',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        estornoId, original.parcela_id, idPagamento, op, bodyHash,
        new Date().toISOString().slice(0, 10), original.valor_centavos, original.forma_pagamento,
        original.conta_bancaria_id, original.documento, original.juros_centavos, original.multa_centavos,
        original.desconto_centavos, `Estorno do pagamento ${idPagamento}: ${justificativa}`,
        u.id, usuarioNome(u), ts,
      ]
    );
    await atualizarStatusConta(idConta);
    await historico(idConta, 'PAGAMENTO_ESTORNADO', 'PAGAMENTO', idPagamento, { valorCentavos: original.valor_centavos }, { estornoId, valorCentavos: original.valor_centavos }, justificativa, u);

    const contaInfo = await get(
      `SELECT c.codigo, c.favorecido, c.centro_custo_id, f.nome_sistema AS fornecedor_nome,
         (SELECT ci.grupo_caixa_id FROM contas_pagar_itens ci WHERE ci.conta_id=c.id AND ci.grupo_caixa_id IS NOT NULL LIMIT 1) AS grupo_caixa_id
       FROM contas_pagar c
       LEFT JOIN fornecedores f ON f.id=c.fornecedor_id
       WHERE c.id=?`,
      [idConta]
    );
    const numeroTitulo = `CP${String(contaInfo?.codigo || 0).padStart(6, '0')}`;
    await registrarEventoOutbox({
      chaveIdempotencia: `TITULO_ESTORNADO:${estornoId}`,
      tipo: 'TITULO_ESTORNADO',
      entidadeTipo: 'CONTA_PAGAR_ESTORNO',
      entidadeId: estornoId,
      payload: {
        estornoId,
        pagamentoOriginalId: idPagamento,
        contaId: idConta,
        numeroTitulo,
        parcelaId: original.parcela_id,
        valorCentavos: Number(original.valor_centavos),
        dataEstorno: new Date().toISOString().slice(0, 10),
        formaPagamento: original.forma_pagamento,
        contaBancariaId: original.conta_bancaria_id || null,
        documento: original.documento || null,
        grupoCaixaId: contaInfo?.grupo_caixa_id || null,
        centroCustoId: contaInfo?.centro_custo_id || null,
        descricao: `Estorno pagamento ${numeroTitulo} (${contaInfo?.fornecedor_nome || contaInfo?.favorecido || 'Fornecedor'})`,
        usuarioId: u.id,
        usuarioNome: usuarioNome(u),
      },
    });

    return { repetido: false, estornoId, conta: await obterContaPagar(idConta) };
  });
}

export async function cancelarContaPagar(idConta, justificativa, u) {
  const motivo = texto(justificativa, 1000);
  if (motivo.length < 5) throw erro('Justificativa de cancelamento obrigatória.');
  return withTransaction(async () => {
    const conta = await get('SELECT * FROM contas_pagar WHERE id=?', [idConta]);
    if (!conta) throw erro('Conta a pagar não encontrada.', 404);
    await verificarPeriodoFiscalAberto(conta.data_competencia || conta.data_emissao);
    if (conta.status === 'CANCELADO') throw erro('Conta já cancelada.', 409);
    const pagamento = await get(
      `SELECT COALESCE(SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END),0) AS valor
       FROM contas_pagar_pagamentos pg JOIN contas_pagar_parcelas p ON p.id=pg.parcela_id WHERE p.conta_id=?`,
      [idConta]
    );
    if (Number(pagamento.valor) > 0) throw erro('Estorne ou regularize os pagamentos antes de cancelar a obrigação.', 409);
    const ts = agora();
    await run("UPDATE contas_pagar SET status='CANCELADO', cancelamento_justificativa=?, atualizado_em=? WHERE id=?", [motivo, ts, idConta]);
    await run("UPDATE contas_pagar_parcelas SET status='CANCELADO' WHERE conta_id=?", [idConta]);
    await run('DELETE FROM contas_pagar_recebimentos WHERE conta_id=?', [idConta]);
    await historico(idConta, 'TITULO_CANCELADO', 'TITULO', idConta, conta, { status: 'CANCELADO' }, motivo, u);
    return obterContaPagar(idConta);
  });
}

export async function editarDadosContaPagar(idConta, payload, u) {
  return withTransaction(async () => {
    const conta = await get('SELECT * FROM contas_pagar WHERE id=?', [idConta]);
    if (!conta) throw erro('Conta a pagar não encontrada.', 404);
    await verificarPeriodoFiscalAberto(conta.data_competencia || conta.data_emissao);
    if (conta.status === 'CANCELADO') throw erro('Conta cancelada não pode ser editada.', 409);
    const pagos = await get(
      `SELECT COUNT(*) AS total FROM contas_pagar_pagamentos pg JOIN contas_pagar_parcelas p ON p.id=pg.parcela_id WHERE p.conta_id=?`,
      [idConta]
    );
    const parcelasAtuais = await all('SELECT * FROM contas_pagar_parcelas WHERE conta_id=? ORDER BY numero', [idConta]);
    const campos = {
      descricao: texto(payload?.descricao, 240),
      data_emissao: texto(payload?.dataEmissao, 10) || null,
      data_competencia: texto(payload?.dataCompetencia, 10) || null,
      data_lancamento: texto(payload?.dataLancamento, 10) || conta.data_lancamento,
      documento_numero: texto(payload?.documentoNumero, 120) || null,
      documento_origem: texto(payload?.documentoOrigem, 80) || null,
      observacoes: texto(payload?.observacoes, 2000) || null,
      categoria_id: texto(payload?.categoriaId, 80) || null,
      centro_custo_id: texto(payload?.centroCustoId, 80) || null,
      fornecedor_id: texto(payload?.fornecedorId, 80) || null,
      favorecido: texto(payload?.favorecido, 180) || null,
    };
    if (!campos.descricao) throw erro('Descrição obrigatória.');
    if (conta.origem === 'ORDEM_DE_COMPRA') {
      if (campos.centro_custo_id !== conta.centro_custo_id) throw erro('O centro de custo deste título é herdado da Ordem e não pode ser alterado.');
      if (campos.documento_numero !== conta.documento_numero) throw erro('Número do documento reconhecido não pode ser alterado; faça novo lançamento controlado.');
      if (campos.fornecedor_id !== conta.fornecedor_id) throw erro('O fornecedor deste título é herdado da Ordem e não pode ser alterado.');
    } else if (campos.fornecedor_id) {
      if (!await get('SELECT id FROM fornecedores WHERE id=? AND ativo=1', [campos.fornecedor_id])) throw erro('Fornecedor inválido ou inativo.');
      campos.favorecido = null;
    } else if (!campos.favorecido) {
      throw erro('Selecione um fornecedor ou informe o favorecido.');
    }
    if (campos.categoria_id && !await get("SELECT id FROM categorias_despesa WHERE id=? AND status='ATIVA'", [campos.categoria_id])) {
      throw erro('Categoria inválida.');
    }
    if (campos.centro_custo_id && !await get("SELECT id FROM centros_custo WHERE id=? AND status='ATIVO'", [campos.centro_custo_id])) {
      throw erro('Centro de custo inválido.');
    }

    let original = Number(conta.valor_original_centavos);
    let descontoAtual = Number(conta.desconto_centavos);
    let acrescimosAtual = Number(conta.acrescimos_centavos);
    let reconhecido = Number(conta.valor_reconhecido_centavos);

    if (Number(pagos.total) === 0 && payload?.valorOriginal !== undefined) {
      if (parcelasAtuais.length !== 1) throw erro('O valor original e os ajustes do título só podem ser editados quando há uma parcela.');
      original = dinheiroCentavos(payload.valorOriginal, 'Valor original');
      descontoAtual = dinheiroCentavos(payload.desconto || '0', 'Desconto');
      acrescimosAtual = dinheiroCentavos(payload.acrescimos || '0', 'Acréscimos');
      if (descontoAtual > original) throw erro('Desconto excede o valor.');
      reconhecido = dinheiroCentavos(payload.valorReconhecido ?? ((original - descontoAtual + acrescimosAtual) / 100).toFixed(2));
      if (original <= 0 || reconhecido <= 0) throw erro('O valor da obrigação deve ser maior que zero.');
    } else if (Number(pagos.total) > 0 && payload?.valorOriginal !== undefined) {
      const originalSolicitado = dinheiroCentavos(payload.valorOriginal, 'Valor original');
      const descontoSolicitado = dinheiroCentavos(payload.desconto || '0', 'Desconto');
      const acrescimosSolicitados = dinheiroCentavos(payload.acrescimos || '0', 'Acréscimos');
      const reconhecidoSolicitado = dinheiroCentavos(payload.valorReconhecido ?? ((originalSolicitado - descontoSolicitado + acrescimosSolicitados) / 100).toFixed(2));
      if (originalSolicitado !== original || descontoSolicitado !== descontoAtual || acrescimosSolicitados !== acrescimosAtual || reconhecidoSolicitado !== reconhecido) {
        throw erro('Valores não podem ser alterados depois de registrar pagamentos.', 409);
      }
    }

    let parcelasNovas = parcelasAtuais.map((p) => ({ vencimento: p.vencimento, valor: Number(p.valor_original_centavos) }));
    if (Array.isArray(payload?.parcelas)) {
      if (!payload.parcelas.length || payload.parcelas.length > 120) throw erro('Informe entre 1 e 120 parcelas.');
      parcelasNovas = payload.parcelas.map((p, i) => {
        const vencimento = texto(p?.vencimento, 10);
        if (!dataValida(vencimento)) throw erro(`Informe um vencimento válido para a parcela ${i + 1}.`);
        return { vencimento, valor: dinheiroCentavos(p?.valor, `Parcela ${i + 1}`) };
      });
      if (parcelasNovas.some((p, i) => i > 0 && p.vencimento < parcelasNovas[i - 1].vencimento)) {
        throw erro('Os vencimentos devem estar em ordem crescente.');
      }
      if (parcelasNovas.reduce((s, p) => s + p.valor, 0) !== reconhecido) {
        throw erro('A soma das parcelas deve corresponder ao valor reconhecido, em centavos.');
      }
    } else if (parcelasNovas.length === 1) {
      const vencimento = texto(payload?.vencimento, 10);
      if (vencimento) {
        if (!dataValida(vencimento)) throw erro('Informe um vencimento válido.');
        parcelasNovas[0].vencimento = vencimento;
      }
      if (payload?.valorOriginal !== undefined) parcelasNovas[0].valor = reconhecido;
    }

    const parcelasAlteradas = parcelasNovas.length !== parcelasAtuais.length
      || parcelasNovas.some((p, i) => p.vencimento !== parcelasAtuais[i]?.vencimento || p.valor !== Number(parcelasAtuais[i]?.valor_original_centavos) || parcelasAtuais[i]?.numero !== i + 1 || parcelasAtuais[i]?.total_parcelas !== parcelasNovas.length);
    if (parcelasAlteradas && Number(pagos.total) > 0) {
      throw erro('Vencimentos e valores das parcelas não podem ser alterados depois de registrar pagamentos.', 409);
    }

    const antes = { ...conta, parcelas: parcelasAtuais };
    if (original !== Number(conta.valor_original_centavos) || descontoAtual !== Number(conta.desconto_centavos) || acrescimosAtual !== Number(conta.acrescimos_centavos) || reconhecido !== Number(conta.valor_reconhecido_centavos)) {
      await run(
        'UPDATE contas_pagar SET valor_original_centavos=?,desconto_centavos=?,acrescimos_centavos=?,valor_reconhecido_centavos=? WHERE id=?',
        [original, descontoAtual, acrescimosAtual, reconhecido, idConta]
      );
    }
    if (parcelasAlteradas) {
      const ts = agora();
      for (let i = 0; i < parcelasNovas.length; i += 1) {
        const parcela = parcelasNovas[i];
        const atual = parcelasAtuais[i];
        if (atual) {
          await run('UPDATE contas_pagar_parcelas SET numero=?,total_parcelas=?,vencimento=?,valor_original_centavos=? WHERE id=?', [i + 1, parcelasNovas.length, parcela.vencimento, parcela.valor, atual.id]);
        } else {
          await run(
            `INSERT INTO contas_pagar_parcelas (id,conta_id,numero,total_parcelas,vencimento,valor_original_centavos,juros_centavos,multa_centavos,desconto_centavos,status,criado_em)
             VALUES (?,?,?,?,?,?,0,0,0,'EM_ABERTO',?)`,
            [novoId(), idConta, i + 1, parcelasNovas.length, parcela.vencimento, parcela.valor, ts]
          );
        }
      }
      for (const parcela of parcelasAtuais.slice(parcelasNovas.length)) {
        await run('DELETE FROM contas_pagar_parcelas WHERE id=? AND conta_id=?', [parcela.id, idConta]);
      }
    }
    await run(
      `UPDATE contas_pagar SET descricao=?,fornecedor_id=?,favorecido=?,categoria_id=?,centro_custo_id=?,data_emissao=?,data_competencia=?,data_lancamento=?,documento_origem=?,documento_numero=?,observacoes=?,atualizado_em=? WHERE id=?`,
      [campos.descricao, campos.fornecedor_id, campos.favorecido, campos.categoria_id, campos.centro_custo_id, campos.data_emissao, campos.data_competencia, campos.data_lancamento, campos.documento_origem, campos.documento_numero, campos.observacoes, agora(), idConta]
    );
    const depois = await obterContaPagar(idConta);
    await historico(idConta, 'TITULO_EDITADO', 'TITULO', idConta, antes, depois, texto(payload?.justificativa, 1000), u);
    return depois;
  });
}

export async function listarRelatorioContasPagar(filtros = {}) {
  const tipo = String(filtros.tipo || '').trim().toUpperCase();
  if (!tipo || tipo === 'POR_PERIODO' || tipo === 'VENCIDAS' || tipo === 'A_VENCER') {
    const f = { ...filtros };
    if (tipo === 'VENCIDAS') f.status = 'VENCIDO';
    if (tipo === 'A_VENCER') f.status = 'EM_ABERTO';
    const base = await listarContasPagar(f);
    return { ...base, tipo: tipo || 'POR_PERIODO' };
  }

  if (tipo === 'PAGAMENTOS_REALIZADOS') {
    const where = ["pg.tipo = 'PAGAMENTO'", "NOT EXISTS (SELECT 1 FROM contas_pagar_pagamentos est WHERE est.pagamento_original_id = pg.id AND est.tipo = 'ESTORNO')"];
    const params = [];
    if (filtros.dataInicial) { where.push('pg.data_pagamento >= ?'); params.push(filtros.dataInicial); }
    if (filtros.dataFinal) { where.push('pg.data_pagamento <= ?'); params.push(filtros.dataFinal); }
    if (filtros.fornecedorId) { where.push('c.fornecedor_id = ?'); params.push(filtros.fornecedorId); }
    const rows = await all(
      `SELECT pg.id, printf('CP%06d', c.codigo) AS titulo,
         CASE WHEN UPPER(COALESCE(c.documento_origem,'')) LIKE 'NF%' THEN c.documento_numero END AS numero_nf,
         COALESCE(f.nome_sistema, c.favorecido, '—') AS fornecedor,
         p.numero AS parcela, pg.data_pagamento AS dataEfetiva, pg.criado_em AS registradoEm,
         pg.valor_centavos/100.0 AS valor, pg.forma_pagamento AS forma, pg.documento, pg.usuario_nome AS usuario
       FROM contas_pagar_pagamentos pg
       JOIN contas_pagar_parcelas p ON p.id = pg.parcela_id
       JOIN contas_pagar c ON c.id = p.conta_id
       LEFT JOIN fornecedores f ON f.id = c.fornecedor_id
       WHERE ${where.join(' AND ')}
       ORDER BY pg.data_pagamento DESC, pg.criado_em DESC`,
      params
    );
    return { tipo, linhas: rows, total: rows.reduce((s, r) => s + Number(r.valor || 0), 0) };
  }

  if (tipo === 'HISTORICO_ESTORNOS') {
    const where = ["pg.tipo = 'ESTORNO'"];
    const params = [];
    if (filtros.dataInicial) { where.push('date(pg.criado_em) >= date(?)'); params.push(filtros.dataInicial); }
    if (filtros.dataFinal) { where.push('date(pg.criado_em) <= date(?)'); params.push(filtros.dataFinal); }
    const rows = await all(
      `SELECT pg.id, printf('CP%06d', c.codigo) AS titulo, COALESCE(f.nome_sistema, c.favorecido, '—') AS fornecedor,
         p.numero AS parcela, pg.criado_em AS dataEstorno, pg.valor_centavos/100.0 AS valor,
         pg.observacoes AS justificativa, pg.usuario_nome AS usuario
       FROM contas_pagar_pagamentos pg
       JOIN contas_pagar_parcelas p ON p.id = pg.parcela_id
       JOIN contas_pagar c ON c.id = p.conta_id
       LEFT JOIN fornecedores f ON f.id = c.fornecedor_id
       WHERE ${where.join(' AND ')}
       ORDER BY pg.criado_em DESC`,
      params
    );
    return { tipo, linhas: rows, total: rows.reduce((s, r) => s + Number(r.valor || 0), 0) };
  }

  const agrupamentoMap = {
    DESPESAS_FORNECEDOR: "COALESCE(f.nome_sistema, c.favorecido, 'Sem fornecedor')",
    DESPESAS_CATEGORIA: "COALESCE(cat.nome, 'Sem categoria')",
    DESPESAS_CENTRO_CUSTO: "COALESCE(cc.nome, 'Sem centro de custo')",
    EVOLUCAO_MENSAL: "substr(COALESCE(c.data_competencia, c.data_lancamento), 1, 7)",
  };
  const expr = agrupamentoMap[tipo];
  if (!expr) throw erro('Tipo de relatório inválido.');

  const where = ["c.status <> 'CANCELADO'"];
  const params = [];
  if (filtros.dataInicial) { where.push('COALESCE(c.data_competencia, c.data_lancamento) >= ?'); params.push(filtros.dataInicial); }
  if (filtros.dataFinal) { where.push('COALESCE(c.data_competencia, c.data_lancamento) <= ?'); params.push(filtros.dataFinal); }
  const rows = await all(
    `SELECT ${expr} AS grupo, COUNT(DISTINCT c.id) AS titulos, SUM(c.valor_reconhecido_centavos)/100.0 AS total
     FROM contas_pagar c
     LEFT JOIN fornecedores f ON f.id = c.fornecedor_id
     LEFT JOIN categorias_despesa cat ON cat.id = c.categoria_id
     LEFT JOIN centros_custo cc ON cc.id = c.centro_custo_id
     WHERE ${where.join(' AND ')}
     GROUP BY ${expr}
     ORDER BY ${tipo === 'EVOLUCAO_MENSAL' ? 'grupo DESC' : 'total DESC'}`,
    params
  );
  return { tipo, linhas: rows, total: rows.reduce((s, r) => s + Number(r.total || 0), 0) };
}

export function exportarRelatorioContasPagarCsv(rel) {
  const esc = (v) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
  const linhas = rel?.linhas || rel?.parcelas || [];
  if (!linhas.length) return '\uFEFF"Sem registros"\r\n';
  const moeda = (v) => Number(v || 0).toFixed(2).replace('.', ',');
  const dataBr = (v) => {
    if (v == null || v === '') return '';
    const s = String(v).trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
      const dt = new Date(s);
      if (!Number.isNaN(dt.getTime())) {
        return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(dt).replace(',', '');
      }
    }
    return v;
  };
  const fmt = (row) => {
    const out = {};
    for (const k of ['numero_nf', 'titulo', 'conta_numero', 'numero']) if (k in row) out[k] = row[k] ?? '';
    for (const [k, v] of Object.entries(row)) {
      if (k in out) continue;
      if (k.endsWith('_centavos')) { out[k.slice(0, -'_centavos'.length)] = moeda(Number(v || 0) / 100); continue; }
      if (typeof v === 'number' && ['valor', 'total'].includes(k)) { out[k] = moeda(v); continue; }
      if (v !== null && typeof v === 'object') continue;
      out[k] = dataBr(v);
    }
    return out;
  };
  const linhasFmt = linhas.map(fmt);
  const chaves = Object.keys(linhasFmt[0]);
  const cabecalho = chaves.map(esc).join(';');
  const corpo = linhasFmt.map((row) => chaves.map((k) => esc(row[k])).join(';'));
  return `\uFEFF${[cabecalho, ...corpo].join('\r\n')}`;
}

function numeroNfDoTitulo(documentoOrigem, documentoNumero) {
  return /^NF/i.test(String(documentoOrigem || '')) && documentoNumero ? String(documentoNumero) : null;
}

export async function gerarDespesasRecorrentesMes({ competencia } = {}, u) {
  const comp = texto(competencia, 7) || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(comp)) throw erro('Competência inválida. Use o formato AAAA-MM.');
  const refRow = await get(
    `SELECT substr(data_competencia, 1, 7) AS mes
     FROM contas_pagar
     WHERE origem = 'MANUAL' AND documento_origem = 'FATURA' AND status <> 'CANCELADO'
       AND substr(data_competencia, 1, 7) < ?
     ORDER BY mes DESC LIMIT 1`,
    [comp]
  );
  if (!refRow?.mes) {
    throw erro('Nenhuma despesa recorrente de mês anterior encontrada para copiar.', 409);
  }
  const modelos = await all(
    `SELECT c.*, COALESCE(MIN(p.vencimento), c.data_competencia) AS primeiro_venc
     FROM contas_pagar c
     LEFT JOIN contas_pagar_parcelas p ON p.conta_id = c.id
     WHERE c.origem = 'MANUAL' AND c.documento_origem = 'FATURA' AND c.status <> 'CANCELADO'
       AND substr(c.data_competencia, 1, 7) = ?
     GROUP BY c.id
     ORDER BY c.codigo ASC`,
    [refRow.mes]
  );
  const limparMes = (d) => String(d || '').replace(/\s*\(\d{4}-\d{2}\)\s*$/g, '').trim();
  const existentesRows = await all(
    `SELECT descricao FROM contas_pagar
     WHERE origem = 'MANUAL' AND status <> 'CANCELADO' AND substr(data_competencia, 1, 7) = ?`,
    [comp]
  );
  const existentesSet = new Set(existentesRows.map((r) => limparMes(r.descricao).toLowerCase()));
  const vistasNoModelo = new Set();
  const geradas = [];
  let jaExistentes = 0;

  for (const m of modelos) {
    const baseDesc = limparMes(m.descricao);
    const chave = baseDesc.toLowerCase();
    if (!baseDesc || vistasNoModelo.has(chave)) continue;
    vistasNoModelo.add(chave);
    if (existentesSet.has(chave)) {
      jaExistentes++;
      continue;
    }
    const dia = String(m.primeiro_venc || `${refRow.mes}-10`).slice(8, 10) || '10';
    const dataAlvo = `${comp}-${dia}`;
    const nova = await criarContaPagar({
      operacaoId: `rec-${comp}-${chave.replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`,
      origem: 'MANUAL',
      fornecedorId: m.fornecedor_id || undefined,
      favorecido: m.favorecido || baseDesc,
      categoriaId: m.categoria_id || undefined,
      centroCustoId: m.centro_custo_id || undefined,
      documentoOrigem: 'FATURA',
      documentoNumero: `REC-${comp}-${geradas.length + 1}`,
      descricao: `${baseDesc} (${comp})`,
      dataEmissao: dataAlvo,
      dataCompetencia: `${comp}-01`,
      dataLancamento: new Date().toISOString().slice(0, 10),
      valorOriginal: (Number(m.valor_original_centavos || 0) / 100).toFixed(2),
      desconto: '0.00',
      acrescimos: '0.00',
      valorReconhecido: (Number(m.valor_reconhecido_centavos || m.valor_original_centavos || 0) / 100).toFixed(2),
      parcelas: [{ numero: 1, vencimento: dataAlvo, valor: (Number(m.valor_reconhecido_centavos || m.valor_original_centavos || 0) / 100).toFixed(2) }],
      observacoes: `Gerada automaticamente por recorrência a partir de ${refRow.mes}`,
    }, u);
    geradas.push(nova);
  }
  return { competencia: comp, mesReferencia: refRow.mes, geradas: geradas.length, jaExistentes, contas: geradas };
}

export async function listarOrdensParaReconhecimento() {
  return all(
    `SELECT o.id, printf('OC%06d',o.codigo) AS numero, o.origem, o.fornecedor_id, f.nome_sistema AS fornecedor,
       o.centro_custo_id, c.nome AS centro_custo, o.total_centavos/100.0 AS valor_ordem, o.status,
       o.confirmado_em, o.condicao_pagamento, o.condicao_pagamento_vencimentos_json,
       COALESCE((SELECT SUM(ri.quantidade_micros) FROM recebimentos_compra_itens ri JOIN recebimentos_compra r ON r.id=ri.recebimento_id WHERE r.ordem_id=o.id AND r.estornado_em IS NULL),0)>0 AS possui_recebimento
     FROM ordens_compra o
     JOIN fornecedores f ON f.id=o.fornecedor_id
     JOIN centros_custo c ON c.id=o.centro_custo_id
     WHERE o.status IN ('PARCIALMENTE_RECEBIDA','RECEBIDA')
     ORDER BY o.confirmado_em DESC`
  );
}
