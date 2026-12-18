function texto(v) {
  return String(v ?? '').trim();
}

export const caixaAdapter = {
  provedor: 'caixa',

  validarEntrada(dados, atual = null) {
    const itemId = texto(dados?.itemId ?? dados?.item_id ?? atual?.item_id) || null;
    return { itemId };
  },

  extrairCredenciais(linha) {
    if (!linha) return null;
    return {
      provedor: 'caixa',
      id: linha.id,
      nomeIdentificacao: linha.nome_identificacao || linha.nome_banco,
      nomeBanco: linha.nome_banco,
      ambiente: linha.ambiente || 'PRODUCAO',
      ativa: Number(linha.ativa ?? 1) === 1,
      itemId: null,
      clientId: null,
      clientSecret: null,
      accessToken: null,
      publicKey: null,
      webhookSecret: null,
    };
  },

  async prepararBanco() {
    return {
      paymentInstitutionId: 'CAIXA_INTERNO',
      instituicaoNomePluggy: 'Caixa Interno (Dinheiro em Mãos)',
      recipientId: null,
    };
  },
};
