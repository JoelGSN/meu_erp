import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';

const erro=(mensagem,status=400,codigo='')=>Object.assign(new Error(mensagem),{status,...(codigo?{codigo}:{})});
const texto=(v,max=500)=>String(v??'').trim().slice(0,max);
const novoId=()=>crypto.randomUUID();
const agora=()=>new Date().toISOString();
const hash=(valor)=>crypto.createHash('sha256').update(JSON.stringify(valor)).digest('hex');

export function dinheiroCentavos(valor,nome='Valor'){
  let s=String(valor??'').trim().replace(/^R\$\s*/i,'').replace(/\s/g,'');
  if(s.includes(','))s=s.replace(/\./g,'').replace(',','.');
  if(!/^\d+(?:\.\d{1,2})?$/.test(s))throw erro(`${nome}: informe um valor válido com até 2 casas decimais.`);
  const [a,b='']=s.split('.');const n=BigInt(a)*100n+BigInt((b+'00').slice(0,2));
  if(n>BigInt(Number.MAX_SAFE_INTEGER))throw erro(`${nome} excede o limite permitido.`);
  return Number(n);
}
function dataValida(s){return /^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(`${s}T00:00:00Z`))&&new Date(`${s}T00:00:00Z`).toISOString().slice(0,10)===s;}

function usuarioNome(u){return u?.nomeExibicao||u?.username||'Usuário';}
async function historico(contaId,event,registroTipo,registroId,antes,depois,justificativa,u){
  await run(`INSERT INTO contas_pagar_historico (id,conta_id,evento,registro_tipo,registro_id,dados_anteriores,dados_novos,justificativa,usuario_id,usuario_nome,criado_em)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`,[novoId(),contaId,event,registroTipo,registroId||null,antes?JSON.stringify(antes):null,depois?JSON.stringify(depois):null,justificativa||null,u.id,usuarioNome(u),agora()]);
}

function serializarValor(row){return {...row,valorOriginal:row.valor_original_centavos/100,valorAtualizado:row.valor_atualizado_centavos/100,valorPago:row.valor_pago_centavos/100,saldoAberto:row.saldo_centavos/100};}

const SQL_PARCELA = `SELECT p.*, c.codigo AS conta_codigo,c.id AS conta_id,c.descricao,c.origem,c.fornecedor_id,c.favorecido,c.documento_numero,c.centro_custo_id,
  f.nome_sistema AS fornecedor,cc.nome AS centro_custo,cat.nome AS categoria,
  (p.valor_original_centavos+p.juros_centavos+p.multa_centavos-p.desconto_centavos) AS valor_atualizado_centavos,
  COALESCE((SELECT SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END) FROM contas_pagar_pagamentos pg WHERE pg.parcela_id=p.id),0) AS valor_pago_centavos,
  MAX(0,(p.valor_original_centavos+p.juros_centavos+p.multa_centavos-p.desconto_centavos)-COALESCE((SELECT SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END) FROM contas_pagar_pagamentos pg WHERE pg.parcela_id=p.id),0)) AS saldo_centavos
  FROM contas_pagar_parcelas p JOIN contas_pagar c ON c.id=p.conta_id
  LEFT JOIN fornecedores f ON f.id=c.fornecedor_id LEFT JOIN centros_custo cc ON cc.id=c.centro_custo_id LEFT JOIN categorias_despesa cat ON cat.id=c.categoria_id`;

async function obterResumoParcelas(contaId){
  return all(`${SQL_PARCELA} WHERE p.conta_id=? ORDER BY p.numero`,[contaId]);
}

async function atualizarStatusConta(contaId){
  const conta=await get('SELECT status FROM contas_pagar WHERE id=?',[contaId]);if(!conta)return;
  if(conta.status==='CANCELADO')return;
  const ps=await obterResumoParcelas(contaId);
  const total=ps.reduce((s,p)=>s+p.valor_atualizado_centavos,0);
  const pago=ps.reduce((s,p)=>s+p.valor_pago_centavos,0);
  const novo=ps.length&&pago>=total?'PAGO':pago>0?'PARCIALMENTE_PAGO':'EM_ABERTO';
  await run('UPDATE contas_pagar SET status=?,atualizado_em=? WHERE id=?',[novo,agora(),contaId]);
  for(const p of ps){
    const status=p.saldo_centavos<=0?'PAGO':p.valor_pago_centavos>0?'PARCIALMENTE_PAGO':'EM_ABERTO';
    if(status!==p.status)await run('UPDATE contas_pagar_parcelas SET status=? WHERE id=?',[status,p.id]);
  }
}

async function criarContaPagarInterno(payload,u,{recebimentoId=null,automatico=false}={}){
  const operacaoId=texto(payload?.operacaoId,120);if(!operacaoId)throw erro('Identificador de operação obrigatório.');
  const origem=String(payload?.origem||'MANUAL').toUpperCase();if(!['MANUAL','ORDEM_DE_COMPRA','OUTRA_ORIGEM'].includes(origem))throw erro('Origem de lançamento inválida.');
  const descricao=texto(payload?.descricao,240);if(!descricao)throw erro('Informe a descrição da obrigação.');
  let fornecedorId=texto(payload?.fornecedorId,80)||null;let favorecido=texto(payload?.favorecido,180)||null;
  const ordemId=texto(payload?.ordemCompraId,80)||null;
  let centroId=texto(payload?.centroCustoId,80)||null;
  if(origem==='ORDEM_DE_COMPRA'){
    if(!ordemId)throw erro('Selecione a Ordem de Compra documentada.');
    const ordem=await get("SELECT * FROM ordens_compra WHERE id=? AND status IN ('PARCIALMENTE_RECEBIDA','RECEBIDA')",[ordemId]);if(!ordem)throw erro('A obrigação só pode ser reconhecida após o primeiro recebimento físico e registro do documento.',409);
    if(!automatico&&!texto(payload?.documentoNumero,120))throw erro('Informe o número do documento fiscal ou financeiro para reconhecer a obrigação.');
    if(fornecedorId&&fornecedorId!==ordem.fornecedor_id)throw erro('O fornecedor deve ser o mesmo da Ordem de Compra.');
    fornecedorId=ordem.fornecedor_id;centroId=ordem.centro_custo_id;
    if(automatico){const recebimento=await get('SELECT id,ordem_id FROM recebimentos_compra WHERE id=? AND ordem_id=?',[recebimentoId,ordemId]);if(!recebimento)throw erro('Recebimento da Ordem nÃ£o encontrado.',409);}
    else if(await get('SELECT id FROM contas_pagar WHERE ordem_compra_id=? AND recebimento_id IS NOT NULL LIMIT 1',[ordemId]))throw erro('Esta Ordem jÃ¡ gera tÃ­tulos automaticamente pelos recebimentos; edite o tÃ­tulo correspondente.',409);
    if(payload?.valorOriginal===undefined)throw erro('Informe o valor originalmente documentado; ele pode diferir da Ordem e exige justificativa.');
    if(payload?.valorOriginal!==undefined&&dinheiroCentavos(payload.valorOrdemComparado??(ordem.total_centavos/100).toFixed(2))!==dinheiroCentavos(payload.valorOriginal)&&!texto(payload?.justificativaDivergencia,1000))throw erro('Justifique a divergência entre o documento e a Ordem.');
  } else if(ordemId) throw erro('Somente lançamentos de Ordem de Compra podem ter vínculo com uma Ordem.');
  if(!fornecedorId&&!favorecido)throw erro('Selecione um fornecedor ou informe o nome do favorecido.');
  if(fornecedorId){const f=await get('SELECT id,ativo FROM fornecedores WHERE id=?',[fornecedorId]);if(!f)throw erro('Fornecedor não encontrado.',404);if(origem!=='ORDEM_DE_COMPRA'&&Number(f.ativo)!==1)throw erro('Fornecedor inativo não pode ser usado em novo título.',409);}
  if(centroId){const cc=await get("SELECT id FROM centros_custo WHERE id=? AND status='ATIVO'",[centroId]);if(!cc)throw erro('Centro de custo não encontrado ou inativo.',409);}
  const categoriaId=texto(payload?.categoriaId,80)||null;
  if(categoriaId&&!await get("SELECT id FROM categorias_despesa WHERE id=? AND status='ATIVA'",[categoriaId]))throw erro('Categoria financeira inválida ou inativa.');
  const original=dinheiroCentavos(payload?.valorOriginal,'Valor original');
  const desconto=dinheiroCentavos(payload?.desconto||'0','Desconto');
  const acrescimos=dinheiroCentavos(payload?.acrescimos||'0','Acréscimos');
  if(desconto>original)throw erro('O desconto não pode superar o valor original.');
  const reconhecido=dinheiroCentavos(payload?.valorReconhecido??((original-desconto+acrescimos)/100).toFixed(2),'Valor reconhecido');
  if(original<=0||reconhecido<=0)throw erro('O valor da obrigação deve ser maior que zero.');
  const parcelas=Array.isArray(payload?.parcelas)&&payload.parcelas.length?payload.parcelas:[{vencimento:payload?.vencimento,valor:(reconhecido/100).toFixed(2)}];
  const valores=parcelas.map((p,i)=>({numero:i+1,vencimento:texto(p.vencimento,10),valor:dinheiroCentavos(p.valor,`Parcela ${i+1}`),juros:dinheiroCentavos(p.juros||'0'),multa:dinheiroCentavos(p.multa||'0'),desconto:dinheiroCentavos(p.desconto||'0')}));
  if(valores.some(p=>!dataValida(p.vencimento)))throw erro('Informe vencimento válido para cada parcela.');
  if(valores.reduce((s,p)=>s+p.valor,0)!==reconhecido)throw erro('A soma das parcelas deve corresponder ao valor reconhecido, em centavos.');
  const payloadHash=hash({origem,ordemId,recebimentoId,fornecedorId,descricao,original,desconto,acrescimos,reconhecido,valores,documentoNumero:texto(payload?.documentoNumero,120)});
  return withTransaction(async()=>{
    const existente=await get('SELECT id,payload_hash FROM contas_pagar WHERE operacao_id=?',[operacaoId]);
    if(existente){if(existente.payload_hash!==payloadHash)throw erro('Identificador de operação já utilizado com dados diferentes.',409);return obterContaPagar(existente.id);}
    const idConta=novoId();const ts=agora();const seq=await run('INSERT INTO contas_pagar_codigos (reservado_em) VALUES (?)',[ts]);
    try{
      await run(`INSERT INTO contas_pagar (id,codigo,operacao_id,payload_hash,fornecedor_id,favorecido,descricao,categoria_id,centro_custo_id,origem,ordem_compra_id,recebimento_id,documento_origem,documento_numero,data_emissao,data_competencia,data_lancamento,valor_original_centavos,desconto_centavos,acrescimos_centavos,valor_reconhecido_centavos,observacoes,status,criado_por,criado_por_nome,criado_em,atualizado_em)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'EM_ABERTO',?,?,?,?)`,[idConta,seq.lastID,operacaoId,payloadHash,fornecedorId,favorecido,descricao,categoriaId,centroId,origem,ordemId,recebimentoId,texto(payload?.documentoOrigem,80)||null,texto(payload?.documentoNumero,120)||null,texto(payload?.dataEmissao,10)||null,texto(payload?.dataCompetencia,10)||null,texto(payload?.dataLancamento,10)||ts.slice(0,10),original,desconto,acrescimos,reconhecido,texto(payload?.observacoes,2000)||null,u.id,usuarioNome(u),ts,ts]);
    }catch(e){if(String(e.code||'').includes('CONSTRAINT'))throw erro('Documento ou obrigação já lançado para este fornecedor/Ordem.',409);throw e;}
    for(const p of valores)await run(`INSERT INTO contas_pagar_parcelas (id,conta_id,numero,total_parcelas,vencimento,valor_original_centavos,juros_centavos,multa_centavos,desconto_centavos,status,criado_em) VALUES (?,?,?,?,?,?,?,?,?,'EM_ABERTO',?)`,[novoId(),idConta,p.numero,valores.length,p.vencimento,p.valor,p.juros,p.multa,p.desconto,ts]);
    await historico(idConta,'TITULO_CRIADO','TITULO',idConta,null,{codigo:`CP${String(seq.lastID).padStart(6,'0')}`,origem,ordemId,fornecedorId,centroId,valorOriginalCentavos:original,valorReconhecidoCentavos:reconhecido,parcelas:valores},texto(payload?.justificativaDivergencia,1000),u);
    return obterContaPagar(idConta);
  });
}

export async function obterContaPagar(idConta){
  const conta=await get(`SELECT c.*,printf('CP%06d',c.codigo) AS numero,f.nome_sistema AS fornecedor,cc.nome AS centro_custo,cat.nome AS categoria,
    o.codigo AS ordem_codigo,o.origem AS ordem_origem FROM contas_pagar c LEFT JOIN fornecedores f ON f.id=c.fornecedor_id LEFT JOIN centros_custo cc ON cc.id=c.centro_custo_id LEFT JOIN categorias_despesa cat ON cat.id=c.categoria_id LEFT JOIN ordens_compra o ON o.id=c.ordem_compra_id WHERE c.id=?`,[idConta]);
  if(!conta)throw erro('Conta a pagar não encontrada.',404);
  const parcelas=(await obterResumoParcelas(idConta)).map((p)=>({...serializarValor(p),vencida:p.saldo_centavos>0&&p.vencimento<new Date().toISOString().slice(0,10)}));
  const pagamentos=await all(`SELECT pg.*,p.numero AS numero_parcela FROM contas_pagar_pagamentos pg JOIN contas_pagar_parcelas p ON p.id=pg.parcela_id WHERE p.conta_id=? ORDER BY pg.criado_em DESC`,[idConta]);
  const historicoReg=await all('SELECT * FROM contas_pagar_historico WHERE conta_id=? ORDER BY criado_em DESC',[idConta]);
  const saldo=parcelas.reduce((s,p)=>s+p.saldoAberto,0);return {...conta,saldoAberto:saldo,parcelas,pagamentos,historico:historicoReg};
}

export function criarContaPagar(payload,u){return criarContaPagarInterno(payload,u);}

export async function obterContaPagarPorRecebimento(recebimentoId){
  const row=await get('SELECT id FROM contas_pagar WHERE recebimento_id=?',[recebimentoId]);
  return row?obterContaPagar(row.id):null;
}

function distribuirCentavos(total,quantidade){
  const valores=Array.from({length:quantidade},()=>Math.floor(total/quantidade));
  for(let i=0;i<total%quantidade;i++)valores[i]++;
  return valores;
}

function dataComPrazo(data,dias){const d=new Date(`${data}T00:00:00.000Z`);d.setUTCDate(d.getUTCDate()+Number(dias));return d.toISOString().slice(0,10);}

function prazosPagamento(json){
  let prazos;
  try{prazos=JSON.parse(json||'[]');}catch{throw erro('A condição de pagamento da Ordem possui prazos inválidos.',409);}
  if(!Array.isArray(prazos)||!prazos.length||prazos.some(n=>!Number.isInteger(Number(n))||Number(n)<0))throw erro('A condição de pagamento da Ordem possui prazos inválidos.',409);
  return prazos.map(Number);
}

export async function criarContaPagarPorRecebimento({ordemId,recebimentoId,valorCentavos,documentoNumero='',dataEmissaoNF,recebidoEm},u){
  return withTransaction(async()=>{
    const existente=await get('SELECT id FROM contas_pagar WHERE recebimento_id=?',[recebimentoId]);
    if(existente)return {criada:false,conta:await obterContaPagar(existente.id)};
    const manual=await get('SELECT id FROM contas_pagar WHERE ordem_compra_id=? AND recebimento_id IS NULL LIMIT 1',[ordemId]);
    if(manual)return {criada:false,conta:null};
    const ordem=await get("SELECT o.*,printf('OC%06d',o.codigo) AS numero FROM ordens_compra o WHERE o.id=?",[ordemId]);
    if(!ordem)throw erro('Ordem de Compra nao encontrada.',404);
    const total=Number(valorCentavos);if(!Number.isSafeInteger(total)||total<=0)return {criada:false,conta:null};
    if(!dataValida(dataEmissaoNF))throw erro('Informe uma data válida de emissão da Nota Fiscal.');
    let dias=prazosPagamento(ordem.condicao_pagamento_vencimentos_json||'[0]');
    if(ordem.condicao_pagamento_id&&dias.length===1&&dias[0]===0){
      const condicao=await get("SELECT vencimentos_json FROM condicoes_pagamento WHERE id=?",[ordem.condicao_pagamento_id]);
      if(condicao){const prazos=prazosPagamento(condicao.vencimentos_json);if(prazos.length>1||prazos[0]!==0)dias=prazos;}
    }
    const data=String(recebidoEm||agora()).slice(0,10);const valores=distribuirCentavos(total,dias.length);
    const parcelas=dias.map((prazo,i)=>({vencimento:dataComPrazo(dataEmissaoNF,prazo),valor:(valores[i]/100).toFixed(2)}));
    const conta=await criarContaPagarInterno({
      operacaoId:`RECEBIMENTO-OC-${recebimentoId}`,origem:'ORDEM_DE_COMPRA',ordemCompraId:ordemId,
      descricao:`Recebimento da Ordem ${ordem.numero}`,documentoOrigem:'RECEBIMENTO DE ORDEM DE COMPRA',
      dataEmissao:dataEmissaoNF,dataCompetencia:data,dataLancamento:data,valorOriginal:(total/100).toFixed(2),
      valorReconhecido:(total/100).toFixed(2),valorOrdemComparado:(total/100).toFixed(2),
      observacoes:documentoNumero?`Documento informado no recebimento: ${texto(documentoNumero,120)}.`:'Gerado automaticamente a partir do recebimento da Ordem de Compra.',parcelas,
    },u,{recebimentoId,automatico:true});
    return {criada:true,conta};
  });
}

export async function listarContasPagar(filtros={}){
  const where=["c.status<>'CANCELADO'"];const params=[];
  if(filtros.dataInicial){where.push('p.vencimento>=?');params.push(filtros.dataInicial);}
  if(filtros.dataFinal){where.push('p.vencimento<=?');params.push(filtros.dataFinal);}
  if(filtros.fornecedorId){where.push('c.fornecedor_id=?');params.push(filtros.fornecedorId);}
  if(filtros.centroCustoId){where.push('c.centro_custo_id=?');params.push(filtros.centroCustoId);}
  if(filtros.categoriaId){where.push('c.categoria_id=?');params.push(filtros.categoriaId);}
  if(filtros.origem){where.push('c.origem=?');params.push(filtros.origem);}
  if(filtros.documento){where.push('c.documento_numero LIKE ?');params.push(`%${texto(filtros.documento,80)}%`);}
  if(filtros.q){const t=`%${texto(filtros.q,100)}%`;where.push("(printf('CP%06d',c.codigo) LIKE ? OR c.descricao LIKE ? COLLATE NOCASE OR COALESCE(f.nome_sistema,c.favorecido,'') LIKE ? COLLATE NOCASE OR COALESCE(printf('OC%06d',o.codigo),'') LIKE ?)");params.push(t,t,t,t);}
  const status=String(filtros.status||'').toUpperCase();if(status==='VENCIDO')where.push('p.vencimento<date(\'now\') AND saldo_centavos>0');else if(status==='EM_ABERTO')where.push('saldo_centavos>0 AND p.vencimento>=date(\'now\') AND valor_pago_centavos=0');else if(status==='PARCIALMENTE_PAGO')where.push('valor_pago_centavos>0 AND saldo_centavos>0');else if(status==='PAGO')where.push('saldo_centavos=0');
  const rows=await all(`${SQL_PARCELA} LEFT JOIN ordens_compra o ON o.id=c.ordem_compra_id WHERE ${where.join(' AND ')} ORDER BY p.vencimento,c.codigo,p.numero`,params);
  const parcelas=rows.map((p)=>({...serializarValor(p),situacao:p.saldo_centavos<=0?'PAGO':p.valor_pago_centavos>0?'PARCIALMENTE_PAGO':p.vencimento<new Date().toISOString().slice(0,10)?'VENCIDO':'EM_ABERTO'}));
  const ids=[...new Set(parcelas.map(p=>p.conta_id))];
  const titulos=await Promise.all(ids.map((idConta)=>obterCabecalhoConta(idConta)));
  const totalPendente=parcelas.reduce((s,p)=>s+p.saldoAberto,0);
  const totalVencido=parcelas.filter(p=>p.situacao==='VENCIDO'||(p.situacao==='PARCIALMENTE_PAGO'&&p.vencimento<new Date().toISOString().slice(0,10))).reduce((s,p)=>s+p.saldoAberto,0);
  const totalPago=parcelas.reduce((s,p)=>s+p.valorPago,0);
  const hoje=new Date().toISOString().slice(0,10);const totalAVencer=parcelas.filter(p=>p.saldo_centavos>0&&p.vencimento>=hoje).reduce((s,p)=>s+p.saldoAberto,0);
  const titulosEmAberto=new Set(parcelas.filter(p=>p.saldo_centavos>0).map(p=>p.conta_id)).size;
  const titulosVencidos=new Set(parcelas.filter(p=>p.saldo_centavos>0&&p.vencimento<hoje).map(p=>p.conta_id)).size;
  return {parcelas,titulos,resumo:{totalEmAberto:totalPendente,totalVencido,totalAVencer,totalPago,quantidadeEmAberto:titulosEmAberto,quantidadeVencida:titulosVencidos}};
}

async function obterCabecalhoConta(idConta){
  return get(`SELECT c.id,printf('CP%06d',c.codigo) AS numero,c.descricao,c.documento_numero,c.origem,c.status,c.data_emissao,c.data_lancamento,
    f.nome_sistema AS fornecedor,c.favorecido,cc.nome AS centro_custo,cat.nome AS categoria,c.valor_original_centavos/100.0 AS valor_original
    FROM contas_pagar c LEFT JOIN fornecedores f ON f.id=c.fornecedor_id LEFT JOIN centros_custo cc ON cc.id=c.centro_custo_id LEFT JOIN categorias_despesa cat ON cat.id=c.categoria_id WHERE c.id=?`,[idConta]);
}

export async function registrarPagamento(idConta,idParcela,payload,u){
  const op=texto(payload?.operacaoId,120);if(!op)throw erro('Identificador de operação obrigatório.');
  const valor=dinheiroCentavos(payload?.valor,'Valor pago');if(valor<=0)throw erro('O pagamento deve ser maior que zero.');
  const forma=texto(payload?.formaPagamento,40).toUpperCase();if(!['PIX','TRANSFERENCIA','BOLETO','CARTAO','DINHEIRO','DEBITO_AUTOMATICO','OUTRO'].includes(forma))throw erro('Selecione uma forma de pagamento válida.');
  const hashPayload=hash({idConta,idParcela,valor,forma,data:texto(payload?.dataPagamento,10),documento:texto(payload?.documento,120),contaBancariaId:texto(payload?.contaBancariaId,80),juros:dinheiroCentavos(payload?.juros||'0'),multa:dinheiroCentavos(payload?.multa||'0'),desconto:dinheiroCentavos(payload?.desconto||'0'),observacoes:texto(payload?.observacoes,1000)});
  return withTransaction(async()=>{
    const antigo=await get('SELECT id,payload_hash FROM contas_pagar_pagamentos WHERE operacao_id=?',[op]);
    if(antigo){if(antigo.payload_hash!==hashPayload)throw erro('Operação já processada com dados diferentes.',409);return {repetido:true,conta:await obterContaPagar(idConta)};}
    const parcela=await get(`${SQL_PARCELA} WHERE p.id=? AND c.id=?`,[idParcela,idConta]);if(!parcela)throw erro('Parcela não encontrada.',404);
    if(parcela.status==='CANCELADO'||parcela.saldo_centavos<=0)throw erro('Parcela sem saldo disponível para pagamento.',409);
    if(valor>parcela.saldo_centavos)throw erro('O pagamento não pode superar o saldo devido.');
    const data=texto(payload?.dataPagamento,10)||new Date().toISOString().slice(0,10);if(!dataValida(data))throw erro('Data de pagamento inválida.');
    const pagamentoId=novoId();const ts=agora();
    await run(`INSERT INTO contas_pagar_pagamentos (id,parcela_id,tipo,pagamento_original_id,operacao_id,payload_hash,data_pagamento,valor_centavos,forma_pagamento,conta_bancaria_id,documento,juros_centavos,multa_centavos,desconto_centavos,observacoes,usuario_id,usuario_nome,criado_em)
      VALUES (?,?,'PAGAMENTO',NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[pagamentoId,idParcela,op,hashPayload,data,valor,forma,texto(payload?.contaBancariaId,80)||null,texto(payload?.documento,120)||null,dinheiroCentavos(payload?.juros||'0'),dinheiroCentavos(payload?.multa||'0'),dinheiroCentavos(payload?.desconto||'0'),texto(payload?.observacoes,1000)||null,u.id,usuarioNome(u),ts]);
    await atualizarStatusConta(idConta);
    await historico(idConta,'PAGAMENTO_REGISTRADO','PAGAMENTO',pagamentoId,null,{parcelaId:idParcela,valorCentavos:valor,forma,pagamentoId,data},null,u);
    return {repetido:false,pagamentoId,conta:await obterContaPagar(idConta)};
  });
}

export async function estornarPagamento(idConta,idPagamento,payload,u){
  const op=texto(payload?.operacaoId,120);const justificativa=texto(payload?.justificativa,1000);if(!op||!justificativa)throw erro('Informe identificador da operação e justificativa do estorno.');
  return withTransaction(async()=>{
    const existente=await get('SELECT id,payload_hash FROM contas_pagar_pagamentos WHERE operacao_id=?',[op]);
    const bodyHash=hash({idConta,idPagamento,justificativa});
    if(existente){if(existente.payload_hash!==bodyHash)throw erro('Operação já utilizada com dados diferentes.',409);return {repetido:true,conta:await obterContaPagar(idConta)};}
    const original=await get(`SELECT pg.* FROM contas_pagar_pagamentos pg JOIN contas_pagar_parcelas p ON p.id=pg.parcela_id WHERE pg.id=? AND p.conta_id=? AND pg.tipo='PAGAMENTO'`,[idPagamento,idConta]);
    if(!original)throw erro('Pagamento original não encontrado.',404);
    if(await get('SELECT id FROM contas_pagar_pagamentos WHERE pagamento_original_id=? AND tipo=\'ESTORNO\'',[idPagamento]))throw erro('Este pagamento já foi estornado.',409);
    const estornoId=novoId();const ts=agora();
    await run(`INSERT INTO contas_pagar_pagamentos (id,parcela_id,tipo,pagamento_original_id,operacao_id,payload_hash,data_pagamento,valor_centavos,forma_pagamento,conta_bancaria_id,documento,juros_centavos,multa_centavos,desconto_centavos,observacoes,usuario_id,usuario_nome,criado_em)
      VALUES (?,?,'ESTORNO',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[estornoId,original.parcela_id,idPagamento,op,bodyHash,new Date().toISOString().slice(0,10),original.valor_centavos,original.forma_pagamento,original.conta_bancaria_id,original.documento,original.juros_centavos,original.multa_centavos,original.desconto_centavos,`Estorno do pagamento ${idPagamento}: ${justificativa}`,u.id,usuarioNome(u),ts]);
    await atualizarStatusConta(idConta);
    await historico(idConta,'PAGAMENTO_ESTORNADO','PAGAMENTO',idPagamento,{valorCentavos:original.valor_centavos},{estornoId,valorCentavos:original.valor_centavos},justificativa,u);
    return {repetido:false,estornoId,conta:await obterContaPagar(idConta)};
  });
}

export async function cancelarContaPagar(idConta,justificativa,u){
  const motivo=texto(justificativa,1000);if(motivo.length<5)throw erro('Justificativa de cancelamento obrigatória.');
  return withTransaction(async()=>{
    const conta=await get('SELECT * FROM contas_pagar WHERE id=?',[idConta]);if(!conta)throw erro('Conta a pagar não encontrada.',404);if(conta.status==='CANCELADO')throw erro('Conta já cancelada.',409);
    const pagamento=await get(`SELECT COALESCE(SUM(CASE WHEN pg.tipo='PAGAMENTO' THEN pg.valor_centavos ELSE -pg.valor_centavos END),0) AS valor FROM contas_pagar_pagamentos pg JOIN contas_pagar_parcelas p ON p.id=pg.parcela_id WHERE p.conta_id=?`,[idConta]);
    if(Number(pagamento.valor)>0)throw erro('Estorne ou regularize os pagamentos antes de cancelar a obrigação.',409);
    const ts=agora();await run(`UPDATE contas_pagar SET status='CANCELADO',cancelamento_justificativa=?,atualizado_em=? WHERE id=?`,[motivo,ts,idConta]);
    await run("UPDATE contas_pagar_parcelas SET status='CANCELADO' WHERE conta_id=?",[idConta]);
    await historico(idConta,'TITULO_CANCELADO','TITULO',idConta,conta,{status:'CANCELADO'},motivo,u);
    return obterContaPagar(idConta);
  });
}

export async function editarDadosContaPagar(idConta,payload,u){
  return withTransaction(async()=>{
    const conta=await get('SELECT * FROM contas_pagar WHERE id=?',[idConta]);if(!conta)throw erro('Conta a pagar não encontrada.',404);if(conta.status==='CANCELADO')throw erro('Conta cancelada não pode ser editada.',409);
    const pagos=await get(`SELECT COUNT(*) AS total FROM contas_pagar_pagamentos pg JOIN contas_pagar_parcelas p ON p.id=pg.parcela_id WHERE p.conta_id=?`,[idConta]);
    const parcelasAtuais=await all('SELECT * FROM contas_pagar_parcelas WHERE conta_id=? ORDER BY numero',[idConta]);
    const campos={descricao:texto(payload?.descricao,240),data_emissao:texto(payload?.dataEmissao,10)||null,data_competencia:texto(payload?.dataCompetencia,10)||null,data_lancamento:texto(payload?.dataLancamento,10)||conta.data_lancamento,documento_numero:texto(payload?.documentoNumero,120)||null,documento_origem:texto(payload?.documentoOrigem,80)||null,observacoes:texto(payload?.observacoes,2000)||null,categoria_id:texto(payload?.categoriaId,80)||null,centro_custo_id:texto(payload?.centroCustoId,80)||null,fornecedor_id:texto(payload?.fornecedorId,80)||null,favorecido:texto(payload?.favorecido,180)||null};
    if(!campos.descricao)throw erro('Descrição obrigatória.');
    if(conta.origem==='ORDEM_DE_COMPRA'){
      if(campos.centro_custo_id!==conta.centro_custo_id)throw erro('O centro de custo deste título é herdado da Ordem e não pode ser alterado.');
      if(campos.documento_numero!==conta.documento_numero)throw erro('Número do documento reconhecido não pode ser alterado; faça novo lançamento controlado.');
      if(campos.fornecedor_id!==conta.fornecedor_id)throw erro('O fornecedor deste título é herdado da Ordem e não pode ser alterado.');
    } else if(campos.fornecedor_id){
      if(!await get('SELECT id FROM fornecedores WHERE id=? AND ativo=1',[campos.fornecedor_id]))throw erro('Fornecedor inválido ou inativo.');
      campos.favorecido=null;
    } else if(!campos.favorecido) throw erro('Selecione um fornecedor ou informe o favorecido.');
    if(campos.categoria_id&&!await get("SELECT id FROM categorias_despesa WHERE id=? AND status='ATIVA'",[campos.categoria_id]))throw erro('Categoria inválida.');
    if(campos.centro_custo_id&&!await get("SELECT id FROM centros_custo WHERE id=? AND status='ATIVO'",[campos.centro_custo_id]))throw erro('Centro de custo inválido.');
    let original=Number(conta.valor_original_centavos),descontoAtual=Number(conta.desconto_centavos),acrescimosAtual=Number(conta.acrescimos_centavos),reconhecido=Number(conta.valor_reconhecido_centavos);
    if(Number(pagos.total)===0&&payload?.valorOriginal!==undefined){
      if(parcelasAtuais.length!==1)throw erro('O valor original e os ajustes do título só podem ser editados quando há uma parcela.');
      original=dinheiroCentavos(payload.valorOriginal,'Valor original');descontoAtual=dinheiroCentavos(payload.desconto||'0','Desconto');acrescimosAtual=dinheiroCentavos(payload.acrescimos||'0','Acréscimos');if(descontoAtual>original)throw erro('Desconto excede o valor.');
      reconhecido=dinheiroCentavos(payload.valorReconhecido??((original-descontoAtual+acrescimosAtual)/100).toFixed(2));
      if(original<=0||reconhecido<=0)throw erro('O valor da obrigação deve ser maior que zero.');
    }else if(Number(pagos.total)>0&&payload?.valorOriginal!==undefined){
      const originalSolicitado=dinheiroCentavos(payload.valorOriginal,'Valor original');const descontoSolicitado=dinheiroCentavos(payload.desconto||'0','Desconto');const acrescimosSolicitados=dinheiroCentavos(payload.acrescimos||'0','Acréscimos');const reconhecidoSolicitado=dinheiroCentavos(payload.valorReconhecido??((originalSolicitado-descontoSolicitado+acrescimosSolicitados)/100).toFixed(2));
      if(originalSolicitado!==original||descontoSolicitado!==descontoAtual||acrescimosSolicitados!==acrescimosAtual||reconhecidoSolicitado!==reconhecido)throw erro('Valores não podem ser alterados depois de registrar pagamentos.',409);
    }
    let parcelasNovas=parcelasAtuais.map(p=>({vencimento:p.vencimento,valor:Number(p.valor_original_centavos)}));
    if(Array.isArray(payload?.parcelas)){
      if(!payload.parcelas.length||payload.parcelas.length>120)throw erro('Informe entre 1 e 120 parcelas.');
      parcelasNovas=payload.parcelas.map((p,i)=>{
        const vencimento=texto(p?.vencimento,10);if(!dataValida(vencimento))throw erro(`Informe um vencimento válido para a parcela ${i+1}.`);
        return {vencimento,valor:dinheiroCentavos(p?.valor,`Parcela ${i+1}`)};
      });
      if(parcelasNovas.some((p,i)=>i>0&&p.vencimento<parcelasNovas[i-1].vencimento))throw erro('Os vencimentos devem estar em ordem crescente.');
      if(parcelasNovas.reduce((s,p)=>s+p.valor,0)!==reconhecido)throw erro('A soma das parcelas deve corresponder ao valor reconhecido, em centavos.');
    }else if(parcelasNovas.length===1){
      const vencimento=texto(payload?.vencimento,10);
      if(vencimento){if(!dataValida(vencimento))throw erro('Informe um vencimento válido.');parcelasNovas[0].vencimento=vencimento;}
      if(payload?.valorOriginal!==undefined)parcelasNovas[0].valor=reconhecido;
    }
    const parcelasAlteradas=parcelasNovas.length!==parcelasAtuais.length||parcelasNovas.some((p,i)=>p.vencimento!==parcelasAtuais[i]?.vencimento||p.valor!==Number(parcelasAtuais[i]?.valor_original_centavos)||parcelasAtuais[i]?.numero!==i+1||parcelasAtuais[i]?.total_parcelas!==parcelasNovas.length);
    if(parcelasAlteradas&&Number(pagos.total)>0)throw erro('Vencimentos e valores das parcelas não podem ser alterados depois de registrar pagamentos.',409);
    const antes={...conta,parcelas:parcelasAtuais};
    if(original!==Number(conta.valor_original_centavos)||descontoAtual!==Number(conta.desconto_centavos)||acrescimosAtual!==Number(conta.acrescimos_centavos)||reconhecido!==Number(conta.valor_reconhecido_centavos)){
      await run('UPDATE contas_pagar SET valor_original_centavos=?,desconto_centavos=?,acrescimos_centavos=?,valor_reconhecido_centavos=? WHERE id=?',[original,descontoAtual,acrescimosAtual,reconhecido,idConta]);
    }
    if(parcelasAlteradas){
      const ts=agora();
      for(let i=0;i<parcelasNovas.length;i++){
        const parcela=parcelasNovas[i];const atual=parcelasAtuais[i];
        if(atual)await run('UPDATE contas_pagar_parcelas SET numero=?,total_parcelas=?,vencimento=?,valor_original_centavos=? WHERE id=?',[i+1,parcelasNovas.length,parcela.vencimento,parcela.valor,atual.id]);
        else await run(`INSERT INTO contas_pagar_parcelas (id,conta_id,numero,total_parcelas,vencimento,valor_original_centavos,juros_centavos,multa_centavos,desconto_centavos,status,criado_em) VALUES (?,?,?,?,?,?,0,0,0,'EM_ABERTO',?)`,[novoId(),idConta,i+1,parcelasNovas.length,parcela.vencimento,parcela.valor,ts]);
      }
      for(const parcela of parcelasAtuais.slice(parcelasNovas.length))await run('DELETE FROM contas_pagar_parcelas WHERE id=? AND conta_id=?',[parcela.id,idConta]);
    }
    await run(`UPDATE contas_pagar SET descricao=?,fornecedor_id=?,favorecido=?,categoria_id=?,centro_custo_id=?,data_emissao=?,data_competencia=?,data_lancamento=?,documento_origem=?,documento_numero=?,observacoes=?,atualizado_em=? WHERE id=?`,[campos.descricao,campos.fornecedor_id,campos.favorecido,campos.categoria_id,campos.centro_custo_id,campos.data_emissao,campos.data_competencia,campos.data_lancamento,campos.documento_origem,campos.documento_numero,campos.observacoes,agora(),idConta]);
    const depois=await obterContaPagar(idConta);await historico(idConta,'TITULO_EDITADO','TITULO',idConta,antes,depois,texto(payload?.justificativa,1000),u);return depois;
  });
}

export async function listarRelatorioContasPagar(filtros={}){return listarContasPagar(filtros);}

export async function listarOrdensParaReconhecimento(){
  return all(`SELECT o.id,printf('OC%06d',o.codigo) AS numero,o.origem,o.fornecedor_id,f.nome_sistema AS fornecedor,
    o.centro_custo_id,c.nome AS centro_custo,o.total_centavos/100.0 AS valor_ordem,o.status,
    o.confirmado_em,COALESCE((SELECT SUM(ri.quantidade_micros) FROM recebimentos_compra_itens ri JOIN recebimentos_compra r ON r.id=ri.recebimento_id WHERE r.ordem_id=o.id),0)>0 AS possui_recebimento
    FROM ordens_compra o JOIN fornecedores f ON f.id=o.fornecedor_id JOIN centros_custo c ON c.id=o.centro_custo_id
    WHERE o.status IN ('PARCIALMENTE_RECEBIDA','RECEBIDA')
      AND NOT EXISTS (SELECT 1 FROM contas_pagar cp WHERE cp.ordem_compra_id=o.id)
    ORDER BY o.confirmado_em DESC`);
}
