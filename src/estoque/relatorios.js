import { all } from '../core/db.js';
import { listarDepositos, listarMovimentacoesEstoqueGeral, listarPosicaoEstoque } from './estoque.js';

function erro(mensagem, status = 400) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

function decimal(micros) {
  return Number(micros || 0) / 1_000_000;
}

export async function gerarRelatorioEstoque({
  tipo = 'POSICAO_ATUAL',
  dataInicial = '',
  dataFinal = '',
  depositoId = '',
  produtoId = '',
  motivo = '',
  status = 'ATIVO',
} = {}) {
  const tipoRel = String(tipo || 'POSICAO_ATUAL').trim().toUpperCase();
  const tiposValidos = [
    'POSICAO_ATUAL',
    'ESTOQUE_POR_DEPOSITO',
    'HISTORICO_MOVIMENTACOES',
    'ENTRADAS_PERIODO',
    'SAIDAS_PERIODO',
    'TRANSFERENCIAS_PERIODO',
    'ABAIXO_MINIMO',
  ];
  if (!tiposValidos.includes(tipoRel)) throw erro('Tipo de relatório inválido.');

  if (tipoRel === 'POSICAO_ATUAL') {
    const pos = await listarPosicaoEstoque({ depositoId, status, pagina: 1, limite: 200 });
    return {
      tipo: tipoRel,
      titulo: 'Posição Atual de Estoque',
      colunas: ['Código', 'Produto', 'Marca', 'Modelo', 'Unidade', 'Saldo Filtro', 'Saldo Total', 'Mínimo', 'Ponto Reposição', 'Máximo', 'Situação'],
      linhas: pos.produtos.map((p) => ({
        codigo: p.codigo, produto: p.nome, marca: p.marca || '', modelo: p.modelo || '',
        unidade: p.unidadeMedida, saldoFiltro: p.estoque, saldoTotal: p.estoqueTotal,
        minimo: p.estoqueMinimo, pontoReposicao: p.pontoReposicao, maximo: p.estoqueMaximo,
        situacao: p.situacaoEstoque,
      })),
    };
  }

  if (tipoRel === 'ABAIXO_MINIMO') {
    const rows = await all(
      `SELECT printf('PROD%06d', p.codigo) AS codigo, p.nome AS produto, p.marca, p.modelo, p.unidade_medida AS unidade,
         printf('DEP%06d', d.codigo) AS depositoCodigo, d.nome AS deposito,
         ep.estoque_minimo_micros AS minM, ep.ponto_reposicao_micros AS pontoM, ep.estoque_maximo_micros AS maxM,
         (
           COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=p.id AND m.unidade_medida=p.unidade_medida AND m.deposito_id=d.id),0)
           + COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=p.id AND t.unidade_medida=p.unidade_medida AND t.deposito_destino_id=d.id),0)
           - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=p.id AND t.unidade_medida=p.unidade_medida AND t.deposito_origem_id=d.id),0)
         ) AS saldoM
       FROM estoque_parametros ep
       JOIN produtos p ON p.id = ep.produto_id
       JOIN depositos d ON d.id = ep.deposito_id
       WHERE ep.status='ATIVO' AND p.status='ATIVO' AND d.status='ATIVO'
         ${depositoId && depositoId !== 'SEM_DEPOSITO' ? 'AND d.id = ?' : ''}
       ORDER BY p.nome COLLATE NOCASE, d.nome COLLATE NOCASE`,
      depositoId && depositoId !== 'SEM_DEPOSITO' ? [depositoId] : []
    );
    const filtrados = rows
      .filter((r) => Number(r.saldoM) < Number(r.minM) || (Number(r.pontoM) > 0 && Number(r.saldoM) <= Number(r.pontoM)))
      .map((r) => ({
        codigo: r.codigo, produto: r.produto, marca: r.marca || '', modelo: r.modelo || '',
        unidade: r.unidade, deposito: `${r.depositoCodigo} — ${r.deposito}`,
        saldoAtual: decimal(r.saldoM), minimo: decimal(r.minM), pontoReposicao: decimal(r.pontoM),
        situacao: Number(r.saldoM) < Number(r.minM) ? 'ABAIXO_MINIMO' : 'PONTO_REPOSICAO',
      }));
    return {
      tipo: tipoRel,
      titulo: 'Produtos Abaixo do Estoque Mínimo / Ponto de Reposição',
      colunas: ['Código', 'Produto', 'Marca', 'Modelo', 'Unidade', 'Depósito', 'Saldo Atual', 'Estoque Mínimo', 'Ponto Reposição', 'Situação'],
      linhas: filtrados,
    };
  }

  if (tipoRel === 'ESTOQUE_POR_DEPOSITO') {
    const depositos = await listarDepositos({ incluirInativos: false });
    const produtos = await all(
      `SELECT p.id, printf('PROD%06d', p.codigo) AS codigo, p.nome, p.marca, p.modelo, p.unidade_medida AS unidadeMedida
       FROM produtos p WHERE p.status='ATIVO' ORDER BY p.nome COLLATE NOCASE`
    );
    const linhas = [];
    const depsAlvo = depositoId === 'SEM_DEPOSITO'
      ? [{ id: null, nome: 'Sem depósito' }]
      : depositoId
        ? depositos.filter((d) => d.id === depositoId)
        : [{ id: null, nome: 'Sem depósito' }, ...depositos];

    for (const dep of depsAlvo) {
      for (const prod of produtos) {
        const saldoRow = await all(
          dep.id
            ? `SELECT (
                COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=? AND m.unidade_medida=? AND m.deposito_id=?),0)
                + COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=? AND t.unidade_medida=? AND t.deposito_destino_id=?),0)
                - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=? AND t.unidade_medida=? AND t.deposito_origem_id=?),0)
              ) AS saldo`
            : `SELECT (
                COALESCE((SELECT SUM(m.quantidade_micros*m.efeito) FROM movimentacoes_estoque m WHERE m.produto_id=? AND m.unidade_medida=? AND m.deposito_id IS NULL),0)
                - COALESCE((SELECT SUM(t.quantidade_micros) FROM estoque_transferencias t WHERE t.produto_id=? AND t.unidade_medida=? AND t.deposito_origem_id IS NULL),0)
              ) AS saldo`,
          dep.id
            ? [prod.id, prod.unidadeMedida, dep.id, prod.id, prod.unidadeMedida, dep.id, prod.id, prod.unidadeMedida, dep.id]
            : [prod.id, prod.unidadeMedida, prod.id, prod.unidadeMedida]
        );
        const saldoM = Number(saldoRow[0]?.saldo || 0);
        if (saldoM > 0) {
          linhas.push({
            deposito: dep.codigo ? `${dep.codigo} — ${dep.nome}` : dep.nome,
            codigo: prod.codigo, produto: prod.nome, marca: prod.marca || '',
            modelo: prod.modelo || '', unidade: prod.unidadeMedida, saldo: decimal(saldoM),
          });
        }
      }
    }
    return {
      tipo: tipoRel,
      titulo: 'Estoque por Depósito',
      colunas: ['Depósito', 'Código', 'Produto', 'Marca', 'Modelo', 'Unidade', 'Saldo'],
      linhas,
    };
  }

  const mapaTipoMov = {
    HISTORICO_MOVIMENTACOES: 'TODOS',
    ENTRADAS_PERIODO: 'ENTRADA',
    SAIDAS_PERIODO: 'SAIDA',
    TRANSFERENCIAS_PERIODO: 'TRANSFERENCIA',
  };
  const titulos = {
    HISTORICO_MOVIMENTACOES: 'Histórico de Movimentações',
    ENTRADAS_PERIODO: 'Entradas por Período',
    SAIDAS_PERIODO: 'Saídas por Período',
    TRANSFERENCIAS_PERIODO: 'Transferências entre Depósitos',
  };
  const movs = await listarMovimentacoesEstoqueGeral({
    pagina: 1,
    limite: 200,
    dataInicial,
    dataFinal,
    depositoId,
    produtoId,
    motivo,
    tipo: mapaTipoMov[tipoRel],
  });

  return {
    tipo: tipoRel,
    titulo: titulos[tipoRel],
    colunas: ['Data/Hora', 'Código', 'Produto', 'Tipo', 'Origem', 'Quantidade', 'Unidade', 'Saldo Resultante', 'Depósito / Trajeto', 'Motivo', 'Referência', 'Usuário'],
    linhas: movs.movimentacoes.map((m) => ({
      dataHora: m.criadoEm,
      codigo: m.codigoProduto,
      produto: m.produto,
      tipo: m.tipo,
      origem: m.origem,
      quantidade: m.quantidade,
      unidade: m.unidadeMedida,
      saldoResultante: m.saldoResultante,
      local: m.tipo === 'TRANSFERENCIA' ? `${m.depositoOrigem} -> ${m.depositoDestino}` : (m.deposito || 'Sem depósito'),
      motivo: m.motivo,
      referencia: m.referencia || '',
      usuario: m.usuario || '',
    })),
  };
}

export function exportarRelatorioCsv(relatorio) {
  const escapar = (v) => {
    const s = String(v ?? '').replace(/\r?\n/g, ' ');
    return `"${s.replace(/"/g, '""')}"`;
  };
  const linhas = relatorio?.linhas || [];
  const cabecalho = (relatorio?.colunas || []).map(escapar).join(';');
  const corpo = linhas.map((row) => Object.values(row).map(escapar).join(';'));
  return `\uFEFF${[cabecalho, ...corpo].join('\r\n')}`;
}
