import { Router } from 'express';
import { confirmarSenhaProprietario, registrarAuditoria } from '../auth/auth.js';
import { BANCO_INTER_CONFIG } from '../config/bancoInterConfig.js';
import { listarGruposCaixa, criarGrupoCaixa, atualizarGrupoCaixa, removerGrupoCaixa } from '../cadastros/gruposCaixa.js';
import {
  listarCategoriasProdutos, criarCategoriaProduto, atualizarCategoriaProduto,
  listarProdutos, obterProduto, criarProduto, atualizarProduto,
  listarMovimentacoesEstoque, registrarMovimentacaoEstoque,
} from '../cadastros/produtos.js';
import { listarFornecedores, obterFornecedor, criarFornecedor, atualizarFornecedor, consultarCnpj } from '../cadastros/fornecedores.js';
import { listarClientes, obterCliente, criarCliente, atualizarCliente, consultarCnpj as consultarCnpjCliente } from '../cadastros/clientes.js';
import { listarTiposDocumento, criarTipoDocumento, atualizarTipoDocumento } from '../cadastros/tiposDocumento.js';
import {
  listarMargensLucro, obterPrecoTabeladoProduto, listarHistoricoMargem, listarHistoricoMargensGeral, salvarMargemLucro, excluirHistoricoMargem,
} from '../cadastros/margensLucro.js';
import {
  listarCentrosCusto, criarCentroCusto, atualizarCentroCusto, atualizarStatusCentroCusto,
  listarCondicoesPagamento, criarCondicaoPagamento, atualizarCondicaoPagamento, atualizarStatusCondicaoPagamento,
} from '../compras/compras.js';
import { exigirAlgumaPermissaoEspecial, exigirPermissaoEspecial, ipDoReq } from './helpers.js';

export function criarRouterCadastros() {
  const router = Router();

  router.get(BANCO_INTER_CONFIG.rotas.cadastrosGruposCaixa, async (_req, res, next) => {
    try { res.json({ ok: true, grupos: await listarGruposCaixa() }); } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.cadastrosGruposCaixa, async (req, res, next) => {
    try { res.status(201).json({ ok: true, grupo: await criarGrupoCaixa(req.body || {}) }); } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.cadastrosGruposCaixaItem, async (req, res, next) => {
    try { res.json({ ok: true, grupo: await atualizarGrupoCaixa(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });
  router.delete(BANCO_INTER_CONFIG.rotas.cadastrosGruposCaixaItem, async (req, res, next) => {
    try { await removerGrupoCaixa(req.params.id); res.json({ ok: true }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.categoriasProdutos, async (req, res, next) => {
    try {
      const categorias = await listarCategoriasProdutos({ q: req.query?.q, incluirInativas: req.query?.ativas !== '1' });
      res.json({ ok: true, categorias });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.categoriasProdutos, async (req, res, next) => {
    try { res.status(201).json({ ok: true, categoria: await criarCategoriaProduto(req.body || {}) }); } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.categoriaProdutoItem, async (req, res, next) => {
    try { res.json({ ok: true, categoria: await atualizarCategoriaProduto(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.produtos, async (req, res, next) => {
    try {
      res.json({ ok: true, ...(await listarProdutos({
        q: req.query?.q, categoriaId: req.query?.categoriaId, status: req.query?.status,
        estoqueZero: req.query?.estoqueZero, pagina: req.query?.pagina, limite: req.query?.limite,
      })) });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.produtos, async (req, res, next) => {
    try { res.status(201).json({ ok: true, produto: await criarProduto(req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.produtoMovimentacoes, async (req, res, next) => {
    try {
      res.json({ ok: true, ...(await listarMovimentacoesEstoque(req.params.id, {
        dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal,
        tipo: req.query?.tipo, pagina: req.query?.pagina, limite: req.query?.limite,
      })) });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.produtoMovimentacoes, async (req, res, next) => {
    try {
      const resultado = await registrarMovimentacaoEstoque(req.params.id, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetida) {
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado?.id,
          username: req.usuarioAutenticado?.username,
          acao: 'ESTOQUE_MOVIMENTADO',
          detalhe: `${resultado.movimentacao.tipo} produto=${req.params.id} quantidade=${resultado.movimentacao.quantidade} ${resultado.movimentacao.unidadeMedida}`,
          ip: ipDoReq(req),
        });
      }
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.produtoItem, async (req, res, next) => {
    try { res.json({ ok: true, produto: await obterProduto(req.params.id) }); } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.produtoItem, async (req, res, next) => {
    try { res.json({ ok: true, produto: await atualizarProduto(req.params.id, req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
  });

  router.get('/api/cadastros/tipos-documento', exigirAlgumaPermissaoEspecial([
    'cadastros.tipos_documento.acessar', 'compras.ordem.criar', 'fiscal.nf.lancar', 'financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar', 'financeiro.contas_pagar.conferir',
  ]), async (req, res, next) => {
    try {
      res.json({
        ok: true,
        tipos: await listarTiposDocumento({ q: req.query?.q, categoria: req.query?.categoria, ativos: req.query?.ativos === '1' }),
      });
    } catch (e) { next(e); }
  });
  router.post('/api/cadastros/tipos-documento', exigirPermissaoEspecial('cadastros.tipos_documento.acessar'), async (req, res, next) => {
    try {
      const tipo = await criarTipoDocumento(req.body || {});
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'TIPO_DOCUMENTO_CRIADO', detalhe: `${tipo.codigoFormatado} ${tipo.sigla}`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, tipo });
    } catch (e) { next(e); }
  });
  router.put('/api/cadastros/tipos-documento/:id', exigirPermissaoEspecial('cadastros.tipos_documento.acessar'), async (req, res, next) => {
    try {
      const tipo = await atualizarTipoDocumento(req.params.id, req.body || {});
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'TIPO_DOCUMENTO_ATUALIZADO', detalhe: `${tipo.codigoFormatado} ${tipo.sigla} (${tipo.status})`, ip: ipDoReq(req) });
      res.json({ ok: true, tipo });
    } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.fornecedores, async (req, res, next) => {
    try {
      const fornecedores = await listarFornecedores({ q: req.query?.q, tipo: req.query?.tipo, somenteAtivos: req.query?.ativos === '1' });
      res.json({ ok: true, fornecedores });
    } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.fornecedorItem, async (req, res, next) => {
    try { res.json({ ok: true, fornecedor: await obterFornecedor(req.params.id) }); } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.consultaCnpjFornecedor, async (req, res, next) => {
    try { res.json({ ok: true, dados: await consultarCnpj(req.body?.cnpj) }); } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.fornecedores, async (req, res, next) => {
    try { res.status(201).json({ ok: true, fornecedor: await criarFornecedor(req.body || {}) }); } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.fornecedorItem, async (req, res, next) => {
    try { res.json({ ok: true, fornecedor: await atualizarFornecedor(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });

  // ===== CLIENTES =====
  const permsLeituraVendas = [
    'vendas.orcamento.visualizar', 'vendas.orcamento.criar', 'vendas.orcamento.aprovar', 'vendas.orcamento.reabrir', 'vendas.orcamento.cancelar',
    'vendas.pedido.visualizar', 'vendas.pedido.criar', 'vendas.pedido.confirmar', 'vendas.pedido.cancelar',
  ];
  router.get('/api/clientes', exigirAlgumaPermissaoEspecial(['cadastros.clientes.acessar', ...permsLeituraVendas]), async (req, res, next) => {
    try {
      const clientes = await listarClientes({
        q: req.query?.q,
        tipo: req.query?.tipo,
        somenteAtivos: req.query?.ativos === '1',
        status: req.query?.status,
        pagina: req.query?.pagina,
        limite: req.query?.limite,
      });
      res.json({ ok: true, clientes });
    } catch (e) { next(e); }
  });
  router.get('/api/clientes/:id', exigirPermissaoEspecial('cadastros.clientes.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, cliente: await obterCliente(req.params.id) }); } catch (e) { next(e); }
  });
  router.post('/api/clientes/consulta-cnpj', exigirPermissaoEspecial('cadastros.clientes.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, dados: await consultarCnpjCliente(req.body?.cnpj) }); } catch (e) { next(e); }
  });
  router.post('/api/clientes', exigirPermissaoEspecial('cadastros.clientes.acessar'), async (req, res, next) => {
    try {
      const cliente = await criarCliente(req.body || {});
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id,
        username: req.usuarioAutenticado?.username,
        acao: 'CLIENTE_CRIADO',
        detalhe: `Cliente ${cliente.codigoFormatado} (${cliente.tipoPessoa}) criado`,
        ip: req.ip,
      });
      res.status(201).json({ ok: true, cliente });
    } catch (e) { next(e); }
  });
  router.put('/api/clientes/:id', exigirPermissaoEspecial('cadastros.clientes.acessar'), async (req, res, next) => {
    try {
      const cliente = await atualizarCliente(req.params.id, req.body || {});
      const acao = cliente.ativo ? 'CLIENTE_ATUALIZADO' : 'CLIENTE_INATIVADO';
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id,
        username: req.usuarioAutenticado?.username,
        acao,
        detalhe: `Cliente ${cliente.codigoFormatado} (${cliente.id}) atualizado (ativo=${cliente.ativo ? 1 : 0})`,
        ip: req.ip,
      });
      res.json({ ok: true, cliente });
    } catch (e) { next(e); }
  });

  router.get('/api/cadastros/centros-custo', exigirAlgumaPermissaoEspecial(['cadastros.centros_custo.acessar', 'cadastros.categorias_produtos.acessar', 'cadastros.categorias_despesa.acessar']), async (req, res, next) => {
    try { res.json({ ok: true, centros: await listarCentrosCusto({ incluirInativos: true, q: req.query?.q, status: req.query?.status }) }); } catch (e) { next(e); }
  });
  router.post('/api/cadastros/centros-custo', exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async (req, res, next) => {
    try { res.status(201).json({ ok: true, centro: await criarCentroCusto(req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
  });
  router.put('/api/cadastros/centros-custo/:id', exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, centro: await atualizarCentroCusto(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });
  router.patch('/api/cadastros/centros-custo/:id/status', exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, centro: await atualizarStatusCentroCusto(req.params.id, req.body?.status) }); } catch (e) { next(e); }
  });

  router.get('/api/cadastros/condicoes-pagamento', exigirAlgumaPermissaoEspecial(['cadastros.condicoes_pagamento.acessar', ...permsLeituraVendas]), async (req, res, next) => {
    try { res.json({ ok: true, condicoes: await listarCondicoesPagamento({ q: req.query?.q, status: req.query?.status }) }); } catch (e) { next(e); }
  });
  router.post('/api/cadastros/condicoes-pagamento', exigirPermissaoEspecial('cadastros.condicoes_pagamento.acessar'), async (req, res, next) => {
    try { res.status(201).json({ ok: true, condicao: await criarCondicaoPagamento(req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
  });
  router.put('/api/cadastros/condicoes-pagamento/:id', exigirPermissaoEspecial('cadastros.condicoes_pagamento.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, condicao: await atualizarCondicaoPagamento(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });
  router.patch('/api/cadastros/condicoes-pagamento/:id/status', exigirPermissaoEspecial('cadastros.condicoes_pagamento.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, condicao: await atualizarStatusCondicaoPagamento(req.params.id, req.body?.status) }); } catch (e) { next(e); }
  });

  // ===== TABELA DE MARGEM DE LUCRO =====
  router.get('/api/cadastros/margens-lucro', exigirAlgumaPermissaoEspecial(['cadastros.margem_lucro.visualizar', 'cadastros.margem_lucro.gerenciar', ...permsLeituraVendas]), async (req, res, next) => {
    try {
      const itens = await listarMargensLucro({
        busca: req.query?.busca || '',
        apenasComMargem: req.query?.apenasComMargem === '1' || req.query?.apenasComMargem === 'true',
      });
      res.json({ ok: true, itens });
    } catch (e) { next(e); }
  });
  router.get('/api/cadastros/margens-lucro/:produtoId', exigirAlgumaPermissaoEspecial(['cadastros.margem_lucro.visualizar', 'cadastros.margem_lucro.gerenciar', ...permsLeituraVendas]), async (req, res, next) => {
    try { res.json({ ok: true, item: await obterPrecoTabeladoProduto(req.params.produtoId) }); } catch (e) { next(e); }
  });
  router.get('/api/cadastros/margens-lucro-historico', exigirAlgumaPermissaoEspecial(['cadastros.margem_lucro.visualizar', 'cadastros.margem_lucro.gerenciar']), async (req, res, next) => {
    try {
      const historico = await listarHistoricoMargensGeral({
        produtoId: req.query?.produtoId || '',
        busca: req.query?.busca || '',
      });
      res.json({ ok: true, historico });
    } catch (e) { next(e); }
  });
  router.get('/api/cadastros/margens-lucro/:produtoId/historico', exigirAlgumaPermissaoEspecial(['cadastros.margem_lucro.visualizar', 'cadastros.margem_lucro.gerenciar']), async (req, res, next) => {
    try { res.json({ ok: true, historico: await listarHistoricoMargem(req.params.produtoId) }); } catch (e) { next(e); }
  });
  router.put('/api/cadastros/margens-lucro/:produtoId', exigirPermissaoEspecial('cadastros.margem_lucro.gerenciar'), async (req, res, next) => {
    try {
      const item = await salvarMargemLucro(req.params.produtoId, req.body || {}, req.usuarioAutenticado);
      const detalhe = item.dataVigenciaProgramada
        ? `Margem de ${item.codigoProduto} (${item.nomeProduto}) programada em ${item.margemProgramadaPercentual}% para ${item.dataVigenciaProgramada} (atual: ${item.margemPercentual}%)`
        : `Margem de ${item.codigoProduto} (${item.nomeProduto}) definida em ${item.margemPercentual}% -> R$ ${(item.precoVendaCentavos / 100).toFixed(2)}`;
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado.id,
        username: req.usuarioAutenticado.username,
        acao: 'CADASTRO_MARGEM_LUCRO_SALVA',
        detalhe,
        ip: ipDoReq(req),
      });
      res.json({ ok: true, item });
    } catch (e) { next(e); }
  });
  router.delete('/api/cadastros/margens-lucro/:produtoId/historico/:historicoId', exigirPermissaoEspecial('cadastros.margem_lucro.gerenciar'), async (req, res, next) => {
    try {
      const senha = String(req.body?.senha || '');
      if (!senha) {
        return res.status(400).json({ ok: false, error: 'Informe sua senha para confirmar a exclusão do histórico de margem.' });
      }
      try {
        await confirmarSenhaProprietario(req.usuarioAutenticado.id, senha);
      } catch (errSenha) {
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'CADASTRO_MARGEM_HISTORICO_SENHA_INVALIDA',
          detalhe: `Tentativa de excluir histórico ${req.params.historicoId} do produto ${req.params.produtoId} com senha inválida`,
          ip: ipDoReq(req),
        });
        throw errSenha;
      }
      const { removido, item } = await excluirHistoricoMargem(req.params.produtoId, req.params.historicoId);
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado.id,
        username: req.usuarioAutenticado.username,
        acao: 'CADASTRO_MARGEM_HISTORICO_EXCLUIDO',
        detalhe: `Excluído histórico ${removido.id} de ${removido.codigoProduto} (${removido.nomeProduto}): margem ${removido.margemPercentualNova}% (vigência ${removido.dataVigencia || '—'})`,
        ip: ipDoReq(req),
      });
      res.json({ ok: true, item });
    } catch (e) { next(e); }
  });

  return router;
}
