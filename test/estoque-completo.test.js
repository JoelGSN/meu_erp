import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const diretorioTeste = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-estoque-'));
process.env.API_BANCO_SQLITE_PATH = path.join(diretorioTeste, 'teste.sqlite');
const fetchOriginal = globalThis.fetch;
let servidor;
let baseUrl;
let token;
let all;
let closeDb;
let produtos;
let estoque;
let inventario;
let relatorios;
let compras;
let fornecedores;
let auth;
let proprietario;

function uuid() { return crypto.randomUUID(); }

async function requisitar(caminho, { metodo = 'GET', corpo, autenticada = true, tokenSessao = token } = {}) {
  const headers = {};
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  if (autenticada && tokenSessao) headers['x-session-token'] = tokenSessao;
  const resposta = await fetchOriginal(`${baseUrl}${caminho}`, {
    method: metodo,
    headers,
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  return { resposta, dados: await resposta.json().catch(() => ({})) };
}

before(async () => {
  const banco = await import('../src/core/db.js');
  ({ all, closeDb } = banco);
  await banco.aplicarMigracoesTeste();
  produtos = await import('../src/cadastros/produtos.js');
  estoque = await import('../src/estoque/estoque.js');
  inventario = await import('../src/estoque/inventario.js');
  relatorios = await import('../src/estoque/relatorios.js');
  compras = await import('../src/compras/compras.js');
  fornecedores = await import('../src/cadastros/fornecedores.js');
  auth = await import('../src/auth/auth.js');
  const { default: app } = await import('../src/core/server.js');
  servidor = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { servidor.once('listening', resolve); servidor.once('error', reject); });
  baseUrl = `http://127.0.0.1:${servidor.address().port}`;
  const username = `estoque-${Date.now()}`;
  const cadastro = await requisitar('/api/auth/cadastro', {
    metodo: 'POST', autenticada: false,
    corpo: { username, senha: 'TesteSeguro2026!', nomeExibicao: 'Proprietário Teste' },
  });
  assert.equal(cadastro.resposta.status, 201);
  const login = await requisitar('/api/auth/login', {
    metodo: 'POST', autenticada: false,
    corpo: { username, senha: 'TesteSeguro2026!' },
  });
  assert.equal(login.resposta.status, 200);
  token = login.dados.tokenSessao;
  const rows = await all("SELECT id, username, perfil, nome_exibicao FROM usuarios WHERE perfil='PROPRIETARIO' LIMIT 1");
  proprietario = rows[0];
});

after(async () => {
  globalThis.fetch = fetchOriginal;
  if (servidor) await new Promise((resolve) => servidor.close(resolve));
  if (closeDb) await closeDb();
  fs.rmSync(diretorioTeste, { recursive: true, force: true });
});

test('cadastros: depósitos, motivos de movimentação e parâmetros por produto+depósito', async () => {
  // Páginas HTML no lugar certo
  const pagDep = await fetchOriginal(`${baseUrl}/cadastros-depositos.html`);
  assert.equal(pagDep.status, 200);
  const pagMot = await fetchOriginal(`${baseUrl}/cadastros-motivos-estoque.html`);
  assert.equal(pagMot.status, 200);
  const pagPar = await fetchOriginal(`${baseUrl}/cadastros-parametros-estoque.html`);
  assert.equal(pagPar.status, 200);
  const pagRel = await fetchOriginal(`${baseUrl}/relatorios-estoque.html`);
  assert.equal(pagRel.status, 200);
  const menuCad = await (await fetchOriginal(`${baseUrl}/menu-cadastros.html`)).text();
  assert.match(menuCad, /cadastros-depositos\.html/);
  assert.match(menuCad, /cadastros-motivos-estoque\.html/);
  assert.match(menuCad, /cadastros-parametros-estoque\.html/);

  // Depósito: criar, editar, inativar, bloquear exclusão com vínculo, excluir sem vínculo
  const dep1 = await estoque.criarDeposito({ nome: 'Matriz', descricao: 'Principal', responsavel: 'João' }, proprietario);
  const dep2 = await estoque.criarDeposito({ nome: 'Filial Sul' }, proprietario);
  const depSemUso = await estoque.criarDeposito({ nome: 'Temporário' }, proprietario);
  assert.equal(dep1.codigo, 'DEP000001');
  const exSemUso = await estoque.excluirDeposito(depSemUso.id);
  assert.equal(exSemUso.excluido, true);

  // Motivos padrão carregados + criação de novo motivo
  const motivosIniciais = await estoque.listarMotivosMovimentacao({ incluirInativos: false });
  assert.ok(motivosIniciais.length >= 10);
  const motivoCustom = await estoque.criarMotivoMovimentacao({ tipo: 'ENTRADA', descricao: 'Doação recebida' });
  assert.match(motivoCustom.codigo, /^MOT\d{6}$/);
  await assert.rejects(estoque.criarMotivoMovimentacao({ tipo: 'ENTRADA', descricao: 'doação recebida' }), (e) => e.status === 409);

  // Parâmetros por Produto + Depósito
  const prod = await produtos.criarProduto({ operacaoId: uuid(), nome: 'Parafuso M8', marca: 'Vonder', modelo: 'Inox', unidadeMedida: 'UN', saldoInicial: '0' });
  await assert.rejects(
    estoque.criarParametroEstoque({ produtoId: prod.id, depositoId: dep1.id, estoqueMinimo: 10, pontoReposicao: 5, estoqueMaximo: 20 }),
    (e) => e.status === 400
  );
  const param1 = await estoque.criarParametroEstoque({ produtoId: prod.id, depositoId: dep1.id, estoqueMinimo: 10, pontoReposicao: 15, estoqueMaximo: 50 });
  const param2 = await estoque.criarParametroEstoque({ produtoId: prod.id, depositoId: dep2.id, estoqueMinimo: 2, pontoReposicao: 4, estoqueMaximo: 10 });
  assert.equal(param1.estoqueMinimo, 10);
  assert.equal(param2.estoqueMinimo, 2);
  await assert.rejects(
    estoque.criarParametroEstoque({ produtoId: prod.id, depositoId: dep1.id, estoqueMinimo: 1, pontoReposicao: 2 }),
    (e) => e.status === 409
  );

  // Depósito vinculado a parâmetro não pode ser excluído
  await assert.rejects(estoque.excluirDeposito(dep1.id), (e) => e.status === 409);
});

test('estoque: movimentações com motivo cadastrado, posição com filtros, indicadores e histórico filtrado', async () => {
  const dep = await estoque.criarDeposito({ nome: 'Almoxarifado Central' }, proprietario);
  const prod = await produtos.criarProduto({ operacaoId: uuid(), nome: 'Cabo HDMI', marca: 'Elgin', modelo: '2.0', unidadeMedida: 'UN', saldoInicial: '0' });
  await estoque.criarParametroEstoque({ produtoId: prod.id, depositoId: dep.id, estoqueMinimo: 5, pontoReposicao: 8, estoqueMaximo: 20 });

  const motivosEnt = await estoque.listarMotivosMovimentacao({ tipo: 'ENTRADA', incluirInativos: false });
  const motivoEnt = motivosEnt[0];

  const ent = await estoque.registrarMovimentacaoEstoque(prod.id, {
    tipo: 'ENTRADA',
    depositoId: dep.id,
    quantidade: '4',
    motivoId: motivoEnt.id,
    dataMovimentacao: '2026-12-10',
    observacoes: 'Lote inicial',
    operacaoId: uuid(),
  }, proprietario);
  assert.equal(ent.movimentacao.depositoId, dep.id);
  assert.equal(ent.movimentacao.origem, 'MANUAL');

  // Posição deve marcar ABAIXO_MINIMO (4 < 5)
  const pos = await estoque.listarPosicaoEstoque({ marca: 'Elgin', modelo: '2.0', depositoId: dep.id, situacao: 'ABAIXO_MINIMO' });
  assert.equal(pos.produtos.length, 1);
  assert.equal(pos.produtos[0].situacaoEstoque, 'ABAIXO_MINIMO');
  assert.equal(pos.produtos[0].estoqueMinimo, 5);

  const ind = await estoque.obterIndicadoresEstoque();
  assert.ok(ind.abaixoMinimo >= 1);

  // Histórico filtrado por depósito e origem
  const hist = await estoque.listarMovimentacoesEstoqueGeral({ depositoId: dep.id, origem: 'MANUAL', tipo: 'ENTRADA' });
  assert.ok(hist.movimentacoes.some((m) => m.produtoId === prod.id && m.observacoes === 'Lote inicial'));
});

test('inventário físico simplificado (3 contagens): sem saldo na contagem, saldo histórico na data, média exata, imutabilidade, permissões e exclusão com auditoria', async () => {
  const pagInv = await fetchOriginal(`${baseUrl}/inventario.html`);
  assert.equal(pagInv.status, 200);
  const menuEst = await (await fetchOriginal(`${baseUrl}/menu-estoque.html`)).text();
  assert.match(menuEst, /href="\/inventario\.html"/);

  const dep = await estoque.criarDeposito({ nome: 'Depósito Inventário' }, proprietario);
  const prod = await produtos.criarProduto({ operacaoId: uuid(), nome: 'Teclado USB', unidadeMedida: 'UN', saldoInicial: '0' });
  const prodZero = await produtos.criarProduto({ operacaoId: uuid(), nome: 'Cabo Força', unidadeMedida: 'UN', saldoInicial: '0' });

  // Entrada em 2026-12-10 (10 unidades) e saída posterior em 2026-12-12 (3 unidades)
  await estoque.registrarMovimentacaoEstoque(prod.id, { tipo: 'ENTRADA', depositoId: dep.id, quantidade: '10', dataMovimentacao: '2026-12-10', motivo: 'Carga 10/12', operacaoId: uuid() }, proprietario);
  await estoque.registrarMovimentacaoEstoque(prod.id, { tipo: 'SAIDA', depositoId: dep.id, quantidade: '3', dataMovimentacao: '2026-12-12', motivo: 'Saída 12/12', operacaoId: uuid() }, proprietario);

  // Listagem de produtos ativos para contagem NÃO expõe saldo do sistema e inclui prodZero
  const respProds = await requisitar('/api/estoque/inventarios/produtos-ativos');
  assert.equal(respProds.resposta.status, 200);
  const ativos = respProds.dados.produtos;
  assert.ok(ativos.some((p) => p.id === prodZero.id));
  assert.equal('estoqueAtual' in ativos[0], false);

  // Rejeita se faltar algum produto ativo ou se houver contagem vazia
  await assert.rejects(
    inventario.salvarInventarioTresContagens({
      operacaoId: uuid(),
      dataInventario: '2026-12-11',
      itens: [{ produtoId: prod.id, contagem1: '10', contagem2: '10', contagem3: '11' }],
    }, proprietario),
    (e) => e.status === 400
  );

  // Monta payload completo para todos os ativos, com data retroativa 2026-12-11 (saldo deve ser 10, ignorando saída de 12/12)
  const itensCompletos = ativos.map((p) => {
    if (p.id === prod.id) return { produtoId: p.id, contagem1: '10', contagem2: '10', contagem3: '11' };
    return { produtoId: p.id, contagem1: '0', contagem2: '0', contagem3: '0' };
  });
  const opInv = uuid();
  const salvo = await requisitar('/api/estoque/inventarios', {
    metodo: 'POST',
    corpo: { operacaoId: opInv, dataInventario: '2026-12-11', itens: itensCompletos },
  });
  assert.equal(salvo.resposta.status, 201);
  const inv = salvo.dados.inventario;
  const itemTeclado = inv.itens.find((i) => i.produtoId === prod.id);
  assert.equal(itemTeclado.saldoSistema, 10);
  assert.ok(Math.abs(itemTeclado.quantidadeInventariada - (31 / 3)) < 0.000001);
  assert.equal(itemTeclado.temDivergenciaContagens, true);
  assert.equal(itemTeclado.situacao, 'SOBRA');

  // Idempotência: reenviar mesmo operacaoId não duplica
  const reenvio = await requisitar('/api/estoque/inventarios', {
    metodo: 'POST',
    corpo: { operacaoId: opInv, dataInventario: '2026-12-11', itens: itensCompletos },
  });
  assert.equal(reenvio.resposta.status, 200);
  assert.equal(reenvio.dados.repetido, true);

  // Inventário NÃO alterou saldo real do estoque (segue 7 = 10 - 3)
  assert.equal(await estoque.saldoNoLocal(prod.id, 'UN', dep.id), 7_000_000);

  // Movimentação posterior NÃO altera o saldoSistema congelado no inventário
  await estoque.registrarMovimentacaoEstoque(prod.id, { tipo: 'ENTRADA', depositoId: dep.id, quantidade: '5', dataMovimentacao: '2026-12-11', motivo: 'Retroativa posterior', operacaoId: uuid() }, proprietario);
  const consultado = await inventario.obterInventario(inv.id);
  assert.equal(consultado.itens.find((i) => i.produtoId === prod.id).saldoSistema, 10);

  // Imutabilidade no banco (trigger bloqueia UPDATE)
  const { run } = await import('../src/core/db.js');
  await assert.rejects(run("UPDATE estoque_inventarios SET observacoes = 'alterado' WHERE id = ?", [inv.id]));
  await assert.rejects(run("UPDATE estoque_inventarios_itens SET contagem1_micros = 0 WHERE id = ?", [itemTeclado.id]));

  // CSV
  const csv = inventario.exportarInventarioCsv(consultado);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /Teclado USB/);

  // Permissões granulares: usuário apenas com visualizar não realiza nem exclui
  const uVis = `inv-vis-${Date.now()}`;
  await auth.criarUsuario({
    username: uVis,
    senha: 'TesteSeguro2026!',
    perfil: 'OPERADOR',
    'estoque.inventario.visualizar': 1,
  }, proprietario);
  const tokVis = (await requisitar('/api/auth/login', { metodo: 'POST', autenticada: false, corpo: { username: uVis, senha: 'TesteSeguro2026!' } })).dados.tokenSessao;
  assert.equal((await requisitar(`/api/estoque/inventarios/${inv.id}`, { tokenSessao: tokVis })).resposta.status, 200);
  assert.equal((await requisitar('/api/estoque/inventarios/produtos-ativos', { tokenSessao: tokVis })).resposta.status, 403);
  assert.equal((await requisitar(`/api/estoque/inventarios/${inv.id}`, { metodo: 'DELETE', tokenSessao: tokVis })).resposta.status, 403);

  // Exclusão transacional pelo proprietário + auditoria
  const del = await requisitar(`/api/estoque/inventarios/${inv.id}`, { metodo: 'DELETE' });
  assert.equal(del.resposta.status, 200);
  const logs = await all("SELECT * FROM logs_acesso WHERE acao = 'INVENTARIO_EXCLUIDO' ORDER BY criado_em DESC LIMIT 1");
  assert.equal(logs.length, 1);
  assert.match(logs[0].detalhe, new RegExp(inv.codigo));
});

test('compras: recebimento em depósito específico e estorno no mesmo depósito', async () => {
  const dep = await estoque.criarDeposito({ nome: 'Depósito Recebimento' }, proprietario);
  const forn = await fornecedores.criarFornecedor({ tipoPessoa: 'J', cnpj: '11222333000181', razaoSocial: 'Fornecedor Estoque Ltda', nomeSistema: 'Fornecedor Estoque' });
  const cc = await compras.criarCentroCusto({ nome: 'Operações' });
  const prod = await produtos.criarProduto({ operacaoId: uuid(), nome: 'Monitor 24', unidadeMedida: 'UN', saldoInicial: '0' });

  const ordensRes = await compras.criarOrdensCompra({
    operacaoId: uuid(),
    itens: [{ produtoId: prod.id, fornecedorId: forn.id, quantidade: '5', valorUnitario: '500.00' }],
    centroCustoId: cc.id,
  }, proprietario, { direta: true });
  const ordem = ordensRes.ordens[0];

  const rec = await compras.registrarRecebimentoCompra(ordem.id, {
    operacaoId: uuid(),
    documentoTipo: 'NF-e',
    documentoNumero: 'NF-999',
    dataEmissaoNF: '2026-12-10',
    depositoId: dep.id,
    itens: [{ ordemItemId: ordem.itens[0].id, quantidade: '5' }],
  }, proprietario);
  assert.equal(rec.repetido, false);
  assert.equal(await estoque.saldoNoLocal(prod.id, 'UN', dep.id), 5_000_000);

  const hist = await estoque.listarMovimentacoesEstoqueGeral({ depositoId: dep.id, origem: 'COMPRA' });
  assert.ok(hist.movimentacoes.some((m) => m.produtoId === prod.id && m.origem === 'COMPRA'));

  // Estorno deve sair do mesmo depósito
  await compras.estornarRecebimentoCompra(ordem.id, rec.recebimentoId, {
    operacaoId: uuid(),
    justificativa: 'Mercadoria devolvida ao fornecedor',
  }, proprietario);
  assert.equal(await estoque.saldoNoLocal(prod.id, 'UN', dep.id), 0);

  // Filtro de múltiplos status na listagem de Ordens de Compra
  const ordCancelada = (await compras.criarOrdensCompra({
    operacaoId: uuid(),
    itens: [{ produtoId: prod.id, fornecedorId: forn.id, quantidade: '1', valorUnitario: '100.00' }],
    centroCustoId: cc.id,
  }, proprietario, { direta: true })).ordens[0];
  await compras.cancelarOrdemCompra(ordCancelada.id, { justificativa: 'Cancelamento para teste de filtro' }, proprietario);
  const semCancelada = await requisitar('/api/compras/ordens?status=RASCUNHO,CONFIRMADA,PARCIALMENTE_RECEBIDA,RECEBIDA');
  assert.equal(semCancelada.resposta.status, 200);
  assert.ok(semCancelada.dados.ordens.some((o) => o.id === ordem.id));
  assert.ok(!semCancelada.dados.ordens.some((o) => o.id === ordCancelada.id));
});

test('permissões granulares e relatórios/exportação CSV', async () => {
  const prod = await produtos.criarProduto({ operacaoId: uuid(), nome: 'Mouse Óptico', unidadeMedida: 'UN', saldoInicial: '5' });
  const uEnt = `user-entrada-${Date.now()}`;
  await auth.criarUsuario({
    username: uEnt,
    senha: 'TesteSeguro2026!',
    perfil: 'OPERADOR',
    'estoque.posicao.visualizar': 1,
    'estoque.entrada.registrar': 1,
  }, proprietario);
  const login = await requisitar('/api/auth/login', { metodo: 'POST', autenticada: false, corpo: { username: uEnt, senha: 'TesteSeguro2026!' } });
  const tok = login.dados.tokenSessao;

  // Pode registrar ENTRADA
  const okEnt = await requisitar('/api/estoque/movimentacoes', {
    metodo: 'POST', tokenSessao: tok,
    corpo: { produtoId: prod.id, tipo: 'ENTRADA', quantidade: '2', motivo: 'Entrada permitida', operacaoId: uuid() },
  });
  assert.equal(okEnt.resposta.status, 200);

  // Não pode registrar SAIDA, AJUSTE, TRANSFERENCIA, INVENTARIO nem RELATORIOS
  const negSaida = await requisitar('/api/estoque/movimentacoes', {
    metodo: 'POST', tokenSessao: tok,
    corpo: { produtoId: prod.id, tipo: 'SAIDA', quantidade: '1', motivo: 'Sem perm', operacaoId: uuid() },
  });
  assert.equal(negSaida.resposta.status, 403);
  const negRel = await requisitar('/api/estoque/relatorios?tipo=POSICAO_ATUAL', { tokenSessao: tok });
  assert.equal(negRel.resposta.status, 403);

  // Proprietário gera relatório e CSV
  const rel = await relatorios.gerarRelatorioEstoque({ tipo: 'POSICAO_ATUAL' });
  assert.ok(rel.linhas.length >= 1);
  const csv = relatorios.exportarRelatorioCsv(rel);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /Mouse Óptico/);
});
