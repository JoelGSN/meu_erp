import { Router } from 'express';
import { registrarAuditoria } from '../auth/auth.js';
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
  faturarPedidoVenda,
  liberarReservaDoPedido,
  listarOrcamentos,
  listarPedidosVenda,
  listarReservasDoPedido,
  obterOrcamento,
  obterPedidoVenda,
  reabrirOrcamento,
} from '../vendas/vendas.js';
import { exigirAlgumaPermissaoEspecial, exigirPermissaoEspecial, ipDoReq } from './helpers.js';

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

  return router;
}
