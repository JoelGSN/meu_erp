import { Router } from 'express';
import { registrarAuditoria, usuarioTemPermissaoEspecial } from '../auth/auth.js';
import { BANCO_INTER_CONFIG } from '../config/bancoInterConfig.js';
import { obterDashboardPorUsuario } from '../core/dashboard.js';
import {
  listarCentrosCusto, listarFornecedoresCompras, listarCondicoesPagamento,
  listarCategoriasDespesa, criarCategoriaDespesa, atualizarCategoriaDespesa,
} from '../compras/compras.js';
import { listarCategoriasProdutos } from '../cadastros/produtos.js';
import { listarGruposCaixa } from '../cadastros/gruposCaixa.js';
import { listarTiposDocumento } from '../cadastros/tiposDocumento.js';
import {
  listarContasPagar, obterContaPagar, criarContaPagar, editarDadosContaPagar, conferirContaPagar,
  registrarPagamento, registrarPagamentoEmLote, estornarPagamento, cancelarContaPagar,
  listarRelatorioContasPagar, exportarRelatorioContasPagarCsv, listarOrdensParaReconhecimento,
  listarRecebimentosPendentesNF, gerarDespesasRecorrentesMes,
} from '../financeiro/contasPagar.js';
import {
  listarContasReceber, obterContaReceber, criarContaReceber,
  registrarRecebimento, estornarRecebimento, cancelarContaReceber, definirNotaFiscalContaReceber,
  listarRelatorioContasReceber, exportarRelatorioContasReceberCsv,
  listarDivergenciasPix, reprocessarDivergenciaPix,
} from '../financeiro/contasReceber.js';
import {
  listarContasBancariasComSaldo, definirSaldoInicialBanco,
  listarMovimentacoesBancarias, registrarMovimentacaoBancariaManual,
  transferirEntreContasBancarias, editarMovimentacaoBancaria,
  excluirMovimentacaoBancaria, excluirTransferenciaBancaria,
} from '../financeiro/bancosMovimentacoes.js';
import { obterFluxoCaixa } from '../financeiro/fluxoCaixa.js';
import {
  gerarSpedGerencial, exportarSpedGerencialTxt, exportarSpedGerencialCsv,
  listarFechamentosFiscais, fecharPeriodoFiscal, reabrirPeriodoFiscal,
  consultarDocumentoFiscal,
} from '../fiscal/spedFiscal.js';
import { gerarDreGerencial, exportarDreGerencialCsv, exportarDrePowerBiCsv } from '../fiscal/dreGerencial.js';
import { exigirAlgumaPermissaoEspecial, exigirConfirmacaoSenha, exigirPermissaoEspecial, ipDoReq } from './helpers.js';

export function criarRouterFinanceiroFiscal() {
  const router = Router();

  router.get('/api/dashboard', async (req, res, next) => {
    try {
      res.json({ ok: true, ...(await obterDashboardPorUsuario(req.usuarioAutenticado)) });
    } catch (e) { next(e); }
  });

  router.get('/api/financeiro/contas-pagar/referencias', exigirAlgumaPermissaoEspecial([
    'fiscal.nf.lancar', 'financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar', 'financeiro.contas_pagar.conferir',
  ]), async (_req, res, next) => {
    try {
      res.json({
        ok: true,
        centros: await listarCentrosCusto(),
        categorias: await listarCategoriasDespesa(),
        categoriasProdutos: await listarCategoriasProdutos({ incluirInativas: false }),
        gruposCaixa: await listarGruposCaixa(),
        fornecedores: await listarFornecedoresCompras({}),
        condicoesPagamento: await listarCondicoesPagamento({ status: 'ATIVA' }),
        tiposDocumento: await listarTiposDocumento({ ativos: true }),
        formasPagamento: ['PIX', 'TRANSFERENCIA', 'BOLETO', 'CARTAO', 'DINHEIRO', 'DEBITO_AUTOMATICO', 'OUTRO'],
      });
    } catch (e) { next(e); }
  });

  router.get('/api/financeiro/contas-pagar/ordens-documentadas', exigirAlgumaPermissaoEspecial([
    'fiscal.nf.lancar', 'financeiro.contas_pagar.criar', 'financeiro.contas_pagar.conferir',
  ]), async (_req, res, next) => {
    try { res.json({ ok: true, ordens: await listarOrdensParaReconhecimento() }); } catch (e) { next(e); }
  });

  router.get('/api/financeiro/contas-pagar/recebimentos-pendentes', exigirAlgumaPermissaoEspecial([
    'fiscal.nf.lancar', 'financeiro.contas_pagar.criar', 'financeiro.contas_pagar.conferir', 'financeiro.contas_pagar.visualizar',
  ]), async (_req, res, next) => {
    try { res.json({ ok: true, recebimentos: await listarRecebimentosPendentesNF() }); } catch (e) { next(e); }
  });

  router.get('/api/fiscal/notas-fiscais', exigirAlgumaPermissaoEspecial([
    'fiscal.nf.lancar', 'financeiro.contas_pagar.conferir', 'financeiro.contas_pagar.visualizar',
  ]), async (req, res, next) => {
    try { res.json({ ok: true, ...(await listarContasPagar({ ...(req.query || {}), origem: 'ORDEM_DE_COMPRA' })) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.comprasCategoriasDespesa, exigirAlgumaPermissaoEspecial([
    'financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar', 'cadastros.categorias_despesa.acessar',
  ]), async (req, res, next) => {
    try { res.json({ ok: true, categorias: await listarCategoriasDespesa({ incluirInativas: req.query?.incluirInativas === '1' }) }); } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.comprasCategoriasDespesa, exigirAlgumaPermissaoEspecial(['cadastros.categorias_despesa.acessar']), async (req, res, next) => {
    try { res.status(201).json({ ok: true, categoria: await criarCategoriaDespesa(req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
  });
  router.put('/api/cadastros/categorias-despesa/:id', exigirPermissaoEspecial('cadastros.categorias_despesa.acessar'), async (req, res, next) => {
    try { res.json({ ok: true, categoria: await atualizarCategoriaDespesa(req.params.id, req.body || {}) }); } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.contasPagar, exigirPermissaoEspecial('financeiro.contas_pagar.visualizar'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await listarContasPagar(req.query || {})) }); } catch (e) { next(e); }
  });
  router.get('/api/financeiro/contas-pagar/relatorios', exigirPermissaoEspecial('financeiro.contas_pagar.relatorios'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await listarRelatorioContasPagar(req.query || {})) }); } catch (e) { next(e); }
  });
  router.get('/api/financeiro/contas-pagar/relatorios/exportar', exigirPermissaoEspecial('financeiro.contas_pagar.exportar'), async (req, res, next) => {
    try {
      const rel = await listarRelatorioContasPagar(req.query || {});
      const csv = exportarRelatorioContasPagarCsv(rel);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="relatorio-contas-pagar-${String(rel.tipo || 'geral').toLowerCase()}.csv"`);
      res.send(csv);
    } catch (e) { next(e); }
  });
  router.post('/api/financeiro/contas-pagar/gerar-recorrencia', exigirPermissaoEspecial('financeiro.contas_pagar.criar'), async (req, res, next) => {
    try {
      const resultado = await gerarDespesasRecorrentesMes(req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_PAGAR_RECORRENCIA', detalhe: `Geradas ${resultado.geradas} despesa(s) recorrente(s) para ${resultado.competencia}`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  router.post('/api/financeiro/contas-pagar/pagamentos-lote', exigirPermissaoEspecial('financeiro.contas_pagar.pagar'), async (req, res, next) => {
    try {
      const resultado = await registrarPagamentoEmLote(req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_PAGAR_PAGAMENTO_LOTE', detalhe: `Pagamento em lote de ${resultado.quantidade} parcela(s)`, ip: ipDoReq(req) });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.contasPagar, exigirAlgumaPermissaoEspecial([
    'financeiro.contas_pagar.criar', 'financeiro.contas_pagar.conferir', 'fiscal.nf.lancar',
  ]), async (req, res, next) => {
    try {
      const origemReq = String(req.body?.origem || 'MANUAL').toUpperCase();
      const temCriarFin = usuarioTemPermissaoEspecial(req.usuarioAutenticado, 'financeiro.contas_pagar.criar');
      const temConferir = usuarioTemPermissaoEspecial(req.usuarioAutenticado, 'financeiro.contas_pagar.conferir');
      if (origemReq === 'MANUAL' && !temCriarFin) return res.status(403).json({ ok: false, error: 'Acesso negado para lançamentos manuais.' });
      if (origemReq === 'ORDEM_DE_COMPRA' && !temCriarFin && !temConferir && !usuarioTemPermissaoEspecial(req.usuarioAutenticado, 'fiscal.nf.lancar')) {
        return res.status(403).json({ ok: false, error: 'Acesso negado para lançamento de NF.' });
      }
      const conta = await criarContaPagar(req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_PAGAR_TITULO_CRIADO', detalhe: `Título ${conta.numero} criado (${conta.origem})`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, conta });
    } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.contasPagarItem, exigirPermissaoEspecial('financeiro.contas_pagar.visualizar'), async (req, res, next) => {
    try { res.json({ ok: true, conta: await obterContaPagar(req.params.id) }); } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.contasPagarItem, exigirPermissaoEspecial('financeiro.contas_pagar.editar'), async (req, res, next) => {
    try {
      const conta = await editarDadosContaPagar(req.params.id, req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_PAGAR_TITULO_EDITADO', detalhe: `Título ${conta.numero} atualizado`, ip: ipDoReq(req) });
      res.json({ ok: true, conta });
    } catch (e) { next(e); }
  });
  router.post('/api/financeiro/contas-pagar/:id/conferir', exigirPermissaoEspecial('financeiro.contas_pagar.conferir'), async (req, res, next) => {
    try {
      const conta = await conferirContaPagar(req.params.id, req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_PAGAR_CONFERIDO', detalhe: `Título ${conta.numero} conferido`, ip: ipDoReq(req) });
      res.json({ ok: true, conta });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.contasPagarPagamento, exigirPermissaoEspecial('financeiro.contas_pagar.pagar'), async (req, res, next) => {
    try {
      const resultado = await registrarPagamento(req.params.id, req.params.parcelaId, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_PAGAR_PAGAMENTO', detalhe: `Pagamento registrado no título ${req.params.id}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.contasPagarEstorno, exigirPermissaoEspecial('financeiro.contas_pagar.estornar'), async (req, res, next) => {
    try {
      const resultado = await estornarPagamento(req.params.id, req.params.pagamentoId, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_PAGAR_ESTORNO', detalhe: `Estorno registrado no título ${req.params.id}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.contasPagarCancelamento, exigirPermissaoEspecial('financeiro.contas_pagar.cancelar'), async (req, res, next) => {
    try {
      const conta = await cancelarContaPagar(req.params.id, req.body?.justificativa, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_PAGAR_CANCELADO', detalhe: `Título ${conta.numero} cancelado`, ip: ipDoReq(req) });
      res.json({ ok: true, conta });
    } catch (e) { next(e); }
  });

  // ===== CONTAS A RECEBER =====
  router.get('/api/financeiro/contas-receber', exigirPermissaoEspecial('financeiro.contas_receber.visualizar'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await listarContasReceber(req.query || {})) }); } catch (e) { next(e); }
  });
  router.get('/api/financeiro/contas-receber/relatorios', exigirPermissaoEspecial('financeiro.contas_receber.relatorios'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await listarRelatorioContasReceber(req.query || {})) }); } catch (e) { next(e); }
  });
  router.get('/api/financeiro/contas-receber/relatorios/exportar', exigirPermissaoEspecial('financeiro.contas_receber.relatorios'), async (req, res, next) => {
    try {
      const rel = await listarRelatorioContasReceber(req.query || {});
      const csv = exportarRelatorioContasReceberCsv(rel);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="relatorio-contas-receber-${String(rel.tipo || 'geral').toLowerCase()}.csv"`);
      res.send(csv);
    } catch (e) { next(e); }
  });
  router.post('/api/financeiro/contas-receber', exigirPermissaoEspecial('financeiro.contas_receber.criar'), async (req, res, next) => {
    try {
      const conta = await criarContaReceber(req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_RECEBER_TITULO_CRIADO', detalhe: `Título ${conta.numero} criado`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, conta });
    } catch (e) { next(e); }
  });
  router.get('/api/financeiro/contas-receber/:id', exigirPermissaoEspecial('financeiro.contas_receber.visualizar'), async (req, res, next) => {
    try { res.json({ ok: true, conta: await obterContaReceber(req.params.id) }); } catch (e) { next(e); }
  });
  router.post('/api/financeiro/contas-receber/:id/parcelas/:parcelaId/receber', exigirPermissaoEspecial('financeiro.contas_receber.receber'), async (req, res, next) => {
    try {
      const resultado = await registrarRecebimento(req.params.id, req.params.parcelaId, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_RECEBER_RECEBIMENTO', detalhe: `Recebimento no título ${req.params.id}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.post('/api/financeiro/contas-receber/:id/recebimentos/:recebimentoId/estorno', exigirPermissaoEspecial('financeiro.contas_receber.estornar'), async (req, res, next) => {
    try {
      const resultado = await estornarRecebimento(req.params.id, req.params.recebimentoId, req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_RECEBER_ESTORNO', detalhe: `Estorno no título ${req.params.id}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.post('/api/financeiro/contas-receber/:id/cancelar', exigirPermissaoEspecial('financeiro.contas_receber.cancelar'), async (req, res, next) => {
    try {
      const conta = await cancelarContaReceber(req.params.id, req.body?.justificativa, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_RECEBER_CANCELADO', detalhe: `Título ${conta.numero} cancelado`, ip: ipDoReq(req) });
      res.json({ ok: true, conta });
    } catch (e) { next(e); }
  });
  router.put('/api/financeiro/contas-receber/:id/nota-fiscal', exigirPermissaoEspecial('financeiro.contas_receber.criar'), async (req, res, next) => {
    try {
      const conta = await definirNotaFiscalContaReceber(req.params.id, req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'CONTAS_RECEBER_NF_DEFINIDA', detalhe: `Título ${conta.numero} NF ${conta.numero_nf || '(removida)'}`, ip: ipDoReq(req) });
      res.json({ ok: true, conta });
    } catch (e) { next(e); }
  });

  // ===== CONTAS BANCÁRIAS, MOVIMENTAÇÕES E TRANSFERÊNCIAS =====
  router.get('/api/financeiro/bancos/saldos', exigirPermissaoEspecial('financeiro.bancos.movimentacoes.visualizar'), async (_req, res, next) => {
    try { res.json({ ok: true, contas: await listarContasBancariasComSaldo() }); } catch (e) { next(e); }
  });
  router.put('/api/financeiro/bancos/:id/saldo-inicial', exigirPermissaoEspecial('financeiro.bancos.movimentacoes.criar'), async (req, res, next) => {
    try {
      const conta = await definirSaldoInicialBanco(req.params.id, req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_SALDO_INICIAL', detalhe: `Saldo inicial atualizado para ${conta.nome}`, ip: ipDoReq(req) });
      res.json({ ok: true, conta });
    } catch (e) { next(e); }
  });
  router.get('/api/financeiro/bancos/movimentacoes', exigirPermissaoEspecial('financeiro.bancos.movimentacoes.visualizar'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await listarMovimentacoesBancarias(req.query || {})) }); } catch (e) { next(e); }
  });
  router.post('/api/financeiro/bancos/movimentacoes', exigirPermissaoEspecial('financeiro.bancos.movimentacoes.criar'), async (req, res, next) => {
    try {
      const resultado = await registrarMovimentacaoBancariaManual(req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_MOVIMENTACAO_MANUAL', detalhe: `Movimentação ${resultado.movimentacaoId} registrada`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.put('/api/financeiro/bancos/movimentacoes/:id', exigirPermissaoEspecial('financeiro.bancos.movimentacoes.criar'), async (req, res, next) => {
    try {
      const movimentacao = await editarMovimentacaoBancaria(req.params.id, req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_MOVIMENTACAO_EDITADA', detalhe: `Movimentação ${req.params.id} editada`, ip: ipDoReq(req) });
      res.json({ ok: true, movimentacao });
    } catch (e) { next(e); }
  });
  router.delete('/api/financeiro/bancos/movimentacoes/:id', exigirPermissaoEspecial('financeiro.bancos.movimentacoes.criar'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para excluir a movimentação bancária.')) return;
      const r = await excluirMovimentacaoBancaria(req.params.id, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_MOVIMENTACAO_EXCLUIDA', detalhe: `Movimentação ${req.params.id} estornada/excluída`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (e) { next(e); }
  });
  router.delete('/api/financeiro/bancos/transferencias/:id', exigirPermissaoEspecial('financeiro.bancos.transferencia'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para excluir a transferência entre contas.')) return;
      const r = await excluirTransferenciaBancaria(req.params.id, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_TRANSFERENCIA_EXCLUIDA', detalhe: `Transferência ${req.params.id} estornada/excluída`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (e) { next(e); }
  });
  router.post('/api/financeiro/bancos/transferencias', exigirPermissaoEspecial('financeiro.bancos.transferencia'), async (req, res, next) => {
    try {
      const resultado = await transferirEntreContasBancarias(req.body || {}, req.usuarioAutenticado);
      if (!resultado.repetido) await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_TRANSFERENCIA_INTERNA', detalhe: `Transferência ${resultado.transferenciaId} realizada`, ip: ipDoReq(req) });
      res.status(201).json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });
  router.put('/api/financeiro/bancos/movimentacoes/:id', exigirPermissaoEspecial('financeiro.bancos.movimentacoes.criar'), async (req, res, next) => {
    try {
      const movimentacao = await editarMovimentacaoBancaria(req.params.id, req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_MOVIMENTACAO_EDITADA', detalhe: `Movimentação ${req.params.id} editada`, ip: ipDoReq(req) });
      res.json({ ok: true, movimentacao });
    } catch (e) { next(e); }
  });
  router.delete('/api/financeiro/bancos/movimentacoes/:id', exigirPermissaoEspecial('financeiro.bancos.movimentacoes.criar'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para excluir a movimentação bancária.')) return;
      const r = await excluirMovimentacaoBancaria(req.params.id, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_MOVIMENTACAO_EXCLUIDA', detalhe: `Movimentação ${req.params.id} estornada/excluída`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (e) { next(e); }
  });
  router.delete('/api/financeiro/bancos/transferencias/:id', exigirPermissaoEspecial('financeiro.bancos.transferencia'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para excluir a transferência entre contas.')) return;
      const r = await excluirTransferenciaBancaria(req.params.id, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'BANCO_TRANSFERENCIA_EXCLUIDA', detalhe: `Transferência ${req.params.id} estornada/excluída`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (e) { next(e); }
  });

  // ===== FLUXO DE CAIXA =====
  router.get('/api/financeiro/fluxo-caixa', exigirPermissaoEspecial('financeiro.fluxo_caixa.visualizar'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await obterFluxoCaixa(req.query || {})) }); } catch (e) { next(e); }
  });

  // ===== DIVERGÊNCIAS PIX =====
  router.get('/api/financeiro/pix/divergencias', exigirPermissaoEspecial('financeiro.contas_receber.visualizar'), async (req, res, next) => {
    try { res.json({ ok: true, ...(await listarDivergenciasPix(req.query || {})) }); } catch (e) { next(e); }
  });
  router.post('/api/financeiro/pix/divergencias/:id/reprocessar', exigirPermissaoEspecial('financeiro.contas_receber.receber'), async (req, res, next) => {
    try {
      const r = await reprocessarDivergenciaPix(req.params.id, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'PIX_DIVERGENCIA_REPROCESSADA', detalhe: `Divergência ${req.params.id} reprocessada`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (e) { next(e); }
  });

  // ===== FISCAL: SPED GERENCIAL E FECHAMENTO DE PERÍODO =====
  router.get('/api/fiscal/sped-gerencial', exigirAlgumaPermissaoEspecial(['fiscal.sped.visualizar', 'fiscal.nf.lancar']), async (req, res, next) => {
    try { res.json({ ok: true, ...(await gerarSpedGerencial(req.query || {})) }); } catch (e) { next(e); }
  });
  router.get('/api/fiscal/sped-gerencial/exportar-txt', exigirAlgumaPermissaoEspecial(['fiscal.sped.visualizar', 'fiscal.nf.lancar']), async (req, res, next) => {
    try {
      const rel = await gerarSpedGerencial(req.query || {});
      const txt = exportarSpedGerencialTxt(rel);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="sped-gerencial-${rel.periodo?.competencia || 'periodo'}.txt"`);
      res.send(txt);
    } catch (e) { next(e); }
  });
  router.get('/api/fiscal/sped-gerencial/exportar-csv', exigirAlgumaPermissaoEspecial(['fiscal.sped.visualizar', 'fiscal.nf.lancar']), async (req, res, next) => {
    try {
      const rel = await gerarSpedGerencial(req.query || {});
      const csv = exportarSpedGerencialCsv(rel);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="sped-gerencial-${rel.periodo?.competencia || 'periodo'}.csv"`);
      res.send(csv);
    } catch (e) { next(e); }
  });
  router.get('/api/fiscal/fechamentos', exigirAlgumaPermissaoEspecial(['fiscal.fechamento.gerenciar', 'fiscal.sped.visualizar', 'fiscal.nf.lancar']), async (_req, res, next) => {
    try { res.json({ ok: true, ...(await listarFechamentosFiscais()) }); } catch (e) { next(e); }
  });
  router.post('/api/fiscal/fechamentos/fechar', exigirPermissaoEspecial('fiscal.fechamento.gerenciar'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para fechar o período fiscal.')) return;
      const r = await fecharPeriodoFiscal(req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'FISCAL_PERIODO_FECHADO', detalhe: `Período ${r.competencia} fechado`, ip: ipDoReq(req) });
      res.json({ ok: true, fechamento: r });
    } catch (e) { next(e); }
  });
  router.post('/api/fiscal/fechamentos/reabrir', exigirPermissaoEspecial('fiscal.fechamento.gerenciar'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para reabrir o período fiscal.')) return;
      const r = await reabrirPeriodoFiscal(req.body || {}, req.usuarioAutenticado);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'FISCAL_PERIODO_REABERTO', detalhe: `Período ${r.competencia} reaberto`, ip: ipDoReq(req) });
      res.json({ ok: true, fechamento: r });
    } catch (e) { next(e); }
  });

  router.get('/api/fiscal/consulta-documento', exigirAlgumaPermissaoEspecial(['fiscal.sped.visualizar', 'fiscal.nf.lancar', 'fiscal.fechamento.gerenciar']), async (req, res, next) => {
    try {
      res.json({ ok: true, ...(await consultarDocumentoFiscal(req.query?.termo || req.query?.documento || '')) });
    } catch (e) { next(e); }
  });
  router.get('/api/fiscal/dre-gerencial', exigirAlgumaPermissaoEspecial(['fiscal.sped.visualizar', 'fiscal.nf.lancar', 'financeiro.fluxo_caixa.visualizar']), async (req, res, next) => {
    try { res.json({ ok: true, ...(await gerarDreGerencial(req.query || {})) }); } catch (e) { next(e); }
  });
  router.get('/api/fiscal/dre-gerencial/exportar-csv', exigirAlgumaPermissaoEspecial(['fiscal.sped.visualizar', 'fiscal.nf.lancar', 'financeiro.fluxo_caixa.visualizar']), async (req, res, next) => {
    try {
      const dre = await gerarDreGerencial(req.query || {});
      const csv = exportarDreGerencialCsv(dre, req.query?.regime);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="dre-gerencial-${dre.periodo?.competencia || 'periodo'}.csv"`);
      res.send(csv);
    } catch (e) { next(e); }
  });

  router.get('/api/fiscal/dre-gerencial/exportar-powerbi-csv', exigirAlgumaPermissaoEspecial(['fiscal.sped.visualizar', 'fiscal.nf.lancar', 'financeiro.fluxo_caixa.visualizar']), async (req, res, next) => {
    try {
      const csv = await exportarDrePowerBiCsv(req.query || {});
      const comp = String(req.query?.competencia || 'periodo').replace(/[^0-9-]/g, '') || 'periodo';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="dre-powerbi-${comp}.csv"`);
      res.send(csv);
    } catch (e) { next(e); }
  });

  return router;
}
