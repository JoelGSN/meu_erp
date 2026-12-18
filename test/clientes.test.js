import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-clientes-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let tokenDono;
let tokenSemPerm;
let tokenComPerm;

async function req(url, { method = 'GET', body, session = tokenDono } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers['x-session-token'] = session;
  const response = await fetchOriginal(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

before(async () => {
  db = await import('../src/core/db.js');
  await db.aplicarMigracoesTeste();
  outbox = await import('../src/core/outbox.js');
  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', {
    method: 'POST',
    session: null,
    body: { username: 'dono_cli', nomeExibicao: 'Dono Clientes', senha },
  });
  const lDono = await req('/api/auth/login', {
    method: 'POST',
    session: null,
    body: { username: 'dono_cli', senha },
  });
  tokenDono = lDono.data.tokenSessao;

  await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'sem_perm_cli', nomeExibicao: 'Sem Perm', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  });
  const lSem = await req('/api/auth/login', { method: 'POST', session: null, body: { username: 'sem_perm_cli', senha } });
  tokenSemPerm = lSem.data.tokenSessao;

  const uCom = await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'com_perm_cli', nomeExibicao: 'Com Perm', senha, senhaConfirmacao: senha, perfil: 'OPERADOR', ativo: true },
  });
  const govRes = await req(`/api/opcoes/rbac/usuarios/${uCom.data.usuario.id}/governanca`, {
    method: 'PUT',
    body: {
      perfisIds: [],
      excecoes: [{ permissaoCodigo: 'cadastros.clientes.acessar', efeito: 'CONCEDER' }],
      senhaConfirmacao: senha,
    },
  });
  assert.equal(govRes.response.status, 200);
  const lCom = await req('/api/auth/login', { method: 'POST', session: null, body: { username: 'com_perm_cli', senha } });
  tokenComPerm = lCom.data.tokenSessao;
});

after(async () => {
  globalThis.fetch = fetchOriginal;
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((ok) => server.close(ok));
  await db?.closeDb?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Clientes: migração 008, segurança RBAC, PF/PJ, código sequencial, validações, duplicidade, busca, edição, inativação e auditoria', async () => {
  const mig8 = await db.get('SELECT versao FROM schema_migrations WHERE versao = 8');
  assert.equal(Number(mig8?.versao), 8);

  // Não autenticado e sem permissão
  assert.equal((await req('/api/clientes', { session: null })).response.status, 401);
  assert.equal((await req('/api/clientes', { session: tokenSemPerm })).response.status, 403);
  assert.equal((await req('/api/clientes', { method: 'POST', session: tokenSemPerm, body: {} })).response.status, 403);

  // Validações de tipo, campos obrigatórios e documentos inválidos
  assert.equal((await req('/api/clientes', { method: 'POST', body: { tipoPessoa: 'X' } })).response.status, 400);
  assert.equal((await req('/api/clientes', { method: 'POST', body: { tipoPessoa: 'F', documento: '11111111111', nomeCompleto: 'A', nomeSistema: 'A' } })).response.status, 400);
  assert.equal((await req('/api/clientes', { method: 'POST', body: { tipoPessoa: 'J', documento: '11111111111111', nomeSistema: 'B' } })).response.status, 400);
  assert.equal((await req('/api/clientes', { method: 'POST', body: { tipoPessoa: 'F', cpf: '52998224725', cnpj: '19131243000197', nomeCompleto: 'A', nomeSistema: 'A' } })).response.status, 400);
  assert.equal((await req('/api/clientes', { method: 'POST', body: { tipoPessoa: 'F', documento: '52998224725', nomeSistema: 'Sem Nome Completo' } })).response.status, 400);

  // Criar cliente PF com usuário autorizado via RBAC e CPF formatado
  const pf = await req('/api/clientes', {
    method: 'POST',
    session: tokenComPerm,
    body: {
      tipoPessoa: 'F',
      documento: '529.982.247-25',
      nomeCompleto: 'João da Silva',
      nomeSistema: 'João Silva',
      telefone: '(11) 99999-0000',
      email: 'joao@example.test',
      cep: '01311-902',
      uf: 'sp',
    },
  });
  assert.equal(pf.response.status, 201);
  assert.equal(pf.data.cliente.codigoFormatado, 'CLI000001');
  assert.equal(pf.data.cliente.cpf, '52998224725');
  assert.equal(pf.data.cliente.cep, '01311902');
  assert.equal(pf.data.cliente.uf, 'SP');

  // Criar cliente PJ com CNPJ formatado
  const pj = await req('/api/clientes', {
    method: 'POST',
    session: tokenComPerm,
    body: {
      tipoPessoa: 'J',
      documento: '19.131.243/0001-97',
      razaoSocial: 'Mercado Central Ltda',
      nomeFantasia: 'Mercado Central',
      nomeSistema: 'Mercado Central',
    },
  });
  assert.equal(pj.response.status, 201);
  assert.equal(pj.data.cliente.codigoFormatado, 'CLI000002');
  assert.equal(pj.data.cliente.cnpj, '19131243000197');

  // Duplicidade de CPF e CNPJ -> 409
  assert.equal((await req('/api/clientes', { method: 'POST', body: { tipoPessoa: 'F', documento: '52998224725', nomeCompleto: 'Outro', nomeSistema: 'Outro' } })).response.status, 409);
  assert.equal((await req('/api/clientes', { method: 'POST', body: { tipoPessoa: 'J', documento: '19131243000197', nomeSistema: 'Outro PJ' } })).response.status, 409);

  // Consulta individual, inexistente e pesquisa por nome/documento
  assert.equal((await req('/api/clientes/inexistente-id')).response.status, 404);
  const porId = await req(`/api/clientes/${pf.data.cliente.id}`, { session: tokenComPerm });
  assert.equal(porId.response.status, 200);
  assert.equal(porId.data.cliente.nomeSistema, 'João Silva');

  const buscaNome = await req('/api/clientes?q=Mercado', { session: tokenComPerm });
  assert.equal(buscaNome.data.clientes.length, 1);
  const buscaDoc = await req('/api/clientes?q=529.982.247-25', { session: tokenComPerm });
  assert.equal(buscaDoc.data.clientes.length, 1);

  // Atualização mantendo código inalterado + inativação lógica
  const upd = await req(`/api/clientes/${pf.data.cliente.id}`, {
    method: 'PUT',
    session: tokenComPerm,
    body: {
      tipoPessoa: 'F',
      documento: '52998224725',
      nomeCompleto: 'João da Silva Neto',
      nomeSistema: 'João Neto',
      codigo: 9999,
      ativo: false,
    },
  });
  assert.equal(upd.response.status, 200);
  assert.equal(upd.data.cliente.codigo, 1);
  assert.equal(upd.data.cliente.ativo, false);

  const ativos = await req('/api/clientes?status=ATIVO', { session: tokenComPerm });
  assert.ok(!ativos.data.clientes.some((c) => c.id === pf.data.cliente.id));
  const inativos = await req('/api/clientes?status=INATIVO', { session: tokenComPerm });
  assert.ok(inativos.data.clientes.some((c) => c.id === pf.data.cliente.id));

  // Auditoria sem expor CPF completo
  const logs = await db.all("SELECT acao, detalhe FROM logs_acesso WHERE acao LIKE 'CLIENTE_%'");
  assert.ok(logs.some((l) => l.acao === 'CLIENTE_CRIADO'));
  assert.ok(logs.some((l) => l.acao === 'CLIENTE_INATIVADO'));
  assert.ok(logs.every((l) => !String(l.detalhe || '').includes('52998224725')));

  // Segurança frontend (sem innerHTML)
  const uiCode = fs.readFileSync(path.resolve('frontend/modulos/menu_inicial/cadastros/clientes/clientes.js'), 'utf8');
  assert.equal(uiCode.includes('innerHTML'), false);
});

test('Clientes: concorrência na geração de códigos, bloqueio concorrente de duplicidade e integridade SQLite', async () => {
  const [c1, c2] = await Promise.all([
    req('/api/clientes', {
      method: 'POST',
      body: { tipoPessoa: 'F', documento: '11144477735', nomeCompleto: 'Concorrente Um', nomeSistema: 'Concorrente 1' },
    }),
    req('/api/clientes', {
      method: 'POST',
      body: { tipoPessoa: 'J', documento: '04252011000110', razaoSocial: 'Concorrente Dois Ltda', nomeSistema: 'Concorrente 2' },
    }),
  ]);
  assert.equal(c1.response.status, 201);
  assert.equal(c2.response.status, 201);
  assert.notEqual(c1.data.cliente.codigo, c2.data.cliente.codigo);

  // Documento duplicado concorrente -> exatamente 1 (201) e 1 (409)
  const [d1, d2] = await Promise.all([
    req('/api/clientes', {
      method: 'POST',
      body: { tipoPessoa: 'J', documento: '33000167000101', razaoSocial: 'Dup Ltda', nomeSistema: 'Dup 1' },
    }),
    req('/api/clientes', {
      method: 'POST',
      body: { tipoPessoa: 'J', documento: '33000167000101', razaoSocial: 'Dup Ltda', nomeSistema: 'Dup 2' },
    }),
  ]);
  assert.deepEqual([d1.response.status, d2.response.status].sort(), [201, 409]);

  const intg = await db.verificarIntegridadeBanco();
  assert.equal(intg.integro, true);
  const fk = await db.all('PRAGMA foreign_key_check');
  assert.equal(fk.length, 0);
});

test('Clientes: cadastro HTTP com CNPJ alfanumérico e bloqueio de duplicidade normalizada', async () => {
  const criacao = await req('/api/clientes', {
    method: 'POST',
    session: tokenComPerm,
    body: {
      tipoPessoa: 'J',
      documento: '12.ABC.345/01DE-35',
      razaoSocial: 'Alfa Tecnologia Ltda',
      nomeFantasia: 'Alfa Tech',
      nomeSistema: 'Alfa Tech',
      uf: 'mg',
    },
  });
  assert.equal(criacao.response.status, 201);
  assert.equal(criacao.data.ok, true);
  assert.equal(criacao.data.cliente.cnpj, '12ABC34501DE35');

  const consulta = await req(`/api/clientes/${criacao.data.cliente.id}`, { session: tokenComPerm });
  assert.equal(consulta.response.status, 200);
  assert.equal(consulta.data.cliente.cnpj, '12ABC34501DE35');
  assert.equal(consulta.data.cliente.uf, 'MG');

  const dupSemMascara = await req('/api/clientes', {
    method: 'POST',
    session: tokenComPerm,
    body: {
      tipoPessoa: 'J',
      documento: '12ABC34501DE35',
      razaoSocial: 'Duplicada Sem Mascara Ltda',
      nomeSistema: 'Duplicada 1',
    },
  });
  assert.equal(dupSemMascara.response.status, 409);

  const dupMinuscula = await req('/api/clientes', {
    method: 'POST',
    session: tokenComPerm,
    body: {
      tipoPessoa: 'J',
      documento: '12.abc.345/01de-35',
      razaoSocial: 'Duplicada Minuscula Ltda',
      nomeSistema: 'Duplicada 2',
    },
  });
  assert.equal(dupMinuscula.response.status, 409);

  const qtd = await db.get("SELECT COUNT(*) AS total FROM clientes WHERE cnpj = '12ABC34501DE35'");
  assert.equal(Number(qtd?.total), 1);
});

test('Clientes: consulta CNPJ via POST /api/clientes/consulta-cnpj com RBAC e isolamento externo', async () => {
  const semAuth = await req('/api/clientes/consulta-cnpj', {
    method: 'POST',
    session: null,
    body: { cnpj: '19.131.243/0001-97' },
  });
  assert.equal(semAuth.response.status, 401);

  const semPerm = await req('/api/clientes/consulta-cnpj', {
    method: 'POST',
    session: tokenSemPerm,
    body: { cnpj: '19.131.243/0001-97' },
  });
  assert.equal(semPerm.response.status, 403);

  const cnpjInvalido = await req('/api/clientes/consulta-cnpj', {
    method: 'POST',
    session: tokenComPerm,
    body: { cnpj: '11.111.111/0001-11' },
  });
  assert.equal(cnpjInvalido.response.status, 400);

  try {
    // Indisponibilidade das fontes externas -> 503 sem expor detalhes internos
    globalThis.fetch = async (url, opts) => {
      if (String(url).startsWith(base)) return fetchOriginal(url, opts);
      throw new Error('ECONNREFUSED interno');
    };
    const indisponivel = await req('/api/clientes/consulta-cnpj', {
      method: 'POST',
      session: tokenComPerm,
      body: { cnpj: '19.131.243/0001-97' },
    });
    assert.equal(indisponivel.response.status, 503);
    assert.equal(String(indisponivel.data.error || '').includes('ECONNREFUSED'), false);

    // Resposta inválida / divergente das fontes externas -> 503 seguro
    globalThis.fetch = async (url, opts) => {
      if (String(url).startsWith(base)) return fetchOriginal(url, opts);
      return new Response(JSON.stringify({ cnpj: '00000000000191', taxId: '00000000000191' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const respInvalida = await req('/api/clientes/consulta-cnpj', {
      method: 'POST',
      session: tokenComPerm,
      body: { cnpj: '19.131.243/0001-97' },
    });
    assert.equal(respInvalida.response.status, 503);

    // Resposta válida -> 200 com mapeamento limpo e sem exposição de campos extras
    globalThis.fetch = async (url, opts) => {
      if (String(url).startsWith(base)) return fetchOriginal(url, opts);
      return new Response(
        JSON.stringify({
          cnpj: '19131243000197',
          razao_social: 'Empresa Consultada Ltda',
          nome_fantasia: 'Empresa Consultada',
          descricao_situacao_cadastral: 'ATIVA',
          ddd_telefone_1: '(11) 3333-4444',
          email: 'contato@consultada.test',
          cep: '01311-902',
          logradouro: 'Av Paulista',
          numero: '1000',
          municipio: 'São Paulo',
          uf: 'sp',
          campo_interno_externo: 'SEGREDO_NAO_EXPOR',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };
    const respValida = await req('/api/clientes/consulta-cnpj', {
      method: 'POST',
      session: tokenComPerm,
      body: { cnpj: '19.131.243/0001-97' },
    });
    assert.equal(respValida.response.status, 200);
    assert.equal(respValida.data.ok, true);
    assert.equal(respValida.data.dados.cnpj, '19131243000197');
    assert.equal(respValida.data.dados.razaoSocial, 'Empresa Consultada Ltda');
    assert.equal(respValida.data.dados.uf, 'SP');
    assert.equal(respValida.data.dados.campo_interno_externo, undefined);
  } finally {
    globalThis.fetch = fetchOriginal;
  }
});
