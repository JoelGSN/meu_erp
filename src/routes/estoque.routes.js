import { Router } from 'express';
import { registrarAuditoria, usuarioTemPermissaoEspecial } from '../auth/auth.js';
import { BANCO_INTER_CONFIG } from '../config/bancoInterConfig.js';
import {
  listarPosicaoEstoque, obterIndicadoresEstoque,
  listarDepositos, criarDeposito, atualizarDeposito, excluirDeposito,
  listarMotivosMovimentacao, criarMotivoMovimentacao, atualizarMotivoMovimentacao,
  listarParametrosEstoque, criarParametroEstoque, atualizarParametroEstoque, excluirParametroEstoque,
  listarMovimentacoesEstoqueGeral, registrarMovimentacaoEstoque, transferirEstoque,
} from '../estoque/estoque.js';
import {
  listarInventarios, listarProdutosAtivosParaContagem, salvarInventarioTresContagens,
  obterInventario, excluirInventario, exportarInventarioCsv,
} from '../estoque/inventario.js';
import { gerarRelatorioEstoque, exportarRelatorioCsv } from '../estoque/relatorios.js';
import { exigirAlgumaPermissaoEspecial, exigirPermissaoEspecial, ipDoReq } from './helpers.js';

export function criarRouterEstoque() {
  const router = Router();

  router.get(BANCO_INTER_CONFIG.rotas.estoquePosicao, exigirAlgumaPermissaoEspecial([
    'estoque.posicao.visualizar', 'estoque.movimentacao.registrar',
    'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar',
    'estoque.transferencia.registrar', 'estoque.inventario.gerenciar', 'estoque.relatorios.visualizar',
  ]), async (req, res, next) => {
    try {
      res.json({ ok: true, ...(await listarPosicaoEstoque({
        q: req.query?.q, marca: req.query?.marca, modelo: req.query?.modelo,
        depositoId: req.query?.depositoId, status: req.query?.status,
        situacao: req.query?.situacao, saldoFiltro: req.query?.saldoFiltro,
        pagina: req.query?.pagina, limite: req.query?.limite,
      })) });
    } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.estoqueIndicadores, exigirAlgumaPermissaoEspecial([
    'estoque.posicao.visualizar', 'estoque.movimentacao.registrar', 'estoque.relatorios.visualizar',
  ]), async (_req, res, next) => {
    try { res.json({ ok: true, indicadores: await obterIndicadoresEstoque() }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.estoqueDepositos, exigirAlgumaPermissaoEspecial([
    'cadastros.depositos.acessar', 'cadastros.parametros_estoque.acessar',
    'estoque.posicao.visualizar', 'estoque.movimentacao.registrar', 'estoque.movimentacao.consultar',
    'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar',
    'estoque.transferencia.registrar', 'estoque.inventario.gerenciar', 'estoque.relatorios.visualizar',
    'compras.ordem.criar', 'vendas.reserva.consultar', 'vendas.reserva.criar',
  ]), async (req, res, next) => {
    try { res.json({ ok: true, depositos: await listarDepositos({ incluirInativos: req.query?.ativos !== '1', q: req.query?.q }) }); } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.estoqueDepositos, exigirPermissaoEspecial('cadastros.depositos.acessar'), async (req, res, next) => {
    try { res.status(201).json({ ok: true, deposito: await criarDeposito(req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.estoqueDepositoItem, exigirPermissaoEspecial('cadastros.depositos.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, deposito: await atualizarDeposito(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });
  router.delete(BANCO_INTER_CONFIG.rotas.estoqueDepositoItem, exigirPermissaoEspecial('cadastros.depositos.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await excluirDeposito(req.params.id)) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.estoqueMotivos, exigirAlgumaPermissaoEspecial([
    'cadastros.motivos_estoque.acessar', 'estoque.movimentacao.registrar', 'estoque.movimentacao.consultar',
    'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar', 'estoque.inventario.gerenciar',
  ]), async (req, res, next) => {
    try {
      res.json({ ok: true, motivos: await listarMotivosMovimentacao({ tipo: req.query?.tipo, incluirInativos: req.query?.ativos !== '1', q: req.query?.q }) });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.estoqueMotivos, exigirPermissaoEspecial('cadastros.motivos_estoque.acessar'), async (req, res, next) => {
    try { res.status(201).json({ ok: true, motivo: await criarMotivoMovimentacao(req.body || {}) }); } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.estoqueMotivoItem, exigirPermissaoEspecial('cadastros.motivos_estoque.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, motivo: await atualizarMotivoMovimentacao(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.estoqueParametros, exigirAlgumaPermissaoEspecial([
    'cadastros.parametros_estoque.acessar', 'estoque.posicao.visualizar', 'estoque.relatorios.visualizar',
  ]), async (req, res, next) => {
    try {
      res.json({ ok: true, parametros: await listarParametrosEstoque({ q: req.query?.q, depositoId: req.query?.depositoId, status: req.query?.status }) });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.estoqueParametros, exigirPermissaoEspecial('cadastros.parametros_estoque.acessar'), async (req, res, next) => {
    try { res.status(201).json({ ok: true, parametro: await criarParametroEstoque(req.body || {}) }); } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.estoqueParametroItem, exigirPermissaoEspecial('cadastros.parametros_estoque.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, parametro: await atualizarParametroEstoque(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });
  router.delete(BANCO_INTER_CONFIG.rotas.estoqueParametroItem, exigirPermissaoEspecial('cadastros.parametros_estoque.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await excluirParametroEstoque(req.params.id)) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.estoqueMovimentacoes, exigirPermissaoEspecial('estoque.movimentacao.consultar'), async (req, res, next) => {
    try {
      res.json({ ok: true, ...(await listarMovimentacoesEstoqueGeral({
        pagina: req.query?.pagina, limite: req.query?.limite,
        dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal,
        produtoId: req.query?.produtoId, tipo: req.query?.tipo,
        depositoId: req.query?.depositoId, usuarioId: req.query?.usuarioId,
        motivo: req.query?.motivo, origem: req.query?.origem,
      })) });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.estoqueMovimentacoes, exigirAlgumaPermissaoEspecial([
    'estoque.movimentacao.registrar', 'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar',
  ]), async (req, res, next) => {
    try {
      const tipo = String(req.body?.tipo || '').trim().toUpperCase();
      const mapaPerm = { ENTRADA: 'estoque.entrada.registrar', SAIDA: 'estoque.saida.registrar', AJUSTE: 'estoque.ajuste.registrar' };
      const permEspecifica = mapaPerm[tipo];
      if (permEspecifica && !usuarioTemPermissaoEspecial(req.usuarioAutenticado, permEspecifica) && !usuarioTemPermissaoEspecial(req.usuarioAutenticado, 'estoque.movimentacao.registrar')) {
        return res.status(403).json({ ok: false, error: 'Acesso negado para este tipo de movimentação.' });
      }
      const resultado = await registrarMovimentacaoEstoque(req.body?.produtoId, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetida) await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username,
        acao: 'ESTOQUE_MOVIMENTADO',
        detalhe: `${resultado.movimentacao.tipo} produto=${req.body.produtoId} quantidade=${resultado.movimentacao.quantidade} ${resultado.movimentacao.unidadeMedida}`,
        ip: ipDoReq(req),
      });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.estoqueTransferencias, exigirAlgumaPermissaoEspecial([
    'estoque.transferencia.registrar', 'estoque.movimentacao.registrar',
  ]), async (req, res, next) => {
    try {
      const resultado = await transferirEstoque(req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetida) await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username,
        acao: 'ESTOQUE_TRANSFERIDO', detalhe: `Transferência ${resultado.transferenciaId}`, ip: ipDoReq(req),
      });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.estoqueInventarios, exigirAlgumaPermissaoEspecial(['estoque.inventario.visualizar', 'estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (req, res, next) => {
    try {
      res.json({ ok: true, inventarios: await listarInventarios({
        dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal, usuario: req.query?.usuario,
      }) });
    } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.estoqueInventarioProdutos, exigirAlgumaPermissaoEspecial(['estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (_req, res, next) => {
    try { res.json({ ok: true, produtos: await listarProdutosAtivosParaContagem() }); } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.estoqueInventarios, exigirAlgumaPermissaoEspecial(['estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (req, res, next) => {
    try {
      const resultado = await salvarInventarioTresContagens(req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) {
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username,
          acao: 'INVENTARIO_SALVO', detalhe: `Inventário ${resultado.inventario.codigo} (${resultado.inventario.dataInventario})`, ip: ipDoReq(req),
        });
      }
      res.status(resultado.repetido ? 200 : 201).json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.estoqueInventarioItem, exigirAlgumaPermissaoEspecial(['estoque.inventario.visualizar', 'estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (req, res, next) => {
    try { res.json({ ok: true, inventario: await obterInventario(req.params.id) }); } catch (e) { next(e); }
  });
  router.delete(BANCO_INTER_CONFIG.rotas.estoqueInventarioItem, exigirAlgumaPermissaoEspecial(['estoque.inventario.excluir', 'estoque.inventario.gerenciar']), async (req, res, next) => {
    try {
      const resDel = await excluirInventario(req.params.id);
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username,
        acao: 'INVENTARIO_EXCLUIDO',
        detalhe: `Inventário ${resDel.codigo} (${resDel.dataInventario}, ${resDel.totalItens} item(ns)) excluído`,
        ip: ipDoReq(req),
      });
      res.json({ ok: true, ...resDel });
    } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.estoqueInventarioExportar, exigirAlgumaPermissaoEspecial(['estoque.inventario.visualizar', 'estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (req, res, next) => {
    try {
      const inv = await obterInventario(req.params.id);
      const csv = exportarInventarioCsv(inv);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="inventario-${String(inv.codigo || 'resultado').toLowerCase()}.csv"`);
      res.send(csv);
    } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.estoqueRelatorios, exigirPermissaoEspecial('estoque.relatorios.visualizar'), async (req, res, next) => {
    try {
      const relatorio = await gerarRelatorioEstoque({
        tipo: req.query?.tipo, dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal,
        depositoId: req.query?.depositoId, produtoId: req.query?.produtoId,
        motivo: req.query?.motivo, status: req.query?.status,
      });
      res.json({ ok: true, relatorio });
    } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.estoqueRelatoriosExportar, exigirPermissaoEspecial('estoque.relatorios.visualizar'), async (req, res, next) => {
    try {
      const relatorio = await gerarRelatorioEstoque({
        tipo: req.query?.tipo, dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal,
        depositoId: req.query?.depositoId, produtoId: req.query?.produtoId,
        motivo: req.query?.motivo, status: req.query?.status,
      });
      const csv = exportarRelatorioCsv(relatorio);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="relatorio-estoque-${String(relatorio.tipo || 'geral').toLowerCase()}.csv"`);
      res.send(csv);
    } catch (e) { next(e); }
  });

  return router;
}
