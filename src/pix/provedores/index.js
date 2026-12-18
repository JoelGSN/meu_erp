import { pluggyAdapter } from './pluggyAdapter.js';
import { mercadoPagoAdapter } from './mercadoPagoAdapter.js';
import { caixaAdapter } from './caixaAdapter.js';

const ADAPTERS = new Map([
  ['pluggy', pluggyAdapter],
  ['mercadopago', mercadoPagoAdapter],
  ['caixa', caixaAdapter],
]);

export function normalizarProvedorBanco(valor) {
  const p = String(valor || 'pluggy').trim().toLowerCase();
  if (!ADAPTERS.has(p)) {
    const e = new Error('Provedor inválido. Use "pluggy", "mercadopago" ou "caixa".');
    e.status = 400;
    throw e;
  }
  return p;
}

export function obterAdapterProvedor(provedor) {
  const chave = normalizarProvedorBanco(provedor);
  return ADAPTERS.get(chave);
}
