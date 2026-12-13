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
  BANCO_INTER_CONFIG,
  validarCredenciaisPluggyParaSync,
} from '../config/bancoInterConfig.js';
import {
  normalizarIdContaBancoInter,
  ehUuidValido,
} from '../extrato/pluggy.js';

// Guarda o cliente Pluggy em cache para não criar toda hora.
let clientePluggyAtualizacao;

/*
  FUNÇÃO: obterClientePluggyAtualizacao
  - Cria o cliente Pluggy usando credenciais do .env (via config central).
  - Só valida credenciais quando esta função é chamada.
*/
function obterClientePluggyAtualizacao() {
  if (!clientePluggyAtualizacao) {
    const credenciais = validarCredenciaisPluggyParaSync();

    clientePluggyAtualizacao = new PluggyClient({
      clientId: credenciais.clientId,
      clientSecret: credenciais.clientSecret,
    });
  }

  return clientePluggyAtualizacao;
}

/*
  FUNÇÃO: atualizarItemBancoInterNaPluggy
  - Dispara update do Item na Pluggy.
  - itemId pode vir por parâmetro; se não vier, usa PLUGGY_ITEM_ID do .env.
  - Retorna dados seguros (sem segredos) para a API/frontend.
*/
export async function atualizarItemBancoInterNaPluggy(itemIdRecebido) {
  // 1) Valida credenciais e garante que temos config mínima.
  validarCredenciaisPluggyParaSync();

  // 2) Decide qual itemId será atualizado.
  const itemId = normalizarIdContaBancoInter(itemIdRecebido) || BANCO_INTER_CONFIG.pluggy.itemId;

  // 3) Valida formato UUID para evitar erro "accountId/item id must be UUID" ou chamada inválida.
  if (!itemId || !ehUuidValido(itemId)) {
    const erro = new Error(`PLUGGY_ITEM_ID inválido para atualização: "${itemId || '<vazio>'}"`);
    erro.status = 400;
    throw erro;
  }

  // 4) Obtém cliente Pluggy.
  const clientePluggy = obterClientePluggyAtualizacao();

  try {
    // 5) Chama a SDK para atualizar o item.
    //    Assinatura SDK v0.90.0: updateItem(id, parameters?, options?)
    const itemAtualizado = await clientePluggy.updateItem(itemId);

    // 6) Monta resposta segura e útil para dev júnior entender o resultado.
    return {
      mensagem: 'Solicitação de atualização enviada para a Pluggy.',
      observacao:
        'Se o status exigir ação do usuário (MFA), atualize pelo Pluggy Connect. Depois, execute POST /api/pluggy/sync para gravar no SQLite.',
      item: {
        id: itemAtualizado?.id || itemId,
        status: itemAtualizado?.status || null,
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
