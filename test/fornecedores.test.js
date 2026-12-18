import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const diretorioTeste = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-fornecedores-'));
process.env.API_BANCO_SQLITE_PATH = path.join(diretorioTeste, 'teste.sqlite');

const fetchOriginal = globalThis.fetch;
let servidor;
let baseUrl;
let token;
let modoConsulta = 'sucesso';

async function requisitar(caminho, { metodo = 'GET', corpo, autenticada = true } = {}) {
  const headers = {};
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  if (autenticada && token) headers['x-session-token'] = token;
  const resposta = await fetchOriginal(`${baseUrl}${caminho}`, {
    method: metodo,
    headers,
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  return { resposta, dados: await resposta.json().catch(() => ({})) };
}

before(async () => {
  const { aplicarMigracoesTeste } = await import('../src/core/db.js');
  await aplicarMigracoesTeste();
  const { default: app } = await import('../src/core/server.js');
  servidor = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    servidor.once('listening', resolve);
    servidor.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${servidor.address().port}`;

  const username = `teste-${Date.now()}`;
  const cadastro = await requisitar('/api/auth/cadastro', {
    metodo: 'POST', autenticada: false,
    corpo: { username, senha: 'TesteSeguro2026!', nomeExibicao: 'Teste' },
  });
  assert.equal(cadastro.resposta.status, 201);
  const login = await requisitar('/api/auth/login', {
    metodo: 'POST', autenticada: false,
    corpo: { username, senha: 'TesteSeguro2026!' },
  });
  assert.equal(login.resposta.status, 200);
  token = login.dados.tokenSessao;
});

after(async () => {
  globalThis.fetch = fetchOriginal;
  if (servidor) await new Promise((resolve) => servidor.close(resolve));
  const { closeDb } = await import('../src/core/db.js');
  await closeDb();
  fs.rmSync(diretorioTeste, { recursive: true, force: true });
});

test('fornecedores: consulta, validação, cadastro, duplicidade, pesquisa e edição', async () => {
  const pagina = await fetchOriginal(`${baseUrl}/fornecedores.html`);
  assert.equal(pagina.status, 200);
  assert.match(await pagina.text(), /Fornecedores/);
  const submenu = await fetchOriginal(`${baseUrl}/menu-cadastros.html`);
  assert.match(await submenu.text(), /href="\/fornecedores\.html"/);

  const semSessao = await requisitar('/api/fornecedores', { autenticada: false });
  assert.equal(semSessao.resposta.status, 401);

  let chamadasExterna = 0;
  globalThis.fetch = async (url, opcoes) => {
    const urlTexto = String(url);
    if (urlTexto.startsWith('https://api.cnpja.com/v2/establishments/')) {
      chamadasExterna += 1;
      if (modoConsulta === 'indisponivel') throw new Error('simulação de indisponibilidade');
      if (modoConsulta === 'nao-encontrado') return new Response('{}', { status: 404 });
      return new Response(JSON.stringify({
        taxId: urlTexto.split('/').at(-1), tradeName: 'Empresa Alternativa',
        company: { legalName: 'Empresa Alternativa Ltda' }, status: { code: 'ACTIVE', label: 'Ativa' },
        phones: [{ number: '+5511999999999' }], emails: [{ address: 'contato@alternativa.test' }],
        address: { street: 'Rua Teste', number: '10', details: 'Sala 2', district: 'Centro', city: 'São Paulo', state: 'SP', postalCode: '01001000' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (!urlTexto.startsWith('https://brasilapi.com.br/api/cnpj/v1/')) return fetchOriginal(url, opcoes);
    chamadasExterna += 1;
    if (modoConsulta === 'indisponivel') throw new Error('simulação de indisponibilidade');
    if (modoConsulta === 'nao-encontrado') return new Response('{}', { status: 404 });
    if (modoConsulta === 'brasilapi-429') return new Response('{}', { status: 429 });
    return new Response(JSON.stringify({
      cnpj: urlTexto.split('/').at(-1), razao_social: 'Empresa de Teste Ltda', nome_fantasia: 'Empresa Teste',
      descricao_situacao_cadastral: 'ATIVA', ddd_telefone_1: '1133334444', email: 'contato@empresa.test',
      cep: '01311902', logradouro: 'Avenida Paulista', numero: '37', complemento: 'Andar 4',
      bairro: 'Bela Vista', municipio: 'São Paulo', uf: 'SP',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const consultaInvalida = await requisitar('/api/fornecedores/consulta-cnpj', {
    metodo: 'POST', corpo: { cnpj: '11111111111111' },
  });
  assert.equal(consultaInvalida.resposta.status, 400);
  assert.equal(chamadasExterna, 0);

  const consulta = await requisitar('/api/fornecedores/consulta-cnpj', {
    metodo: 'POST', corpo: { cnpj: '19.131.243/0001-97' },
  });
  assert.equal(consulta.resposta.status, 200);
  assert.equal(consulta.dados.dados.razaoSocial, 'Empresa de Teste Ltda');
  assert.equal(consulta.dados.dados.inscricaoEstadual, null);
  assert.equal(consulta.dados.dados.telefone, '1133334444');

  const consultaAlfanumerica = await requisitar('/api/fornecedores/consulta-cnpj', {
    metodo: 'POST', corpo: { cnpj: '12.ABC.345/01DE-35' },
  });
  assert.equal(consultaAlfanumerica.resposta.status, 200);
  assert.equal(consultaAlfanumerica.dados.dados.cnpj, '12ABC34501DE35');

  modoConsulta = 'brasilapi-429';
  const consultaAlternativa = await requisitar('/api/fornecedores/consulta-cnpj', {
    metodo: 'POST', corpo: { cnpj: '19131243000197' },
  });
  assert.equal(consultaAlternativa.resposta.status, 200);
  assert.equal(consultaAlternativa.dados.dados.razaoSocial, 'Empresa Alternativa Ltda');
  assert.equal(consultaAlternativa.dados.dados.telefone, '+5511999999999');

  modoConsulta = 'indisponivel';
  const indisponivel = await requisitar('/api/fornecedores/consulta-cnpj', {
    metodo: 'POST', corpo: { cnpj: '19131243000197' },
  });
  assert.equal(indisponivel.resposta.status, 503);
  assert.match(indisponivel.dados.error, /preencher os dados manualmente/);
  modoConsulta = 'nao-encontrado';
  const naoEncontrado = await requisitar('/api/fornecedores/consulta-cnpj', {
    metodo: 'POST', corpo: { cnpj: '19131243000197' },
  });
  assert.equal(naoEncontrado.resposta.status, 404);
  modoConsulta = 'sucesso';

  const cadastroEmpresa = await requisitar('/api/fornecedores', {
    metodo: 'POST', corpo: {
      tipoPessoa: 'J', documento: '19.131.243/0001-97', nomeSistema: 'Fornecedor Principal',
      razaoSocial: 'Empresa de Teste Ltda', situacaoCadastral: 'ATIVA', cep: '01311-902', uf: 'sp',
    },
  });
  assert.equal(cadastroEmpresa.resposta.status, 201);
  const idEmpresa = cadastroEmpresa.dados.fornecedor.id;
  assert.equal(cadastroEmpresa.dados.fornecedor.cnpj, '19131243000197');

  const cadastroCnpjAlfanumerico = await requisitar('/api/fornecedores', {
    metodo: 'POST', corpo: { tipoPessoa: 'J', documento: '12.ABC.345/01DE-35', nomeSistema: 'Fornecedor Alfanumérico' },
  });
  assert.equal(cadastroCnpjAlfanumerico.resposta.status, 201);
  assert.equal(cadastroCnpjAlfanumerico.dados.fornecedor.cnpj, '12ABC34501DE35');
  const dvCnpjAlfanumericoInvalido = await requisitar('/api/fornecedores', {
    metodo: 'POST', corpo: { tipoPessoa: 'J', documento: '12ABC34501DE36', nomeSistema: 'CNPJ inválido' },
  });
  assert.equal(dvCnpjAlfanumericoInvalido.resposta.status, 400);
  const letrasInvalidasNoCnpj = await requisitar('/api/fornecedores', {
    metodo: 'POST', corpo: { tipoPessoa: 'J', documento: '12@BC34501DE35', nomeSistema: 'CNPJ inválido' },
  });
  assert.equal(letrasInvalidasNoCnpj.resposta.status, 400);

  const duplicado = await requisitar('/api/fornecedores', {
    metodo: 'POST', corpo: { tipoPessoa: 'J', documento: '19131243000197', nomeSistema: 'Duplicado' },
  });
  assert.equal(duplicado.resposta.status, 409);

  const cpfInvalido = await requisitar('/api/fornecedores', {
    metodo: 'POST', corpo: { tipoPessoa: 'F', documento: '11111111111', nomeSistema: 'CPF inválido', nomeCompleto: 'Pessoa Teste' },
  });
  assert.equal(cpfInvalido.resposta.status, 400);

  const cadastroPessoa = await requisitar('/api/fornecedores', {
    metodo: 'POST', corpo: {
      tipoPessoa: 'F', documento: '529.982.247-25', nomeSistema: 'Prestador de Serviços',
      nomeCompleto: 'Pessoa Fornecedora', email: 'pessoa@example.test',
    },
  });
  assert.equal(cadastroPessoa.resposta.status, 201);
  const idPessoa = cadastroPessoa.dados.fornecedor.id;
  assert.equal(cadastroPessoa.dados.fornecedor.cpf, '52998224725');
  const segundaPessoa = await requisitar('/api/fornecedores', {
    metodo: 'POST', corpo: { tipoPessoa: 'F', documento: '111.444.777-35', nomeSistema: 'Segunda Pessoa', nomeCompleto: 'Segunda Pessoa' },
  });
  assert.equal(segundaPessoa.resposta.status, 201);
  const documentoDuplicadoNaEdicao = await requisitar(`/api/fornecedores/${encodeURIComponent(segundaPessoa.dados.fornecedor.id)}`, {
    metodo: 'PUT', corpo: { tipoPessoa: 'F', documento: '52998224725', nomeSistema: 'Segunda Pessoa', nomeCompleto: 'Segunda Pessoa' },
  });
  assert.equal(documentoDuplicadoNaEdicao.resposta.status, 409);

  const pesquisa = await requisitar('/api/fornecedores?q=Prestador&tipo=F');
  assert.equal(pesquisa.resposta.status, 200);
  assert.equal(pesquisa.dados.fornecedores.length, 1);
  assert.equal(pesquisa.dados.fornecedores[0].id, idPessoa);
  assert.equal(Object.hasOwn(pesquisa.dados.fornecedores[0], 'email'), false);
  const pesquisaDocumento = await requisitar('/api/fornecedores?q=529.982.247-25');
  assert.equal(pesquisaDocumento.dados.fornecedores.length, 1);

  const edicao = await requisitar(`/api/fornecedores/${encodeURIComponent(idPessoa)}`, {
    metodo: 'PUT', corpo: {
      tipoPessoa: 'F', documento: '52998224725', nomeSistema: 'Prestador Atualizado',
      nomeCompleto: 'Pessoa Fornecedora', email: 'novo@example.test',
    },
  });
  assert.equal(edicao.resposta.status, 200);
  assert.equal(edicao.dados.fornecedor.id, idPessoa);
  assert.equal(edicao.dados.fornecedor.nomeSistema, 'Prestador Atualizado');

  const consultaEmpresaSalva = await requisitar(`/api/fornecedores/${encodeURIComponent(idEmpresa)}`);
  assert.equal(consultaEmpresaSalva.resposta.status, 200);
  assert.equal(consultaEmpresaSalva.dados.fornecedor.nomeSistema, 'Fornecedor Principal');
});
