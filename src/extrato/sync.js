/*
  ============================================================
  ARQUIVO: src/sync.js
  ============================================================
  PARA QUE SERVE?
  - Sincronizar dados da Pluggy (Banco Inter) com o SQLite local.
  - Salvar contas e transações sem duplicar (upsert por ID).
  - Listar contas/transações com filtros para a API.

  REGRAS IMPORTANTES:
  - BANK: valor + entra/crédito, valor - sai/débito.
  - CREDIT: valor + compra/gasto na fatura, valor - pagamento/estorno.
  - Não expor segredos. Só usar IDs e dados necessários.
*/

import { run, get, all } from '../core/db.js';
import {
  buscarContasBancoInterNoPluggy,
  buscarTodasTransacoesBancoInter,
  normalizarIdContaBancoInter,
  ehUuidValido,
} from './pluggy.js';
import {
  BANCO_INTER_CONFIG,
  obterIdsContasBancoInter,
} from '../config/bancoInterConfig.js';
import {
  obterCredenciaisBancoPorItemId,
  obterCredenciaisBancoPadrao,
} from '../pix/cadastrosPixBancos.js';

function criarErroSyncBancoInter(mensagem, status = 400, detalhesPublicos = null) {
  const erro = new Error(mensagem);
  erro.status = status;
  if (Array.isArray(detalhesPublicos) && detalhesPublicos.length > 0) {
    erro.detalhesPublicos = detalhesPublicos;
  }
  return erro;
}

function validarPeriodoSync(dateFrom, dateTo) {
  const isoFrom = converterParaIso(dateFrom, false);
  const isoTo = converterParaIso(dateTo, true);

  if (dateFrom && !isoFrom) {
    throw criarErroSyncBancoInter('Parâmetro dateFrom inválido. Use o formato YYYY-MM-DD.');
  }
  if (dateTo && !isoTo) {
    throw criarErroSyncBancoInter('Parâmetro dateTo inválido. Use o formato YYYY-MM-DD.');
  }
  if (isoFrom && isoTo && new Date(isoFrom).getTime() > new Date(isoTo).getTime()) {
    throw criarErroSyncBancoInter('Período inválido: dateFrom não pode ser maior que dateTo.');
  }

  return { isoFrom, isoTo };
}

/*
  FUNÇÃO: converterParaIso
  - Converte datas para formato ISO.
  - Se receber "YYYY-MM-DD", permite escolher início do dia ou fim do dia.
  - fimDoDia=true é importante para filtro "Até" incluir o dia inteiro.
*/
function converterParaIso(valor, fimDoDia = false) {
  if (!valor) return null;

  // Se vier só data (sem hora), montamos manualmente início/fim do dia em UTC.
  if (typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor)) {
    return fimDoDia ? `${valor}T23:59:59.999Z` : `${valor}T00:00:00.000Z`;
  }

  // Tenta converter Date/string de data completa para ISO.
  const data = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(data.getTime())) return null;

  return data.toISOString();
}

/*
  FUNÇÃO: obterLimiteContaBancoInter
  - Lê limite do cartão dentro de creditData.
  - Se não existir, retorna null.
*/
function obterLimiteContaBancoInter(conta, chave) {
  const dadosCartao = conta?.creditData;
  if (!dadosCartao) return null;

  const valor = dadosCartao[chave];
  return typeof valor === 'number' ? valor : valor == null ? null : Number(valor);
}

/*
  FUNÇÃO: normalizarContaBancoInter
  - Converte o objeto da Pluggy para o formato da tabela "contas".
  - Isso facilita salvar no SQLite com colunas fixas.
*/
function normalizarContaBancoInter(contaPluggy, itemId) {
  return {
    id: String(contaPluggy.id),
    item_id: String(itemId),
    tipo: contaPluggy.type ?? null,
    subtipo: contaPluggy.subtype ?? null,
    nome: contaPluggy.name ?? contaPluggy.marketingName ?? null,
    numero: contaPluggy.number ?? null,
    saldo: contaPluggy.balance == null ? null : Number(contaPluggy.balance),
    limite_disponivel: obterLimiteContaBancoInter(contaPluggy, 'availableCreditLimit'),
    limite_total: obterLimiteContaBancoInter(contaPluggy, 'creditLimit'),
    atualizado_em: new Date().toISOString(),
  };
}

/*
  FUNÇÃO: normalizarTransacaoBancoInter
  - Converte transação da Pluggy para o formato da tabela "transacoes".
  - Guarda dados_brutos_json para auditoria/debug.
*/
function normalizarTransacaoBancoInter(transacaoPluggy, contaBancoInter) {
  return {
    id: String(transacaoPluggy.id),
    account_id: String(transacaoPluggy.accountId || contaBancoInter.id),
    tipo_conta: contaBancoInter.tipo ?? contaBancoInter.type ?? null,
    data: converterParaIso(transacaoPluggy.date) || new Date().toISOString(),
    descricao: transacaoPluggy.description ?? transacaoPluggy.descriptionRaw ?? null,
    valor: Number(transacaoPluggy.amount ?? 0),
    categoria: transacaoPluggy.category ?? null,
    metodo_pagamento:
      transacaoPluggy.paymentData?.paymentMethod ??
      transacaoPluggy.paymentMethod ??
      null,
    dados_brutos_json: JSON.stringify(transacaoPluggy),
  };
}

/*
  FUNÇÃO: obterIdsContasBancoInterValidos
  - Lê IDs de conta corrente/cartão do config.
  - Remove vazios e ignora UUID inválido (com aviso no log).
  - Retorna um Set para filtro rápido.
*/
function obterIdsContasBancoInterValidos() {
  const idsConfigurados = obterIdsContasBancoInter();
  const idsValidos = new Set();
  const idsInvalidos = [];

  for (const valor of [idsConfigurados.contaCorrenteId, idsConfigurados.cartaoCreditoId]) {
    const idNormalizado = normalizarIdContaBancoInter(valor);
    if (!idNormalizado) continue; // vazio = ignorar silenciosamente

    if (ehUuidValido(idNormalizado)) {
      idsValidos.add(idNormalizado);
    } else {
      idsInvalidos.push(idNormalizado);
    }
  }

  if (idsInvalidos.length > 0) {
    console.warn('[sync-banco-inter] IDs de conta ignorados por UUID inválido:', idsInvalidos.join(', '));
  }

  return idsValidos;
}

/*
  FUNÇÃO: salvarContaBancoInter
  - Faz UPSERT na tabela contas.
  - Se a conta já existe, atualiza. Se não existe, insere.
*/
export async function salvarContaBancoInter(conta) {
  const contaExistente = await get('SELECT id FROM contas WHERE id = ?', [conta.id]);

  await run(
    `
      INSERT INTO contas (
        id, item_id, tipo, subtipo, nome, numero, saldo,
        limite_disponivel, limite_total, atualizado_em
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        item_id = excluded.item_id,
        tipo = excluded.tipo,
        subtipo = excluded.subtipo,
        nome = excluded.nome,
        numero = excluded.numero,
        saldo = excluded.saldo,
        limite_disponivel = excluded.limite_disponivel,
        limite_total = excluded.limite_total,
        atualizado_em = excluded.atualizado_em
    `,
    [
      conta.id,
      conta.item_id,
      conta.tipo,
      conta.subtipo,
      conta.nome,
      conta.numero,
      conta.saldo,
      conta.limite_disponivel,
      conta.limite_total,
      conta.atualizado_em,
    ]
  );

  return contaExistente ? 'atualizada' : 'inserida';
}

/*
  FUNÇÃO: salvarTransacaoBancoInter
  - Faz UPSERT na tabela transacoes.
  - Usa o ID da transação da Pluggy como chave única (evita duplicatas).
*/
export async function salvarTransacaoBancoInter(transacao) {
  const transacaoExistente = await get('SELECT id FROM transacoes WHERE id = ?', [transacao.id]);

  await run(
    `
      INSERT INTO transacoes (
        id, account_id, tipo_conta, data, descricao, valor,
        categoria, metodo_pagamento, dados_brutos_json
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        account_id = excluded.account_id,
        tipo_conta = excluded.tipo_conta,
        data = excluded.data,
        descricao = excluded.descricao,
        valor = excluded.valor,
        categoria = excluded.categoria,
        metodo_pagamento = excluded.metodo_pagamento,
        dados_brutos_json = excluded.dados_brutos_json
    `,
    [
      transacao.id,
      transacao.account_id,
      transacao.tipo_conta,
      transacao.data,
      transacao.descricao,
      transacao.valor,
      transacao.categoria,
      transacao.metodo_pagamento,
      transacao.dados_brutos_json,
    ]
  );

  return transacaoExistente ? 'atualizada' : 'inserida';
}

/*
  FUNÇÃO: sincronizarBancoInter
  - Função principal da sincronização.
  - Fluxo:
    1) Valida credenciais do .env (somente quando sincroniza)
    2) Busca contas na Pluggy
    3) Filtra contas do Banco Inter (se IDs configurados)
    4) Salva contas no SQLite (upsert)
    5) Busca transações de cada conta e salva no SQLite (upsert)
    6) Retorna resumo para a API/frontend
*/
export async function sincronizarBancoInter({ itemId, dateFrom, dateTo } = {}) {
  const credenciaisBanco = normalizarIdContaBancoInter(itemId)
    ? (await obterCredenciaisBancoPorItemId(itemId)) || (await obterCredenciaisBancoPadrao())
    : await obterCredenciaisBancoPadrao();

  const itemIdFinal = normalizarIdContaBancoInter(itemId) || normalizarIdContaBancoInter(credenciaisBanco?.itemId);
  if (!itemIdFinal) {
    throw criarErroSyncBancoInter('Item ID não configurado. Cadastre uma conta bancária com Item ID e credenciais no SQLite.');
  }
  if (!ehUuidValido(itemIdFinal)) {
    throw criarErroSyncBancoInter('Item ID inválido. Verifique o UUID cadastrado na conta bancária.');
  }

  // 3) Valida período antes de chamar a Pluggy.
  validarPeriodoSync(dateFrom, dateTo);

  // 4) Busca contas na Pluggy.
  let contasPluggy;
  try {
    contasPluggy = await buscarContasBancoInterNoPluggy(itemIdFinal);
  } catch (erro) {
    const status = Number(erro?.status ?? erro?.code ?? erro?.response?.statusCode ?? erro?.statusCode);
    const msg = String(erro?.message || '');
    const codeDesc = String(erro?.codeDescription || erro?.response?.body?.codeDescription || '');
    if ([400, 404].includes(status) || /not found/i.test(msg) || /ITEM_NOT_FOUND/i.test(codeDesc)) {
      throw criarErroSyncBancoInter(
        'Item do Banco Inter não encontrado na Pluggy. Verifique PLUGGY_ITEM_ID e se a conexão ainda existe.',
        400
      );
    }
    throw erro;
  }

    // 5) Filtro por IDs de conta configurados no .env.
  // IMPORTANTE: esse filtro e especifico do Banco Inter padrao.
  // Para outros bancos/itens (ex.: PicPay), nao aplicar, pois bloquearia contas validas.
  const itemIdPadraoBancoInter = normalizarIdContaBancoInter(BANCO_INTER_CONFIG.pluggy.itemId);
  const deveAplicarFiltroContasBancoInter = Boolean(itemIdPadraoBancoInter) && itemIdFinal === itemIdPadraoBancoInter;
  const idsAlvoBancoInter = deveAplicarFiltroContasBancoInter ? obterIdsContasBancoInterValidos() : new Set();
  const contasSelecionadas = idsAlvoBancoInter.size
    ? contasPluggy.filter((conta) => idsAlvoBancoInter.has(normalizarIdContaBancoInter(conta?.id)))
    : contasPluggy;

  if (idsAlvoBancoInter.size > 0 && contasSelecionadas.length === 0) {
    throw criarErroSyncBancoInter(
      'Nenhuma conta configurada foi encontrada na Pluggy para este item. Verifique os IDs de conta no .env.',
      400
    );
  }

  if (contasSelecionadas.length === 0) {
    throw criarErroSyncBancoInter(
      'Nenhuma conta foi encontrada na Pluggy para este item. Verifique se a conexao do banco esta ativa e atualizada.',
      400
    );
  }

// Objeto de resumo que será devolvido para quem chamou a API.
  const resumo = {
    banco: BANCO_INTER_CONFIG.banco.codigo,
    itemId: itemIdFinal,
    contas: { total: contasSelecionadas.length, inseridas: 0, atualizadas: 0, ignoradas: 0 },
    transacoes: { totalProcessadas: 0, inseridas: 0, atualizadas: 0, porConta: [] },
    avisos: [],
  };

  // 5) Processa conta por conta.
  for (const contaPluggy of contasSelecionadas) {
    const accountId = normalizarIdContaBancoInter(contaPluggy?.id);

    // Se o ID da conta for inválido, não tenta buscar transações (evita erro UUID na Pluggy).
    if (!accountId || !ehUuidValido(accountId)) {
      resumo.contas.ignoradas += 1;
      const aviso = `Conta ignorada: id inválido (${accountId || '<vazio>'}, nome="${contaPluggy?.name ?? ''}")`;
      resumo.avisos.push(aviso);
      console.warn('[sync-banco-inter]', aviso);
      continue;
    }

    // Normaliza e salva/atualiza a conta no SQLite.
    const contaBancoInter = normalizarContaBancoInter({ ...contaPluggy, id: accountId }, itemIdFinal);
    const resultadoConta = await salvarContaBancoInter(contaBancoInter);
    resumo.contas[resultadoConta === 'inserida' ? 'inseridas' : 'atualizadas'] += 1;

    // Resumo por conta (útil para diagnóstico).
    const resumoConta = {
      accountId: contaBancoInter.id,
      tipoConta: contaBancoInter.tipo,
      nomeConta: contaBancoInter.nome,
      totalProcessadas: 0,
      inseridas: 0,
      atualizadas: 0,
    };

    // Busca transações da conta na Pluggy.
    let transacoesPluggy;
    try {
      transacoesPluggy = await buscarTodasTransacoesBancoInter(contaBancoInter.id, { dateFrom, dateTo });
    } catch (erro) {
      // Log seguro: sem segredos/tokens.
      console.error('[sync-pluggy] Falha ao buscar transacoes', {
        itemId: itemIdFinal,
        tipoConta: contaBancoInter.tipo || null,
        dateFrom: dateFrom ?? null,
        dateTo: dateTo ?? null,
        mensagem: erro?.message || String(erro),
      });

      const statusErro = Number(erro?.status ?? erro?.code ?? erro?.response?.statusCode ?? erro?.statusCode);
      const msgErro = String(erro?.message || '');
      if ([400, 404].includes(statusErro) || /invalid|not found|uuid/i.test(msgErro)) {
        resumo.avisos.push(`Nao foi possivel buscar transacoes de uma conta (${contaBancoInter.tipo || 'tipo desconhecido'}). Verifique a conexao e tente novamente.`);
        resumo.transacoes.porConta.push({ ...resumoConta, erro: 'falha_busca_transacoes' });
        continue;
      }

      throw criarErroSyncBancoInter(
        'Nao foi possivel buscar transacoes na Pluggy no momento. Tente novamente em instantes.',
        503
      );
    }

    // Salva cada transação no SQLite com upsert.
    for (const transacaoPluggy of transacoesPluggy) {
      const transacaoBancoInter = normalizarTransacaoBancoInter(transacaoPluggy, contaBancoInter);
      const resultadoTransacao = await salvarTransacaoBancoInter(transacaoBancoInter);

      resumoConta.totalProcessadas += 1;
      resumoConta[resultadoTransacao === 'inserida' ? 'inseridas' : 'atualizadas'] += 1;
    }

    // Soma o resumo da conta no resumo geral.
    resumo.transacoes.totalProcessadas += resumoConta.totalProcessadas;
    resumo.transacoes.inseridas += resumoConta.inseridas;
    resumo.transacoes.atualizadas += resumoConta.atualizadas;
    resumo.transacoes.porConta.push(resumoConta);
  }

  return resumo;
}

/*
  FUNÇÃO: listarContasBancoInter
  - Lê as contas salvas no SQLite.
  - Ordena por tipo e nome para ficar fácil de visualizar.
*/
export async function listarContasBancoInter({ itemId } = {}) {
  const itemIdNormalizado = normalizarIdContaBancoInter(itemId);
  if (itemIdNormalizado) {
    return all('SELECT * FROM contas WHERE item_id = ? ORDER BY tipo, nome', [itemIdNormalizado]);
  }
  return all('SELECT * FROM contas ORDER BY tipo, nome');
}

/*
  FUNCAO: listarTransacoesBancoInter
  - Le transacoes do SQLite aplicando filtros opcionais.
  - Filtros: accountId, tipoConta, categoria, dateFrom, dateTo, itemId.
  - itemId filtra pelo banco/conexao (contas com item_id correspondente).
*/
export async function listarTransacoesBancoInter(filtros = {}) {
  const clausulasWhere = [];
  const parametros = [];

  const itemIdFiltro = normalizarIdContaBancoInter(filtros.itemId);
  if (itemIdFiltro) {
    clausulasWhere.push('account_id IN (SELECT id FROM contas WHERE item_id = ?)');
    parametros.push(itemIdFiltro);
  }

  if (filtros.accountId) {
    clausulasWhere.push('account_id = ?');
    parametros.push(normalizarIdContaBancoInter(filtros.accountId));
  }

  if (filtros.tipoConta) {
    clausulasWhere.push('tipo_conta = ?');
    parametros.push(String(filtros.tipoConta).trim().toUpperCase());
  }

  if (filtros.categoria) {
    clausulasWhere.push('LOWER(COALESCE(categoria, "")) LIKE ?');
    parametros.push(`%${String(filtros.categoria).trim().toLowerCase()}%`);
  }

  const dataInicial = converterParaIso(filtros.dateFrom, false);
  if (dataInicial) {
    clausulasWhere.push('data >= ?');
    parametros.push(dataInicial);
  }

  const dataFinal = converterParaIso(filtros.dateTo, true);
  if (dataFinal) {
    clausulasWhere.push('data <= ?');
    parametros.push(dataFinal);
  }

  const sql = `
    SELECT * FROM transacoes
    ${clausulasWhere.length ? `WHERE ${clausulasWhere.join(' AND ')}` : ''}
    ORDER BY data DESC, id DESC
  `;

  return all(sql, parametros);
}