import { registrarHandlerOutbox } from '../core/outbox.js';
import {
  processarEventoPedidoVendaFaturado,
  processarEventoRecebimentoEfetivado,
  processarEventoRecebimentoEstornado,
  processarEventoTituloEstornado,
  processarEventoTituloPago,
} from './fluxoCaixa.js';

let handlersRegistrados = false;

export function registrarHandlersOutboxFinanceiro() {
  if (handlersRegistrados) return;
  registrarHandlerOutbox('TITULO_PAGO', async ({ payload }) => {
    await processarEventoTituloPago(payload);
  });
  registrarHandlerOutbox('TITULO_ESTORNADO', async ({ payload }) => {
    await processarEventoTituloEstornado(payload);
  });
  registrarHandlerOutbox('RECEBIMENTO_EFETIVADO', async ({ payload }) => {
    await processarEventoRecebimentoEfetivado(payload);
  });
  registrarHandlerOutbox('RECEBIMENTO_ESTORNADO', async ({ payload }) => {
    await processarEventoRecebimentoEstornado(payload);
  });
  registrarHandlerOutbox('PEDIDO_VENDA_FATURADO', async ({ payload }) => {
    await processarEventoPedidoVendaFaturado(payload);
  });
  handlersRegistrados = true;
}
