/*
  ============================================================
  ARQUIVO: src/atualizacao_pluggy/atualizarItemBancoInter.js
  ============================================================
  PASTA SEPARADA (PEDIDO DO USUÁRIO):
  - Esta funcionalidade fica isolada em: src/atualizacao_pluggy/
  - Assim é fácil identificar onde está o código de "atualizar item" na Pluggy.

  O QUE ESTE ARQUIVO FAZ?
  - Envia um pedido para a Pluggy atualizar o Item (conexão do Banco Inter).
  - Isso faz a Pluggy tentar buscar dados novos na instituição financeira.
  - Depois da atualização terminar, você pode chamar POST /api/pluggy/sync
    para salvar as novas transações no SQLite local.

  AVISOS IMPORTANTES:
  - Não é em tempo real. Open Finance pode levar até 24h para refletir dados.
  - Apps novas podem ter limite de 1 update por hora via API.
  - Se a conexão exigir MFA/consentimento, o item pode ficar em
    WAITING_USER_INPUT e será necessário atualizar pelo Pluggy Connect/widget.
  - NUNCA expor PLUGGY_CLIENT_ID/PLUGGY_CLIENT_SECRET no frontend.
*/

import { PluggyClient } from 'pluggy-sdk';
import {
  obterCredenciaisBancoPorItemId,
  obterCredenciaisBancoPadrao,
} from '../pix/cadastrosPixBancos.js';
import {
  normalizarIdContaBancoInter,
  ehUuidValido,
} from '../extrato/pluggy.js';

const clientesPluggyAtualizacao = new Map();

function obterClientePluggyAtualizacao(credenciais) {
  const clientId = String(credenciais?.clientId || '').trim();
  const clientSecret = String(credenciais?.clientSecret || '').trim();
  if (!clientId || !clientSecret) {
    const err = new Error('Credenciais da conta bancária (Client ID / Client Secret) não configuradas no SQLite.');
    err.status = 503;
    throw err;
  }
  const cacheKey = `${clientId}:${clientSecret}`;
  if (!clientesPluggyAtualizacao.has(cacheKey)) {
    clientesPluggyAtualizacao.set(cacheKey, new PluggyClient({ clientId, clientSecret }));
  }
  return clientesPluggyAtualizacao.get(cacheKey);
}

/*
  FUNÇÃO: atualizarItemBancoInterNaPluggy
  - Dispara update do Item na Pluggy usando credenciais da conta bancária no SQLite.
  - Retorna dados seguros (sem segredos) para a API/frontend.
*/
function aguardarMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function atualizarItemBancoInterNaPluggy(itemIdRecebido, { aguardarConclusao = true, timeoutMs = 45000 } = {}) {
  const itemRecebidoNorm = normalizarIdContaBancoInter(itemIdRecebido);
  const credenciais = itemRecebidoNorm
    ? (await obterCredenciaisBancoPorItemId(itemRecebidoNorm)) || (await obterCredenciaisBancoPadrao())
    : await obterCredenciaisBancoPadrao();

  const itemId = itemRecebidoNorm || normalizarIdContaBancoInter(credenciais?.itemId);

  if (!itemId || !ehUuidValido(itemId)) {
    const erro = new Error(`Item ID inválido para atualização: "${itemId || '<vazio>'}"`);
    erro.status = 400;
    throw erro;
  }

  const clientePluggy = obterClientePluggyAtualizacao(credenciais);

  try {
    // 5) Chama a SDK para atualizar o item (PATCH /items/{id}).
    let itemAtualizado = await clientePluggy.updateItem(itemId);

    // 6) Segundo a documentação Pluggy, PATCH /items é assíncrono (status UPDATING).
    //    Fazemos polling a cada 2,5s via GET /items/{id} (fetchItem) até concluir.
    if (aguardarConclusao && typeof clientePluggy.fetchItem === 'function') {
      const inicio = Date.now();
      while (itemAtualizado?.status === 'UPDATING' && (Date.now() - inicio) < timeoutMs) {
        await aguardarMs(2500);
        itemAtualizado = await clientePluggy.fetchItem(itemId);
      }
    }

    const statusFinal = itemAtualizado?.status || null;
    const requerAcaoUsuario = ['WAITING_USER_INPUT', 'LOGIN_ERROR', 'OUTDATED'].includes(statusFinal);

    return {
      ok: true,
      mensagem: statusFinal === 'UPDATED'
        ? 'Item atualizado na Pluggy com sucesso.'
        : 'Solicitação de atualização enviada para a Pluggy.',
      observacao: requerAcaoUsuario
        ? `Status na Pluggy: ${statusFinal}. Pode ser necessário autenticar/MFA pelo Pluggy Connect.`
        : 'Se o status estiver UPDATED, as transações já podem ser sincronizadas via POST /api/pluggy/sync.',
      requerAcaoUsuario,
      item: {
        id: itemAtualizado?.id || itemId,
        status: statusFinal,
        executionStatus: itemAtualizado?.executionStatus || null,
        lastUpdatedAt: itemAtualizado?.lastUpdatedAt || null,
        nextAutoSyncAt: itemAtualizado?.nextAutoSyncAt || null,
        consecutiveFailedLoginAttempts: itemAtualizado?.consecutiveFailedLoginAttempts ?? null,
      },
    };
  } catch (erro) {
    const mensagem = erro?.message || erro?.response?.body?.message || String(erro);
    const codeDescription = erro?.codeDescription || erro?.response?.body?.codeDescription;

    // Caso específico: itens criados via Meu Pluggy não podem ser atualizados por PATCH /items.
    if (codeDescription === 'MEU_PLUGGY_ITEM_UPDATE_NOT_ALLOWED' || /MeuPluggy item cant be updated/i.test(mensagem)) {
      const erroAmigavel = new Error(
        'Este item foi criado pelo Meu Pluggy e não pode ser atualizado via API (PATCH /items). ' +
        'Atualize pelo app/site Meu Pluggy ou reconecte o item pelo Pluggy Connect do seu app; depois use "2) Sincronizar Banco Inter".'
      );
      erroAmigavel.status = 400;
      throw erroAmigavel;
    }

    throw erro;
  }
}
