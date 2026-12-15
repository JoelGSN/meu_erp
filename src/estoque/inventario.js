import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';

function erro(mensagem, status = 400) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

function texto(valor, limite) {
  return String(valor ?? '').trim().replace(/\s+/g, ' ').slice(0, limite) || null;
}

function normalizarDataInventario(valor) {
  const entrada = String(valor || '').trim();
  const m = entrada.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw erro('Informe a data do inventário no formato válido.');
  const ano = Number(m[1]);
  const mes = Number(m[2]) - 1;
  const dia = Number(m[3]);
  const fimDiaLocal = new Date(ano, mes, dia, 23, 59, 59, 999);
  if (fimDiaLocal.getFullYear() !== ano || fimDiaLocal.getMonth() !== mes || fimDiaLocal.getDate() !== dia) {
    throw erro('Informe uma data de inventário válida.');
  }
  return { dataInventario: entrada, fimDiaLocalIso: fimDiaLocal.toISOString() };
}

function quantidadeMicrosObrigatoria(valor, nomeCampo) {
  if (valor === null || valor === undefined || String(valor).trim() === '') {
    throw erro(`Informe ${nomeCampo} (use 0 caso não haja quantidade física).`);
  }
  const entrada = String(valor).trim().replace(',', '.');
  const partes = entrada.match(/^(\d+)(?:\.(\d{1,6}))?$/);
  if (!partes) throw erro(`Informe ${nomeCampo} com até seis casas decimais.`);
  const micros = BigInt(partes[1]) * 1_000_000n + BigInt((partes[2] || '').padEnd(6, '0') || '0');
  if (micros < 0n || micros > 1_000_000_000_000n) throw erro(`${nomeCampo} está fora do limite permitido.`);
  return Number(micros);
}

function operacaoIdValido(valor) {
  const id = String(valor || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw erro('Identificador da operação inválido. Atualize a tela e tente novamente.');
  }
  return id.toLowerCase();
}

function decimal(micros) {
  return micros === null || micros === undefined ? null : Number(micros) / 1_000_000;
}

export async function listarProdutosAtivosParaContagem() {
  return all(
    `SELECT id, printf('PROD%06d', codigo) AS codigo, nome, marca, modelo, unidade_medida AS unidadeMedida
     FROM produtos
     WHERE status = 'ATIVO'
     ORDER BY nome COLLATE NOCASE, codigo`
  );
}

async function calcularSaldoNaData(produtoId, unidadeMedida, dataInventario, fimDiaLocalIso) {
  const row = await get(
    `SELECT COALESCE(SUM(m.quantidade_micros * m.efeito), 0) AS saldo
     FROM movimentacoes_estoque m
     WHERE m.produto_id = ? AND m.unidade_medida = ?
       AND (
         (m.data_movimentacao IS NOT NULL AND date(m.data_movimentacao) <= date(?))
         OR (m.data_movimentacao IS NULL AND datetime(m.criado_em) <= datetime(?))
       )`,
    [produtoId, unidadeMedida, dataInventario, fimDiaLocalIso]
  );
  return Number(row?.saldo || 0);
}

export async function salvarInventarioTresContagens(payload = {}, usuario = null) {
  const { dataInventario, fimDiaLocalIso } = normalizarDataInventario(payload.dataInventario);
  const opId = operacaoIdValido(payload.operacaoId);
  const observacoes = texto(payload.observacoes, 1000);
  const itensInformados = Array.isArray(payload.itens) ? payload.itens : [];

  return withTransaction(async () => {
    const repetido = await get('SELECT id FROM estoque_inventarios WHERE operacao_id = ? LIMIT 1', [opId]);
    if (repetido) {
      return { repetido: true, inventario: await obterInventario(repetido.id) };
    }

    const produtosAtivos = await all(
      "SELECT id, codigo, nome, unidade_medida AS unidadeMedida FROM produtos WHERE status = 'ATIVO' ORDER BY nome COLLATE NOCASE, codigo"
    );
    if (!produtosAtivos.length) {
      throw erro('Não existem produtos ativos cadastrados para realizar o inventário.');
    }

    if (itensInformados.length !== produtosAtivos.length) {
      throw erro(`Todos os ${produtosAtivos.length} produtos ativos devem ser enviados na contagem.`);
    }

    const mapaEnviados = new Map();
    for (const item of itensInformados) {
      const produtoId = String(item?.produtoId || '').trim();
      if (!produtoId) throw erro('Produto inválido na lista de contagem.');
      if (mapaEnviados.has(produtoId)) throw erro('Existem produtos duplicados na contagem enviada.');
      const c1 = quantidadeMicrosObrigatoria(item.contagem1, 'a primeira contagem');
      const c2 = quantidadeMicrosObrigatoria(item.contagem2, 'a segunda contagem');
      const c3 = quantidadeMicrosObrigatoria(item.contagem3, 'a terceira contagem');
      mapaEnviados.set(produtoId, { c1, c2, c3 });
    }

    for (const prod of produtosAtivos) {
      if (!mapaEnviados.has(prod.id)) {
        throw erro(`O produto "${prod.nome}" está ativo e não foi enviado na contagem.`);
      }
    }

    const agora = new Date().toISOString();
    const cod = await run('INSERT INTO estoque_inventarios_codigos (reservado_em) VALUES (?)', [agora]);
    const invId = crypto.randomUUID();
    const usuarioNome = usuario?.nomeExibicao || usuario?.username || null;

    await run(
      `INSERT INTO estoque_inventarios
       (id, codigo, deposito_id, data_abertura, status, contagem_cega, observacoes,
        usuario_abertura_id, usuario_abertura_nome, usuario_conclusao_id, usuario_conclusao_nome,
        operacao_id, criado_em, atualizado_em, concluido_em)
       VALUES (?, ?, NULL, ?, 'CONCLUIDO', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [invId, cod.lastID, dataInventario, observacoes, usuario?.id || null, usuarioNome, usuario?.id || null, usuarioNome, opId, agora, agora, agora]
    );

    for (const prod of produtosAtivos) {
      const { c1, c2, c3 } = mapaEnviados.get(prod.id);
      const mediaMicros = (c1 + c2 + c3) / 3;
      const temDivergenciaContagens = (c1 !== c2 || c2 !== c3) ? 1 : 0;
      const saldoSistemaMicros = await calcularSaldoNaData(prod.id, prod.unidadeMedida, dataInventario, fimDiaLocalIso);
      const diferencaMicros = mediaMicros - saldoSistemaMicros;

      await run(
        `INSERT INTO estoque_inventarios_itens
         (id, inventario_id, produto_id, unidade_medida, saldo_sistema_micros,
          contagem1_micros, contagem2_micros, contagem3_micros, quantidade_inventariada_micros,
          tem_divergencia_contagens, saldo_movimentado_durante_micros, diferenca_micros, atualizado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          crypto.randomUUID(), invId, prod.id, prod.unidadeMedida, saldoSistemaMicros,
          c1, c2, c3, mediaMicros, temDivergenciaContagens, diferencaMicros, agora,
        ]
      );
    }

    return { repetido: false, inventario: await obterInventario(invId) };
  });
}

export async function listarInventarios({ dataInicial = '', dataFinal = '', usuario = '' } = {}) {
  const filtros = [];
  const params = [];
  if (dataInicial) {
    filtros.push("date(COALESCE(i.data_abertura, substr(i.criado_em, 1, 10))) >= date(?)");
    params.push(String(dataInicial).trim());
  }
  if (dataFinal) {
    filtros.push("date(COALESCE(i.data_abertura, substr(i.criado_em, 1, 10))) <= date(?)");
    params.push(String(dataFinal).trim());
  }
  const usr = String(usuario || '').trim();
  if (usr) {
    filtros.push("COALESCE(i.usuario_abertura_nome, '') LIKE ?");
    params.push(`%${usr}%`);
  }
  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const rows = await all(
    `SELECT i.id, printf('INV%06d', i.codigo) AS codigo,
       COALESCE(i.data_abertura, substr(i.criado_em, 1, 10)) AS dataInventario,
       i.criado_em AS criadoEm,
       i.usuario_abertura_nome AS usuarioResponsavel,
       i.observacoes,
       (SELECT COUNT(*) FROM estoque_inventarios_itens it WHERE it.inventario_id = i.id) AS totalProdutos,
       (SELECT COUNT(*) FROM estoque_inventarios_itens it WHERE it.inventario_id = i.id AND ABS(COALESCE(it.diferenca_micros, 0)) > 0.0001) AS totalDivergencias
     FROM estoque_inventarios i
     ${where}
     ORDER BY datetime(i.criado_em) DESC, i.codigo DESC`,
    params
  );
  return rows;
}

export async function obterInventario(idInventario) {
  const id = String(idInventario || '').trim();
  const inv = await get(
    `SELECT i.id, printf('INV%06d', i.codigo) AS codigo,
       COALESCE(i.data_abertura, substr(i.criado_em, 1, 10)) AS dataInventario,
       i.observacoes,
       i.usuario_abertura_nome AS usuarioResponsavel,
       i.criado_em AS criadoEm
     FROM estoque_inventarios i
     WHERE i.id = ? LIMIT 1`,
    [id]
  );
  if (!inv) throw erro('Inventário não encontrado.', 404);

  const itensRaw = await all(
    `SELECT it.id, it.produto_id AS produtoId, printf('PROD%06d', p.codigo) AS produtoCodigo,
       p.nome AS produtoNome, p.marca, p.modelo, it.unidade_medida AS unidadeMedida,
       it.contagem1_micros AS c1, it.contagem2_micros AS c2, it.contagem3_micros AS c3,
       it.quantidade_inventariada_micros AS qtdInv, it.saldo_sistema_micros AS saldoSys,
       it.diferenca_micros AS dif, it.tem_divergencia_contagens AS temDivContagens
     FROM estoque_inventarios_itens it
     JOIN produtos p ON p.id = it.produto_id
     WHERE it.inventario_id = ?
     ORDER BY p.nome COLLATE NOCASE, p.codigo`,
    [id]
  );

  let semDivergencia = 0;
  let comFalta = 0;
  let comSobra = 0;
  let divergenciasEntreContagens = 0;

  const itens = itensRaw.map((r) => {
    const c1 = decimal(r.c1);
    const c2 = decimal(r.c2);
    const c3 = decimal(r.c3);
    const quantidadeInventariada = decimal(r.qtdInv);
    const saldoSistema = decimal(r.saldoSys);
    const diferenca = decimal(r.dif);
    const temDivCont = Number(r.temDivContagens) === 1;
    if (temDivCont) divergenciasEntreContagens += 1;

    let situacao = 'SEM_DIVERGENCIA';
    if (diferenca < -0.0000005) { situacao = 'FALTA'; comFalta += 1; }
    else if (diferenca > 0.0000005) { situacao = 'SOBRA'; comSobra += 1; }
    else { semDivergencia += 1; }

    return {
      id: r.id,
      produtoId: r.produtoId,
      produtoCodigo: r.produtoCodigo,
      produtoNome: r.produtoNome,
      marca: r.marca || null,
      modelo: r.modelo || null,
      unidadeMedida: r.unidadeMedida,
      contagem1: c1,
      contagem2: c2,
      contagem3: c3,
      quantidadeInventariada,
      saldoSistema,
      diferenca,
      situacao,
      temDivergenciaContagens: temDivCont,
    };
  });

  return {
    ...inv,
    resumo: {
      totalProdutos: itens.length,
      semDivergencia,
      comFalta,
      comSobra,
      totalDivergencias: comFalta + comSobra,
      divergenciasEntreContagens,
    },
    itens,
  };
}

export async function excluirInventario(idInventario) {
  const id = String(idInventario || '').trim();
  return withTransaction(async () => {
    const inv = await get(
      `SELECT id, printf('INV%06d', codigo) AS codigo, COALESCE(data_abertura, substr(criado_em, 1, 10)) AS dataInventario
       FROM estoque_inventarios WHERE id = ? LIMIT 1`,
      [id]
    );
    if (!inv) throw erro('Inventário não encontrado.', 404);
    const itensDel = await run('DELETE FROM estoque_inventarios_itens WHERE inventario_id = ?', [id]);
    await run('DELETE FROM estoque_inventarios WHERE id = ?', [id]);
    return {
      excluido: true,
      id,
      codigo: inv.codigo,
      dataInventario: inv.dataInventario,
      totalItens: Number(itensDel.changes || 0),
    };
  });
}

export function exportarInventarioCsv(inv) {
  const escapar = (v) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
  const cabecalho = [
    'Código', 'Produto', 'Unidade', 'Contagem 1', 'Contagem 2', 'Contagem 3',
    'Quantidade inventariada', 'Saldo sistema na data', 'Diferença', 'Situação',
  ].map(escapar).join(';');
  const sitLabels = { SEM_DIVERGENCIA: 'Sem divergência', FALTA: 'Falta', SOBRA: 'Sobra' };
  const linhas = (inv?.itens || []).map((it) => [
    it.produtoCodigo,
    it.produtoNome,
    it.unidadeMedida,
    it.contagem1,
    it.contagem2,
    it.contagem3,
    it.quantidadeInventariada,
    it.saldoSistema,
    it.diferenca,
    sitLabels[it.situacao] || it.situacao,
  ].map(escapar).join(';'));
  return `\uFEFF${[cabecalho, ...linhas].join('\r\n')}`;
}
