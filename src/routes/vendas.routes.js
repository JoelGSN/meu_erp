import { Router } from 'express';
import { autenticarOperadorPdv, registrarAuditoria } from '../auth/auth.js';
import {
  aprovarOrcamento,
  atualizarOrcamento,
  atualizarPedidoVenda,
  cancelarOrcamento,
  cancelarPedidoVenda,
  confirmarPedidoVenda,
  converterOrcamentoEmPedido,
  criarOrcamento,
  criarPedidoVenda,
  criarReservaDoPedido,
  excluirPedidoVenda,
  exportarRelatorioVendasCsv,
  faturarPedidoVenda,
  finalizarVendaPdv,
  gerarRelatorioVendas,
  liberarReservaDoPedido,
  listarOrcamentos,
  listarHistoricoOrcamentos,
  listarHistoricoPedidos,
  listarPedidosVenda,
  listarReservasDoPedido,
  obterOrcamento,
  obterPedidoVenda,
  reabrirOrcamento,
  obterCaixaPdvAtual,
  abrirCaixaPdv,
  fecharCaixaPdv,
  estornarVendaPdv,
  listarVendasPdv,
} from '../vendas/vendas.js';
import { exigirAlgumaPermissaoEspecial, exigirConfirmacaoSenha, exigirPermissaoEspecial, ipDoReq, obterConfiguracao } from './helpers.js';
import { gerarCobrancaRecebimentoPixComAtualizacaoInteligente } from '../pix/bancoInterPix.js';
import { listarChavesPix } from '../pix/cadastrosPixBancos.js';

export function criarRouterVendas() {
  const router = Router();

  // ===== ORÇAMENTOS DE VENDA =====
  router.get(
    '/api/vendas/orcamentos',
    exigirAlgumaPermissaoEspecial([
      'vendas.orcamento.visualizar',
      'vendas.orcamento.criar',
      'vendas.orcamento.aprovar',
      'vendas.orcamento.reabrir',
      'vendas.orcamento.cancelar',
      'vendas.pedido.criar',
    ]),
    async (req, res, next) => {
      try {
        const orcamentos = await listarOrcamentos({
          q: req.query?.q,
          status: req.query?.status,
          limite: req.query?.limite,
        });
        res.json({ ok: true, orcamentos });
      } catch (e) {
        next(e);
      }
    }
  );

  router.get(
    '/api/vendas/orcamentos-historico',
    exigirAlgumaPermissaoEspecial([
      'vendas.orcamento.visualizar',
      'vendas.orcamento.criar',
      'vendas.orcamento.aprovar',
      'vendas.orcamento.reabrir',
      'vendas.orcamento.cancelar',
      'vendas.pedido.criar',
    ]),
    async (req, res, next) => {
      try {
        const historico = await listarHistoricoOrcamentos({
          orcamentoId: req.query?.orcamentoId || '',
          busca: req.query?.busca || '',
          tipoBusca: req.query?.tipoBusca || '',
        });
        res.json({ ok: true, historico });
      } catch (e) {
        next(e);
      }
    }
  );

  router.get(
    '/api/vendas/orcamentos/:id',
    exigirAlgumaPermissaoEspecial([
      'vendas.orcamento.visualizar',
      'vendas.orcamento.criar',
      'vendas.orcamento.aprovar',
      'vendas.orcamento.reabrir',
      'vendas.orcamento.cancelar',
      'vendas.pedido.criar',
    ]),
    async (req, res, next) => {
      try {
        const orcamento = await obterOrcamento(req.params.id);
        res.json({ ok: true, orcamento });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/orcamentos',
    exigirPermissaoEspecial('vendas.orcamento.criar'),
    async (req, res, next) => {
      try {
        const orcamento = await criarOrcamento(req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'ORCAMENTO_VENDA_CRIADO',
          detalhe: `Orçamento ${orcamento.codigoFormatado} criado`,
          ip: ipDoReq(req),
        });
        res.status(201).json({ ok: true, orcamento });
      } catch (e) {
        next(e);
      }
    }
  );

  router.put(
    '/api/vendas/orcamentos/:id',
    exigirPermissaoEspecial('vendas.orcamento.criar'),
    async (req, res, next) => {
      try {
        const orcamento = await atualizarOrcamento(req.params.id, req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'ORCAMENTO_VENDA_ATUALIZADO',
          detalhe: `Orçamento ${orcamento.codigoFormatado} atualizado`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, orcamento });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/orcamentos/:id/aprovar',
    exigirPermissaoEspecial('vendas.orcamento.aprovar'),
    async (req, res, next) => {
      try {
        const orcamento = await aprovarOrcamento(req.params.id, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'ORCAMENTO_VENDA_APROVADO',
          detalhe: `Orçamento ${orcamento.codigoFormatado} aprovado`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, orcamento });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/orcamentos/:id/reabrir',
    exigirPermissaoEspecial('vendas.orcamento.reabrir'),
    async (req, res, next) => {
      try {
        const orcamento = await reabrirOrcamento(req.params.id, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'ORCAMENTO_VENDA_REABERTO',
          detalhe: `Orçamento ${orcamento.codigoFormatado} reaberto`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, orcamento });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/orcamentos/:id/cancelar',
    exigirPermissaoEspecial('vendas.orcamento.cancelar'),
    async (req, res, next) => {
      try {
        const orcamento = await cancelarOrcamento(
          req.params.id,
          req.body?.justificativa,
          req.usuarioAutenticado
        );
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'ORCAMENTO_VENDA_CANCELADO',
          detalhe: `Orçamento ${orcamento.codigoFormatado} cancelado`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, orcamento });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/orcamentos/:id/converter',
    exigirPermissaoEspecial('vendas.pedido.criar'),
    async (req, res, next) => {
      try {
        const pedido = await converterOrcamentoEmPedido(req.params.id, req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'ORCAMENTO_CONVERTIDO_PEDIDO',
          detalhe: `Orçamento ${pedido.orcamentoCodigoFormatado || ''} convertido em ${pedido.codigoFormatado}`,
          ip: ipDoReq(req),
        });
        res.status(201).json({ ok: true, pedido });
      } catch (e) {
        next(e);
      }
    }
  );

  // ===== PEDIDOS DE VENDA =====
  router.get(
    '/api/vendas/pedidos-historico',
    exigirAlgumaPermissaoEspecial([
      'vendas.pedido.visualizar',
      'vendas.pedido.criar',
      'vendas.pedido.confirmar',
      'vendas.pedido.faturar',
      'vendas.pedido.cancelar',
    ]),
    async (req, res, next) => {
      try {
        const historico = await listarHistoricoPedidos({
          pedidoId: req.query?.pedidoId || '',
          busca: req.query?.busca || '',
          tipoBusca: req.query?.tipoBusca || '',
        });
        res.json({ ok: true, historico });
      } catch (e) {
        next(e);
      }
    }
  );

  router.get(
    '/api/vendas/pedidos',
    exigirAlgumaPermissaoEspecial([
      'vendas.pedido.visualizar',
      'vendas.pedido.criar',
      'vendas.pedido.confirmar',
      'vendas.pedido.faturar',
      'vendas.pedido.cancelar',
    ]),
    async (req, res, next) => {
      try {
        const pedidos = await listarPedidosVenda({
          q: req.query?.q,
          status: req.query?.status,
          limite: req.query?.limite,
        });
        res.json({ ok: true, pedidos });
      } catch (e) {
        next(e);
      }
    }
  );

  router.get(
    '/api/vendas/pedidos/:id',
    exigirAlgumaPermissaoEspecial([
      'vendas.pedido.visualizar',
      'vendas.pedido.criar',
      'vendas.pedido.confirmar',
      'vendas.pedido.faturar',
      'vendas.pedido.cancelar',
    ]),
    async (req, res, next) => {
      try {
        const pedido = await obterPedidoVenda(req.params.id);
        res.json({ ok: true, pedido });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pedidos',
    exigirPermissaoEspecial('vendas.pedido.criar'),
    async (req, res, next) => {
      try {
        const pedido = await criarPedidoVenda(req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'PEDIDO_VENDA_CRIADO',
          detalhe: `Pedido ${pedido.codigoFormatado} criado`,
          ip: ipDoReq(req),
        });
        res.status(201).json({ ok: true, pedido });
      } catch (e) {
        next(e);
      }
    }
  );

  router.put(
    '/api/vendas/pedidos/:id',
    exigirPermissaoEspecial('vendas.pedido.criar'),
    async (req, res, next) => {
      try {
        const pedido = await atualizarPedidoVenda(req.params.id, req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'PEDIDO_VENDA_ATUALIZADO',
          detalhe: `Pedido ${pedido.codigoFormatado} atualizado`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, pedido });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pedidos/:id/confirmar',
    exigirPermissaoEspecial('vendas.pedido.confirmar'),
    async (req, res, next) => {
      try {
        const pedido = await confirmarPedidoVenda(req.params.id, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'PEDIDO_VENDA_CONFIRMADO',
          detalhe: `Pedido ${pedido.codigoFormatado} confirmado`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, pedido });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pedidos/:id/faturar',
    exigirPermissaoEspecial('vendas.pedido.faturar'),
    async (req, res, next) => {
      try {
        const resultado = await faturarPedidoVenda(req.params.id, req.body || {}, req.usuarioAutenticado);
        if (!resultado.repetida) {
          await registrarAuditoria({
            usuarioId: req.usuarioAutenticado.id,
            username: req.usuarioAutenticado.username,
            acao: 'PEDIDO_VENDA_FATURADO',
            detalhe: `Pedido ${resultado.pedido.codigoFormatado} faturado (${resultado.contaReceber.numero})`,
            ip: ipDoReq(req),
          });
        }
        res.json({ ok: true, ...resultado });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pedidos/:id/cancelar',
    exigirPermissaoEspecial('vendas.pedido.cancelar'),
    async (req, res, next) => {
      try {
        const pedido = await cancelarPedidoVenda(
          req.params.id,
          req.body?.justificativa,
          req.usuarioAutenticado
        );
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'PEDIDO_VENDA_CANCELADO',
          detalhe: `Pedido ${pedido.codigoFormatado} cancelado`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, pedido });
      } catch (e) {
        next(e);
      }
    }
  );

  router.delete(
    '/api/vendas/pedidos/:id',
    exigirPermissaoEspecial('vendas.pedido.cancelar'),
    async (req, res, next) => {
      try {
        const excluido = await excluirPedidoVenda(req.params.id);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'PEDIDO_VENDA_EXCLUIDO',
          detalhe: `Pedido ${excluido.codigoFormatado} (${excluido.status}) excluído`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, excluido });
      } catch (e) {
        next(e);
      }
    }
  );

  // ===== RESERVAS DE ESTOQUE DO PEDIDO =====
  router.get(
    '/api/vendas/pedidos/:id/reservas',
    exigirPermissaoEspecial('vendas.reserva.consultar'),
    async (req, res, next) => {
      try {
        const reservas = await listarReservasDoPedido(req.params.id, req.usuarioAutenticado);
        res.json({ ok: true, reservas });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pedidos/:id/reservas',
    exigirPermissaoEspecial('vendas.reserva.criar'),
    async (req, res, next) => {
      try {
        const reserva = await criarReservaDoPedido(req.params.id, req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'RESERVA_ESTOQUE_CRIADA',
          detalhe: `Reserva ${reserva.id} criada para pedido ${req.params.id} (produto=${reserva.produtoId}, qtdMicros=${reserva.quantidadeMicros})`,
          ip: ipDoReq(req),
        });
        res.status(201).json({ ok: true, reserva });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pedidos/:id/reservas/:reservaId/liberar',
    exigirPermissaoEspecial('vendas.reserva.liberar'),
    async (req, res, next) => {
      try {
        const resultado = await liberarReservaDoPedido(
          req.params.id,
          req.params.reservaId,
          req.usuarioAutenticado
        );
        if (!resultado.repetida) {
          await registrarAuditoria({
            usuarioId: req.usuarioAutenticado.id,
            username: req.usuarioAutenticado.username,
            acao: 'RESERVA_ESTOQUE_LIBERADA',
            detalhe: `Reserva ${resultado.reserva.id} liberada no pedido ${req.params.id}`,
            ip: ipDoReq(req),
          });
        }
        res.json({ ok: true, ...resultado });
      } catch (e) {
        next(e);
      }
    }
  );

  // ===== RELATÓRIOS DE VENDAS =====
  router.get(
    '/api/vendas/relatorios',
    exigirPermissaoEspecial('vendas.relatorios.visualizar'),
    async (req, res, next) => {
      try {
        const relatorio = await gerarRelatorioVendas({
          dataInicial: req.query?.dataInicial,
          dataFinal: req.query?.dataFinal,
          clienteId: req.query?.clienteId,
          cliente: req.query?.cliente,
          status: req.query?.status,
          situacaoFaturamento: req.query?.situacaoFaturamento,
          origemVenda: req.query?.origemVenda,
          limite: req.query?.limite,
        });
        res.json({ ok: true, ...relatorio });
      } catch (e) {
        next(e);
      }
    }
  );

  router.get(
    '/api/vendas/relatorios/exportar',
    exigirPermissaoEspecial('vendas.relatorios.exportar'),
    async (req, res, next) => {
      try {
        const relatorio = await gerarRelatorioVendas({
          dataInicial: req.query?.dataInicial,
          dataFinal: req.query?.dataFinal,
          clienteId: req.query?.clienteId,
          cliente: req.query?.cliente,
          status: req.query?.status,
          situacaoFaturamento: req.query?.situacaoFaturamento,
          origemVenda: req.query?.origemVenda,
          limite: req.query?.limite,
        });
        const csv = exportarRelatorioVendasCsv(relatorio);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="relatorio-vendas.csv"');
        res.send(csv);
      } catch (e) {
        next(e);
      }
    }
  );

  router.get(
    '/api/vendas/pdv/caixa',
    exigirPermissaoEspecial('vendas.pdv.operar'),
    async (_req, res, next) => {
      try {
        res.json({ ok: true, ...(await obterCaixaPdvAtual()) });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pdv/caixa/abrir',
    exigirPermissaoEspecial('vendas.pdv.operar'),
    async (req, res, next) => {
      try {
        const caixa = await abrirCaixaPdv(req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'PDV_CAIXA_ABERTO',
          detalhe: `Caixa PDV aberto com troco R$ ${(Number(caixa.valorAberturaCentavos || 0) / 100).toFixed(2)}`,
          ip: ipDoReq(req),
        });
        res.status(201).json({ ok: true, caixa });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pdv/caixa/fechar',
    exigirPermissaoEspecial('vendas.pdv.operar'),
    async (req, res, next) => {
      try {
        const caixa = await fecharCaixaPdv(req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'PDV_CAIXA_FECHADO',
          detalhe: `Caixa PDV fechado (Esperado: R$ ${(Number(caixa.saldoEsperadoDinheiroCentavos || 0) / 100).toFixed(2)} | Contado: R$ ${(Number(caixa.valorInformadoDinheiroCentavos || 0) / 100).toFixed(2)})`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, caixa });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pdv/validar-estorno',
    exigirPermissaoEspecial('vendas.pdv.estornar'),
    async (req, res) => {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para acessar o estorno de vendas.')) return;
      res.json({ ok: true });
    }
  );

  router.get(
    '/api/vendas/pdv/ultimas',
    exigirPermissaoEspecial('vendas.pdv.estornar'),
    async (req, res, next) => {
      try {
        const pedidos = await listarVendasPdv({ limite: req.query?.limite || 50 });
        res.json({ ok: true, pedidos });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pdv/estornar/:id',
    exigirPermissaoEspecial('vendas.pdv.estornar'),
    async (req, res, next) => {
      try {
        const r = await estornarVendaPdv(req.params.id, req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'VENDA_PDV_ESTORNADA',
          detalhe: `Venda PDV ${r.pedido?.codigoFormatado || req.params.id} estornada`,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, ...r });
      } catch (e) {
        next(e);
      }
    }
  );

  router.get(
    '/api/vendas/pdv/pix/chaves',
    exigirPermissaoEspecial('vendas.pdv.operar'),
    async (_req, res, next) => {
      try {
        res.json({ ok: true, chaves: await listarChavesPix() });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pdv/pix/gerar',
    exigirPermissaoEspecial('vendas.pdv.operar'),
    async (req, res, next) => {
      try {
        const { valor, descricao, cobrarDe, bancoId, chavePixId } = req.body || {};
        if (!String(bancoId || '').trim()) {
          return res.status(400).json({ ok: false, error: 'Selecione um banco cadastrado para gerar o QR Code.' });
        }
        if (!String(chavePixId || '').trim()) {
          return res.status(400).json({ ok: false, error: 'Selecione uma chave Pix cadastrada para gerar o QR Code.' });
        }
        const cobrarDeLimpo = String(cobrarDe || 'Cliente genérico').trim().slice(0, 120);
        const modoPluggy = (await obterConfiguracao('pix_pluggy_ativo', '0')) === '1';
        const resultado = await gerarCobrancaRecebimentoPixComAtualizacaoInteligente({
          valor,
          descricao,
          cobrarDe: cobrarDeLimpo,
          bancoId,
          chavePixId,
          modoPluggy,
        });
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado?.id,
          username: req.usuarioAutenticado?.username,
          acao: 'PDV_PIX_COBRANCA_CRIADA',
          detalhe: `Cobrança Pix PDV criada (${modoPluggy ? 'Pluggy' : 'Offline/local'})`,
          ip: ipDoReq(req),
        });
        res.status(201).json({ ok: true, cobranca: resultado.cobranca });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pdv/operador',
    exigirPermissaoEspecial('vendas.pdv.operar'),
    async (req, res, next) => {
      try {
        const r = await autenticarOperadorPdv({
          username: req.body?.username,
          senha: req.body?.senha,
          ip: ipDoReq(req),
        });
        res.json({ ok: true, ...r });
      } catch (e) {
        next(e);
      }
    }
  );

  router.post(
    '/api/vendas/pdv/finalizar',
    exigirPermissaoEspecial('vendas.pdv.operar'),
    async (req, res, next) => {
      try {
        const resultado = await finalizarVendaPdv(req.body || {}, req.usuarioAutenticado);
        await registrarAuditoria({
          usuarioId: req.usuarioAutenticado.id,
          username: req.usuarioAutenticado.username,
          acao: 'VENDA_PDV_FINALIZADA',
          detalhe: `PDV ${resultado.pedido?.codigoFormatado || ''} finalizado`,
          ip: ipDoReq(req),
        });
        res.status(resultado.repetida ? 200 : 201).json({ ok: true, ...resultado });
      } catch (e) {
        next(e);
      }
    }
  );

  return router;
}
