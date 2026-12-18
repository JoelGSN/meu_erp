import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'api-banco-cadastros-fin-'));
process.env.API_BANCO_SQLITE_PATH=path.join(dir,'teste.sqlite');
const fetchOriginal=globalThis.fetch;let server,base,db,token,produto;
const uuid=()=>crypto.randomUUID();
async function req(url,{method='GET',body,session=token}={}){const headers={};if(body!==undefined)headers['Content-Type']='application/json';if(session)headers['x-session-token']=session;const response=await fetchOriginal(base+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return{response,data:await response.json().catch(()=>({}))};}

before(async()=>{
  db=await import('../src/core/db.js');await db.aplicarMigracoesTeste();const mod=await import('../src/core/server.js');server=mod.default.listen(0,'127.0.0.1');await new Promise((ok,bad)=>{server.once('listening',ok);server.once('error',bad);});base=`http://127.0.0.1:${server.address().port}`;
  const senha='TesteSeguro2026!';const signup=await req('/api/auth/cadastro',{method:'POST',session:'',body:{username:'dono-cadastros',senha,nomeExibicao:'Dono'}});assert.equal(signup.response.status,201);
  const login=await req('/api/auth/login',{method:'POST',session:'',body:{username:'dono-cadastros',senha}});assert.equal(login.response.status,200);token=login.data.tokenSessao;
  const p=await req('/api/cadastros/produtos',{method:'POST',body:{operacaoId:uuid(),nome:'Produto para solicitação',unidadeMedida:'UN',saldoInicial:'0'}});assert.equal(p.response.status,201,JSON.stringify(p.data));produto=p.data.produto;
});
after(async()=>{globalThis.fetch=fetchOriginal;if(server)await new Promise(r=>server.close(r));if(db?.closeDb)await db.closeDb();fs.rmSync(dir,{recursive:true,force:true});});

test('centros de custo, condições de pagamento, permissões e vínculo da solicitação',async()=>{
  const api='/api/cadastros/centros-custo';
  const pai=await req(api,{method:'POST',body:{nome:'Administrativo',departamento:'Administração',responsavel:'Ana'}});assert.equal(pai.response.status,201,JSON.stringify(pai.data));assert.match(pai.data.centro.codigo,/^CC\d{6}$/);
  const filho=await req(api,{method:'POST',body:{nome:'Compras',centroCustoPaiId:pai.data.centro.id}});assert.equal(filho.response.status,201);assert.equal(filho.data.centro.centro_custo_pai,'Administrativo');
  const self=await req(`${api}/${pai.data.centro.id}`,{method:'PUT',body:{nome:'Administrativo',centroCustoPaiId:pai.data.centro.id}});assert.equal(self.response.status,400);
  const dup=await req(api,{method:'POST',body:{nome:' compras '}});assert.equal(dup.response.status,409);
  const edited=await req(`${api}/${filho.data.centro.id}`,{method:'PUT',body:{nome:'Suprimentos',departamento:'Operações',centroCustoPaiId:pai.data.centro.id}});assert.equal(edited.response.status,200);assert.equal(edited.data.centro.departamento,'Operações');
  const list=await req(`${api}?q=CC`);assert.equal(list.response.status,200);assert.equal(list.data.centros.length,2);
  const solicitation=await req('/api/compras/solicitacoes',{method:'POST',body:{operacaoId:uuid(),centroCustoId:filho.data.centro.id,justificativa:'Compra teste para conferir vínculo',itens:[{produtoId:produto.id,quantidade:'1'}]}});assert.equal(solicitation.response.status,201,JSON.stringify(solicitation.data));assert.equal(solicitation.data.solicitacao.centro_custo_id,filho.data.centro.id);assert.equal(solicitation.data.solicitacao.centro_custo,'Suprimentos');
  const produtosSemFiltro=await req('/api/compras/produtos');assert.equal(produtosSemFiltro.response.status,200);assert.ok(produtosSemFiltro.data.produtos.some(p=>p.id===produto.id),'pesquisa vazia lista todos os produtos ativos');
  const inactive=await req(`${api}/${filho.data.centro.id}/status`,{method:'PATCH',body:{status:'INATIVO'}});assert.equal(inactive.response.status,200);const blocked=await req('/api/compras/solicitacoes',{method:'POST',body:{operacaoId:uuid(),centroCustoId:filho.data.centro.id,justificativa:'Centro inativo não pode ser usado',itens:[{produtoId:produto.id,quantidade:'1'}]}});assert.equal(blocked.response.status,409);
  const cond='/api/cadastros/condicoes-pagamento';
  const cash=await req(cond,{method:'POST',body:{nome:'À vista',tipo:'AVISTA',quantidadeParcelas:1,primeiroVencimentoDias:0}});assert.equal(cash.response.status,201,JSON.stringify(cash.data));assert.deepEqual(cash.data.condicao.vencimentosDias,[0]);
  const custom=await req(cond,{method:'POST',body:{nome:'Entrada + 30/60',tipo:'PRAZO',quantidadeParcelas:3,intervaloDias:30,primeiroVencimentoDias:0,vencimentosDias:[0,30,60],descricao:'Parcelas personalizadas'}});assert.equal(custom.response.status,201,JSON.stringify(custom.data));assert.match(custom.data.condicao.codigo,/^CP\d{6}$/);assert.deepEqual(custom.data.condicao.vencimentosDias,[0,30,60]);
  const opcoesOrdem=await req('/api/compras/condicoes-pagamento');assert.equal(opcoesOrdem.response.status,200);assert.equal(opcoesOrdem.data.condicoes.length,2);
  const negative=await req(cond,{method:'POST',body:{nome:'Prazo inválido',tipo:'PRAZO',quantidadeParcelas:2,intervaloDias:-1,primeiroVencimentoDias:0}});assert.equal(negative.response.status,400);
  const repeated=await req(cond,{method:'POST',body:{nome:'entrada + 30/60',tipo:'PRAZO',quantidadeParcelas:3,intervaloDias:30,primeiroVencimentoDias:0}});assert.equal(repeated.response.status,409);
  const conditionEdit=await req(`${cond}/${custom.data.condicao.id}`,{method:'PUT',body:{nome:'Entrada + 30 e 60 dias',tipo:'PRAZO',quantidadeParcelas:3,intervaloDias:30,primeiroVencimentoDias:0,vencimentosDias:[0,30,60]}});assert.equal(conditionEdit.response.status,200);assert.equal(conditionEdit.data.condicao.nome,'Entrada + 30 e 60 dias');
  const conditionOff=await req(`${cond}/${cash.data.condicao.id}/status`,{method:'PATCH',body:{status:'INATIVA'}});assert.equal(conditionOff.response.status,200);
  const opcoesAtivas=await req('/api/compras/condicoes-pagamento');assert.equal(opcoesAtivas.data.condicoes.length,1);assert.equal(opcoesAtivas.data.condicoes[0].id,custom.data.condicao.id);
  const nonAdmin=await req('/api/opcoes/usuarios',{method:'POST',body:{username:'sem-cadastro-fin',nomeExibicao:'Sem cadastro',perfil:'OPERADOR',senha:'OperadorSeguro2026!',senhaConfirmacao:'TesteSeguro2026!'}});assert.equal(nonAdmin.response.status,201);
  const userLogin=await req('/api/auth/login',{method:'POST',session:'',body:{username:'sem-cadastro-fin',senha:'OperadorSeguro2026!'}});assert.equal(userLogin.response.status,200);
  const denied=await req(api,{session:userLogin.data.tokenSessao,method:'GET'});assert.equal(denied.response.status,403);
  assert.equal((await req('/centros-custo.html')).response.status,200);assert.equal((await req('/condicoes-pagamento.html')).response.status,200);
});
