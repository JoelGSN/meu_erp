import { descriptografarSegredo } from '../../core/criptoCredenciais.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function texto(v) {
  return String(v ?? '').trim();
}

export const pluggyAdapter = {
  provedor: 'pluggy',

  validarEntrada(dados, atual = null) {
    const itemId = texto(dados?.itemId ?? dados?.item_id ?? atual?.item_id);
    if (!itemId || !UUID_RE.test(itemId)) {
      const e = new Error('Item ID inválido. Informe um UUID válido da conexão Pluggy.');
      e.status = 400;
      throw e;
    }
    return { itemId };
  },

  extrairCredenciais(linha) {
    if (!linha) return null;
    return {
      provedor: 'pluggy',
      id: linha.id,
      nomeIdentificacao: linha.nome_identificacao || linha.nome_banco,
      nomeBanco: linha.nome_banco,
      ambiente: linha.ambiente || 'PRODUCAO',
      ativa: Number(linha.ativa ?? 1) === 1,
      itemId: linha.item_id || null,
      clientId: linha.client_id_enc ? descriptografarSegredo(linha.client_id_enc) : null,
      clientSecret: linha.client_secret_enc ? descriptografarSegredo(linha.client_secret_enc) : null,
      accessToken: linha.access_token_enc ? descriptografarSegredo(linha.access_token_enc) : null,
      publicKey: linha.public_key || null,
      webhookSecret: linha.webhook_secret_enc ? descriptografarSegredo(linha.webhook_secret_enc) : null,
    };
  },

  async prepararBanco(normalizado, credenciaisEmMemoria, { autenticarPluggy, resolverRecebedor }) {
    const apiKey = await autenticarPluggy(credenciaisEmMemoria);
    return resolverRecebedor(normalizado, apiKey);
  },
};
