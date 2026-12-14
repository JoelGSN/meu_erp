import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'api-banco-compras-pagar-'));
process.env.API_BANCO_SQLITE_PATH=path.join(dir,'teste.sqlite');
const fetchOriginal=globalThis.fetch;let app,server,base,db,rootToken,rootPassword='TesteSeguro2026!',rootUser,produto,fornecedor,centro,solicitacao,ordemVinculada,ordemDireta,condicaoPagamento;
const uuid=()=>crypto.randomUUID();

async function req(url,{method='GET',body,token=rootToken}={}){
  const headers={};if(body!==undefined)headers['Content-Type']='application/json';if(token)headers['x-session-token']=token;
  const response=await fetchOriginal(base+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  return {response,data:await response.json().catch(()=>({}))};
}
async function usuario(nome,perms={}){
  const body={username:nome,nomeExibicao:nome,perfil:'OPERADOR',senha:'OperadorSeguro2026!',senhaConfirmacao:rootPassword,...perms};
  const r=await req('/api/opcoes/usuarios',{method:'POST',body});assert.equal(r.response.status,201,JSON.stringify(r.data));
  const login=await req('/api/auth/login',{method:'POST',token:'',body:{username:nome,senha:'OperadorSeguro2026!'}});assert.equal(login.response.status,200);return {id:r.data.usuario.id,token:login.data.tokenSessao,usuario:r.data.usuario};
}

before(async()=>{
  db=await import('../src/core/db.js');const mod=await import('../src/core/server.js');app=mod.default;server=app.listen(0,'127.0.0.1');await new Promise((ok,bad)=>{server.once('listening',ok);server.once('error',bad);});base=`http://127.0.0.1:${server.address().port}`;
  const cad=await req('/api/auth/cadastro',{token:'',method:'POST',body:{username:'dono-compras',senha:rootPassword,nomeExibicao:'Dono Compras'}});assert.equal(cad.response.status,201);
  const login=await req('/api/auth/login',{token:'',method:'POST',body:{username:'dono-compras',senha:rootPassword}});assert.equal(login.response.status,200);rootToken=login.data.tokenSessao;
  rootUser=(await req('/api/auth/me')).data.usuario;
  const cc=await req('/api/compras/centros-custo',{method:'POST',body:{nome:'Operações'}});assert.equal(cc.response.status,201,JSON.stringify(cc.data));centro=cc.data.centro;
  const cat=await req('/api/cadastros/categorias-produtos',{method:'POST',body:{nome:'Insumos teste'}});assert.equal(cat.response.status,201);
  const vend=await req('/api/fornecedores',{method:'POST',body:{tipoPessoa:'J',documento:'19.131.243/0001-97',nomeSistema:'Fornecedor Compras',razaoSocial:'Fornecedor Compras Ltda',email:'compras@example.test'}});assert.equal(vend.response.status,201,JSON.stringify(vend.data));fornecedor=vend.data.fornecedor;
  const prod=await req('/api/cadastros/produtos',{method:'POST',body:{operacaoId:uuid(),nome:'Item de compra',unidadeMedida:'UN',saldoInicial:'0'}});assert.equal(prod.response.status,201,JSON.stringify(prod.data));produto=prod.data.produto;
});

after(async()=>{globalThis.fetch=fetchOriginal;if(server)await new Promise(r=>server.close(r));if(db?.closeDb)await db.closeDb();fs.rmSync(dir,{recursive:true,force:true});});

test('Compras: permissões independentes, ordem direta protegida e revogação imediata',async()=>{
  const condition=await req('/api/cadastros/condicoes-pagamento',{method:'POST',body:{nome:'10 dias e intervalo de 5 dias teste',tipo:'PRAZO',quantidadeParcelas:2,intervaloDias:5,primeiroVencimentoDias:10}});assert.equal(condition.response.status,201,JSON.stringify(condition.data));condicaoPagamento=condition.data.condicao;assert.deepEqual(condicaoPagamento.vencimentosDias,[10,15]);
  const condition345=await req('/api/cadastros/condicoes-pagamento',{method:'POST',body:{nome:'15, 30 e 45 dias teste',tipo:'PRAZO',quantidadeParcelas:3,intervaloDias:15,primeiroVencimentoDias:15}});assert.equal(condition345.response.status,201,JSON.stringify(condition345.data));
  const reqUser=await usuario('solicitante',{'compras.solicitacao.criar':1});
  const orderUser=await usuario('comprador',{'compras.ordem.criar':1});
  const directOnly=await usuario('direto-sem-base',{'compras.ordem.criar_sem_solicitacao':1});
  const compradorDireto=await usuario('comprador-direto',{'compras.ordem.criar':1,'compras.ordem.criar_sem_solicitacao':1});
  const nenhum=await usuario('sem-compras');
  assert.equal(nenhum.usuario.flags['compras.solicitacao.criar'],false,'permissões novas não são concedidas automaticamente');
  assert.equal((await req('/solicitacao-compra.html',{token:reqUser.token})).response.status,200);
  assert.equal((await req('/api/compras/solicitacoes',{method:'POST',token:orderUser.token,body:{}})).response.status,403);
  assert.equal((await req('/api/compras/ordens/direta',{method:'POST',token:orderUser.token,body:{}})).response.status,403);
  assert.equal((await req('/api/compras/ordens/direta',{method:'POST',token:directOnly.token,body:{}})).response.status,403);
  assert.equal((await req('/api/compras/solicitacoes',{method:'POST',token:nenhum.token,body:{}})).response.status,403);
  assert.equal((await req('/api/compras/ordens/direta',{method:'POST',token:nenhum.token,body:{}})).response.status,403);
  const pedido=await req('/api/compras/solicitacoes',{method:'POST',token:reqUser.token,body:{operacaoId:uuid(),centroCustoId:centro.id,justificativa:'Reposição de item operacional',prioridade:'ALTA',itens:[{produtoId:produto.id,quantidade:'4'}]}});
  assert.equal(pedido.response.status,201,JSON.stringify(pedido.data));solicitacao=pedido.data.solicitacao;assert.match(solicitacao.numero,/^SC\d{6}$/);
  const semAcesso=await req('/api/compras/ordens/direta',{method:'POST',token:directOnly.token,body:{operacaoId:uuid(),centroCustoId:centro.id,fornecedorId:fornecedor.id,itens:[]}});assert.equal(semAcesso.response.status,403);
  const normal=await req('/api/compras/ordens',{method:'POST',token:orderUser.token,body:{operacaoId:uuid(),solicitacaoId:solicitacao.id,condicaoPagamento:condicaoPagamento.id,itens:[{solicitacaoItemId:solicitacao.itens[0].id,produtoId:produto.id,fornecedorId:fornecedor.id,quantidade:'2',valorUnitario:'50.00'}]}});
  assert.equal(normal.response.status,201,JSON.stringify(normal.data));ordemVinculada=normal.data.ordens[0];assert.equal(ordemVinculada.origem,'SOLICITACAO');assert.ok(ordemVinculada.codigo);
  const detalheVinculada=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}`);assert.equal(detalheVinculada.response.status,200);assert.equal(detalheVinculada.data.ordem.confirmado_por_nome,'comprador');assert.equal(detalheVinculada.data.ordem.solicitante_nome,'solicitante');
  const direct=await req('/api/compras/ordens/direta',{method:'POST',token:compradorDireto.token,body:{operacaoId:uuid(),centroCustoId:centro.id,condicaoPagamento:condition345.data.condicao.id,itens:[{produtoId:produto.id,fornecedorId:fornecedor.id,quantidade:'1',valorUnitario:'9.90'}]}});
  assert.equal(direct.response.status,201,JSON.stringify(direct.data));ordemDireta=direct.data.ordens[0];assert.equal(ordemDireta.origem,'DIRETA');assert.equal(ordemDireta.solicitacao_id,null);
  const hoje=new Date().toISOString().slice(0,10);const filtrosOrdens=new URLSearchParams({status:'CONFIRMADA',dataInicial:hoje,dataFinal:hoje});const filtradas=await req('/api/compras/ordens?'+filtrosOrdens);assert.equal(filtradas.response.status,200);assert.ok(filtradas.data.ordens.some(o=>o.id===ordemVinculada.id));assert.ok(filtradas.data.ordens.some(o=>o.id===ordemDireta.id),'status e período de emissão devem ser combináveis no filtro');
  const exclusaoSemPermissao=await req(`/api/compras/ordens/${encodeURIComponent(ordemDireta.id)}`,{method:'DELETE',token:directOnly.token,body:{justificativa:'Cancelamento indevido'}});assert.equal(exclusaoSemPermissao.response.status,403,'somente compradores autorizados podem excluir ordens');
  await db.run("UPDATE ordens_compra SET condicao_pagamento_vencimentos_json='[0]' WHERE id=?",[ordemDireta.id]);
  const page=await req('/ordens-compra.html',{token:compradorDireto.token});assert.equal(page.response.status,200);
  const update=await req(`/api/opcoes/usuarios/${encodeURIComponent(compradorDireto.id)}`,{method:'PUT',body:{username:'comprador-direto',nomeExibicao:'comprador-direto',perfil:'OPERADOR',ativo:1,senhaConfirmacao:rootPassword,'compras.ordem.criar':1,'compras.ordem.criar_sem_solicitacao':0}});assert.equal(update.response.status,200,JSON.stringify(update.data));
  const revogado=await req('/api/compras/ordens/direta',{method:'POST',token:compradorDireto.token,body:{operacaoId:uuid(),centroCustoId:centro.id,itens:[{produtoId:produto.id,fornecedorId:fornecedor.id,quantidade:'1',valorUnitario:'1'}]}});assert.equal(revogado.response.status,403,'revogação vale para sessão já aberta');
});

test('Contas a Pagar: recebimento prévio, parcelas, pagamentos parciais, idempotência, estorno e saldo concorrente',async()=>{
  const hoje=new Date().toISOString().slice(0,10);
  const somenteConsulta=await usuario('somente-consulta-ap',{'financeiro.contas_pagar.visualizar':1});
  const somenteCriacao=await usuario('somente-cria-ap',{'financeiro.contas_pagar.criar':1});
  const somentePagamento=await usuario('somente-paga-ap',{'financeiro.contas_pagar.pagar':1});
  assert.equal((await req('/api/financeiro/contas-pagar',{token:somenteConsulta.token})).response.status,200);
  assert.equal((await req('/api/financeiro/contas-pagar/relatorios',{token:somenteConsulta.token})).response.status,403);
  assert.equal((await req('/api/financeiro/contas-pagar',{method:'POST',token:somenteConsulta.token,body:{}})).response.status,403);
  assert.equal((await req('/api/financeiro/contas-pagar',{token:somenteCriacao.token})).response.status,403);
  assert.equal((await req('/api/financeiro/contas-pagar',{method:'POST',token:somenteCriacao.token,body:{}})).response.status,400,'criar não concede visualizar; a rota valida autorização antes dos campos');
  const ap=await usuario('financeiro-ap',{
    'financeiro.contas_pagar.visualizar':1,'financeiro.contas_pagar.criar':1,'financeiro.contas_pagar.editar':1,
    'financeiro.contas_pagar.pagar':1,'financeiro.contas_pagar.estornar':1,'financeiro.contas_pagar.cancelar':1,'financeiro.contas_pagar.relatorios':1,
  });
  const antes=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body:{operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ordemVinculada.id,descricao:'Nota do pedido',valorOriginal:'25',parcelas:[{vencimento:'2099-01-10',valor:'25'}],documentoNumero:'NF-001'}});assert.equal(antes.response.status,409,'uma Ordem sem recebimento não constitui obrigação');
  const recebimentoSemData=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),documentoTipo:'NF-e',documentoNumero:'NF-001',itens:[{ordemItemId:ordemVinculada.itens[0].id,quantidade:'2'}]}});assert.equal(recebimentoSemData.response.status,400,'a data de emissão da NF é obrigatória para receber os itens');
  const recebimentoDataInvalida=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),documentoTipo:'NF-e',documentoNumero:'NF-001',dataEmissaoNF:'2026-02-30',itens:[{ordemItemId:ordemVinculada.itens[0].id,quantidade:'2'}]}});assert.equal(recebimentoDataInvalida.response.status,400,'a emissão da NF precisa ser uma data válida');
  const dataEmissaoNF='2026-12-15';const recebimentoOp=uuid();const recebido=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:recebimentoOp,documentoTipo:'NF-e',documentoNumero:'NF-001',dataEmissaoNF,itens:[{ordemItemId:ordemVinculada.itens[0].id,quantidade:'2'}]}});assert.equal(recebido.response.status,200,JSON.stringify(recebido.data));assert.equal(recebido.data.ordem.status,'RECEBIDA');
  const exclusaoComRecebimento=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}`,{method:'DELETE',token:rootToken,body:{justificativa:'Pedido foi lançado incorretamente'}});assert.equal(exclusaoComRecebimento.response.status,409,'uma Ordem com recebimento ativo não pode ser excluída');
  const antesSaldo=await req('/api/cadastros/produtos/'+encodeURIComponent(produto.id));assert.equal(antesSaldo.data.produto.estoqueAtual,2,'recebimento deve lançar entrada real no livro de estoque');
  const conta=recebido.data.contaPagar;assert.ok(conta,'o recebimento deve gerar automaticamente a obrigação');assert.equal(conta.origem,'ORDEM_DE_COMPRA');assert.equal(conta.parcelas.length,2);assert.equal(conta.valor_original_centavos,10000);assert.equal(conta.data_emissao,dataEmissaoNF);assert.deepEqual(conta.parcelas.map(p=>p.vencimento),['2026-12-25','2026-12-30']);assert.deepEqual(conta.parcelas.map(p=>p.valorOriginal),[50,50]);assert.equal(recebido.data.ordem.recebimentos[0].data_emissao_nf,dataEmissaoNF);
  const repetidoRecebimento=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:recebimentoOp,documentoTipo:'NF-e',documentoNumero:'NF-001',dataEmissaoNF,itens:[{ordemItemId:ordemVinculada.itens[0].id,quantidade:'2'}]}});assert.equal(repetidoRecebimento.response.status,200);assert.equal(repetidoRecebimento.data.contaPagar.id,conta.id,'repetir o recebimento nao duplica a obrigacao');
  const abertas=await req('/api/financeiro/contas-pagar?status=EM_ABERTO',{token:ap.token});assert.equal(abertas.response.status,200,JSON.stringify(abertas.data));assert.ok(abertas.data.parcelas.some(p=>p.conta_id===conta.id),'título gerado da Ordem deve aparecer em aberto');
  const body={operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ordemVinculada.id,descricao:'Nota fiscal do pedido',documentoOrigem:'NF-e',documentoNumero:'NF-001',valorOriginal:'100.00',desconto:'0',acrescimos:'0',valorReconhecido:'100.00',parcelas:[{vencimento:'2099-01-10',valor:'40.00'},{vencimento:'2099-02-10',valor:'60.00'}]};
  const duplicada=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body});assert.equal(duplicada.response.status,409,'Ordem ja integrada nao pode gerar lancamento duplicado');
  const bodyEdicao={descricao:conta.descricao,fornecedorId:conta.fornecedor_id,centroCustoId:conta.centro_custo_id,documentoNumero:conta.documento_numero,dataEmissao:conta.data_emissao,dataCompetencia:conta.data_competencia,dataLancamento:conta.data_lancamento,documentoOrigem:conta.documento_origem,observacoes:conta.observacoes,justificativa:'Ajuste conforme divergência da nota.',parcelas:[{vencimento:'2026-12-26',valor:'40.00'},{vencimento:'2027-01-05',valor:'60.00'}]};
  const somaInvalida=await req(`/api/financeiro/contas-pagar/${conta.id}`,{method:'PUT',token:ap.token,body:{...bodyEdicao,parcelas:[{...bodyEdicao.parcelas[0],valor:'39.00'},bodyEdicao.parcelas[1]]}});assert.equal(somaInvalida.response.status,400,'a edição deve preservar o total reconhecido');
  const edicao=await req(`/api/financeiro/contas-pagar/${conta.id}`,{method:'PUT',token:ap.token,body:bodyEdicao});assert.equal(edicao.response.status,200,JSON.stringify(edicao.data));assert.deepEqual(edicao.data.conta.parcelas.map(x=>x.vencimento),['2026-12-26','2027-01-05']);assert.deepEqual(edicao.data.conta.parcelas.map(x=>x.valorOriginal),[40,60]);
  const p=edicao.data.conta.parcelas[0];const op=uuid();const pagamentoBody={operacaoId:op,valor:'4.00',dataPagamento:'2026-12-14',formaPagamento:'PIX'};
  assert.equal((await req(`/api/financeiro/contas-pagar/${conta.id}/parcelas/${p.id}/pagamentos`,{method:'POST',token:somentePagamento.token,body:{...pagamentoBody,valor:'0'}})).response.status,400,'permissão de pagar é independente das demais e a validação financeira é aplicada');
  const pagamento=await req(`/api/financeiro/contas-pagar/${conta.id}/parcelas/${p.id}/pagamentos`,{method:'POST',token:ap.token,body:pagamentoBody});assert.equal(pagamento.response.status,200,JSON.stringify(pagamento.data));assert.equal(pagamento.data.conta.parcelas[0].saldoAberto,36);
  const parciais=await req('/api/financeiro/contas-pagar?status=PARCIALMENTE_PAGO',{token:ap.token});assert.equal(parciais.response.status,200,JSON.stringify(parciais.data));assert.ok(parciais.data.parcelas.some(x=>x.conta_id===conta.id));
  const edicaoAposPagamento=await req(`/api/financeiro/contas-pagar/${conta.id}`,{method:'PUT',token:ap.token,body:{...bodyEdicao,parcelas:[{...bodyEdicao.parcelas[0],vencimento:'2026-12-27'},bodyEdicao.parcelas[1]]}});assert.equal(edicaoAposPagamento.response.status,409,'vencimentos não podem mudar depois de registrar pagamentos');
  const replay=await req(`/api/financeiro/contas-pagar/${conta.id}/parcelas/${p.id}/pagamentos`,{method:'POST',token:ap.token,body:pagamentoBody});assert.equal(replay.response.status,200);assert.equal(replay.data.repetido,true);assert.equal(replay.data.conta.pagamentos.length,1);
  const excesso=await req(`/api/financeiro/contas-pagar/${conta.id}/parcelas/${p.id}/pagamentos`,{method:'POST',token:ap.token,body:{...pagamentoBody,operacaoId:uuid(),valor:'37'}});assert.equal(excesso.response.status,400);
  const estorno=await req(`/api/financeiro/contas-pagar/${conta.id}/pagamentos/${pagamento.data.conta.pagamentos[0].id}/estorno`,{method:'POST',token:ap.token,body:{operacaoId:uuid(),justificativa:'Pagamento aplicado ao título errado.'}});assert.equal(estorno.response.status,200,JSON.stringify(estorno.data));assert.equal(estorno.data.conta.parcelas[0].saldoAberto,40);
  const report=await req('/api/financeiro/contas-pagar/relatorios',{token:ap.token});assert.equal(report.response.status,200);assert.equal(report.data.parcelas.length,2);
  const estornoRecebimentoOp=uuid();const estornoRecebimento=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}/recebimentos/${encodeURIComponent(recebido.data.recebimentoId)}/estorno`,{method:'POST',token:rootToken,body:{operacaoId:estornoRecebimentoOp,justificativa:'Recebimento lançado em duplicidade.'}});assert.equal(estornoRecebimento.response.status,200,JSON.stringify(estornoRecebimento.data));assert.equal(estornoRecebimento.data.ordem.status,'CONFIRMADA');assert.equal(estornoRecebimento.data.ordem.itens[0].quantidade_recebida,0);assert.equal(estornoRecebimento.data.ordem.recebimentos[0].estornado_por_nome,'Dono Compras');
  const justificativaInvalida=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}`,{method:'DELETE',token:rootToken,body:{justificativa:'Não'}});assert.equal(justificativaInvalida.response.status,400);
  const exclusao=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}`,{method:'DELETE',token:rootToken,body:{justificativa:'Ordem cancelada após estorno do recebimento.'}});assert.equal(exclusao.response.status,200,JSON.stringify(exclusao.data));assert.equal(exclusao.data.ordem.status,'CANCELADA');assert.equal((await req(`/api/compras/solicitacoes/${encodeURIComponent(solicitacao.id)}`)).data.solicitacao.status,'ABERTA','excluir a única Ordem deve devolver a solicitação para compra');
  const filtroCancelada=await req('/api/compras/ordens?'+new URLSearchParams({status:'CANCELADA',dataInicial:hoje,dataFinal:hoje}));assert.equal(filtroCancelada.response.status,200);assert.ok(filtroCancelada.data.ordens.some(o=>o.id===ordemVinculada.id));
  const historicoExclusao=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}`);assert.equal(historicoExclusao.response.status,200);assert.ok(historicoExclusao.data.historico.some(x=>x.evento==='ORDEM_CANCELADA'),'o cancelamento deve permanecer auditável');
  const exclusaoRepetida=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}`,{method:'DELETE',token:rootToken,body:{justificativa:'Ordem cancelada após estorno do recebimento.'}});assert.equal(exclusaoRepetida.response.status,200);assert.equal(exclusaoRepetida.data.repetido,true);
  const estoqueEstornado=await req('/api/cadastros/produtos/'+encodeURIComponent(produto.id));assert.equal(estoqueEstornado.data.produto.estoqueAtual,0,'estornar recebimento deve reverter a entrada do estoque');const contaCancelada=await req(`/api/financeiro/contas-pagar/${encodeURIComponent(conta.id)}`,{token:ap.token});assert.equal(contaCancelada.response.status,200);assert.equal(contaCancelada.data.conta.status,'CANCELADO','estornar recebimento cancela o título relacionado');
  const estornoRepetido=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}/recebimentos/${encodeURIComponent(recebido.data.recebimentoId)}/estorno`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),justificativa:'Recebimento lançado em duplicidade.'}});assert.equal(estornoRepetido.response.status,200);assert.equal(estornoRepetido.data.repetido,true);
  const dataEmissaoDireta='2026-01-10';const receberDireta=await req(`/api/compras/ordens/${encodeURIComponent(ordemDireta.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),documentoTipo:'NF-e',documentoNumero:'NF-TESTE-345',dataEmissaoNF:dataEmissaoDireta,itens:[{ordemItemId:ordemDireta.itens[0].id,quantidade:'1'}]}});
  assert.equal(receberDireta.response.status,200,JSON.stringify(receberDireta.data));assert.equal(receberDireta.data.contaPagar.parcelas.length,3);
  assert.equal(receberDireta.data.contaPagar.data_emissao,dataEmissaoDireta);assert.deepEqual(receberDireta.data.contaPagar.parcelas.map(p=>p.vencimento),[15,30,45].map(d=>new Date(Date.parse(`${dataEmissaoDireta}T00:00:00Z`)+d*86400000).toISOString().slice(0,10)));
  const manual=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body:{operacaoId:uuid(),origem:'MANUAL',favorecido:'Prestador local',descricao:'Serviço mensal',valorOriginal:'100.00',valorReconhecido:'100.00',vencimento:'2099-03-01',parcelas:[{vencimento:'2099-03-01',valor:'100.00'}]}});assert.equal(manual.response.status,201,JSON.stringify(manual.data));
  const parcelaManual=manual.data.conta.parcelas[0];const tentativas=await Promise.all(['60','60'].map(valor=>req(`/api/financeiro/contas-pagar/${manual.data.conta.id}/parcelas/${parcelaManual.id}/pagamentos`,{method:'POST',token:ap.token,body:{operacaoId:uuid(),valor,dataPagamento:'2026-12-14',formaPagamento:'BOLETO'}})));
  assert.equal(tentativas.filter(x=>x.response.status===200).length,1,'pagamentos concorrentes não podem ultrapassar saldo');assert.equal(tentativas.filter(x=>x.response.status===400).length,1);
  const noPermission=await usuario('sem-ap');const denied=await req('/api/financeiro/contas-pagar',{token:noPermission.token});assert.equal(denied.response.status,403);
});
