import { Router } from 'express';
import { registrarAuditoria } from '../auth/auth.js';
import { BANCO_INTER_CONFIG } from '../config/bancoInterConfig.js';
import {
  listarCentrosCusto, criarCentroCusto, atualizarStatusCentroCusto,
  listarCondicoesPagamento,
  buscarProdutosCompras, listarProdutosReposicaoCompras, listarFornecedoresCompras,
  criarSolicitacaoCompra, gerarSolicitacaoReposicaoAutomatica, listarSolicitacoesCompra, obterSolicitacaoCompra,
  criarOrdensCompra, listarOrdensCompra, obterOrdemCompra, cancelarOrdemCompra,
  registrarRecebimentoCompra, estornarRecebimentoCompra, listarHistoricoCompras,
  listarUltimasComprasProdutos,
} from '../compras/compras.js';
import { exigirAlgumaPermissaoEspecial, exigirPermissaoEspecial, ipDoReq } from './helpers.js';

export function criarRouterCompras() {
  const router = Router();

  router.get(BANCO_INTER_CONFIG.rotas.comprasCentrosCusto, exigirAlgumaPermissaoEspecial([
    'compras.solicitacao.criar', 'compras.ordem.visualizar', 'compras.ordem.criar', 'financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar',
  ]), async (_req, res, next) => { try { res.json({ ok: true, centros: await listarCentrosCusto() }); } catch (e) { next(e); } });

  router.post(BANCO_INTER_CONFIG.rotas.comprasCentrosCusto, exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async (req, res, next) => {
    try { res.status(201).json({ ok: true, centro: await criarCentroCusto(req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
  });

  router.patch(BANCO_INTER_CONFIG.rotas.comprasCentroCustoItem, exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, centro: await atualizarStatusCentroCusto(req.params.id, req.body?.status) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.comprasProdutos, exigirAlgumaPermissaoEspecial(['compras.solicitacao.criar', 'compras.ordem.visualizar', 'compras.ordem.criar']), async (req, res, next) => {
    try { res.json({ ok: true, produtos: await buscarProdutosCompras({ q: req.query?.q, categoriaId: req.query?.categoriaId }) }); } catch (e) { next(e); }
  });

  router.get('/api/compras/produtos-reposicao', exigirAlgumaPermissaoEspecial(['compras.solicitacao.criar', 'compras.ordem.visualizar', 'compras.ordem.criar']), async (_req, res, next) => {
    try { res.json({ ok: true, produtos: await listarProdutosReposicaoCompras() }); } catch (e) { next(e); }
  });

  router.get('/api/compras/produtos/ultimas-compras', exigirAlgumaPermissaoEspecial(['compras.ordem.visualizar', 'compras.ordem.criar']), async (req, res, next) => {
    try {
      const ids = String(req.query?.produtoIds || '').split(',').map((s) => s.trim()).filter(Boolean);
      res.json({ ok: true, historico: await listarUltimasComprasProdutos(ids) });
    } catch (e) { next(e); }
  });

  router.get('/api/compras/fornecedores', exigirAlgumaPermissaoEspecial(['compras.ordem.visualizar', 'compras.ordem.criar']), async (req, res, next) => {
    try { res.json({ ok: true, fornecedores: await listarFornecedoresCompras({ q: req.query?.q }) }); } catch (e) { next(e); }
  });

  router.get('/api/compras/condicoes-pagamento', exigirAlgumaPermissaoEspecial(['compras.ordem.visualizar', 'compras.ordem.criar']), async (_req, res, next) => {
    try { res.json({ ok: true, condicoes: await listarCondicoesPagamento({ status: 'ATIVA' }) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.comprasSolicitacoes, exigirAlgumaPermissaoEspecial(['compras.solicitacao.criar', 'compras.ordem.visualizar', 'compras.ordem.criar']), async (req, res, next) => {
    try { res.json({ ok: true, solicitacoes: await listarSolicitacoesCompra(req.query || {}) }); } catch (e) { next(e); }
  });

  router.post(BANCO_INTER_CONFIG.rotas.comprasSolicitacoes, exigirPermissaoEspecial('compras.solicitacao.criar'), async (req, res, next) => {
    try {
      const solicitacao = await criarSolicitacaoCompra(req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'COMPRAS_SOLICITACAO_CRIADA', detalhe: `Solicitação ${solicitacao.numero} finalizada`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, solicitacao });
    } catch (e) { next(e); }
  });

  router.post('/api/compras/solicitacoes/gerar-reposicao', exigirPermissaoEspecial('compras.solicitacao.criar'), async (req, res, next) => {
    try {
      const resultado = await gerarSolicitacaoReposicaoAutomatica(req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'COMPRAS_SOLICITACAO_REPOSICAO', detalhe: `Solicitação automática ${resultado.solicitacao.numero} (${resultado.qtdItens} item(ns))`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.comprasSolicitacaoItem, exigirAlgumaPermissaoEspecial(['compras.solicitacao.criar', 'compras.ordem.visualizar', 'compras.ordem.criar']), async (req, res, next) => {
    try { res.json({ ok: true, solicitacao: await obterSolicitacaoCompra(req.params.id) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.comprasOrdens, exigirAlgumaPermissaoEspecial(['compras.ordem.visualizar', 'compras.ordem.criar']), async (req, res, next) => {
    try { res.json({ ok: true, ordens: await listarOrdensCompra(req.query || {}) }); } catch (e) { next(e); }
  });

  router.post(BANCO_INTER_CONFIG.rotas.comprasOrdens, exigirPermissaoEspecial('compras.ordem.criar'), async (req, res, next) => {
    try {
      const resultado = await criarOrdensCompra(req.body || {}, req.usuarioAutenticado, { permissao: 'compras.ordem.criar' });
      for (const o of resultado.ordens) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'COMPRAS_ORDEM_CONFIRMADA', detalhe: `Ordem ${o.numero} origem SOLICITACAO`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  router.post('/api/compras/ordens/direta', exigirPermissaoEspecial('compras.ordem.criar'), exigirPermissaoEspecial('compras.ordem.criar_sem_solicitacao'), async (req, res, next) => {
    try {
      const resultado = await criarOrdensCompra(req.body || {}, req.usuarioAutenticado, { direta: true, permissao: 'compras.ordem.criar+compras.ordem.criar_sem_solicitacao' });
      for (const o of resultado.ordens) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'COMPRAS_ORDEM_DIRETA_CONFIRMADA', detalhe: `Ordem ${o.numero} origem DIRETA`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.comprasOrdemItem, exigirAlgumaPermissaoEspecial(['compras.ordem.visualizar', 'compras.ordem.criar']), async (req, res, next) => {
    try { res.json({ ok: true, ordem: await obterOrdemCompra(req.params.id), historico: await listarHistoricoCompras('ORDEM', req.params.id) }); } catch (e) { next(e); }
  });

  router.delete(BANCO_INTER_CONFIG.rotas.comprasOrdemItem, exigirPermissaoEspecial('compras.ordem.criar'), async (req, res, next) => {
    try {
      const resultado = await cancelarOrdemCompra(req.params.id, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'COMPRAS_ORDEM_CANCELADA', detalhe: `Ordem ${resultado.ordem.numero} cancelada`, ip: ipDoReq(req) });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  router.post(BANCO_INTER_CONFIG.rotas.comprasRecebimento, exigirPermissaoEspecial('compras.ordem.criar'), async (req, res, next) => {
    try {
      const resultado = await registrarRecebimentoCompra(req.params.id, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'COMPRAS_RECEBIMENTO', detalhe: `Recebimento registrado na Ordem ${resultado.ordem.numero}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  router.post('/api/compras/ordens/:id/recebimentos/:recebimentoId/estorno', exigirPermissaoEspecial('compras.ordem.criar'), async (req, res, next) => {
    try {
      const resultado = await estornarRecebimentoCompra(req.params.id, req.params.recebimentoId, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'COMPRAS_RECEBIMENTO_ESTORNADO', detalhe: `Estornado recebimento ${req.params.recebimentoId} da Ordem ${resultado.ordem.numero}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  return router;
}
