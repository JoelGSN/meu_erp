import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { AppError } from '../core/erros.js';

const CATALOGO_PERMISSOES = [
  { codigo: 'flag_extrato', modulo: 'FINANCEIRO_RECEBER', descricao: 'Acessar Extrato Bancário' },
  { codigo: 'flag_recebimento', modulo: 'FINANCEIRO_RECEBER', descricao: 'Acessar Recebimento Pix' },
  { codigo: 'flag_conciliacao', modulo: 'FINANCEIRO_RECEBER', descricao: 'Acessar Conciliação Bancária' },
  { codigo: 'flag_validacao_pix', modulo: 'FINANCEIRO_RECEBER', descricao: 'Acessar Validação de Pix' },
  { codigo: 'flag_opcoes', modulo: 'SISTEMA', descricao: 'Administrar Usuários, Governança e Preferências' },

  { codigo: 'dashboard.estoque.visualizar', modulo: 'DASHBOARD', descricao: 'Visualizar painel de Estoque no Dashboard' },
  { codigo: 'dashboard.compras.visualizar', modulo: 'DASHBOARD', descricao: 'Visualizar painel de Compras no Dashboard' },
  { codigo: 'dashboard.financeiro.visualizar', modulo: 'DASHBOARD', descricao: 'Visualizar painel Financeiro no Dashboard' },
  { codigo: 'dashboard.vendas.visualizar', modulo: 'DASHBOARD', descricao: 'Visualizar painel de Vendas no Dashboard' },

  { codigo: 'cadastros.grupos_caixa.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Grupos de Fluxo de Caixa' },
  { codigo: 'cadastros.contas.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Contas Bancárias e Chaves Pix' },
  { codigo: 'cadastros.fornecedores.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Fornecedores' },
  { codigo: 'cadastros.clientes.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Clientes' },
  { codigo: 'cadastros.produtos.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Produtos' },
  { codigo: 'cadastros.margem_lucro.visualizar', modulo: 'CADASTROS', descricao: 'Visualizar Tabela de Margem de Lucro' },
  { codigo: 'cadastros.margem_lucro.gerenciar', modulo: 'CADASTROS', descricao: 'Cadastrar e Editar Margem de Lucro dos Produtos' },
  { codigo: 'cadastros.categorias_produtos.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Categorias de Produtos' },
  { codigo: 'cadastros.centros_custo.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Centros de Custo' },
  { codigo: 'cadastros.condicoes_pagamento.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Condições de Pagamento' },
  { codigo: 'cadastros.depositos.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Depósitos' },
  { codigo: 'cadastros.motivos_estoque.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Motivos de Movimentação' },
  { codigo: 'cadastros.parametros_estoque.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Parâmetros de Estoque' },
  { codigo: 'cadastros.tipos_documento.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Tipos de Documento Fiscal' },
  { codigo: 'cadastros.categorias_despesa.acessar', modulo: 'CADASTROS', descricao: 'Gerenciar Categorias de Despesa' },

  { codigo: 'estoque.posicao.visualizar', modulo: 'ESTOQUE', descricao: 'Visualizar posição de estoque' },
  { codigo: 'estoque.movimentacao.consultar', modulo: 'ESTOQUE', descricao: 'Consultar histórico de movimentações' },
  { codigo: 'estoque.movimentacao.registrar', modulo: 'ESTOQUE', descricao: 'Registrar movimentações gerais' },
  { codigo: 'estoque.entrada.registrar', modulo: 'ESTOQUE', descricao: 'Registrar entradas manuais' },
  { codigo: 'estoque.saida.registrar', modulo: 'ESTOQUE', descricao: 'Registrar saídas manuais' },
  { codigo: 'estoque.ajuste.registrar', modulo: 'ESTOQUE', descricao: 'Registrar ajustes de estoque' },
  { codigo: 'estoque.transferencia.registrar', modulo: 'ESTOQUE', descricao: 'Realizar transferências entre depósitos' },
  { codigo: 'estoque.inventario.gerenciar', modulo: 'ESTOQUE', descricao: 'Gerenciar inventário físico (completo)' },
  { codigo: 'estoque.inventario.visualizar', modulo: 'ESTOQUE', descricao: 'Visualizar inventários realizados' },
  { codigo: 'estoque.inventario.realizar', modulo: 'ESTOQUE', descricao: 'Realizar contagem de inventário' },
  { codigo: 'estoque.inventario.excluir', modulo: 'ESTOQUE', descricao: 'Excluir inventários' },
  { codigo: 'estoque.relatorios.visualizar', modulo: 'ESTOQUE', descricao: 'Visualizar e exportar relatórios de estoque' },

  { codigo: 'compras.solicitacao.criar', modulo: 'COMPRAS', descricao: 'Criar e consultar solicitações de compra' },
  { codigo: 'compras.ordem.visualizar', modulo: 'COMPRAS', descricao: 'Consultar ordens e recebimentos de compra' },
  { codigo: 'compras.ordem.criar', modulo: 'COMPRAS', descricao: 'Emitir ordens e registrar recebimentos' },
  { codigo: 'compras.ordem.criar_sem_solicitacao', modulo: 'COMPRAS', descricao: 'Emitir ordem de compra direta (sem solicitação)' },

  { codigo: 'vendas.orcamento.visualizar', modulo: 'VENDAS', descricao: 'Consultar orçamentos de venda' },
  { codigo: 'vendas.orcamento.criar', modulo: 'VENDAS', descricao: 'Criar e editar orçamentos de venda' },
  { codigo: 'vendas.orcamento.aprovar', modulo: 'VENDAS', descricao: 'Aprovar orçamentos de venda' },
  { codigo: 'vendas.orcamento.reabrir', modulo: 'VENDAS', descricao: 'Reabrir orçamentos aprovados para edição' },
  { codigo: 'vendas.orcamento.cancelar', modulo: 'VENDAS', descricao: 'Cancelar orçamentos de venda' },
  { codigo: 'vendas.pedido.visualizar', modulo: 'VENDAS', descricao: 'Consultar pedidos de venda' },
  { codigo: 'vendas.pedido.criar', modulo: 'VENDAS', descricao: 'Criar, editar e converter pedidos de venda' },
  { codigo: 'vendas.pedido.confirmar', modulo: 'VENDAS', descricao: 'Confirmar pedidos de venda' },
  { codigo: 'vendas.pedido.faturar', modulo: 'VENDAS', descricao: 'Faturar pedidos de venda' },
  { codigo: 'vendas.pedido.cancelar', modulo: 'VENDAS', descricao: 'Cancelar pedidos de venda' },
  { codigo: 'vendas.pdv.operar', modulo: 'VENDAS', descricao: 'Acessar e operar o PDV (Venda Rápida)' },
  { codigo: 'vendas.pdv.estornar', modulo: 'VENDAS', descricao: 'Estornar vendas realizadas no PDV' },
  { codigo: 'vendas.reserva.consultar', modulo: 'VENDAS', descricao: 'Consultar reservas de estoque de pedidos' },
  { codigo: 'vendas.reserva.criar', modulo: 'VENDAS', descricao: 'Criar reservas de estoque para pedidos de venda' },
  { codigo: 'vendas.reserva.liberar', modulo: 'VENDAS', descricao: 'Liberar reservas de estoque de pedidos de venda' },
  { codigo: 'vendas.relatorios.visualizar', modulo: 'VENDAS', descricao: 'Visualizar relatórios de vendas e faturamento' },
  { codigo: 'vendas.relatorios.exportar', modulo: 'VENDAS', descricao: 'Exportar relatórios de vendas em CSV' },

  { codigo: 'fiscal.nf.lancar', modulo: 'FISCAL', descricao: 'Lançar Notas Fiscais no módulo Fiscal' },
  { codigo: 'fiscal.sped.visualizar', modulo: 'FISCAL', descricao: 'Visualizar e exportar SPED Gerencial / Relatório Fiscal completo' },
  { codigo: 'fiscal.fechamento.gerenciar', modulo: 'FISCAL', descricao: 'Fechar e reabrir períodos fiscais (trava de alterações)' },

  { codigo: 'financeiro.contas_pagar.visualizar', modulo: 'FINANCEIRO_PAGAR', descricao: 'Visualizar Contas a Pagar' },
  { codigo: 'financeiro.contas_pagar.criar', modulo: 'FINANCEIRO_PAGAR', descricao: 'Criar títulos manuais no Contas a Pagar' },
  { codigo: 'financeiro.contas_pagar.editar', modulo: 'FINANCEIRO_PAGAR', descricao: 'Editar títulos do Contas a Pagar' },
  { codigo: 'financeiro.contas_pagar.pagar', modulo: 'FINANCEIRO_PAGAR', descricao: 'Registrar pagamentos (individual e em lote)' },
  { codigo: 'financeiro.contas_pagar.estornar', modulo: 'FINANCEIRO_PAGAR', descricao: 'Estornar pagamentos realizados' },
  { codigo: 'financeiro.contas_pagar.cancelar', modulo: 'FINANCEIRO_PAGAR', descricao: 'Cancelar títulos em aberto' },
  { codigo: 'financeiro.contas_pagar.conferir', modulo: 'FINANCEIRO_PAGAR', descricao: 'Lançar NF e conferir títulos no Contas a Pagar' },
  { codigo: 'financeiro.contas_pagar.relatorios', modulo: 'FINANCEIRO_PAGAR', descricao: 'Visualizar relatórios de Contas a Pagar' },
  { codigo: 'financeiro.contas_pagar.exportar', modulo: 'FINANCEIRO_PAGAR', descricao: 'Exportar relatórios financeiros (CSV)' },

  { codigo: 'financeiro.contas_receber.visualizar', modulo: 'FINANCEIRO_RECEBER', descricao: 'Visualizar títulos de Contas a Receber' },
  { codigo: 'financeiro.contas_receber.criar', modulo: 'FINANCEIRO_RECEBER', descricao: 'Criar títulos de Contas a Receber' },
  { codigo: 'financeiro.contas_receber.receber', modulo: 'FINANCEIRO_RECEBER', descricao: 'Registrar recebimentos e baixas de Contas a Receber' },
  { codigo: 'financeiro.contas_receber.estornar', modulo: 'FINANCEIRO_RECEBER', descricao: 'Estornar recebimentos de Contas a Receber' },
  { codigo: 'financeiro.contas_receber.cancelar', modulo: 'FINANCEIRO_RECEBER', descricao: 'Cancelar títulos de Contas a Receber' },
  { codigo: 'financeiro.contas_receber.relatorios', modulo: 'FINANCEIRO_RECEBER', descricao: 'Visualizar relatórios de Contas a Receber' },

  { codigo: 'financeiro.bancos.movimentacoes.visualizar', modulo: 'FINANCEIRO_BANCOS', descricao: 'Visualizar saldos e movimentações bancárias' },
  { codigo: 'financeiro.bancos.movimentacoes.criar', modulo: 'FINANCEIRO_BANCOS', descricao: 'Lançar movimentações e saldo inicial bancário' },
  { codigo: 'financeiro.bancos.transferencia', modulo: 'FINANCEIRO_BANCOS', descricao: 'Realizar transferências entre contas próprias' },

  { codigo: 'financeiro.fluxo_caixa.visualizar', modulo: 'FINANCEIRO_CAIXA', descricao: 'Visualizar Fluxo de Caixa realizado e previsto' },
];

const PERFIS_PADRAO = [
  {
    codigo: 'ESTOQUE_OPERACIONAL',
    nome: 'Operação de Estoque',
    setor: 'ESTOQUE',
    descricao: 'Movimentações, consulta de posição, transferências e inventário físico.',
    permissoes: [
      'dashboard.estoque.visualizar', 'estoque.posicao.visualizar', 'estoque.movimentacao.consultar',
      'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.transferencia.registrar',
      'estoque.inventario.visualizar', 'estoque.inventario.realizar', 'estoque.relatorios.visualizar',
    ],
  },
  {
    codigo: 'COMPRAS_SUPRIMENTOS',
    nome: 'Compras e Suprimentos',
    setor: 'COMPRAS',
    descricao: 'Solicitações, ordens de compra e recebimento físico de mercadorias.',
    permissoes: ['dashboard.compras.visualizar', 'compras.solicitacao.criar', 'compras.ordem.criar'],
  },
  {
    codigo: 'COMERCIAL_VENDAS',
    nome: 'Comercial e Vendas',
    setor: 'VENDAS',
    descricao: 'Elaboração, aprovação e conversão de orçamentos em pedidos de venda.',
    permissoes: [
      'vendas.orcamento.visualizar', 'vendas.orcamento.criar', 'vendas.orcamento.aprovar',
      'vendas.orcamento.reabrir', 'vendas.orcamento.cancelar',
      'vendas.pedido.visualizar', 'vendas.pedido.criar', 'vendas.pedido.confirmar', 'vendas.pedido.faturar', 'vendas.pedido.cancelar',
      'vendas.pdv.operar', 'vendas.pdv.estornar',
      'vendas.reserva.consultar', 'vendas.reserva.criar', 'vendas.reserva.liberar',
      'cadastros.margem_lucro.visualizar',
    ],
  },
  {
    codigo: 'FISCAL_TRIBUTARIO',
    nome: 'Fiscal',
    setor: 'FISCAL',
    descricao: 'Lançamento de Notas Fiscais vinculadas a recebimentos e consulta de tipos de documento.',
    permissoes: ['fiscal.nf.lancar', 'fiscal.sped.visualizar', 'fiscal.fechamento.gerenciar', 'cadastros.tipos_documento.acessar'],
  },
  {
    codigo: 'FINANCEIRO_PAGAR',
    nome: 'Financeiro — Contas a Pagar',
    setor: 'FINANCEIRO',
    descricao: 'Gestão completa de títulos a pagar, baixas, estornos e relatórios.',
    permissoes: [
      'dashboard.financeiro.visualizar', 'financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar',
      'financeiro.contas_pagar.editar', 'financeiro.contas_pagar.pagar', 'financeiro.contas_pagar.estornar',
      'financeiro.contas_pagar.cancelar', 'financeiro.contas_pagar.relatorios', 'financeiro.contas_pagar.exportar',
    ],
  },
  {
    codigo: 'FINANCEIRO_RECEBER',
    nome: 'Financeiro — Contas a Receber',
    setor: 'FINANCEIRO',
    descricao: 'Gestão de títulos a receber, recebimentos, estornos, Pix e conciliação.',
    permissoes: [
      'dashboard.financeiro.visualizar', 'financeiro.contas_receber.visualizar', 'financeiro.contas_receber.criar',
      'financeiro.contas_receber.receber', 'financeiro.contas_receber.estornar', 'financeiro.contas_receber.cancelar',
      'financeiro.contas_receber.relatorios', 'flag_extrato', 'flag_recebimento', 'flag_conciliacao', 'flag_validacao_pix',
    ],
  },
  {
    codigo: 'FINANCEIRO_TESOURARIA',
    nome: 'Financeiro — Bancos e Fluxo de Caixa',
    setor: 'FINANCEIRO',
    descricao: 'Saldos bancários, movimentações, transferências entre contas e Fluxo de Caixa.',
    permissoes: [
      'dashboard.financeiro.visualizar', 'financeiro.bancos.movimentacoes.visualizar',
      'financeiro.bancos.movimentacoes.criar', 'financeiro.bancos.transferencia',
      'financeiro.fluxo_caixa.visualizar', 'financeiro.contas_pagar.exportar',
    ],
  },
];

let catalogoSemeado = false;

export async function garantirCatalogoPermissoesEPerfisPadrao() {
  if (catalogoSemeado) return;
  const existente = await get('SELECT COUNT(*) AS total FROM permissoes');
  if (Number(existente?.total || 0) >= CATALOGO_PERMISSOES.length) {
    catalogoSemeado = true;
    return;
  }

  const ts = new Date().toISOString();
  await withTransaction(async () => {
    for (const p of CATALOGO_PERMISSOES) {
      await run(
        'INSERT OR IGNORE INTO permissoes (codigo, modulo, descricao, criado_em) VALUES (?, ?, ?, ?)',
        [p.codigo, p.modulo, p.descricao, ts]
      );
    }
    for (const perf of PERFIS_PADRAO) {
      let row = await get('SELECT id FROM perfis WHERE codigo = ?', [perf.codigo]);
      if (!row) {
        const id = crypto.randomUUID();
        await run(
          `INSERT INTO perfis (id, codigo, nome, setor, descricao, ativo, sistema, criado_em, atualizado_em)
           VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)`,
          [id, perf.codigo, perf.nome, perf.setor, perf.descricao, ts, ts]
        );
        row = { id };
      }
      for (const permCod of perf.permissoes) {
        await run(
          'INSERT OR IGNORE INTO perfis_permissoes (perfil_id, permissao_codigo, criado_em) VALUES (?, ?, ?)',
          [row.id, permCod, ts]
        );
      }
    }
  });
  catalogoSemeado = true;
}

export async function listarPermissoesCatalogo() {
  await garantirCatalogoPermissoesEPerfisPadrao();
  return all('SELECT codigo, modulo, descricao FROM permissoes ORDER BY modulo, codigo');
}

export async function listarPerfisRbac() {
  await garantirCatalogoPermissoesEPerfisPadrao();
  const perfis = await all('SELECT * FROM perfis ORDER BY setor, nome');
  const vinculos = await all('SELECT perfil_id, permissao_codigo FROM perfis_permissoes ORDER BY permissao_codigo');
  const mapa = new Map();
  for (const v of vinculos) {
    if (!mapa.has(v.perfil_id)) mapa.set(v.perfil_id, []);
    mapa.get(v.perfil_id).push(v.permissao_codigo);
  }
  return perfis.map((p) => ({
    ...p,
    ativo: Number(p.ativo) === 1,
    sistema: Number(p.sistema) === 1,
    permissoes: mapa.get(p.id) || [],
  }));
}

export async function criarPerfilRbac({ codigo, nome, setor = 'GERAL', descricao = '', permissoes = [] }, ator = null) {
  await garantirCatalogoPermissoesEPerfisPadrao();
  const cod = String(codigo || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 60);
  const nm = String(nome || '').trim().slice(0, 120);
  const st = String(setor || 'GERAL').trim().toUpperCase().slice(0, 60);
  if (!cod || !nm) throw new AppError('Informe código e nome do perfil.', 400);

  const dup = await get('SELECT id FROM perfis WHERE codigo = ?', [cod]);
  if (dup) throw new AppError('Já existe um perfil com este código.', 409);

  const validas = new Set((await all('SELECT codigo FROM permissoes')).map((r) => r.codigo));
  const lista = [...new Set((Array.isArray(permissoes) ? permissoes : []).filter((c) => validas.has(c)))];
  if (lista.includes('flag_opcoes') && String(ator?.perfil || '') !== 'PROPRIETARIO') {
    throw new AppError('Somente o proprietário pode criar perfil com flag_opcoes.', 403);
  }

  const id = crypto.randomUUID();
  const ts = new Date().toISOString();
  await withTransaction(async () => {
    await run(
      `INSERT INTO perfis (id, codigo, nome, setor, descricao, ativo, sistema, criado_em, atualizado_em)
       VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)`,
      [id, cod, nm, st, String(descricao || '').trim().slice(0, 300) || null, ts, ts]
    );
    for (const permCod of lista) {
      await run('INSERT OR IGNORE INTO perfis_permissoes (perfil_id, permissao_codigo, criado_em) VALUES (?, ?, ?)', [id, permCod, ts]);
    }
  });
  return (await listarPerfisRbac()).find((p) => p.id === id);
}

export async function atualizarPerfilRbac(id, { nome, setor, descricao, ativo, permissoes }, ator = null) {
  await garantirCatalogoPermissoesEPerfisPadrao();
  const atual = await get('SELECT * FROM perfis WHERE id = ?', [String(id || '').trim()]);
  if (!atual) throw new AppError('Perfil não encontrado.', 404);

  const nm = nome !== undefined ? String(nome || '').trim().slice(0, 120) : atual.nome;
  const st = setor !== undefined ? String(setor || 'GERAL').trim().toUpperCase().slice(0, 60) : atual.setor;
  const desc = descricao !== undefined ? (String(descricao || '').trim().slice(0, 300) || null) : atual.descricao;
  const atv = ativo !== undefined ? (ativo ? 1 : 0) : Number(atual.ativo);
  if (!nm) throw new AppError('Nome do perfil obrigatório.', 400);

  let listaValidada = null;
  if (Array.isArray(permissoes)) {
    const validas = new Set((await all('SELECT codigo FROM permissoes')).map((r) => r.codigo));
    listaValidada = [...new Set(permissoes.filter((c) => validas.has(c)))];
    const atuaisPerms = await all('SELECT permissao_codigo FROM perfis_permissoes WHERE perfil_id = ?', [atual.id]);
    const tinhaOpcoes = atuaisPerms.some((r) => r.permissao_codigo === 'flag_opcoes');
    const teraOpcoes = listaValidada.includes('flag_opcoes');
    if (tinhaOpcoes !== teraOpcoes && String(ator?.perfil || '') !== 'PROPRIETARIO') {
      throw new AppError('Somente o proprietário pode conceder ou revogar flag_opcoes em perfis.', 403);
    }
  }

  const ts = new Date().toISOString();
  await withTransaction(async () => {
    await run(
      'UPDATE perfis SET nome = ?, setor = ?, descricao = ?, ativo = ?, atualizado_em = ? WHERE id = ?',
      [nm, st, desc, atv, ts, atual.id]
    );
    if (listaValidada !== null) {
      await run('DELETE FROM perfis_permissoes WHERE perfil_id = ?', [atual.id]);
      for (const permCod of listaValidada) {
        await run('INSERT OR IGNORE INTO perfis_permissoes (perfil_id, permissao_codigo, criado_em) VALUES (?, ?, ?)', [atual.id, permCod, ts]);
      }
    }
  });
  return (await listarPerfisRbac()).find((p) => p.id === atual.id);
}

export async function registrarHistoricoPermissao({
  usuarioId, usuarioUsername, ator = null, tipoAlteracao, antes = null, depois = null, motivo = null,
}) {
  await run(
    `INSERT INTO usuarios_permissoes_historico
     (id, usuario_id, usuario_username, alterado_por_id, alterado_por_username, tipo_alteracao, antes_json, depois_json, motivo, criado_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      usuarioId,
      usuarioUsername,
      ator?.id || null,
      ator?.username || null,
      String(tipoAlteracao || 'ATUALIZACAO').slice(0, 60),
      antes !== null ? JSON.stringify(antes) : null,
      depois !== null ? JSON.stringify(depois) : null,
      motivo ? String(motivo).trim().slice(0, 300) : null,
      new Date().toISOString(),
    ]
  );
}

export async function obterGovernancaUsuario(usuarioId) {
  await garantirCatalogoPermissoesEPerfisPadrao();
  const user = await get('SELECT id, username, nome_exibicao, perfil FROM usuarios WHERE id = ?', [String(usuarioId || '').trim()]);
  if (!user) throw new AppError('Usuário não encontrado.', 404);

  const perfisAtribuidos = await all(
    `SELECT p.id, p.codigo, p.nome, p.setor, p.ativo
     FROM usuarios_perfis up
     JOIN perfis p ON p.id = up.perfil_id
     WHERE up.usuario_id = ?
     ORDER BY p.nome`,
    [user.id]
  );

  const excecoes = await all(
    `SELECT permissao_codigo, efeito, limite_valor_centavos, requer_aprovacao, atualizado_em
     FROM usuarios_permissoes_alcada
     WHERE usuario_id = ?
     ORDER BY permissao_codigo`,
    [user.id]
  );

  return {
    usuario: { id: user.id, username: user.username, nomeExibicao: user.nome_exibicao, perfil: user.perfil },
    perfisIds: perfisAtribuidos.map((p) => p.id),
    perfis: perfisAtribuidos.map((p) => ({ ...p, ativo: Number(p.ativo) === 1 })),
    excecoes: excecoes.map((e) => ({
      permissaoCodigo: e.permissao_codigo,
      efeito: e.efeito,
      limiteValorCentavos: e.limite_valor_centavos === null ? null : Number(e.limite_valor_centavos),
      requerAprovacao: Number(e.requer_aprovacao) === 1,
      atualizadoEm: e.atualizado_em,
    })),
  };
}

export async function salvarGovernancaUsuario(usuarioId, { perfisIds = [], excecoes = [], motivo = '' }, ator) {
  await garantirCatalogoPermissoesEPerfisPadrao();
  const alvo = await get('SELECT id, username, perfil FROM usuarios WHERE id = ?', [String(usuarioId || '').trim()]);
  if (!alvo) throw new AppError('Usuário não encontrado.', 404);
  const atorEhProprietario = String(ator?.perfil || '') === 'PROPRIETARIO';
  if (!atorEhProprietario) {
    if (ator?.id && String(ator.id) === String(alvo.id)) {
      throw new AppError('Não é permitido alterar a própria governança.', 403);
    }
    if (String(alvo.perfil) === 'PROPRIETARIO' || String(alvo.perfil) === 'ADMIN') {
      throw new AppError('Somente o proprietário pode alterar a governança de ADMIN ou PROPRIETARIO.', 403);
    }
  }

  const antes = await obterGovernancaUsuario(alvo.id);
  const validasPerms = new Set((await all('SELECT codigo FROM permissoes')).map((r) => r.codigo));
  const validosPerfis = new Set((await all('SELECT id FROM perfis')).map((r) => r.id));

  const perfisLimpos = [...new Set((Array.isArray(perfisIds) ? perfisIds : []).filter((id) => validosPerfis.has(id)))];
  if (!atorEhProprietario && perfisLimpos.length > 0) {
    const perfisComOpcoes = await all(
      `SELECT DISTINCT pp.perfil_id FROM perfis_permissoes pp
       WHERE pp.permissao_codigo = 'flag_opcoes' AND pp.perfil_id IN (${perfisLimpos.map(() => '?').join(',')})`,
      perfisLimpos
    );
    if (perfisComOpcoes.length > 0) {
      throw new AppError('Somente o proprietário pode atribuir perfis com flag_opcoes.', 403);
    }
  }
  const excecoesLimpas = [];
  for (const item of (Array.isArray(excecoes) ? excecoes : [])) {
    const cod = String(item?.permissaoCodigo || '').trim();
    if (!validasPerms.has(cod)) continue;
    if (cod === 'flag_opcoes' && !atorEhProprietario) {
      throw new AppError('Somente o proprietário pode conceder ou revogar flag_opcoes.', 403);
    }
    const efeito = String(item?.efeito || 'CONCEDER').toUpperCase();
    if (!['CONCEDER', 'REVOGAR'].includes(efeito)) throw new AppError('Efeito inválido em exceção de permissão.', 400);
    let limite = null;
    if (item?.limiteValorCentavos !== null && item?.limiteValorCentavos !== undefined && item?.limiteValorCentavos !== '') {
      limite = Number.parseInt(item.limiteValorCentavos, 10);
      if (!Number.isInteger(limite) || limite < 0) throw new AppError('Limite de alçada inválido.', 400);
    }
    excecoesLimpas.push({
      permissaoCodigo: cod,
      efeito,
      limiteValorCentavos: limite,
      requerAprovacao: item?.requerAprovacao ? 1 : 0,
    });
  }

  const ts = new Date().toISOString();
  await withTransaction(async () => {
    await run('DELETE FROM usuarios_perfis WHERE usuario_id = ?', [alvo.id]);
    for (const pId of perfisLimpos) {
      await run(
        'INSERT INTO usuarios_perfis (usuario_id, perfil_id, atribuido_por, criado_em) VALUES (?, ?, ?, ?)',
        [alvo.id, pId, ator?.id || null, ts]
      );
    }

    await run('DELETE FROM usuarios_permissoes_alcada WHERE usuario_id = ?', [alvo.id]);
    for (const exc of excecoesLimpas) {
      await run(
        `INSERT INTO usuarios_permissoes_alcada
         (id, usuario_id, permissao_codigo, efeito, limite_valor_centavos, requer_aprovacao, atualizado_por, criado_em, atualizado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), alvo.id, exc.permissaoCodigo, exc.efeito, exc.limiteValorCentavos, exc.requerAprovacao, ator?.id || null, ts, ts]
      );
    }

    const depois = { perfisIds: perfisLimpos, excecoes: excecoesLimpas };
    await registrarHistoricoPermissao({
      usuarioId: alvo.id,
      usuarioUsername: alvo.username,
      ator,
      tipoAlteracao: 'GOVERNANCA_ATUALIZADA',
      antes: { perfisIds: antes.perfisIds, excecoes: antes.excecoes },
      depois,
      motivo: motivo || 'Atualização administrativa de perfis e alçadas',
    });
  });

  return obterGovernancaUsuario(alvo.id);
}

export async function resolverPermissoesRbacUsuario(usuarioId, baseFlags = {}, perfilUsuario = '') {
  const admin = ['PROPRIETARIO', 'ADMIN'].includes(String(perfilUsuario || ''));
  const flagsEfetivas = { ...baseFlags };
  const alcadas = {};
  if (!usuarioId) return { flags: flagsEfetivas, alcadas, perfis: [] };

  const perfisAtivos = await all(
    `SELECT p.id, p.codigo, p.nome, p.setor
     FROM usuarios_perfis up
     JOIN perfis p ON p.id = up.perfil_id
     WHERE up.usuario_id = ? AND p.ativo = 1`,
    [usuarioId]
  );

  if (!admin && perfisAtivos.length > 0) {
    const permsPerfil = await all(
      `SELECT DISTINCT pp.permissao_codigo
       FROM usuarios_perfis up
       JOIN perfis p ON p.id = up.perfil_id
       JOIN perfis_permissoes pp ON pp.perfil_id = p.id
       WHERE up.usuario_id = ? AND p.ativo = 1`,
      [usuarioId]
    );
    for (const row of permsPerfil) {
      flagsEfetivas[row.permissao_codigo] = true;
    }
  }

  const excecoes = await all(
    `SELECT permissao_codigo, efeito, limite_valor_centavos, requer_aprovacao
     FROM usuarios_permissoes_alcada
     WHERE usuario_id = ?`,
    [usuarioId]
  );
  for (const exc of excecoes) {
    if (!admin) {
      flagsEfetivas[exc.permissao_codigo] = exc.efeito === 'CONCEDER';
    }
    alcadas[exc.permissao_codigo] = {
      limiteValorCentavos: exc.limite_valor_centavos === null ? null : Number(exc.limite_valor_centavos),
      requerAprovacao: Number(exc.requer_aprovacao) === 1,
    };
  }

  // Recalcula flag_cadastros agregada considerando perfis/excecoes
  if (!admin) {
    const temAlgumCadastro = Object.entries(flagsEfetivas).some(
      ([k, v]) => k.startsWith('cadastros.') && v === true
    );
    if (temAlgumCadastro) flagsEfetivas.flag_cadastros = true;
  }

  return { flags: flagsEfetivas, alcadas, perfis: perfisAtivos };
}

export function verificarAlcadaOperacao(usuario, permissao, valorCentavos = 0) {
  if (!usuario) return { autorizado: false, requerAprovacao: false, limiteValorCentavos: null };
  if (['PROPRIETARIO', 'ADMIN'].includes(String(usuario.perfil || ''))) {
    return { autorizado: true, requerAprovacao: false, limiteValorCentavos: null };
  }
  const temPerm = usuario.flags?.[permissao] === true || Number(usuario.flags?.[permissao]) === 1;
  if (!temPerm) return { autorizado: false, requerAprovacao: false, limiteValorCentavos: null };
  const regra = usuario.alcadas?.[permissao];
  if (!regra) return { autorizado: true, requerAprovacao: false, limiteValorCentavos: null };
  const excedeuLimite = regra.limiteValorCentavos !== null && Number(valorCentavos || 0) > regra.limiteValorCentavos;
  return {
    autorizado: true,
    requerAprovacao: Boolean(regra.requerAprovacao || excedeuLimite),
    limiteValorCentavos: regra.limiteValorCentavos,
  };
}

export const CODIGOS_PERMISSOES_CATALOGO = new Set(CATALOGO_PERMISSOES.map((p) => p.codigo));

export async function sincronizarPermissoesIndividuaisUsuario(usuarioId, permissoesDesejadas = {}, ator = null) {
  const entradas = Object.entries(permissoesDesejadas || {}).filter(([codigo]) => CODIGOS_PERMISSOES_CATALOGO.has(codigo));
  if (!usuarioId || !entradas.length) return;
  await garantirCatalogoPermissoesEPerfisPadrao();

  const permsPerfil = await all(
    `SELECT DISTINCT pp.permissao_codigo
     FROM usuarios_perfis up
     JOIN perfis p ON p.id = up.perfil_id
     JOIN perfis_permissoes pp ON pp.perfil_id = p.id
     WHERE up.usuario_id = ? AND p.ativo = 1`,
    [usuarioId]
  );
  const setPerfil = new Set(permsPerfil.map((r) => r.permissao_codigo));

  const existentes = await all(
    'SELECT id, permissao_codigo, efeito FROM usuarios_permissoes_alcada WHERE usuario_id = ?',
    [usuarioId]
  );
  const mapaExistentes = new Map(existentes.map((r) => [r.permissao_codigo, r]));
  const ts = new Date().toISOString();

  await withTransaction(async () => {
    for (const [codigo, ativo] of entradas) {
      const conceder = Boolean(ativo);
      const atual = mapaExistentes.get(codigo);
      if (conceder) {
        if (setPerfil.has(codigo)) {
          if (atual && atual.efeito === 'REVOGAR') {
            await run('DELETE FROM usuarios_permissoes_alcada WHERE id = ?', [atual.id]);
          }
          continue;
        }
        if (atual) {
          if (atual.efeito !== 'CONCEDER') {
            await run(
              'UPDATE usuarios_permissoes_alcada SET efeito = ?, atualizado_por = ?, atualizado_em = ? WHERE id = ?',
              ['CONCEDER', ator?.id || null, ts, atual.id]
            );
          }
        } else {
          await run(
            `INSERT INTO usuarios_permissoes_alcada
             (id, usuario_id, permissao_codigo, efeito, limite_valor_centavos, requer_aprovacao, atualizado_por, criado_em, atualizado_em)
             VALUES (?, ?, ?, 'CONCEDER', NULL, 0, ?, ?, ?)`,
            [crypto.randomUUID(), usuarioId, codigo, ator?.id || null, ts, ts]
          );
        }
      } else if (setPerfil.has(codigo)) {
        if (atual) {
          if (atual.efeito !== 'REVOGAR') {
            await run(
              'UPDATE usuarios_permissoes_alcada SET efeito = ?, atualizado_por = ?, atualizado_em = ? WHERE id = ?',
              ['REVOGAR', ator?.id || null, ts, atual.id]
            );
          }
        } else {
          await run(
            `INSERT INTO usuarios_permissoes_alcada
             (id, usuario_id, permissao_codigo, efeito, limite_valor_centavos, requer_aprovacao, atualizado_por, criado_em, atualizado_em)
             VALUES (?, ?, ?, 'REVOGAR', NULL, 0, ?, ?, ?)`,
            [crypto.randomUUID(), usuarioId, codigo, ator?.id || null, ts, ts]
          );
        }
      } else if (atual) {
        await run('DELETE FROM usuarios_permissoes_alcada WHERE id = ?', [atual.id]);
      }
    }
  });
}

export async function listarHistoricoPermissoesRbac({ usuarioId = null, limite = 100 } = {}) {
  const lim = Math.min(Math.max(Number.parseInt(limite, 10) || 100, 1), 300);
  if (usuarioId) {
    return all(
      'SELECT * FROM usuarios_permissoes_historico WHERE usuario_id = ? ORDER BY criado_em DESC LIMIT ?',
      [String(usuarioId).trim(), lim]
    );
  }
  return all('SELECT * FROM usuarios_permissoes_historico ORDER BY criado_em DESC LIMIT ?', [lim]);
}
