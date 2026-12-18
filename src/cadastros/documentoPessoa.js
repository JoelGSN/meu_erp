function erro(mensagem, status = 400) {
  return Object.assign(new Error(mensagem), { status, ...(status === 503 ? { mensagemPublica: mensagem } : {}) });
}

export function somenteDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

export function normalizarCnpj(valor) {
  return String(valor || '').trim().toUpperCase().replace(/[.\-/\s]/g, '');
}

function textoLimpo(valor, max = 180) {
  const resultado = String(valor ?? '').trim().slice(0, max);
  return resultado || null;
}

export function validarCpf(valor) {
  const cpf = somenteDigitos(valor);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  const calcular = (base, pesoInicial) => {
    const soma = [...base].reduce((total, digito, indice) => total + Number(digito) * (pesoInicial - indice), 0);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return calcular(cpf.slice(0, 9), 10) === Number(cpf[9])
    && calcular(cpf.slice(0, 10), 11) === Number(cpf[10]);
}

export function validarCnpj(valor) {
  const cnpj = normalizarCnpj(valor);
  if (!/^[A-Z0-9]{12}\d{2}$/.test(cnpj) || /^(.)\1{13}$/.test(cnpj)) return false;
  const digito = (base, pesos) => {
    const soma = [...base].reduce((total, caractere, indice) => total + (caractere.charCodeAt(0) - 48) * pesos[indice], 0);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  const primeiro = digito(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const segundo = digito(cnpj.slice(0, 12) + primeiro, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return primeiro === Number(cnpj[12]) && segundo === Number(cnpj[13]);
}

function mapearDadosBrasilApi(dados, cnpj) {
  if (!dados || normalizarCnpj(dados.cnpj) !== cnpj) return null;
  const situacao = textoLimpo(dados.descricao_situacao_cadastral, 80)
    || ({ 1: 'NULA', 2: 'ATIVA', 3: 'SUSPENSA', 4: 'INAPTA', 8: 'BAIXADA' }[Number(dados.situacao_cadastral)] || null);
  const telefone = somenteDigitos(dados.ddd_telefone_1 || dados.ddd_telefone_2);
  return {
    cnpj,
    razaoSocial: textoLimpo(dados.razao_social),
    nomeFantasia: textoLimpo(dados.nome_fantasia),
    situacaoCadastral: situacao,
    inscricaoEstadual: null,
    telefone: telefone || null,
    email: textoLimpo(dados.email, 160),
    cep: somenteDigitos(dados.cep) || null,
    logradouro: textoLimpo(dados.logradouro),
    numero: textoLimpo(dados.numero, 30),
    complemento: textoLimpo(dados.complemento, 120),
    bairro: textoLimpo(dados.bairro, 120),
    municipio: textoLimpo(dados.municipio, 120),
    uf: textoLimpo(dados.uf, 2)?.toUpperCase() || null,
  };
}

function mapearDadosCnpja(dados, cnpj) {
  if (!dados || normalizarCnpj(dados.taxId) !== cnpj) return null;
  const telefone = Array.isArray(dados.phones) ? dados.phones[0]?.number : '';
  const email = Array.isArray(dados.emails) ? dados.emails[0]?.address : '';
  const endereco = dados.address || {};
  return {
    cnpj,
    razaoSocial: textoLimpo(dados.company?.legalName),
    nomeFantasia: textoLimpo(dados.tradeName),
    situacaoCadastral: textoLimpo(dados.status?.label || dados.status?.code, 80),
    inscricaoEstadual: null,
    telefone: textoLimpo(telefone, 30),
    email: textoLimpo(email, 160),
    cep: somenteDigitos(endereco.postalCode) || null,
    logradouro: textoLimpo(endereco.street),
    numero: textoLimpo(endereco.number, 30),
    complemento: textoLimpo(endereco.details, 120),
    bairro: textoLimpo(endereco.district, 120),
    municipio: textoLimpo(endereco.city, 120),
    uf: textoLimpo(endereco.state, 2)?.toUpperCase() || null,
  };
}

export async function consultarCnpj(valor) {
  const cnpj = normalizarCnpj(valor);
  if (!validarCnpj(cnpj)) throw erro('Informe um CNPJ válido antes de consultar.');

  let statusBrasilApi = 0;
  try {
    const resposta = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'api-banco-cadastros/1.0',
      },
      signal: AbortSignal.timeout(10000),
    });
    statusBrasilApi = resposta.status;
    if (resposta.ok) {
      const dados = await resposta.json();
      const mapeados = mapearDadosBrasilApi(dados, cnpj);
      if (mapeados) return mapeados;
    }
  } catch {
    statusBrasilApi = 0;
  }

  try {
    const resposta = await fetch(`https://api.cnpja.com/v2/establishments/${cnpj}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'api-banco-cadastros/1.0' },
      signal: AbortSignal.timeout(60000),
    });
    if (resposta.status === 404) {
      throw erro('CNPJ não encontrado nas fontes públicas consultadas. Você pode preencher os dados manualmente.', 404);
    }
    if (!resposta.ok) {
      throw erro('As fontes públicas de consulta estão temporariamente indisponíveis. Você pode preencher os dados manualmente.', 503);
    }
    const dados = await resposta.json();
    const mapeados = mapearDadosCnpja(dados, cnpj);
    if (mapeados) return mapeados;
  } catch (err) {
    if (err?.status) throw err;
    throw erro('As fontes públicas de consulta estão temporariamente indisponíveis. Você pode preencher os dados manualmente.', 503);
  }
  if (statusBrasilApi === 404) {
    throw erro('CNPJ não encontrado nas fontes públicas consultadas. Você pode preencher os dados manualmente.', 404);
  }
  throw erro('As fontes públicas de consulta estão temporariamente indisponíveis. Você pode preencher os dados manualmente.', 503);
}
