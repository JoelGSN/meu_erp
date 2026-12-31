import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { registrarMovimentacaoEstoque } from '../cadastros/produtos.js';
import { cancelarContaPagar, obterContaPagarPorRecebimento } from '../financeiro/contasPagar.js';

const ESCALA_QTD = 1_000_000;
const erro = (mensagem, status = 400, codigo = '') => Object.assign(new Error(mensagem), { status, ...(codigo ? { codigo } : {}) });
const texto = (valor, max = 500) => String(valor ?? '').trim().slice(0, max);
const id = () => crypto.randomUUID();
const iso = () => new Date().toISOString();

function quantidadeMicro(valor) {
  const s = String(valor ?? '').trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,6})?$/.test(s)) throw erro('Informe uma quantidade válida com até 6 casas decimais.');
  const [inteira, fracao = ''] = s.split('.');
  const n = BigInt(inteira) * BigInt(ESCALA_QTD) + BigInt((fracao + '000000').slice(0, 6));
  if (n <= 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) throw erro('A quantidade deve ser maior que zero e estar dentro do limite.');
  return Number(n);
}

function centavos(valor, nome = 'Valor') {
  let s = String(valor ?? '').trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) throw erro(`${nome}: informe um valor válido com até 2 casas decimais.`);
  const [inteira, frac = ''] = s.split('.');
  const n = BigInt(inteira) * 100n + BigInt((frac + '00').slice(0, 2));
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw erro(`${nome} excede o limite permitido.`);
  return Number(n);
}

function formatarQuantidade(n) { return Number(n || 0) / ESCALA_QTD; }
function formatarDinheiro(n) { return Number(n || 0) / 100; }
function multiplicarDinheiro(qtdMicros, unitCents) {
  const numerador = BigInt(qtdMicros) * BigInt(unitCents);
  return Number((numerador + 500_000n) / 1_000_000n);
}

function proporcionalCentavos(totalCentavos,parte,total){
  if(!total||!parte)return 0;
  return Number((BigInt(totalCentavos)*BigInt(parte)+BigInt(Math.floor(total/2)))/BigInt(total));
}

function valorRecebidoItens(linhas){
  return linhas.reduce((s,l)=>s+proporcionalCentavos(l.total_centavos,l.quantidade_recebida_micros,l.quantidade_micros),0);
}

function dataValida(data){
  return /^\d{4}-\d{2}-\d{2}$/.test(data)&&!Number.isNaN(Date.parse(`${data}T00:00:00Z`))&&new Date(`${data}T00:00:00Z`).toISOString().slice(0,10)===data;
}

async function registrarHistorico(entidade, entidadeId, evento, dados, usuario, permissao) {
  await run(`INSERT INTO compras_historico (id,entidade,entidade_id,evento,dados_json,usuario_id,usuario_nome,permissao_utilizada,criado_em)
    VALUES (?,?,?,?,?,?,?,?,?)`, [id(), entidade, entidadeId, evento, JSON.stringify(dados || {}), usuario?.id || null,
    usuario?.nomeExibicao || usuario?.username || 'Usuário', permissao, iso()]);
}

function nomeNormalizado(valor) { return texto(valor, 120).normalize('NFC').replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR'); }

export async function listarCentrosCusto({ incluirInativos = false, q = '', status = '' } = {}) {
  const where = []; const params = []; const termo = texto(q, 120);
  if (!incluirInativos && !status) where.push("c.status='ATIVO'");
  if (status && ['ATIVO','INATIVO'].includes(String(status).toUpperCase())) { where.push('c.status=?'); params.push(String(status).toUpperCase()); }
  if (termo) { where.push("(printf('CC%06d',c.codigo) LIKE ? OR c.nome LIKE ? COLLATE NOCASE)"); params.push(`%${termo}%`, `%${termo}%`); }
  return all(`SELECT c.id, printf('CC%06d',c.codigo) AS codigo,c.nome,c.descricao,c.departamento,c.responsavel,c.centro_custo_pai_id,
      pai.nome AS centro_custo_pai,c.observacoes,c.status,c.criado_em,c.atualizado_em
    FROM centros_custo c LEFT JOIN centros_custo pai ON pai.id=c.centro_custo_pai_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.nome COLLATE NOCASE`, params);
}

export async function criarCentroCusto(payload, usuario) {
  const nome = texto(payload?.nome, 120);
  const normalizado = nomeNormalizado(nome);
  if (!nome) throw erro('Informe o nome do centro de custo.');
  const paiId = texto(payload?.centroCustoPaiId, 80) || null;
  if (paiId && !(await get("SELECT id FROM centros_custo WHERE id=? AND status='ATIVO'", [paiId]))) throw erro('Selecione um centro de custo superior ativo.', 409);
  const centroId = id(); const agora = iso();
  return withTransaction(async () => {
    const seq = await run('INSERT INTO centros_custo_codigos (reservado_em) VALUES (?)', [agora]);
    try {
      await run(`INSERT INTO centros_custo (id,codigo,nome,nome_normalizado,descricao,departamento,responsavel,centro_custo_pai_id,observacoes,status,criado_por,criado_em,atualizado_em)
        VALUES (?,?,?,?,?,?,?,?,?,'ATIVO',?,?,?)`, [centroId, seq.lastID, nome, normalizado, texto(payload?.descricao, 500) || null,
        texto(payload?.departamento, 120) || null, texto(payload?.responsavel, 120) || null, paiId, texto(payload?.observacoes, 1000) || null, usuario?.id || null, agora, agora]);
    } catch (e) { if (String(e.code || '').includes('CONSTRAINT')) throw erro('Já existe um centro de custo com esse nome.', 409); throw e; }
    return (await listarCentrosCusto({ incluirInativos: true })).find((c) => c.id === centroId);
  });
}

export async function atualizarCentroCusto(idCentro, payload) {
  const nome = texto(payload?.nome, 120); const normalizado = nomeNormalizado(nome);
  if (!nome) throw erro('Informe o nome do centro de custo.');
  const atual = await get('SELECT id FROM centros_custo WHERE id=?', [idCentro]);
  if (!atual) throw erro('Centro de custo não encontrado.', 404);
  const paiId = texto(payload?.centroCustoPaiId, 80) || null;
  if (paiId === idCentro) throw erro('Um centro de custo não pode ser subordinado a si mesmo.');
  if (paiId && !(await get("SELECT id FROM centros_custo WHERE id=? AND status='ATIVO'", [paiId]))) throw erro('Selecione um centro de custo superior ativo.', 409);
  if (paiId) {
    const ciclo = await get(`WITH RECURSIVE descendentes(id) AS (
      SELECT id FROM centros_custo WHERE centro_custo_pai_id=?
      UNION SELECT c.id FROM centros_custo c JOIN descendentes d ON c.centro_custo_pai_id=d.id
    ) SELECT id FROM descendentes WHERE id=? LIMIT 1`, [idCentro,paiId]);
    if (ciclo) throw erro('A hierarquia não pode criar um ciclo entre centros de custo.');
  }
  try {
    await run(`UPDATE centros_custo SET nome=?,nome_normalizado=?,descricao=?,departamento=?,responsavel=?,centro_custo_pai_id=?,observacoes=?,atualizado_em=? WHERE id=?`,
      [nome,normalizado,texto(payload?.descricao,500)||null,texto(payload?.departamento,120)||null,texto(payload?.responsavel,120)||null,paiId,texto(payload?.observacoes,1000)||null,iso(),idCentro]);
  } catch (e) { if (String(e.code || '').includes('CONSTRAINT')) throw erro('Já existe um centro de custo com esse nome ou a hierarquia é inválida.',409); throw e; }
  return (await listarCentrosCusto({ incluirInativos:true })).find((c)=>c.id===idCentro);
}

export async function atualizarStatusCentroCusto(idCentro, status) {
  const novoStatus = String(status || '').toUpperCase();
  if (!['ATIVO','INATIVO'].includes(novoStatus)) throw erro('Situação de centro de custo inválida.');
  const resultado = await run('UPDATE centros_custo SET status=?,atualizado_em=? WHERE id=?', [novoStatus, iso(), idCentro]);
  if (!resultado.changes) throw erro('Centro de custo não encontrado.', 404);
  return (await listarCentrosCusto({ incluirInativos: true })).find((c) => c.id === idCentro);
}

function normalizarCondicao(payload) {
  const nome = texto(payload?.nome, 120); const parcelas = Number(payload?.quantidadeParcelas);
  const intervalo = Number(payload?.intervaloDias ?? 0); const primeiro = Number(payload?.primeiroVencimentoDias ?? 0);
  const tipo = String(payload?.tipo || '').toUpperCase();
  if (!nome) throw erro('Informe o nome da condição de pagamento.');
  if (!['AVISTA','PRAZO'].includes(tipo)) throw erro('Selecione À vista ou A prazo.');
  if (!Number.isInteger(parcelas) || parcelas < 1 || parcelas > 120) throw erro('A quantidade de parcelas deve ser entre 1 e 120.');
  if (!Number.isInteger(intervalo) || intervalo < 0 || !Number.isInteger(primeiro) || primeiro < 0) throw erro('Prazos e intervalos não podem ser negativos.');
  if (tipo === 'AVISTA' && (parcelas !== 1 || primeiro !== 0)) throw erro('Condição à vista deve ter uma parcela com vencimento no dia da operação.');
  let vencimentos;
  if (Array.isArray(payload?.vencimentosDias) && payload.vencimentosDias.length) {
    vencimentos = payload.vencimentosDias.map(Number);
    if (vencimentos.length !== parcelas || vencimentos.some((n)=>!Number.isInteger(n)||n<0) || vencimentos.some((n,i)=>i>0&&n<vencimentos[i-1])) throw erro('Informe um prazo válido e crescente para cada parcela.');
  } else {
    vencimentos = Array.from({length:parcelas},(_,i)=>primeiro+i*intervalo);
  }
  return {nome,tipo,parcelas,intervalo,primeiro,vencimentos,descricao:texto(payload?.descricao,500)||null,observacoes:texto(payload?.observacoes,1000)||null};
}

export async function listarCondicoesPagamento({q='',status=''}={}) {
  const where=[];const params=[];const termo=texto(q,120);
  if(status&&['ATIVA','INATIVA'].includes(String(status).toUpperCase())){where.push('status=?');params.push(String(status).toUpperCase());}
  if(termo){where.push("(printf('CP%06d',codigo) LIKE ? OR nome LIKE ? COLLATE NOCASE)");params.push(`%${termo}%`,`%${termo}%`);}
  const rows=await all(`SELECT id,printf('CP%06d',codigo) AS codigo,nome,descricao,tipo,quantidade_parcelas,intervalo_dias,primeiro_vencimento_dias,vencimentos_json,status,observacoes,criado_em,atualizado_em FROM condicoes_pagamento ${where.length?`WHERE ${where.join(' AND ')}`:''} ORDER BY nome COLLATE NOCASE`,params);
  return rows.map(({vencimentos_json,...r})=>({...r,vencimentosDias:JSON.parse(vencimentos_json||'[]')}));
}

export async function criarCondicaoPagamento(payload,usuario) {
  const c=normalizarCondicao(payload);const conditionId=id();const agora=iso();
  return withTransaction(async()=>{const seq=await run('INSERT INTO condicoes_pagamento_codigos (reservado_em) VALUES (?)',[agora]);
    try{await run(`INSERT INTO condicoes_pagamento(id,codigo,nome,nome_normalizado,descricao,tipo,quantidade_parcelas,intervalo_dias,primeiro_vencimento_dias,vencimentos_json,status,observacoes,criado_por,criado_em,atualizado_em)
      VALUES(?,?,?,?,?,?,?,?,?,?,'ATIVA',?,?,?,?)`,[conditionId,seq.lastID,c.nome,nomeNormalizado(c.nome),c.descricao,c.tipo,c.parcelas,c.intervalo,c.primeiro,JSON.stringify(c.vencimentos),c.observacoes,usuario?.id||null,agora,agora]);}
    catch(e){if(String(e.code||'').includes('CONSTRAINT'))throw erro('Já existe uma condição de pagamento com esse nome.',409);throw e;}
    return (await listarCondicoesPagamento()).find(x=>x.id===conditionId);
  });
}

export async function atualizarCondicaoPagamento(idCondicao,payload) {
  const c=normalizarCondicao(payload);const row=await get('SELECT id FROM condicoes_pagamento WHERE id=?',[idCondicao]);if(!row)throw erro('Condição de pagamento não encontrada.',404);
  try{await run(`UPDATE condicoes_pagamento SET nome=?,nome_normalizado=?,descricao=?,tipo=?,quantidade_parcelas=?,intervalo_dias=?,primeiro_vencimento_dias=?,vencimentos_json=?,observacoes=?,atualizado_em=? WHERE id=?`,[c.nome,nomeNormalizado(c.nome),c.descricao,c.tipo,c.parcelas,c.intervalo,c.primeiro,JSON.stringify(c.vencimentos),c.observacoes,iso(),idCondicao]);}
  catch(e){if(String(e.code||'').includes('CONSTRAINT'))throw erro('Já existe uma condição com esse nome.',409);throw e;}
  return (await listarCondicoesPagamento({status:'ATIVA'})).concat(await listarCondicoesPagamento({status:'INATIVA'})).find(x=>x.id===idCondicao);
}

export async function atualizarStatusCondicaoPagamento(idCondicao,status) {
  const novo=String(status||'').toUpperCase();if(!['ATIVA','INATIVA'].includes(novo))throw erro('Situação da condição de pagamento inválida.');
  const r=await run('UPDATE condicoes_pagamento SET status=?,atualizado_em=? WHERE id=?',[novo,iso(),idCondicao]);if(!r.changes)throw erro('Condição de pagamento não encontrada.',404);
  return (await listarCondicoesPagamento({status:novo})).find(x=>x.id===idCondicao);
}

export async function listarCategoriasDespesa({ incluirInativas = false } = {}) {
  return all(
    `SELECT cd.id, cd.nome, cd.centro_custo_id, cc.nome AS centro_custo_nome, cd.status, cd.criado_em, cd.atualizado_em
     FROM categorias_despesa cd
     LEFT JOIN centros_custo cc ON cc.id = cd.centro_custo_id
     ${incluirInativas ? '' : "WHERE cd.status='ATIVA'"}
     ORDER BY cd.nome COLLATE NOCASE`
  );
}

export async function criarCategoriaDespesa(payload, usuario) {
  const nome = texto(payload?.nome, 120); const normalizado = nomeNormalizado(nome);
  if (!nome) throw erro('Informe o nome da categoria financeira.');
  const centroCustoId = texto(payload?.centroCustoId, 80) || null;
  if (centroCustoId) {
    const cc = await get("SELECT id, status FROM centros_custo WHERE id=?", [centroCustoId]);
    if (!cc) throw erro('Centro de custo não encontrado.', 404);
    if (cc.status !== 'ATIVO') throw erro('Selecione um centro de custo ativo.', 409);
  }
  const status = String(payload?.status || 'ATIVA').toUpperCase() === 'INATIVA' ? 'INATIVA' : 'ATIVA';
  const categoriaId = id(); const agora = iso();
  try {
    await run(`INSERT INTO categorias_despesa (id,nome,nome_normalizado,centro_custo_id,status,criado_por,criado_em,atualizado_em) VALUES (?,?,?,?,?,?,?,?)`,
      [categoriaId,nome,normalizado,centroCustoId,status,usuario?.id || null,agora,agora]);
  } catch (e) { if (String(e.code || '').includes('CONSTRAINT')) throw erro('Já existe uma categoria financeira com esse nome.',409); throw e; }
  return (await listarCategoriasDespesa({ incluirInativas:true })).find((c)=>c.id===categoriaId);
}

export async function atualizarCategoriaDespesa(idCategoria, payload) {
  const atual = await get('SELECT * FROM categorias_despesa WHERE id=?', [texto(idCategoria, 80)]);
  if (!atual) throw erro('Categoria de despesa não encontrada.', 404);
  const nome = texto(payload?.nome ?? atual.nome, 120);
  const normalizado = nomeNormalizado(nome);
  if (!nome) throw erro('Informe o nome da categoria de despesa.');
  const centroCustoId = payload?.centroCustoId !== undefined ? (texto(payload.centroCustoId, 80) || null) : atual.centro_custo_id;
  if (centroCustoId) {
    const cc = await get('SELECT id, status FROM centros_custo WHERE id=?', [centroCustoId]);
    if (!cc) throw erro('Centro de custo não encontrado.', 404);
    if (cc.status !== 'ATIVO') throw erro('Selecione um centro de custo ativo.', 409);
  }
  const status = payload?.status ? (String(payload.status).toUpperCase() === 'INATIVA' ? 'INATIVA' : 'ATIVA') : atual.status;
  try {
    await run(
      'UPDATE categorias_despesa SET nome=?, nome_normalizado=?, centro_custo_id=?, status=?, atualizado_em=? WHERE id=?',
      [nome, normalizado, centroCustoId, status, iso(), atual.id]
    );
  } catch (e) {
    if (String(e.code || '').includes('CONSTRAINT')) throw erro('Já existe uma categoria de despesa com esse nome.', 409);
    throw e;
  }
  return (await listarCategoriasDespesa({ incluirInativas: true })).find((c) => c.id === atual.id);
}

async function obterProdutosAtivos(ids) {
  const unicos = [...new Set(ids)];
  if (!unicos.length) return new Map();
  const qs = unicos.map(()=>'?').join(',');
  const rows = await all(`SELECT p.id,printf('PROD%06d',p.codigo) AS codigo,p.nome,p.descricao,p.unidade_medida,p.status
    FROM produtos p WHERE p.id IN (${qs})`, unicos);
  const map = new Map(rows.map((row)=>[row.id,row]));
  for (const produtoId of unicos) {
    const produto = map.get(produtoId);
    if (!produto) throw erro('Um dos produtos selecionados não existe.',404);
    if (produto.status !== 'ATIVO') throw erro(`O produto ${produto.nome} está inativo.`,409);
  }
  return map;
}

export async function listarProdutosReposicaoCompras() {
  const rows = await all(
    `SELECT p.id AS produtoId, printf('PROD%06d', p.codigo) AS codigo, p.nome, p.marca, p.modelo,
       p.unidade_medida AS unidadeMedida, printf('DEP%06d', d.codigo) AS depositoCodigo, d.nome AS depositoNome,
       ep.estoque_minimo_micros AS minM, ep.ponto_reposicao_micros AS pontoM, ep.estoque_maximo_micros AS maxM,
       (
         COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida AND m.deposito_id=d.id),0)
         + COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=p.id AND t.unidade_medida=p.unidade_medida AND t.deposito_destino_id=d.id),0)
         - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=p.id AND t.unidade_medida=p.unidade_medida AND t.deposito_origem_id=d.id),0)
       ) AS saldoM
     FROM estoque_parametros ep
     JOIN produtos p ON p.id = ep.produto_id
     JOIN depositos d ON d.id = ep.deposito_id
     WHERE ep.status = 'ATIVO' AND p.status = 'ATIVO' AND d.status = 'ATIVO'
     ORDER BY p.nome COLLATE NOCASE, d.nome COLLATE NOCASE`
  );
  return rows
    .filter((r) => {
      const saldo = Number(r.saldoM || 0);
      const minM = Number(r.minM || 0);
      const pontoM = Number(r.pontoM || 0);
      return (minM > 0 && saldo < minM) || (pontoM > 0 && saldo <= pontoM);
    })
    .map((r) => {
      const saldo = Number(r.saldoM || 0) / 1_000_000;
      const minimo = Number(r.minM || 0) / 1_000_000;
      const ponto = Number(r.pontoM || 0) / 1_000_000;
      const maximo = r.maxM === null ? null : Number(r.maxM) / 1_000_000;
      const alvo = maximo && maximo > 0 ? maximo : (ponto > 0 ? ponto : minimo);
      return {
        id: r.produtoId,
        codigo: r.codigo,
        nome: r.nome,
        marca: r.marca || null,
        modelo: r.modelo || null,
        unidade_medida: r.unidadeMedida,
        deposito: `${r.depositoCodigo} — ${r.depositoNome}`,
        estoque_atual: saldo,
        estoque_minimo: minimo,
        ponto_reposicao: ponto,
        estoque_maximo: maximo,
        sugestao_compra: Math.max(0, Number((alvo - saldo).toFixed(6))),
        situacao: Number(r.minM || 0) > 0 && Number(r.saldoM || 0) < Number(r.minM || 0) ? 'ABAIXO_MINIMO' : 'PONTO_REPOSICAO',
      };
    });
}

export async function buscarProdutosCompras({ q = '', categoriaId = '' } = {}) {
  const termo = `%${texto(q,120)}%`;
  const params = [termo, termo, termo, termo];
  let categoria = '';
  if (categoriaId) { categoria = ' AND p.categoria_id=?'; params.push(categoriaId); }
  return all(`SELECT p.id,printf('PROD%06d',p.codigo) AS codigo,p.nome,p.descricao,p.unidade_medida,
    p.marca, p.modelo, cp.nome AS categoria,
    CAST(COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida),0) AS REAL)/1000000 AS estoque_atual
    FROM produtos p LEFT JOIN categorias_produtos cp ON cp.id=p.categoria_id
    WHERE p.status='ATIVO' AND (?='%%' OR printf('PROD%06d',p.codigo) LIKE ? COLLATE NOCASE OR p.nome LIKE ? COLLATE NOCASE OR COALESCE(p.descricao,'') LIKE ? COLLATE NOCASE OR COALESCE(p.marca,'') LIKE ? COLLATE NOCASE)${categoria}
    ORDER BY p.nome COLLATE NOCASE`, [...params, termo]);
}

export async function listarFornecedoresCompras({ q = '' } = {}) {
  const termo=`%${texto(q,120)}%`;
  return all(`SELECT id,nome_sistema AS nome,email,telefone,tipo_pessoa FROM fornecedores
    WHERE ativo=1 AND (?='%%' OR nome_sistema LIKE ? COLLATE NOCASE OR razao_social LIKE ? COLLATE NOCASE OR nome_completo LIKE ? COLLATE NOCASE)
    ORDER BY nome_sistema COLLATE NOCASE LIMIT 200`,[termo,termo,termo,termo]);
}

export async function criarSolicitacaoCompra(payload, usuario) {
  const centroId = texto(payload?.centroCustoId,80); const justificativa = texto(payload?.justificativa,2000);
  const itens = Array.isArray(payload?.itens) ? payload.itens : [];
  const prioridade = String(payload?.prioridade || 'NORMAL').toUpperCase();
  const operacaoId = texto(payload?.operacaoId,120);
  if (!operacaoId) throw erro('Identificador da operação é obrigatório.');
  if (!centroId || !justificativa || !itens.length) throw erro('Centro de custo, justificativa e ao menos um produto são obrigatórios.');
  if (!['NORMAL','ALTA','URGENTE'].includes(prioridade)) throw erro('Prioridade inválida.');
  return withTransaction(async () => {
    const repetida = await get('SELECT id FROM solicitacoes_compra WHERE operacao_id=?',[operacaoId]);
    if (repetida) return obterSolicitacaoCompra(repetida.id);
    const centro = await get("SELECT id FROM centros_custo WHERE id=? AND status='ATIVO'",[centroId]);
    if (!centro) throw erro('Selecione um centro de custo ativo.',409);
    const produtos = await obterProdutosAtivos(itens.map((i)=>texto(i.produtoId,80)));
    const solicitacaoId = id(); const agora=iso();
    const seq = await run('INSERT INTO solicitacoes_compra_codigos (reservado_em) VALUES (?)',[agora]);
    await run(`INSERT INTO solicitacoes_compra (id,codigo,operacao_id,centro_custo_id,solicitante_id,solicitante_nome,justificativa,prioridade,observacoes,status,criado_em,finalizada_em,atualizado_em)
      VALUES (?,?,?,?,?,?,?,?,?,'ABERTA',?,?,?)`,[solicitacaoId,seq.lastID,operacaoId,centroId,usuario.id,usuario.nomeExibicao||usuario.username,justificativa,prioridade,texto(payload?.observacoes,2000)||null,agora,agora,agora]);
    for (const item of itens) {
      const produto=produtos.get(texto(item.produtoId,80)); const quantidade=quantidadeMicro(item.quantidade);
      await run(`INSERT INTO solicitacoes_compra_itens (id,solicitacao_id,produto_id,codigo_produto,nome_produto,unidade_medida,quantidade_micros,observacoes,criado_em)
        VALUES (?,?,?,?,?,?,?,?,?)`,[id(),solicitacaoId,produto.id,produto.codigo,produto.nome,produto.unidade_medida,quantidade,texto(item.observacoes,500)||null,agora]);
    }
    await registrarHistorico('SOLICITACAO',solicitacaoId,'SOLICITACAO_FINALIZADA',{codigo:`SC${String(seq.lastID).padStart(6,'0')}`,itens:itens.length,prioridade},usuario,'compras.solicitacao.criar');
    return obterSolicitacaoCompra(solicitacaoId);
  });
}

export async function obterSolicitacaoCompra(idSolicitacao) {
  const row=await get(`SELECT s.*,printf('SC%06d',s.codigo) AS numero,c.nome AS centro_custo FROM solicitacoes_compra s JOIN centros_custo c ON c.id=s.centro_custo_id WHERE s.id=?`,[idSolicitacao]);
  if(!row) throw erro('Solicitação de compra não encontrada.',404);
  const itens=await all(`SELECT i.*,CAST(i.quantidade_micros AS REAL)/1000000 AS quantidade,
    COALESCE((SELECT SUM(oi.quantidade_micros) FROM ordens_compra_itens oi JOIN ordens_compra o ON o.id=oi.ordem_id WHERE oi.solicitacao_item_id=i.id AND o.status<>'CANCELADA'),0) AS comprado_micros
    FROM solicitacoes_compra_itens i WHERE i.solicitacao_id=? ORDER BY i.criado_em,i.id`,[idSolicitacao]);
  return {...row,itens:itens.map((i)=>({...i,comprado:formatarQuantidade(i.comprado_micros),pendente:formatarQuantidade(Math.max(0,i.quantidade_micros-i.comprado_micros))}))};
}

export async function listarSolicitacoesCompra(filtros={}) {
  const where=["s.status IN ('ABERTA','EM_COMPRA')"]; const params=[];
  if(filtros.q){where.push("(printf('SC%06d',s.codigo) LIKE ? OR s.solicitante_nome LIKE ? COLLATE NOCASE)");params.push(`%${texto(filtros.q,60)}%`,`%${texto(filtros.q,60)}%`);}
  if(filtros.centroCustoId){where.push('s.centro_custo_id=?');params.push(filtros.centroCustoId);}
  if(filtros.prioridade){where.push('s.prioridade=?');params.push(String(filtros.prioridade).toUpperCase());}
  if(filtros.dataInicial){where.push('date(s.criado_em)>=date(?)');params.push(filtros.dataInicial);}
  if(filtros.dataFinal){where.push('date(s.criado_em)<=date(?)');params.push(filtros.dataFinal);}
  const rows=await all(`SELECT s.id,printf('SC%06d',s.codigo) AS numero,s.criado_em,s.solicitante_nome,s.prioridade,s.status,c.nome AS centro_custo,
    (SELECT COUNT(*) FROM solicitacoes_compra_itens i WHERE i.solicitacao_id=s.id) AS quantidade_itens,
    COALESCE((SELECT SUM(MAX(i.quantidade_micros-COALESCE((SELECT SUM(oi.quantidade_micros) FROM ordens_compra_itens oi JOIN ordens_compra o ON o.id=oi.ordem_id WHERE oi.solicitacao_item_id=i.id AND o.status<>'CANCELADA'),0),0)) FROM solicitacoes_compra_itens i WHERE i.solicitacao_id=s.id),0) AS pendente_micros
    FROM solicitacoes_compra s JOIN centros_custo c ON c.id=s.centro_custo_id WHERE ${where.join(' AND ')} ORDER BY CASE s.prioridade WHEN 'URGENTE' THEN 0 WHEN 'ALTA' THEN 1 ELSE 2 END,s.criado_em`,params);
  return rows.map((row)=>({...row,quantidade_pendente:formatarQuantidade(row.pendente_micros)}));
}

async function carregarFornecedorAtivo(fornecedorId) {
  const fornecedor=await get("SELECT id,nome_sistema,email,ativo FROM fornecedores WHERE id=?",[fornecedorId]);
  if(!fornecedor) throw erro('Fornecedor não encontrado.',404);
  if(Number(fornecedor.ativo)!==1) throw erro(`O fornecedor ${fornecedor.nome_sistema} está inativo.`,409);
  return fornecedor;
}

export async function criarOrdensCompra(payload, usuario, { direta = false, permissao = '' } = {}) {
  const itens=Array.isArray(payload?.itens)?payload.itens:[]; const operacaoId=texto(payload?.operacaoId,120);
  const solicitacaoId=direta?'':texto(payload?.solicitacaoId,80);
  if(!operacaoId||!itens.length) throw erro('Identificador da operação e itens são obrigatórios.');
  if(!direta&&!solicitacaoId) throw erro('Informe a solicitação de origem.');
  const centroInformado=texto(payload?.centroCustoId,80);
  return withTransaction(async()=>{
    const condicaoInformada=texto(payload?.condicaoPagamento,120);
    let condicaoPagamento=null;
    if(condicaoInformada){
      condicaoPagamento=await get("SELECT id,nome,vencimentos_json FROM condicoes_pagamento WHERE status='ATIVA' AND (id=? OR nome_normalizado=?)",[condicaoInformada,nomeNormalizado(condicaoInformada)]);
      if(!condicaoPagamento)throw erro('Selecione uma condição de pagamento cadastrada e ativa.',409);
    }
    const request=solicitacaoId?await get("SELECT * FROM solicitacoes_compra WHERE id=? AND status IN ('ABERTA','EM_COMPRA')",[solicitacaoId]):null;
    if(solicitacaoId&&!request) throw erro('Solicitação indisponível para novas Ordens.',409);
    const centroId=request?.centro_custo_id||centroInformado;
    const centro=await get("SELECT id FROM centros_custo WHERE id=? AND status='ATIVO'",[centroId]);
    if(!centro) throw erro('Selecione um centro de custo ativo.',409);
    const produtos=await obterProdutosAtivos(itens.map((i)=>texto(i.produtoId,80)));
    const preparados=[]; const acumulado=new Map();
    for(const item of itens){
      const produto=produtos.get(texto(item.produtoId,80));
      let origemItem=null; let quantidadeSolicitada=0; let disponivel=0;
      if(!direta){
        origemItem=await get('SELECT * FROM solicitacoes_compra_itens WHERE id=? AND solicitacao_id=?',[texto(item.solicitacaoItemId,80),solicitacaoId]);
        if(!origemItem||origemItem.produto_id!==produto.id) throw erro('Produto não corresponde à solicitação selecionada.');
        quantidadeSolicitada=origemItem.quantidade_micros;
        const comprado=await get("SELECT COALESCE(SUM(oi.quantidade_micros),0) AS total FROM ordens_compra_itens oi JOIN ordens_compra o ON o.id=oi.ordem_id WHERE oi.solicitacao_item_id=? AND o.status<>'CANCELADA'",[origemItem.id]);
        disponivel=Math.max(0,quantidadeSolicitada-Number(comprado.total||0)-(acumulado.get(origemItem.id)||0));
      }
      const qtd=quantidadeMicro(item.quantidade); const fornecedorId=texto(item.fornecedorId||payload?.fornecedorId,80);
      if(!fornecedorId) throw erro(`Selecione o fornecedor do produto ${produto.nome}.`);
      await carregarFornecedorAtivo(fornecedorId);
      const unit=centavos(item.valorUnitario,'Valor unitário'); const desconto=centavos(item.desconto||'0','Desconto');
      const bruto=multiplicarDinheiro(qtd,unit); if(desconto>bruto) throw erro('O desconto não pode superar o total do item.');
      let justificativaExcedente='';
      if(!direta){
        const excedente=Math.max(0,qtd-disponivel);
        if(excedente){
          justificativaExcedente=texto(item.justificativaExcedente||payload?.justificativaExcedente,1000);
          if(payload?.confirmarExcedente!==true||!justificativaExcedente) throw erro(`A quantidade do produto ${produto.nome} excede o saldo solicitado em ${formatarQuantidade(excedente)} ${produto.unidade_medida}. Confirme o excedente e informe justificativa.`,409,'EXCEDENTE');
        }
        acumulado.set(origemItem.id,(acumulado.get(origemItem.id)||0)+qtd);
      }
      preparados.push({produto,origemItem,fornecedorId,qtd,unit,desconto,total:bruto-desconto,justificativaExcedente,observacoes:texto(item.observacoes,500)});
    }
    const grupos=new Map(); for(const item of preparados){if(!grupos.has(item.fornecedorId))grupos.set(item.fornecedorId,[]);grupos.get(item.fornecedorId).push(item);}
    const ordens=[]; const agora=iso();
    const freteGeral=centavos(payload?.frete||'0','Frete'); const despesasGerais=centavos(payload?.outrasDespesas||'0','Outras despesas');
    const totalBase=[...grupos.values()].reduce((s,grupo)=>s+grupo.reduce((t,i)=>t+i.total,0),0);
    let freteAlocado=0;let despesasAlocadas=0;let indiceGrupo=0;
    for(const [fornecedorId,grupo] of grupos){
      const opGrupo=`${operacaoId}:${fornecedorId}`;
      const repetida=await get('SELECT id FROM ordens_compra WHERE operacao_id=?',[opGrupo]);
      if(repetida){ordens.push(await obterOrdemCompra(repetida.id));continue;}
      const fornecedor=await carregarFornecedorAtivo(fornecedorId);
      const ordemId=id(); const seq=await run('INSERT INTO ordens_compra_codigos (reservado_em) VALUES (?)',[agora]);
      const subtotal=grupo.reduce((s,i)=>s+i.total,0); const descontoTotal=grupo.reduce((s,i)=>s+i.desconto,0);
      indiceGrupo++;
      const ultimoGrupo=indiceGrupo===grupos.size;
      const frete=ultimoGrupo?freteGeral-freteAlocado:(totalBase?Number((BigInt(freteGeral)*BigInt(subtotal)+BigInt(Math.floor(totalBase/2)))/BigInt(totalBase)):0);
      const despesas=ultimoGrupo?despesasGerais-despesasAlocadas:(totalBase?Number((BigInt(despesasGerais)*BigInt(subtotal)+BigInt(Math.floor(totalBase/2)))/BigInt(totalBase)):0);
      freteAlocado+=frete;despesasAlocadas+=despesas;
      const total=subtotal+frete+despesas;
      await run(`INSERT INTO ordens_compra (id,codigo,operacao_id,origem,solicitacao_id,fornecedor_id,centro_custo_id,status,condicao_pagamento,condicao_pagamento_id,condicao_pagamento_vencimentos_json,previsao_entrega,observacoes,frete_centavos,outras_despesas_centavos,subtotal_centavos,desconto_centavos,total_centavos,criado_por,criado_por_nome,criado_em,confirmado_por,confirmado_por_nome,confirmado_em,permissao_criacao,justificativa_excedente)
        VALUES (?,?,?,?,?,?,?,'CONFIRMADA',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[ordemId,seq.lastID,opGrupo,direta?'DIRETA':'SOLICITACAO',solicitacaoId||null,fornecedorId,centroId,condicaoPagamento?.nome||null,condicaoPagamento?.id||null,condicaoPagamento?.vencimentos_json||'[0]',texto(payload?.previsaoEntrega,30)||null,texto(payload?.observacoes,2000)||null,frete,despesas,subtotal,descontoTotal,total,usuario.id,usuario.nomeExibicao||usuario.username,agora,usuario.id,usuario.nomeExibicao||usuario.username,agora,permissao,grupo.map(i=>i.justificativaExcedente).filter(Boolean).join('\n')||null]);
      for(const item of grupo){
        await run(`INSERT INTO ordens_compra_itens (id,ordem_id,solicitacao_item_id,produto_id,codigo_produto,nome_produto,unidade_medida,quantidade_micros,valor_unitario_centavos,desconto_centavos,total_centavos,justificativa_excedente,observacoes,criado_em)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[id(),ordemId,item.origemItem?.id||null,item.produto.id,item.produto.codigo,item.produto.nome,item.produto.unidade_medida,item.qtd,item.unit,item.desconto,item.total,item.justificativaExcedente||null,item.observacoes||null,agora]);
      }
      await registrarHistorico('ORDEM',ordemId,'ORDEM_CONFIRMADA',{codigo:`OC${String(seq.lastID).padStart(6,'0')}`,origem:direta?'DIRETA':'SOLICITACAO',solicitacaoId:solicitacaoId||null,fornecedor:fornecedor.nome_sistema,totalCentavos:total,permissao,quantidadeItens:grupo.length},usuario,permissao);
      ordens.push(await obterOrdemCompra(ordemId));
    }
    if(request){
      const pendentes=await get(`SELECT COUNT(*) AS qtd FROM solicitacoes_compra_itens i WHERE i.solicitacao_id=? AND i.quantidade_micros>COALESCE((SELECT SUM(oi.quantidade_micros) FROM ordens_compra_itens oi JOIN ordens_compra o ON o.id=oi.ordem_id WHERE oi.solicitacao_item_id=i.id AND o.status<>'CANCELADA'),0)`,[request.id]);
      await run('UPDATE solicitacoes_compra SET status=?,atualizado_em=? WHERE id=?',[Number(pendentes.qtd)>0?'EM_COMPRA':'ATENDIDA',agora,request.id]);
      await registrarHistorico('SOLICITACAO',request.id,'ORDEM_VINCULADA',{ordens:ordens.map(o=>o.numero),pendencias:Number(pendentes.qtd)},usuario,permissao);
    }
    return {ordens};
  });
}

export async function obterOrdemCompra(idOrdem) {
  const ordem=await get(`SELECT o.*,printf('OC%06d',o.codigo) AS numero,f.nome_sistema AS fornecedor,f.email AS fornecedor_email,c.nome AS centro_custo,
    CASE WHEN s.id IS NULL THEN NULL ELSE printf('SC%06d',s.codigo) END AS solicitacao_numero,s.solicitante_nome
    FROM ordens_compra o JOIN fornecedores f ON f.id=o.fornecedor_id JOIN centros_custo c ON c.id=o.centro_custo_id
    LEFT JOIN solicitacoes_compra s ON s.id=o.solicitacao_id WHERE o.id=?`,[idOrdem]);
  if(!ordem) throw erro('Ordem de Compra não encontrada.',404);
  const itens=await all(`SELECT i.*,CAST(i.quantidade_micros AS REAL)/1000000 AS quantidade,CAST(i.quantidade_recebida_micros AS REAL)/1000000 AS quantidade_recebida,CAST(i.valor_unitario_centavos AS REAL)/100 AS valor_unitario,CAST(i.total_centavos AS REAL)/100 AS total FROM ordens_compra_itens i WHERE i.ordem_id=? ORDER BY i.criado_em`,[idOrdem]);
  const recebimentos=await all(`SELECT r.id,r.documento_tipo,r.documento_numero,r.data_emissao_nf,r.observacoes,r.deposito_id,d.nome AS deposito_nome,r.recebido_por_nome,r.recebido_em,r.estornado_em,r.estornado_por_nome,r.estorno_justificativa,printf('CP%06d',c.codigo) AS conta_pagar_numero,c.id AS conta_pagar_id,c.status AS conta_pagar_status,
    (SELECT json_group_array(json_object('produto',p.nome,'quantidade',CAST(ri.quantidade_micros AS REAL)/1000000,'unidade',ri.unidade_medida)) FROM recebimentos_compra_itens ri JOIN produtos p ON p.id=ri.produto_id WHERE ri.recebimento_id=r.id) AS itens_json
    FROM recebimentos_compra r LEFT JOIN depositos d ON d.id=r.deposito_id LEFT JOIN contas_pagar c ON c.recebimento_id=r.id WHERE r.ordem_id=? ORDER BY r.recebido_em DESC`,[idOrdem]);
  return {...ordem,itens,recebimentos:recebimentos.map(r=>({...r,itens:JSON.parse(r.itens_json||'[]')}))};
}

export async function listarOrdensCompra({q='',origem='',status='',dataInicial='',dataFinal=''}={}) {
  const where=[];const params=[];
  if(q){where.push("(printf('OC%06d',o.codigo) LIKE ? OR f.nome_sistema LIKE ? COLLATE NOCASE OR printf('SC%06d',s.codigo) LIKE ?)");const t=`%${texto(q,80)}%`;params.push(t,t,t);}
  if(origem&&['SOLICITACAO','DIRETA'].includes(origem)){where.push('o.origem=?');params.push(origem);}
  if(status){
    const textoStatus=String(status).trim().toUpperCase();
    if(textoStatus==='NENHUM'){
      where.push('1=0');
    }else{
      const validos=new Set(['RASCUNHO','CONFIRMADA','PARCIALMENTE_RECEBIDA','RECEBIDA','CANCELADA']);
      const lista=textoStatus.split(',').map(s=>s.trim()).filter(s=>validos.has(s));
      if(lista.length===1){where.push('o.status=?');params.push(lista[0]);}
      else if(lista.length>1){where.push(`o.status IN (${lista.map(()=>'?').join(',')})`);params.push(...lista);}
    }
  }
  if(dataInicial){where.push('date(o.confirmado_em)>=date(?)');params.push(dataInicial);}
  if(dataFinal){where.push('date(o.confirmado_em)<=date(?)');params.push(dataFinal);}
  const rows=await all(`SELECT o.id,printf('OC%06d',o.codigo) AS numero,o.origem,o.status,o.confirmado_em,o.total_centavos/100.0 AS total,
    f.nome_sistema AS fornecedor,c.nome AS centro_custo,CASE WHEN s.id IS NULL THEN NULL ELSE printf('SC%06d',s.codigo) END AS solicitacao_numero,
    (SELECT COUNT(*) FROM ordens_compra_itens i WHERE i.ordem_id=o.id) AS quantidade_itens,
    (SELECT json_group_array(json_object('nome',i.nome_produto,'codigo',i.codigo_produto,'quantidade',CAST(i.quantidade_micros AS REAL)/1000000,'unidade',i.unidade_medida)) FROM ordens_compra_itens i WHERE i.ordem_id=o.id) AS itens_json
    FROM ordens_compra o JOIN fornecedores f ON f.id=o.fornecedor_id JOIN centros_custo c ON c.id=o.centro_custo_id LEFT JOIN solicitacoes_compra s ON s.id=o.solicitacao_id
    ${where.length?`WHERE ${where.join(' AND ')}`:''} ORDER BY o.confirmado_em DESC`,params);
  return rows.map(r=>({...r,itens:JSON.parse(r.itens_json||'[]')}));
}

export async function cancelarOrdemCompra(idOrdem,payload,usuario) {
  const justificativa=texto(payload?.justificativa,1000);
  if(justificativa.length<5)throw erro('Informe uma justificativa para excluir a Ordem (mínimo 5 caracteres).');
  return withTransaction(async()=>{
    const ordem=await get('SELECT id,codigo,status,solicitacao_id FROM ordens_compra WHERE id=?',[idOrdem]);
    if(!ordem)throw erro('Ordem de Compra não encontrada.',404);
    if(ordem.status==='CANCELADA')return {repetido:true,ordem:await obterOrdemCompra(idOrdem)};
    if(ordem.status!=='CONFIRMADA')throw erro('Só é possível excluir uma Ordem confirmada sem recebimentos ativos. Estorne os recebimentos antes de tentar novamente.',409);
    const recebimentosAtivos=await get('SELECT COUNT(*) AS qtd FROM recebimentos_compra WHERE ordem_id=? AND estornado_em IS NULL',[idOrdem]);
    const quantidadeRecebida=await get('SELECT COALESCE(SUM(quantidade_recebida_micros),0) AS qtd FROM ordens_compra_itens WHERE ordem_id=?',[idOrdem]);
    if(Number(recebimentosAtivos.qtd)>0||Number(quantidadeRecebida.qtd)>0)throw erro('Estorne todos os recebimentos da Ordem antes de excluí-la.',409);

    const atualizada=await run("UPDATE ordens_compra SET status='CANCELADA' WHERE id=? AND status='CONFIRMADA'",[idOrdem]);
    if(!atualizada.changes)throw erro('A Ordem mudou de situação. Atualize os dados e tente novamente.',409);
    const agora=iso();
    await registrarHistorico('ORDEM',idOrdem,'ORDEM_CANCELADA',{codigo:`OC${String(ordem.codigo).padStart(6,'0')}`,justificativa,solicitacaoId:ordem.solicitacao_id},usuario,'compras.ordem.criar');

    if(ordem.solicitacao_id){
      const solicitacao=await get('SELECT status FROM solicitacoes_compra WHERE id=?',[ordem.solicitacao_id]);
      if(solicitacao&&solicitacao.status!=='CANCELADA'){
        const pendentes=await get(`SELECT COUNT(*) AS qtd FROM solicitacoes_compra_itens i WHERE i.solicitacao_id=? AND i.quantidade_micros>COALESCE((SELECT SUM(oi.quantidade_micros) FROM ordens_compra_itens oi JOIN ordens_compra o ON o.id=oi.ordem_id WHERE oi.solicitacao_item_id=i.id AND o.status<>'CANCELADA'),0)`,[ordem.solicitacao_id]);
        const ordensAtivas=await get("SELECT COUNT(*) AS qtd FROM ordens_compra WHERE solicitacao_id=? AND status<>'CANCELADA'",[ordem.solicitacao_id]);
        const status=Number(pendentes.qtd)===0?'ATENDIDA':Number(ordensAtivas.qtd)>0?'EM_COMPRA':'ABERTA';
        await run('UPDATE solicitacoes_compra SET status=?,atualizado_em=? WHERE id=?',[status,agora,ordem.solicitacao_id]);
        await registrarHistorico('SOLICITACAO',ordem.solicitacao_id,'ORDEM_CANCELADA',{ordem:`OC${String(ordem.codigo).padStart(6,'0')}`,justificativa,status},usuario,'compras.ordem.criar');
      }
    }
    return {repetido:false,ordem:await obterOrdemCompra(idOrdem)};
  });
}

export async function registrarRecebimentoCompra(idOrdem,payload,usuario) {
  const op=texto(payload?.operacaoId,120);const itens=Array.isArray(payload?.itens)?payload.itens:[];
  if(!op||!itens.length)throw erro('Informe identificador da operação e ao menos um item recebido.');
  const dataEmissaoNF=texto(payload?.dataEmissaoNF,10)||null;
  if(dataEmissaoNF&&!dataValida(dataEmissaoNF))throw erro('Informe uma data válida de emissão da Nota Fiscal.');
  return withTransaction(async()=>{
    const repetido=await get('SELECT id FROM recebimentos_compra WHERE operacao_id=?',[op]);
    if(repetido)return {repetido:true,recebimentoId:repetido.id,ordem:await obterOrdemCompra(idOrdem),contaPagar:await obterContaPagarPorRecebimento(repetido.id),contaPagarCriada:false};
    const ordem=await get("SELECT * FROM ordens_compra WHERE id=? AND status IN ('CONFIRMADA','PARCIALMENTE_RECEBIDA')",[idOrdem]);
    if(!ordem)throw erro('Ordem não está disponível para recebimento.',409);
    const depositoId=texto(payload?.depositoId,80)||null;
    if(depositoId){
      const dep=await get("SELECT id FROM depositos WHERE id=? AND status='ATIVO'",[depositoId]);
      if(!dep)throw erro('Selecione um depósito ativo para o recebimento.',409);
    }
    const recebimentoId=id();const agora=iso();
    await run(`INSERT INTO recebimentos_compra (id,ordem_id,operacao_id,documento_tipo,documento_numero,data_emissao_nf,observacoes,deposito_id,recebido_por,recebido_por_nome,recebido_em) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,[recebimentoId,idOrdem,op,texto(payload.documentoTipo,50)||null,texto(payload.documentoNumero,120)||null,dataEmissaoNF,texto(payload.observacoes,1000)||null,depositoId,usuario.id,usuario.nomeExibicao||usuario.username,agora]);
    for(const item of itens){
      const linha=await get('SELECT * FROM ordens_compra_itens WHERE id=? AND ordem_id=?',[texto(item.ordemItemId,80),idOrdem]);
      if(!linha)throw erro('Item não pertence a esta Ordem de Compra.');
      const qtd=quantidadeMicro(item.quantidade);const restante=linha.quantidade_micros-linha.quantidade_recebida_micros;
      if(qtd>restante)throw erro('A quantidade recebida não pode superar o saldo pendente da Ordem.');
      const movimentoId=id();
      await registrarMovimentacaoEstoque(linha.produto_id,{tipo:'ENTRADA',quantidade:formatarQuantidade(qtd),depositoId,origem:'COMPRA',motivo:`Recebimento da Ordem ${String(ordem.codigo).padStart(6,'0')}`,referencia:texto(payload.documentoNumero,120)||`OC${String(ordem.codigo).padStart(6,'0')}`,operacaoId:movimentoId},usuario);
      await run(`INSERT INTO recebimentos_compra_itens (id,recebimento_id,ordem_item_id,produto_id,quantidade_micros,unidade_medida,operacao_estoque_id) VALUES (?,?,?,?,?,?,?)`,[id(),recebimentoId,linha.id,linha.produto_id,qtd,linha.unidade_medida,movimentoId]);
      await run('UPDATE ordens_compra_itens SET quantidade_recebida_micros=quantidade_recebida_micros+? WHERE id=?',[qtd,linha.id]);
    }
    const pendente=await get('SELECT COUNT(*) AS qtd FROM ordens_compra_itens WHERE ordem_id=? AND quantidade_recebida_micros<quantidade_micros',[idOrdem]);
    await run('UPDATE ordens_compra SET status=? WHERE id=?',[Number(pendente.qtd)?'PARCIALMENTE_RECEBIDA':'RECEBIDA',idOrdem]);
    await registrarHistorico('ORDEM',idOrdem,'RECEBIMENTO_REGISTRADO',{recebimentoId,documento:payload.documentoNumero||null,dataEmissaoNF,itens:itens.length,status:Number(pendente.qtd)?'PARCIALMENTE_RECEBIDA':'RECEBIDA'},usuario,'compras.ordem.criar');
    return {repetido:false,recebimentoId,ordem:await obterOrdemCompra(idOrdem),contaPagar:null,contaPagarCriada:false};
  });
}

export async function estornarRecebimentoCompra(idOrdem,idRecebimento,payload,usuario) {
  const op=texto(payload?.operacaoId,120),justificativa=texto(payload?.justificativa,1000);
  if(!op||justificativa.length<5)throw erro('Informe identificador da operação e uma justificativa (mínimo 5 caracteres).');
  return withTransaction(async()=>{
    const recebido=await get('SELECT * FROM recebimentos_compra WHERE id=? AND ordem_id=?',[idRecebimento,idOrdem]);
    if(!recebido)throw erro('Recebimento não encontrado nesta Ordem de Compra.',404);
    if(recebido.estornado_em){if(recebido.estorno_justificativa!==justificativa)throw erro('Este recebimento já foi estornado com outra justificativa.',409);return {repetido:true,ordem:await obterOrdemCompra(idOrdem)};}
    const linhas=await all('SELECT * FROM recebimentos_compra_itens WHERE recebimento_id=?',[idRecebimento]);
    if(!linhas.length)throw erro('O recebimento não possui itens para estornar.',409);
    const ordemCodigo=await get('SELECT codigo FROM ordens_compra WHERE id=?',[idOrdem]);
    for(const linha of linhas){
      await registrarMovimentacaoEstoque(linha.produto_id,{tipo:'SAIDA',quantidade:formatarQuantidade(linha.quantidade_micros),depositoId:recebido.deposito_id||null,origem:'ESTORNO_COMPRA',motivo:`Estorno de recebimento da Ordem ${String(ordemCodigo.codigo).padStart(6,'0')}: ${justificativa}`,referencia:recebido.documento_numero||`OC${String(ordemCodigo.codigo).padStart(6,'0')}`,operacaoId:id()},usuario);
      await run('UPDATE ordens_compra_itens SET quantidade_recebida_micros=quantidade_recebida_micros-? WHERE id=? AND quantidade_recebida_micros>=?',[linha.quantidade_micros,linha.ordem_item_id,linha.quantidade_micros]);
    }
    const contaVinculada=await get(`SELECT c.id,c.status FROM contas_pagar c
      LEFT JOIN contas_pagar_recebimentos cr ON cr.conta_id=c.id
      WHERE (c.recebimento_id=? OR cr.recebimento_id=?) AND c.status<>'CANCELADO' LIMIT 1`,[idRecebimento,idRecebimento]);
    if(contaVinculada){
      const qtdRec=await get('SELECT COUNT(*) AS qtd FROM contas_pagar_recebimentos WHERE conta_id=?',[contaVinculada.id]);
      if(Number(qtdRec?.qtd||0)>1)throw erro('Este recebimento compõe uma Nota Fiscal com múltiplos recebimentos. Cancele o título no Contas a Pagar antes de estornar.',409);
      await cancelarContaPagar(contaVinculada.id,`Estorno do recebimento da Ordem de Compra. ${justificativa}`,usuario);
    }
    const agora=iso();await run('UPDATE recebimentos_compra SET estornado_em=?,estornado_por=?,estornado_por_nome=?,estorno_justificativa=? WHERE id=?',[agora,usuario.id,usuario.nomeExibicao||usuario.username,justificativa,idRecebimento]);
    const pendente=await get('SELECT COUNT(*) AS qtd FROM ordens_compra_itens WHERE ordem_id=? AND quantidade_recebida_micros<quantidade_micros',[idOrdem]);
    const total=await get('SELECT COALESCE(SUM(quantidade_recebida_micros),0) AS qtd FROM ordens_compra_itens WHERE ordem_id=?',[idOrdem]);
    const status=Number(total.qtd)===0?'CONFIRMADA':Number(pendente.qtd)?'PARCIALMENTE_RECEBIDA':'RECEBIDA';
    await run('UPDATE ordens_compra SET status=? WHERE id=?',[status,idOrdem]);
    await registrarHistorico('ORDEM',idOrdem,'RECEBIMENTO_ESTORNADO',{recebimentoId:idRecebimento,justificativa,estoqueRevertido:true,contaPagarCancelada:!!contaVinculada},usuario,'compras.ordem.criar');
    return {repetido:false,ordem:await obterOrdemCompra(idOrdem)};
  });
}

export async function listarHistoricoCompras(entidade,idEntidade) {
  return all(`SELECT id,evento,dados_json,usuario_id,usuario_nome,permissao_utilizada,criado_em FROM compras_historico WHERE entidade=? AND entidade_id=? ORDER BY criado_em DESC`,[entidade,idEntidade]);
}

export async function listarUltimasComprasProdutos(produtoIds = []) {
  const ids = [...new Set((Array.isArray(produtoIds) ? produtoIds : []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 50);
  if (!ids.length) return [];
  const ph = ids.map(() => '?').join(',');
  const rows = await all(
    `SELECT oi.produto_id,
            oi.codigo_produto,
            oi.nome_produto,
            oi.unidade_medida,
            oi.quantidade_micros,
            oi.valor_unitario_centavos,
            oi.desconto_centavos,
            o.id AS ordem_id,
            printf('OC%06d', o.codigo) AS ordem_numero,
            o.criado_em AS data_compra,
            o.frete_centavos,
            f.nome_sistema AS fornecedor_nome
     FROM ordens_compra_itens oi
     JOIN ordens_compra o ON o.id = oi.ordem_id
     JOIN fornecedores f ON f.id = o.fornecedor_id
     WHERE o.status <> 'CANCELADA' AND oi.produto_id IN (${ph})
     ORDER BY datetime(o.criado_em) DESC, o.codigo DESC, oi.criado_em DESC`,
    ids
  );
  const contagemPorProd = new Map();
  const resultado = [];
  for (const r of rows) {
    const qtd = contagemPorProd.get(r.produto_id) || 0;
    if (qtd >= 2) continue;
    contagemPorProd.set(r.produto_id, qtd + 1);
    const freteCent = Number(r.frete_centavos || 0);
    const descCent = Number(r.desconto_centavos || 0);
    resultado.push({
      produtoId: r.produto_id,
      codigoProduto: r.codigo_produto,
      nomeProduto: r.nome_produto,
      unidadeMedida: r.unidade_medida,
      ordemId: r.ordem_id,
      ordemNumero: r.ordem_numero,
      fornecedorNome: r.fornecedor_nome,
      dataCompra: r.data_compra,
      quantidade: Number(r.quantidade_micros || 0) / 1e6,
      valorUnitario: Number(r.valor_unitario_centavos || 0) / 100,
      teveFrete: freteCent > 0,
      valorFrete: freteCent / 100,
      teveDesconto: descCent > 0,
      valorDesconto: descCent / 100,
    });
  }
  return resultado;
}

export async function gerarSolicitacaoReposicaoAutomatica(payload = {}, usuario) {
  const itensReposicao = (await listarProdutosReposicaoCompras()).filter((p) => Number(p.sugestao_compra || 0) > 0);
  if (!itensReposicao.length) {
    throw erro('Nenhum produto abaixo do estoque mínimo ou ponto de reposição.', 409);
  }
  const porProduto = new Map();
  for (const it of itensReposicao) {
    const atual = porProduto.get(it.id) || 0;
    porProduto.set(it.id, Number((atual + Number(it.sugestao_compra || 0)).toFixed(6)));
  }
  let centroId = texto(payload?.centroCustoId, 80);
  if (!centroId) {
    const cc = await get("SELECT id FROM centros_custo WHERE status='ATIVO' ORDER BY codigo ASC LIMIT 1");
    if (!cc) throw erro('Nenhum centro de custo ativo cadastrado para gerar solicitação.', 409);
    centroId = cc.id;
  }
  const opId = texto(payload?.operacaoId, 120) || `rep-auto-${crypto.randomUUID()}`;
  const itens = [...porProduto.entries()].map(([produtoId, qtd]) => ({
    produtoId,
    quantidadeSolicitada: String(qtd),
    observacaoItem: 'Reposição automática pelo estoque mínimo/ponto de reposição',
  }));
  const solicitacao = await criarSolicitacaoCompra({
    operacaoId: opId,
    centroCustoId: centroId,
    justificativa: texto(payload?.justificativa, 500) || 'Reposição automática de itens abaixo do mínimo/ponto de reposição',
    prioridade: String(payload?.prioridade || 'ALTA').toUpperCase(),
    itens,
  }, usuario);
  return { solicitacao, qtdItens: itens.length };
}
