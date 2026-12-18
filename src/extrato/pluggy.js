/*
  ============================================================
  ARQUIVO: src/pluggy.js
  ============================================================
  PARA QUE SERVE?
  - Conversar com a API da Pluggy usando o pluggy-sdk.
  - Buscar contas e transações do Banco Inter.
  - Validar IDs (UUID) antes de chamar a Pluggy, evitando erro "accountId must be a UUID".

  SEGURANÇA:
  - As credenciais vêm do .env (process.env) via config central.
  - Nunca expor clientId/clientSecret no frontend.
*/

import { PluggyClient } from 'pluggy-sdk';
import {
  obterCredenciaisBancoPorItemId,
  obterCredenciaisBancoPadrao,
} from '../pix/cadastrosPixBancos.js';

// Expressão regular (regex) para validar UUID.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Guardamos o cliente Pluggy em cache por credencial para não recriar toda hora.
const clientesPluggyPorCredencial = new Map();

/*
  FUNÇÃO: obterClientePluggy
  - Cria o cliente Pluggy usando credenciais salvas na conta bancária (SQLite).
  - Nunca lê clientId/clientSecret do .env nem expõe ao frontend.
*/
async function obterClientePluggy(itemId = null) {
  const credenciais = itemId
    ? (await obterCredenciaisBancoPorItemId(itemId)) || (await obterCredenciaisBancoPadrao())
    : await obterCredenciaisBancoPadrao();
  const clientId = String(credenciais?.clientId || '').trim();
  const clientSecret = String(credenciais?.clientSecret || '').trim();
  if (!clientId || !clientSecret) {
    const err = new Error('Credenciais da conta bancária (Client ID / Client Secret) não configuradas no cadastro do banco.');
    err.status = 503;
    throw err;
  }
  const cacheKey = `${clientId}:${clientSecret}`;
  if (!clientesPluggyPorCredencial.has(cacheKey)) {
    clientesPluggyPorCredencial.set(cacheKey, new PluggyClient({ clientId, clientSecret }));
  }
  return clientesPluggyPorCredencial.get(cacheKey);
}

/*
  FUNÇÃO: normalizarIdContaBancoInter
  - Converte para string, remove espaços e aspas extras.
  - Isso evita erro quando o ID vem com espaço ou aspas no .env.
*/
export function normalizarIdContaBancoInter(valor) {
  if (valor == null) return '';
  return String(valor).trim().replace(/^["']|["']$/g, '');
}

/*
  FUNÇÃO: ehUuidValido
  - Retorna true/false se o valor é um UUID válido.
*/
export function ehUuidValido(valor) {
  return UUID_RE.test(normalizarIdContaBancoInter(valor));
}

/*
  FUNÇÃO: garantirIdContaBancoInterValido
  - Valida o ID e lança erro claro se for inválido.
  - Usamos antes de buscar transações na Pluggy.
*/
export function garantirIdContaBancoInterValido(accountId, contexto = 'accountId') {
  const id = normalizarIdContaBancoInter(accountId);

  if (!id || !UUID_RE.test(id)) {
    const erro = new Error(`${contexto} inválido: esperado UUID, recebido "${id || '<vazio>'}"`);
    erro.status = 400; // Erro de entrada/configuração
    throw erro;
  }

  return id;
}

/*
  FUNÇÃO: buscarContasBancoInterNoPluggy
  - Busca as contas do item (conexão) na Pluggy.
  - Retorna sempre um array.
*/
export async function buscarContasBancoInterNoPluggy(itemId) {
  const pluggy = await obterClientePluggy(itemId);
  const resultado = await pluggy.fetchAccounts(itemId);

  // A SDK pode retornar { results: [...] } ou diretamente um array.
  return resultado?.results ?? resultado ?? [];
}

/*
  FUNÇÃO: buscarTodasTransacoesBancoInter
  - Busca TODAS as transações da conta, tratando paginação.
  - Compatível com versões diferentes da SDK:
    1) fetchAllTransactions (preferido)
    2) fetchTransactionsCursor
    3) fetchTransactions (legado, page/pageSize)
*/
export async function buscarTodasTransacoesBancoInter(accountId, { dateFrom, dateTo, itemId = null } = {}) {
  const pluggy = await obterClientePluggy(itemId);
  const idConta = garantirIdContaBancoInterValido(accountId, 'accountId');

  // Opções para métodos novos (cursor/v2)
  const opcoes = {};
  if (dateFrom) opcoes.dateFrom = dateFrom;
  if (dateTo) opcoes.dateTo = dateTo;

  // 1) Método mais simples, quando a SDK já faz a paginação inteira.
  if (typeof pluggy.fetchAllTransactions === 'function') {
    return pluggy.fetchAllTransactions(idConta, opcoes);
  }

  // 2) Método cursor (pagina por "after").
  if (typeof pluggy.fetchTransactionsCursor === 'function') {
    const todasTransacoes = [];
    let after; // Cursor da próxima página

    do {
      const pagina = await pluggy.fetchTransactionsCursor(idConta, {
        ...opcoes,
        ...(after ? { after } : {}),
      });

      todasTransacoes.push(...(pagina?.results ?? []));

      const next = pagina?.next;
      if (!next) break; // Sem próxima página

      // Extrai o cursor "after" da URL next.
      try {
        after = new URL(next, 'https://api.pluggy.ai').searchParams.get('after') || undefined;
      } catch {
        after = undefined;
      }
    } while (after);

    return todasTransacoes;
  }

  // 3) Fallback legado: paginação por page/pageSize.
  const todasTransacoes = [];
  let pagina = 1;

  while (true) {
    const opcoesLegado = { page: pagina, pageSize: 500 };
    if (dateFrom) opcoesLegado.from = dateFrom;
    if (dateTo) opcoesLegado.to = dateTo;

    const resultado = await pluggy.fetchTransactions(idConta, opcoesLegado);
    const transacoes = resultado?.results ?? [];

    todasTransacoes.push(...transacoes);

    // Para quando chegar na última página ou quando vier vazio.
    if (pagina >= (resultado?.totalPages ?? 1) || transacoes.length === 0) {
      break;
    }

    pagina += 1;
  }

  return todasTransacoes;
}
