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
  db=await import('../src/core/db.js');await db.aplicarMigracoesTeste();const mod=await import('../src/core/server.js');app=mod.default;server=app.listen(0,'127.0.0.1');await new Promise((ok,bad)=>{server.once('listening',ok);server.once('error',bad);});base=`http://127.0.0.1:${server.address().port}`;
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
    'financeiro.contas_pagar.conferir':1,'financeiro.contas_pagar.pagar':1,'financeiro.contas_pagar.estornar':1,
    'financeiro.contas_pagar.cancelar':1,'financeiro.contas_pagar.relatorios':1,'financeiro.contas_pagar.exportar':1,
  });
  const semConferencia=await usuario('ap-sem-conferir',{
    'financeiro.contas_pagar.visualizar':1,'financeiro.contas_pagar.criar':1,'financeiro.contas_pagar.pagar':1,'financeiro.contas_pagar.relatorios':1,
  });
  assert.equal(semConferencia.usuario.flags['financeiro.contas_pagar.conferir'],false,'permissão conferir não é concedida automaticamente');
  assert.equal(semConferencia.usuario.flags['financeiro.contas_pagar.exportar'],false,'permissão exportar não é concedida automaticamente');
  const antes=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body:{operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ordemVinculada.id,descricao:'Nota do pedido',valorOriginal:'25',parcelas:[{vencimento:'2099-01-10',valor:'25'}],documentoNumero:'NF-001'}});assert.equal(antes.response.status,409,'uma Ordem sem recebimento não constitui obrigação');
  const recebimentoDataInvalida=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),documentoTipo:'NF-e',documentoNumero:'NF-001',dataEmissaoNF:'2026-02-30',itens:[{ordemItemId:ordemVinculada.itens[0].id,quantidade:'2'}]}});assert.equal(recebimentoDataInvalida.response.status,400,'quando informada, a emissão da NF precisa ser uma data válida');
  const dataEmissaoNF='2026-12-15';const recebimentoOp=uuid();const recebido=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:recebimentoOp,itens:[{ordemItemId:ordemVinculada.itens[0].id,quantidade:'2'}]}});assert.equal(recebido.response.status,200,JSON.stringify(recebido.data));assert.equal(recebido.data.ordem.status,'RECEBIDA');
  assert.equal(recebido.data.contaPagar,null,'recebimento físico sem NF não deve gerar título automaticamente');
  assert.equal(recebido.data.contaPagarCriada,false);
  const exclusaoComRecebimento=await req(`/api/compras/ordens/${encodeURIComponent(ordemVinculada.id)}`,{method:'DELETE',token:rootToken,body:{justificativa:'Pedido foi lançado incorretamente'}});assert.equal(exclusaoComRecebimento.response.status,409,'uma Ordem com recebimento ativo não pode ser excluída');
  const antesSaldo=await req('/api/cadastros/produtos/'+encodeURIComponent(produto.id));assert.equal(antesSaldo.data.produto.estoqueAtual,2,'recebimento deve lançar entrada real no livro de estoque');
  const pendencias=await req('/api/financeiro/contas-pagar/recebimentos-pendentes',{token:ap.token});assert.equal(pendencias.response.status,200);assert.ok(pendencias.data.recebimentos.some(r=>r.id===recebido.data.recebimentoId),'recebimento sem NF deve aparecer como pendente');
  const lancamentoNF=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body:{
    operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ordemVinculada.id,recebimentoIds:[recebido.data.recebimentoId],
    fornecedorId:fornecedor.id,centroCustoId:centro.id,condicaoPagamentoId:condicaoPagamento.id,exigeConferencia:true,
    documentoOrigem:'NF-e',documentoNumero:'NF-001',dataEmissao:dataEmissaoNF,descricao:'Nota fiscal do pedido',
    valorOriginal:'100.00',desconto:'0',acrescimos:'0',valorReconhecido:'100.00',
    parcelas:[{vencimento:'2026-12-25',valor:'50.00'},{vencimento:'2026-12-30',valor:'50.00'}],
  }});
  assert.equal(lancamentoNF.response.status,201,JSON.stringify(lancamentoNF.data));
  const conta=lancamentoNF.data.conta;
  assert.equal(conta.origem,'ORDEM_DE_COMPRA');
  assert.equal(conta.situacao_conferencia,'PENDENTE_CONFERENCIA');
  assert.equal(conta.parcelas.length,2);assert.equal(conta.valor_original_centavos,10000);assert.equal(conta.data_emissao,dataEmissaoNF);
  const pagamentoSemConferir=await req(`/api/financeiro/contas-pagar/${conta.id}/parcelas/${conta.parcelas[0].id}/pagamentos`,{method:'POST',token:ap.token,body:{operacaoId:uuid(),valor:'10.00',dataPagamento:'2026-12-14',formaPagamento:'PIX'}});
  assert.equal(pagamentoSemConferir.response.status,409,'não deve permitir pagamento sem conferência');
  assert.equal((await req(`/api/financeiro/contas-pagar/${conta.id}/conferir`,{method:'POST',token:semConferencia.token,body:{observacao:'Tentativa sem permissão'}})).response.status,403);
  const conferencia=await req(`/api/financeiro/contas-pagar/${conta.id}/conferir`,{method:'POST',token:ap.token,body:{observacao:'NF conferida com o pedido e recebimento.'}});
  assert.equal(conferencia.response.status,200,JSON.stringify(conferencia.data));
  assert.equal(conferencia.data.conta.situacao_conferencia,'CONFERIDO');
  const abertas=await req('/api/financeiro/contas-pagar?status=EM_ABERTO',{token:ap.token});assert.equal(abertas.response.status,200,JSON.stringify(abertas.data));assert.ok(abertas.data.parcelas.some(p=>p.conta_id===conta.id),'título gerado da Ordem deve aparecer em aberto');
  const body={operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ordemVinculada.id,recebimentoIds:[recebido.data.recebimentoId],fornecedorId:fornecedor.id,descricao:'Nota fiscal duplicada',documentoOrigem:'NF-e',documentoNumero:'NF-001',dataEmissao:dataEmissaoNF,valorOriginal:'100.00',desconto:'0',acrescimos:'0',valorReconhecido:'100.00',parcelas:[{vencimento:'2099-01-10',valor:'40.00'},{vencimento:'2099-02-10',valor:'60.00'}]};
  const duplicada=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body});assert.equal(duplicada.response.status,409,'NF ou recebimento já integrado não pode gerar lançamento duplicado');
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
  assert.equal(receberDireta.response.status,200,JSON.stringify(receberDireta.data));
  assert.equal(receberDireta.data.contaPagar,null,'recebimento direto também não gera título antes do lançamento fiscal');
  const manual=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body:{operacaoId:uuid(),origem:'MANUAL',favorecido:'Prestador local',descricao:'Serviço mensal',valorOriginal:'100.00',valorReconhecido:'100.00',vencimento:'2099-03-01',parcelas:[{vencimento:'2099-03-01',valor:'100.00'}]}});assert.equal(manual.response.status,201,JSON.stringify(manual.data));
  assert.equal(manual.data.conta.situacao_conferencia,'CONFERIDO');
  const parcelaManual=manual.data.conta.parcelas[0];const tentativas=await Promise.all(['60','60'].map(valor=>req(`/api/financeiro/contas-pagar/${manual.data.conta.id}/parcelas/${parcelaManual.id}/pagamentos`,{method:'POST',token:ap.token,body:{operacaoId:uuid(),valor,dataPagamento:'2026-12-14',formaPagamento:'BOLETO'}})));
  assert.equal(tentativas.filter(x=>x.response.status===200).length,1,'pagamentos concorrentes não podem ultrapassar saldo');assert.equal(tentativas.filter(x=>x.response.status===400).length,1);
  const cancelaPago=await req(`/api/financeiro/contas-pagar/${manual.data.conta.id}/cancelar`,{method:'POST',token:ap.token,body:{justificativa:'Tentativa de cancelar título com pagamento'}});
  assert.equal(cancelaPago.response.status,409,'não deve cancelar título com pagamento efetivado');
  const paraCancelar=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body:{operacaoId:uuid(),origem:'MANUAL',favorecido:'Fornecedor Cancelamento',descricao:'Despesa cancelável',valorOriginal:'50.00',valorReconhecido:'50.00',parcelas:[{vencimento:'2099-04-01',valor:'50.00'}]}});
  assert.equal(paraCancelar.response.status,201);
  const cancelado=await req(`/api/financeiro/contas-pagar/${paraCancelar.data.conta.id}/cancelar`,{method:'POST',token:ap.token,body:{justificativa:'Lançamento duplicado manualmente.'}});
  assert.equal(cancelado.response.status,200);assert.equal(cancelado.data.conta.status,'CANCELADO');
  const noPermission=await usuario('sem-ap');const denied=await req('/api/financeiro/contas-pagar',{token:noPermission.token});assert.equal(denied.response.status,403);
});

test('Contas a Pagar: múltiplos recebimentos em 1 NF, compra sem OC, pagamento em lote com rollback e relatórios gerenciais',async()=>{
  const ap=await usuario('ap-lote',{
    'financeiro.contas_pagar.visualizar':1,'financeiro.contas_pagar.criar':1,'financeiro.contas_pagar.editar':1,
    'financeiro.contas_pagar.conferir':1,'financeiro.contas_pagar.pagar':1,'financeiro.contas_pagar.estornar':1,
    'financeiro.contas_pagar.cancelar':1,'financeiro.contas_pagar.relatorios':1,'financeiro.contas_pagar.exportar':1,
  });
  const semExportar=await usuario('ap-sem-export',{'financeiro.contas_pagar.visualizar':1,'financeiro.contas_pagar.relatorios':1});
  // Ordem com recebimento parcial + segundo recebimento vinculados na mesma NF
  const ord=await req('/api/compras/ordens/direta',{method:'POST',token:rootToken,body:{operacaoId:uuid(),centroCustoId:centro.id,condicaoPagamento:condicaoPagamento.id,itens:[{produtoId:produto.id,fornecedorId:fornecedor.id,quantidade:'4',valorUnitario:'25.00'}]}});
  assert.equal(ord.response.status,201,JSON.stringify(ord.data));
  const ordCriada=ord.data.ordens[0];
  const rec1=await req(`/api/compras/ordens/${encodeURIComponent(ordCriada.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),itens:[{ordemItemId:ordCriada.itens[0].id,quantidade:'1'}]}});
  assert.equal(rec1.response.status,200);assert.equal(rec1.data.ordem.status,'PARCIALMENTE_RECEBIDA');
  const rec2=await req(`/api/compras/ordens/${encodeURIComponent(ordCriada.id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),itens:[{ordemItemId:ordCriada.itens[0].id,quantidade:'3'}]}});
  assert.equal(rec2.response.status,200);assert.equal(rec2.data.ordem.status,'RECEBIDA');

  // NF vinculada aos 2 recebimentos
  const nfMulti=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body:{
    operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ordCriada.id,recebimentoIds:[rec1.data.recebimentoId,rec2.data.recebimentoId],
    fornecedorId:fornecedor.id,centroCustoId:centro.id,documentoOrigem:'NF-e',documentoNumero:'NF-MULTI-01',dataEmissao:'2026-12-15',exigeConferencia:true,
    descricao:'NF consolidada de 2 recebimentos',valorOriginal:'100.00',valorReconhecido:'100.00',
    parcelas:[{vencimento:'2026-12-20',valor:'30.00'},{vencimento:'2026-12-30',valor:'70.00'}],
  }});
  assert.equal(nfMulti.response.status,201,JSON.stringify(nfMulti.data));
  assert.equal(nfMulti.data.conta.recebimentos.length,2);
  assert.equal(nfMulti.data.conta.situacao_conferencia,'PENDENTE_CONFERENCIA');

  // Compra avulsa sem Ordem de Compra exigindo conferência
  const semOc=await req('/api/financeiro/contas-pagar',{method:'POST',token:ap.token,body:{
    operacaoId:uuid(),origem:'OUTRA_ORIGEM',fornecedorId:fornecedor.id,centroCustoId:centro.id,
    documentoOrigem:'NF-e',documentoNumero:'NF-AVULSA-99',dataEmissao:'2026-12-15',exigeConferencia:true,
    descricao:'Compra emergencial sem OC',valorOriginal:'80.00',valorReconhecido:'80.00',
    parcelas:[{vencimento:'2026-12-22',valor:'80.00'}],
  }});
  assert.equal(semOc.response.status,201,JSON.stringify(semOc.data));
  assert.equal(semOc.data.conta.situacao_conferencia,'PENDENTE_CONFERENCIA');

  // Lote com parcela não conferida deve falhar e não baixar nenhuma parcela
  await req(`/api/financeiro/contas-pagar/${nfMulti.data.conta.id}/conferir`,{method:'POST',token:ap.token,body:{observacao:'Conferida'}});
  const loteBloqueado=await req('/api/financeiro/contas-pagar/pagamentos-lote',{method:'POST',token:ap.token,body:{
    operacaoId:uuid(),dataPagamento:'2026-12-15',formaPagamento:'PIX',
    itens:[
      {contaId:nfMulti.data.conta.id,parcelaId:nfMulti.data.conta.parcelas[0].id,valor:'30.00'},
      {contaId:semOc.data.conta.id,parcelaId:semOc.data.conta.parcelas[0].id,valor:'80.00'},
    ],
  }});
  assert.equal(loteBloqueado.response.status,409,'falha em 1 item do lote deve reverter toda a operação');
  const checkMultiAposRollback=await req(`/api/financeiro/contas-pagar/${nfMulti.data.conta.id}`,{token:ap.token});
  assert.equal(checkMultiAposRollback.data.conta.parcelas[0].saldoAberto,30,'rollback integral deve preservar saldo da parcela válida');

  // Conferir compra avulsa e efetivar pagamento em lote
  await req(`/api/financeiro/contas-pagar/${semOc.data.conta.id}/conferir`,{method:'POST',token:ap.token,body:{observacao:'Conferida avulsa'}});
  const loteOk=await req('/api/financeiro/contas-pagar/pagamentos-lote',{method:'POST',token:ap.token,body:{
    operacaoId:uuid(),dataPagamento:'2026-12-15',formaPagamento:'TRANSFERENCIA',observacoes:'Lote teste',
    itens:[
      {contaId:nfMulti.data.conta.id,parcelaId:nfMulti.data.conta.parcelas[0].id,valor:'30.00'},
      {contaId:semOc.data.conta.id,parcelaId:semOc.data.conta.parcelas[0].id,valor:'80.00'},
    ],
  }});
  assert.equal(loteOk.response.status,200,JSON.stringify(loteOk.data));
  assert.equal(loteOk.data.quantidade,2);
  const checkSemOcPago=await req(`/api/financeiro/contas-pagar/${semOc.data.conta.id}`,{token:ap.token});
  assert.equal(checkSemOcPago.data.conta.status,'PAGO');

  // Relatórios gerenciais e permissão de exportação CSV
  for(const tipo of ['POR_PERIODO','VENCIDAS','A_VENCER','PAGAMENTOS_REALIZADOS','DESPESAS_FORNECEDOR','DESPESAS_CATEGORIA','DESPESAS_CENTRO_CUSTO','EVOLUCAO_MENSAL','HISTORICO_ESTORNOS']){
    const rel=await req(`/api/financeiro/contas-pagar/relatorios?tipo=${tipo}`,{token:ap.token});
    assert.equal(rel.response.status,200,`relatório ${tipo} deve responder 200`);
  }
  assert.equal((await req('/api/financeiro/contas-pagar/relatorios/exportar?tipo=PAGAMENTOS_REALIZADOS',{token:semExportar.token})).response.status,403,'exportação CSV deve exigir permissão exportar');
  const csvResp=await fetchOriginal(base+'/api/financeiro/contas-pagar/relatorios/exportar?tipo=PAGAMENTOS_REALIZADOS',{headers:{'x-session-token':ap.token}});
  assert.equal(csvResp.status,200);
  const csvText=await csvResp.text();
  assert.ok(csvText.includes('NF-AVULSA-99')||csvText.includes('TRANSFERENCIA'),'CSV deve conter pagamentos realizados');
});

test('Cadastro Fiscal: tipos de documento populados, permissão independente, criação, edição e integração',async()=>{
  const fiscalUser=await usuario('fiscal-docs',{'cadastros.tipos_documento.acessar':1});
  const semPerm=await usuario('sem-fiscal');
  assert.equal(semPerm.usuario.flags['cadastros.tipos_documento.acessar'],false,'permissão fiscal não é concedida automaticamente');
  assert.equal((await req('/cadastros-tipos-documento.html',{token:fiscalUser.token})).response.status,200);
  assert.equal((await req('/api/cadastros/tipos-documento',{token:semPerm.token})).response.status,403);
  assert.equal((await req('/api/cadastros/tipos-documento',{method:'POST',token:semPerm.token,body:{sigla:'X',nome:'Teste'}})).response.status,403);

  const lista=await req('/api/cadastros/tipos-documento',{token:fiscalUser.token});
  assert.equal(lista.response.status,200);
  assert.ok(lista.data.tipos.length>=25,'banco deve iniciar populado com todos os tipos padrão');
  assert.ok(lista.data.tipos.some(t=>t.sigla==='NF-e'&&t.modeloFiscal==='55'));
  assert.ok(lista.data.tipos.some(t=>t.sigla==='NFS-e'));
  assert.ok(lista.data.tipos.some(t=>t.sigla==='CT-e'));
  assert.ok(lista.data.tipos.some(t=>t.sigla==='DARF'));

  const criado=await req('/api/cadastros/tipos-documento',{method:'POST',token:fiscalUser.token,body:{sigla:'NFSE-NAC',nome:'NFS-e Padrão Nacional',categoria:'FISCAL',modeloFiscal:'NFS-e',exigeChaveAcesso:true,exigeNumero:true}});
  assert.equal(criado.response.status,201,JSON.stringify(criado.data));
  assert.match(criado.data.tipo.codigoFormatado,/^TD\d{4}$/);

  const dup=await req('/api/cadastros/tipos-documento',{method:'POST',token:fiscalUser.token,body:{sigla:'nfse-nac',nome:'Duplicado'}});
  assert.equal(dup.response.status,409);

  const editado=await req(`/api/cadastros/tipos-documento/${encodeURIComponent(criado.data.tipo.id)}`,{method:'PUT',token:fiscalUser.token,body:{status:'INATIVO'}});
  assert.equal(editado.response.status,200);
  assert.equal(editado.data.tipo.status,'INATIVO');

  const refs=await req('/api/financeiro/contas-pagar/referencias',{token:rootToken});
  assert.equal(refs.response.status,200);
  assert.ok(Array.isArray(refs.data.tiposDocumento)&&refs.data.tiposDocumento.some(t=>t.sigla==='NF-e'));
  assert.ok(!refs.data.tiposDocumento.some(t=>t.sigla==='NFSE-NAC'),'inativos não devem aparecer nas referências ativas');
});

test('Categorias com centro de custo, cadastro de despesas e itens da NF com grupo de fluxo de caixa',async()=>{
  const catDespUser=await usuario('cat-desp-user',{'cadastros.categorias_despesa.acessar':1});
  assert.equal((await req('/categorias-despesa.html',{token:catDespUser.token})).response.status,200);
  const despCriada=await req('/api/financeiro/contas-pagar/categorias',{method:'POST',token:catDespUser.token,body:{nome:'Insumos Operacionais',centroCustoId:centro.id}});
  assert.equal(despCriada.response.status,201,JSON.stringify(despCriada.data));
  assert.equal(despCriada.data.categoria.centro_custo_id,centro.id);

  const despEdit=await req(`/api/cadastros/categorias-despesa/${encodeURIComponent(despCriada.data.categoria.id)}`,{method:'PUT',token:catDespUser.token,body:{nome:'Insumos Gerais',status:'INATIVA'}});
  assert.equal(despEdit.response.status,200);
  assert.equal(despEdit.data.categoria.status,'INATIVA');

  const catProd=await req('/api/cadastros/categorias-produtos',{method:'POST',token:rootToken,body:{nome:'Matéria Prima Teste',centroCustoId:centro.id}});
  assert.equal(catProd.response.status,201,JSON.stringify(catProd.data));
  assert.equal(catProd.data.categoria.centroCustoId,centro.id);

  const grpCred=await req('/api/cadastros/grupos-caixa',{method:'POST',token:rootToken,body:{nome:'Receita Diversa',tipo:'CREDITO'}});
  const grpDeb=await req('/api/cadastros/grupos-caixa',{method:'POST',token:rootToken,body:{nome:'Compra de Mercadorias',tipo:'DEBITO'}});
  assert.equal(grpCred.response.status,201);
  assert.equal(grpDeb.response.status,201);

  const prodCat=await req('/api/cadastros/produtos',{method:'POST',token:rootToken,body:{operacaoId:uuid(),nome:'Produto Categorizado',categoriaId:catProd.data.categoria.id,unidadeMedida:'UN',saldoInicial:'0'}});
  assert.equal(prodCat.response.status,201);

  const ord=await req('/api/compras/ordens/direta',{method:'POST',token:rootToken,body:{operacaoId:uuid(),centroCustoId:centro.id,condicaoPagamento:condicaoPagamento.id,itens:[{produtoId:prodCat.data.produto.id,fornecedorId:fornecedor.id,quantidade:'2',valorUnitario:'30.00'}]}});
  assert.equal(ord.response.status,201);
  const rec=await req(`/api/compras/ordens/${encodeURIComponent(ord.data.ordens[0].id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),itens:[{ordemItemId:ord.data.ordens[0].itens[0].id,quantidade:'2'}]}});
  assert.equal(rec.response.status,200);

  const pend=await req('/api/financeiro/contas-pagar/recebimentos-pendentes',{token:rootToken});
  const recItem=pend.data.recebimentos.find(r=>r.id===rec.data.recebimentoId);
  assert.ok(recItem,'recebimento pendente deve ser listado');
  assert.equal(recItem.condicao_pagamento,condicaoPagamento.nome);
  assert.equal(recItem.itens[0].categoriaProdutoId,catProd.data.categoria.id);
  assert.equal(recItem.itens[0].centroCustoId,centro.id);

  const fluxoIncompativel=await req('/api/financeiro/contas-pagar',{method:'POST',token:rootToken,body:{
    operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ord.data.ordens[0].id,recebimentoIds:[rec.data.recebimentoId],
    fornecedorId:fornecedor.id,documentoOrigem:'NF-e',documentoNumero:'NF-FLUXO-ERRO',dataEmissao:'2026-12-15',
    descricao:'Teste grupo incompatível',valorOriginal:'60.00',valorReconhecido:'60.00',
    parcelas:[{vencimento:'2026-12-25',valor:'60.00'}],
    itens:[{recebimentoId:rec.data.recebimentoId,produtoId:prodCat.data.produto.id,descricaoItem:'Produto Categorizado',quantidade:2,valorUnitario:30,centroCustoId:centro.id,tipoFluxo:'DEBITO',grupoCaixaId:grpCred.data.grupo.id}],
  }});
  assert.equal(fluxoIncompativel.response.status,400,'não deve aceitar grupo de crédito em item marcado como débito');

  const nfComItens=await req('/api/financeiro/contas-pagar',{method:'POST',token:rootToken,body:{
    operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ord.data.ordens[0].id,recebimentoIds:[rec.data.recebimentoId],
    fornecedorId:fornecedor.id,condicaoPagamentoId:condicaoPagamento.id,documentoOrigem:'NF-e',documentoNumero:'NF-FLUXO-OK',dataEmissao:'2026-12-15',
    descricao:'NF com classificação por produto',valorOriginal:'60.00',valorReconhecido:'60.00',
    parcelas:[{vencimento:'2026-12-25',valor:'30.00'},{vencimento:'2026-12-30',valor:'30.00'}],
    itens:[{recebimentoId:rec.data.recebimentoId,recebimentoItemId:recItem.itens[0].recebimentoItemId,produtoId:prodCat.data.produto.id,descricaoItem:'Produto Categorizado',quantidade:2,unidadeMedida:'UN',valorUnitario:30,categoriaProdutoId:catProd.data.categoria.id,centroCustoId:centro.id,tipoFluxo:'DEBITO',grupoCaixaId:grpDeb.data.grupo.id}],
  }});
  assert.equal(nfComItens.response.status,201,JSON.stringify(nfComItens.data));
  assert.equal(nfComItens.data.conta.data_lancamento,new Date().toISOString().slice(0,10));
  assert.equal(nfComItens.data.conta.itens.length,1);
  assert.equal(nfComItens.data.conta.itens[0].grupo_caixa_id,grpDeb.data.grupo.id);
  assert.equal(nfComItens.data.conta.itens[0].tipo_fluxo,'DEBITO');
});

test('Dashboard inicial: retorna apenas os setores autorizados para cada usuário',async()=>{
  const semDash=await usuario('sem-dash');
  assert.equal(semDash.usuario.flags['dashboard.estoque.visualizar'],false);
  assert.equal(semDash.usuario.flags['dashboard.compras.visualizar'],false);
  assert.equal(semDash.usuario.flags['dashboard.financeiro.visualizar'],false);

  const rVazio=await req('/api/dashboard',{token:semDash.token});
  assert.equal(rVazio.response.status,200);
  assert.equal(rVazio.data.estoque,null);
  assert.equal(rVazio.data.compras,null);
  assert.equal(rVazio.data.financeiro,null);

  const soEstoque=await usuario('dash-estoque',{'dashboard.estoque.visualizar':1});
  const rEst=await req('/api/dashboard',{token:soEstoque.token});
  assert.equal(rEst.response.status,200);
  assert.ok(rEst.data.estoque&&typeof rEst.data.estoque.produtosAtivos==='number');
  assert.equal(rEst.data.compras,null);
  assert.equal(rEst.data.financeiro,null);

  const rAdmin=await req('/api/dashboard',{token:rootToken});
  assert.equal(rAdmin.response.status,200);
  assert.ok(rAdmin.data.estoque&&rAdmin.data.compras&&rAdmin.data.financeiro);
});

test('Módulo Fiscal: lançamento de NF envia título para conferência e respeita segregação de permissões',async()=>{
  const fiscalLanc=await usuario('fiscal-lancador',{'fiscal.nf.lancar':1});
  assert.equal((await req('/fiscal-lancamento-nf.html',{token:fiscalLanc.token})).response.status,200);
  assert.equal((await req('/api/fiscal/notas-fiscais',{token:fiscalLanc.token})).response.status,200);

  const ord=await req('/api/compras/ordens/direta',{method:'POST',token:rootToken,body:{operacaoId:uuid(),centroCustoId:centro.id,condicaoPagamento:condicaoPagamento.id,itens:[{produtoId:produto.id,fornecedorId:fornecedor.id,quantidade:'2',valorUnitario:'40.00'}]}});
  assert.equal(ord.response.status,201);
  const rec=await req(`/api/compras/ordens/${encodeURIComponent(ord.data.ordens[0].id)}/recebimentos`,{method:'POST',token:rootToken,body:{operacaoId:uuid(),itens:[{ordemItemId:ord.data.ordens[0].itens[0].id,quantidade:'2'}]}});
  assert.equal(rec.response.status,200);

  const bloqManual=await req('/api/financeiro/contas-pagar',{method:'POST',token:fiscalLanc.token,body:{
    operacaoId:uuid(),origem:'MANUAL',fornecedorId:fornecedor.id,descricao:'Manual bloqueada para fiscal',
    valorOriginal:'50.00',valorReconhecido:'50.00',parcelas:[{vencimento:'2026-12-25',valor:'50.00'}],
  }});
  assert.equal(bloqManual.response.status,403);

  const nfLancada=await req('/api/financeiro/contas-pagar',{method:'POST',token:fiscalLanc.token,body:{
    operacaoId:uuid(),origem:'ORDEM_DE_COMPRA',ordemCompraId:ord.data.ordens[0].id,recebimentoIds:[rec.data.recebimentoId],
    fornecedorId:fornecedor.id,documentoOrigem:'NF',documentoNumero:'NF-FISCAL-900',dataEmissao:'2026-12-15',
    descricao:'NF lançada pelo módulo Fiscal',valorOriginal:'80.00',valorReconhecido:'80.00',
    parcelas:[{vencimento:'2026-12-25',valor:'80.00'}],
  }});
  assert.equal(nfLancada.response.status,201,JSON.stringify(nfLancada.data));
  assert.equal(nfLancada.data.conta.situacao_conferencia,'CONFERIDO');

  const bloqConferir=await req(`/api/financeiro/contas-pagar/${encodeURIComponent(nfLancada.data.conta.id)}/conferir`,{method:'POST',token:fiscalLanc.token,body:{observacoes:'Tentativa sem permissão'}});
  assert.equal(bloqConferir.response.status,403);

  const listaFiscal=await req('/api/fiscal/notas-fiscais',{token:fiscalLanc.token});
  assert.equal(listaFiscal.response.status,200);
  assert.ok(listaFiscal.data.parcelas.some(p=>p.conta_id===nfLancada.data.conta.id));
});
