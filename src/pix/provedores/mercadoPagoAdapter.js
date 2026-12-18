import { descriptografarSegredo } from '../../core/criptoCredenciais.js';

function texto(v) {
  return String(v ?? '').trim();
}

export const mercadoPagoAdapter = {
  provedor: 'mercadopago',

  validarEntrada(dados, atual = null) {
    const itemId = texto(dados?.itemId ?? dados?.item_id ?? atual?.item_id) || null;
    const accessTokenInformado = texto(dados?.accessToken ?? dados?.access_token);
    if (!accessTokenInformado && !atual?.access_token_enc) {
      const e = new Error('Informe o Access Token do Mercado Pago.');
      e.status = 400;
      throw e;
    }
    return { itemId };
  },

  extrairCredenciais(linha) {
    if (!linha) return null;
    return {
      provedor: 'mercadopago',
      id: linha.id,
      nomeIdentificacao: linha.nome_identificacao || linha.nome_banco,
      nomeBanco: linha.nome_banco,
      ambiente: linha.ambiente || 'PRODUCAO',
      ativa: Number(linha.ativa ?? 1) === 1,
      itemId: linha.item_id || null,
      clientId: null,
      clientSecret: null,
      accessToken: linha.access_token_enc ? descriptografarSegredo(linha.access_token_enc) : null,
      publicKey: linha.public_key || null,
      webhookSecret: linha.webhook_secret_enc ? descriptografarSegredo(linha.webhook_secret_enc) : null,
    };
  },

  async prepararBanco() {
    return {
      paymentInstitutionId: 'MERCADOPAGO',
      instituicaoNomePluggy: 'Mercado Pago',
      recipientId: null,
    };
  },
};
