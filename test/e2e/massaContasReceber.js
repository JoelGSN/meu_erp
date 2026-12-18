import crypto from 'node:crypto';

export const SENHA_E2E = 'TesteE2eSeguro2026!';
export const URL_CONTAS_RECEBER = '/modulos/menu_inicial/financeiro/contas-a-receber/titulos/contas-receber.html';

export async function reqJson(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['x-session-token'] = token;
  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  return { resp, data };
}

export async function cadastrarELogarDono(baseUrl, username = 'dono_e2e_cr') {
  const cad = await reqJson(baseUrl, '/api/auth/cadastro', {
    method: 'POST',
    body: { username, nomeExibicao: 'Proprietário E2E', senha: SENHA_E2E },
  });
  if (!cad.resp.ok) {
    throw new Error(`Falha ao cadastrar proprietário E2E: ${cad.resp.status} ${cad.data.error || ''}`);
  }
  const login = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username, senha: SENHA_E2E },
  });
  if (!login.resp.ok || !login.data.tokenSessao) {
    throw new Error(`Falha ao logar proprietário E2E: ${login.resp.status}`);
  }
  return {
    username,
    token: login.data.tokenSessao,
    usuario: login.data.usuario,
  };
}

export async function criarUsuarioComPermissao(baseUrl, tokenDono, username, permissoes = []) {
  const criado = await reqJson(baseUrl, '/api/opcoes/usuarios', {
    method: 'POST',
    token: tokenDono,
    body: {
      username,
      nomeExibicao: username,
      senha: SENHA_E2E,
      senhaConfirmacao: SENHA_E2E,
      perfil: 'OPERADOR',
      ativo: true,
    },
  });
  if (!criado.resp.ok || !criado.data.usuario?.id) {
    throw new Error(`Falha ao criar usuário E2E (${username}): ${criado.resp.status} ${criado.data.error || ''}`);
  }
  if (permissoes.length > 0) {
    const gov = await reqJson(baseUrl, `/api/opcoes/rbac/usuarios/${criado.data.usuario.id}/governanca`, {
      method: 'PUT',
      token: tokenDono,
      body: {
        perfisIds: [],
        excecoes: permissoes.map((p) => ({ permissaoCodigo: p, tipo: 'CONCEDER' })),
        senhaConfirmacao: SENHA_E2E,
      },
    });
    if (!gov.resp.ok) {
      throw new Error(`Falha ao conceder permissões E2E: ${gov.resp.status} ${gov.data.error || ''}`);
    }
  }
  const login = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username, senha: SENHA_E2E },
  });
  return {
    id: criado.data.usuario.id,
    username,
    token: login.data.tokenSessao,
  };
}

export async function criarBancoAtivoE2E(db, nomeIdentificacao = 'Banco E2E CR') {
  const id = crypto.randomUUID();
  const agora = new Date().toISOString();
  await db.run(
    `INSERT INTO bancos_cadastrados
     (id, provedor, nome_identificacao, ambiente, ativa, nome_banco, agencia, conta, tipo_conta,
      nome_titular, documento, documento_mascarado, ispb, cidade_recebedor, payment_institution_id,
      criado_em, atualizado_em, saldo_inicial_centavos)
     VALUES (?, 'pluggy', ?, 'SANDBOX', 1, 'Banco Fictício E2E', '0001', '12345-6', 'CHECKING_ACCOUNT',
             'Empresa Fictícia E2E', '00000000000191', '**.***.***/0001-**', '00000000', 'SAO PAULO', 'inst-e2e',
             ?, ?, 100000)`,
    [id, nomeIdentificacao, agora, agora]
  );
  return { id, nomeIdentificacao };
}

export async function criarTituloE2E(baseUrl, tokenDono, overrides = {}) {
  const hoje = new Date().toISOString().slice(0, 10);
  const payload = {
    operacaoId: crypto.randomUUID(),
    sacado: 'Cliente Fictício E2E',
    descricao: 'Serviço Fictício E2E',
    origem: 'MANUAL',
    valorOriginal: '100.00',
    dataEmissao: hoje,
    primeiroVencimento: hoje,
    quantidadeParcelas: 1,
    intervaloDias: 30,
    ...overrides,
  };
  const { resp, data } = await reqJson(baseUrl, '/api/financeiro/contas-receber', {
    method: 'POST',
    token: tokenDono,
    body: payload,
  });
  if (!resp.ok || !data.conta?.id) {
    throw new Error(`Falha ao criar título E2E: ${resp.status} ${data.error || ''}`);
  }
  return data.conta;
}

export async function abrirContasReceberAutenticado(page, baseUrl, token) {
  await page.goto(`${baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => {
    sessionStorage.setItem('api_banco_sessao_token', t);
  }, token);
  await page.goto(`${baseUrl}${URL_CONTAS_RECEBER}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#tbodyContasReceber tr');
}
