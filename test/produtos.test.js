import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const diretorioTeste = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-produtos-'));
process.env.API_BANCO_SQLITE_PATH = path.join(diretorioTeste, 'teste.sqlite');
const fetchOriginal = globalThis.fetch;
let servidor;
let baseUrl;
let token;
let run;
let all;
let closeDb;
let produtos;
let estoque;
let auth;

function uuid(){return crypto.randomUUID();}

async function requisitar(caminho,{metodo='GET',corpo,autenticada=true,tokenSessao=token}={}){
  const headers={};if(corpo!==undefined)headers['Content-Type']='application/json';if(autenticada&&tokenSessao)headers['x-session-token']=tokenSessao;
  const resposta=await fetchOriginal(`${baseUrl}${caminho}`,{method:metodo,headers,body:corpo===undefined?undefined:JSON.stringify(corpo)});
  return {resposta,dados:await resposta.json().catch(()=>({}))};
}

before(async()=>{
  const banco=await import('../src/core/db.js');({run,all,closeDb}=banco);await banco.aplicarMigracoesTeste();
  produtos=await import('../src/cadastros/produtos.js');
  estoque=await import('../src/estoque/estoque.js');
  auth=await import('../src/auth/auth.js');
  const {default:app}=await import('../src/core/server.js');
  servidor=app.listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>{servidor.once('listening',resolve);servidor.once('error',reject);});
  baseUrl=`http://127.0.0.1:${servidor.address().port}`;
  const username=`produtos-${Date.now()}`;
  const cadastro=await requisitar('/api/auth/cadastro',{metodo:'POST',autenticada:false,corpo:{username,senha:'TesteSeguro2026!',nomeExibicao:'Teste Estoque'}});
  assert.equal(cadastro.resposta.status,201);
  const login=await requisitar('/api/auth/login',{metodo:'POST',autenticada:false,corpo:{username,senha:'TesteSeguro2026!'}});
  assert.equal(login.resposta.status,200);token=login.dados.tokenSessao;
});

after(async()=>{
  globalThis.fetch=fetchOriginal;
  if(servidor)await new Promise(resolve=>servidor.close(resolve));
  if(closeDb)await closeDb();
  fs.rmSync(diretorioTeste,{recursive:true,force:true});
});

test('produtos: menu, autenticação e endpoints do cadastro',async()=>{
  const pagina=await fetchOriginal(`${baseUrl}/produtos.html`);
  assert.equal(pagina.status,200);assert.match(await pagina.text(),/Produtos e estoque/);
  const paginaCategorias=await fetchOriginal(`${baseUrl}/categorias-produtos.html`);
  assert.equal(paginaCategorias.status,200);assert.match(await paginaCategorias.text(),/Categorias de produtos/);
  const menu=await fetchOriginal(`${baseUrl}/menu-cadastros.html`);
  assert.match(await menu.text(),/href="\/produtos\.html"/);
  const semSessao=await requisitar('/api/cadastros/produtos',{autenticada:false});assert.equal(semSessao.resposta.status,401);
  const categoria=await requisitar('/api/cadastros/categorias-produtos',{metodo:'POST',corpo:{nome:'Categoria de API'}});
  assert.equal(categoria.resposta.status,201);assert.equal(categoria.dados.categoria.codigo,'CAT000001');
  const produto=await requisitar('/api/cadastros/produtos',{metodo:'POST',corpo:{operacaoId:uuid(),nome:'Produto de API',unidadeMedida:'UN',categoriaId:categoria.dados.categoria.id,saldoInicial:'2.5'}});
  assert.equal(produto.resposta.status,201);assert.equal(produto.dados.produto.codigo,'PROD000001');assert.equal(produto.dados.produto.estoqueAtual,2.5);
});

test('categorias: códigos, duplicidade normalizada, edição e vínculo histórico',async()=>{
  const categoria=await produtos.criarCategoriaProduto({nome:'  Matéria   prima  ',descricao:'Insumos'});
  assert.equal(categoria.codigo,'CAT000002');
  await assert.rejects(produtos.criarCategoriaProduto({nome:'matéria prima'}),e=>e.status===409);
  const item=await produtos.criarProduto({operacaoId:uuid(),nome:'Papel A4',categoriaId:categoria.id,unidadeMedida:'PCT',codigoBarras:'000123',saldoInicial:'50'});
  assert.equal(item.codigo,'PROD000002');assert.equal(item.estoqueAtual,50);
  const repetido=await produtos.criarProduto({operacaoId:uuid(),nome:'não usado',unidadeMedida:'UN',saldoInicial:'0'}).catch(e=>e);
  assert.equal(repetido.codigo,'PROD000003');
  const duplicado=await produtos.criarProduto({operacaoId:uuid(),nome:'Duplicado',unidadeMedida:'UN',codigoBarras:'000123',saldoInicial:'0'}).catch(e=>e);
  assert.equal(duplicado.status,409);
  await produtos.atualizarCategoriaProduto(categoria.id,{nome:categoria.nome,descricao:'Arquivada',status:'INATIVA'});
  const vinculo=await produtos.obterProduto(item.id);assert.equal(vinculo.categoriaId,categoria.id);assert.equal(vinculo.categoria,'Matéria prima');
  await assert.rejects(produtos.criarProduto({operacaoId:uuid(),nome:'Produto sem categoria ativa',categoriaId:categoria.id,unidadeMedida:'UN'}),e=>e.status===409);
  const reenvio=await produtos.criarProduto({operacaoId:(await all('SELECT operacao_criacao_id FROM produtos WHERE id=?',[item.id]))[0].operacao_criacao_id,nome:item.nome,categoriaId:item.categoriaId,unidadeMedida:item.unidadeMedida,codigoBarras:item.codigoBarras,saldoInicial:'50'});
  assert.equal(reenvio.id,item.id);assert.equal(reenvio.estoqueAtual,50);
});

test('estoque: entradas, saídas, ajuste, idempotência, histórico e unidade controlada',async()=>{
  const produto=await produtos.criarProduto({operacaoId:uuid(),nome:'Tinta',unidadeMedida:'LT',saldoInicial:'1.25'});
  const usuario={id:'usuario-teste',username:'teste',nomeExibicao:'Operador Teste'};
  const entradaId=uuid();
  const entrada=await produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'ENTRADA',quantidade:'0.25',motivo:'Compra recebida',operacaoId:entradaId},usuario);
  assert.equal(entrada.produto.estoqueAtual,1.5);
  const reenvio=await produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'ENTRADA',quantidade:'0.25',motivo:'Compra recebida',operacaoId:entradaId},usuario);
  assert.equal(reenvio.repetida,true);assert.equal(reenvio.produto.estoqueAtual,1.5);
  await assert.rejects(produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'ENTRADA',quantidade:'1',motivo:'Outro valor',operacaoId:entradaId},usuario),e=>e.status===409);
  const saida=await produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'SAIDA',quantidade:'0.5',motivo:'Consumo',operacaoId:uuid()},usuario);
  assert.equal(saida.produto.estoqueAtual,1);
  await assert.rejects(produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'SAIDA',quantidade:'2',motivo:'Excesso',operacaoId:uuid()},usuario),e=>e.status===400);
  assert.equal((await produtos.obterProduto(produto.id)).estoqueAtual,1);
  const ajustePos=await produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'AJUSTE',saldoDesejado:'3.75',motivo:'Contagem física',operacaoId:uuid()},usuario);
  assert.equal(ajustePos.movimentacao.quantidade,2.75);assert.equal(ajustePos.movimentacao.efeito,1);assert.equal(ajustePos.produto.estoqueAtual,3.75);
  const ajusteNeg=await produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'AJUSTE',saldoDesejado:'0.5',motivo:'Correção de inventário',operacaoId:uuid()},usuario);
  assert.equal(ajusteNeg.movimentacao.efeito,-1);assert.equal(ajusteNeg.produto.estoqueAtual,0.5);
  await assert.rejects(produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'ENTRADA',quantidade:'0',motivo:'Zero',operacaoId:uuid()},usuario),e=>e.status===400);
  const historico=await produtos.listarMovimentacoesEstoque(produto.id,{tipo:'TODOS'});
  assert.equal(historico.paginacao.total,5);assert.ok(historico.movimentacoes.some(m=>m.usuario==='Operador Teste'));
  await assert.rejects(produtos.atualizarProduto(produto.id,{nome:'Tinta',unidadeMedida:'ML'}),e=>e.status===409);
  const alterado=await produtos.atualizarProduto(produto.id,{nome:'Tinta',unidadeMedida:'ML',confirmarAjusteUnidade:true,motivoAlteracaoUnidade:'Conversão após conferência',saldoNovaUnidade:'750'});
  assert.equal(alterado.estoqueAtual,750);assert.equal(alterado.unidadeMedida,'ML');assert.equal(alterado.codigo,produto.codigo);
  const depoisUnidade=await produtos.listarMovimentacoesEstoque(produto.id,{tipo:'AJUSTE'});
  assert.equal(depoisUnidade.paginacao.total,4);
  const eventoUnidade=await produtos.listarMovimentacoesEstoque(produto.id,{tipo:'ALTERACAO_UNIDADE'});
  assert.equal(eventoUnidade.paginacao.total,1);assert.equal(eventoUnidade.movimentacoes[0].quantidade,null);
  assert.equal(eventoUnidade.movimentacoes[0].referencia,'LT -> ML');
});

test('estoque: bloqueia produto inativo, não duplica saídas concorrentes e pagina filtros',async()=>{
  const produto=await produtos.criarProduto({operacaoId:uuid(),nome:'Item concorrente',unidadeMedida:'UN',saldoInicial:'1'});
  const tentativas=await Promise.allSettled([
    produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'SAIDA',quantidade:'1',motivo:'Consumo 1',operacaoId:uuid()}),
    produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'SAIDA',quantidade:'1',motivo:'Consumo 2',operacaoId:uuid()}),
  ]);
  assert.equal(tentativas.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(tentativas.filter(r=>r.status==='rejected').length,1);
  assert.equal((await produtos.obterProduto(produto.id)).estoqueAtual,0);
  await produtos.atualizarProduto(produto.id,{nome:'Item concorrente',unidadeMedida:'UN',status:'INATIVO'});
  await assert.rejects(produtos.registrarMovimentacaoEstoque(produto.id,{tipo:'ENTRADA',quantidade:'1',motivo:'Produto inativo',operacaoId:uuid()}),e=>e.status===409);
  const lista=await produtos.listarProdutos({q:'Item concorrente',status:'INATIVO',estoqueZero:true,pagina:1,limite:1});
  assert.equal(lista.paginacao.total,1);assert.equal(lista.produtos[0].id,produto.id);
});

test('cadastro de produto e saldo inicial são revertidos juntos em caso de falha',async()=>{
  await run(`CREATE TRIGGER falha_saldo_inicial_teste BEFORE INSERT ON movimentacoes_estoque
    WHEN NEW.tipo='SALDO_INICIAL' BEGIN SELECT RAISE(ABORT, 'falha simulada'); END`);
  await assert.rejects(produtos.criarProduto({operacaoId:uuid(),nome:'Cadastro deve reverter',unidadeMedida:'UN',saldoInicial:'10'}));
  const encontrados=await all('SELECT id FROM produtos WHERE nome=?',['Cadastro deve reverter']);
  assert.equal(encontrados.length,0);
  await run('DROP TRIGGER falha_saldo_inicial_teste');
});

test('estoque: posição por depósito, transferência e controle independente de permissões',async()=>{
  const pagina=await fetchOriginal(`${baseUrl}/estoque.html`);
  assert.equal(pagina.status,200);
  assert.match(await pagina.text(),/Posição do estoque/);
  const menu=await fetchOriginal(`${baseUrl}/menu.html`);
  assert.match(await menu.text(),/href="\/estoque\.html"/);
  const menuEstoque=await fetchOriginal(`${baseUrl}/menu-estoque.html`);
  assert.match(await menuEstoque.text(),/href="\/estoque\.html"/);

  const produto=await produtos.criarProduto({operacaoId:uuid(),nome:'Item para transferir',unidadeMedida:'UN',saldoInicial:'6'});
  const origemAntes=await estoque.listarPosicaoEstoque({q:produto.nome,status:'TODOS',depositoId:'SEM_DEPOSITO'});
  assert.equal(origemAntes.produtos[0].estoque,6);
  const deposito=await estoque.criarDeposito({nome:'Depósito de teste'});
  const transferir={produtoId:produto.id,depositoDestinoId:deposito.id,quantidade:'2',motivo:'Organização de estoque',operacaoId:uuid()};
  const transferencia=await estoque.transferirEstoque(transferir,{id:'usuario-teste',username:'teste'});
  assert.equal(transferencia.repetida,false);
  assert.equal((await estoque.transferirEstoque(transferir,{id:'usuario-teste',username:'teste'})).repetida,true);
  const saldoDestino=await estoque.listarPosicaoEstoque({q:produto.nome,status:'TODOS',depositoId:deposito.id});
  const saldoOrigem=await estoque.listarPosicaoEstoque({q:produto.nome,status:'TODOS',depositoId:'SEM_DEPOSITO'});
  const posicaoTotal=await estoque.listarPosicaoEstoque({q:produto.nome,status:'TODOS'});
  assert.equal(saldoDestino.produtos[0].estoque,2);
  assert.equal(saldoOrigem.produtos[0].estoque,4);
  assert.equal(posicaoTotal.produtos[0].estoqueTotal,6);
  assert.ok((await estoque.listarMovimentacoesEstoqueGeral()).movimentacoes.some((row)=>row.tipo==='TRANSFERENCIA'&&row.produto==='Item para transferir'));
  await assert.rejects(estoque.criarDeposito({nome:' depósito de TESTE '}),e=>e.status===409);

  const proprietario=await (async()=>{const rows=await all("SELECT id, username, perfil FROM usuarios WHERE perfil='PROPRIETARIO' LIMIT 1");return rows[0];})();
  const username=`estoque-leitura-${Date.now()}`;
  await auth.criarUsuario({username,senha:'TesteSeguro2026!',perfil:'OPERADOR','estoque.posicao.visualizar':1},proprietario);
  const login=await requisitar('/api/auth/login',{metodo:'POST',autenticada:false,corpo:{username,senha:'TesteSeguro2026!'}});
  const leitura=await requisitar('/api/estoque/posicao',{tokenSessao:login.dados.tokenSessao});
  assert.equal(leitura.resposta.status,200);
  const semRegistrar=await requisitar('/api/estoque/movimentacoes',{metodo:'POST',tokenSessao:login.dados.tokenSessao,corpo:{produtoId:produto.id,tipo:'ENTRADA',quantidade:'1',motivo:'Sem permissão',operacaoId:uuid()}});
  assert.equal(semRegistrar.resposta.status,403);
  const semHistorico=await requisitar('/api/estoque/movimentacoes',{tokenSessao:login.dados.tokenSessao});
  assert.equal(semHistorico.resposta.status,403);
});
