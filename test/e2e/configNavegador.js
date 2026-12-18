import fs from 'node:fs';
import path from 'node:path';

const CANDIDATOS_NAVEGADOR = {
  chrome: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
  edge: [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
};

/**
 * Resolve o executável do navegador (Chrome ou Edge já instalado) via variáveis de ambiente.
 * Variáveis suportadas:
 * - ERP_E2E_BROWSER_PATH: caminho explícito do executável.
 * - ERP_E2E_BROWSER: 'chrome' (padrão) ou 'edge'.
 */
export function resolverConfigNavegador(env = process.env) {
  const caminhoExplicito = String(env.ERP_E2E_BROWSER_PATH || '').trim();
  if (caminhoExplicito) {
    const resolvido = path.resolve(caminhoExplicito);
    if (!fs.existsSync(resolvido)) {
      throw new Error(`Executável do navegador configurado em ERP_E2E_BROWSER_PATH não encontrado: ${resolvido}`);
    }
    const nome = resolvido.toLowerCase().includes('msedge') ? 'edge' : 'chrome';
    return { navegador: nome, executablePath: resolvido };
  }

  const preferencia = String(env.ERP_E2E_BROWSER || 'chrome').trim().toLowerCase();
  const ordem = preferencia === 'edge' ? ['edge', 'chrome'] : ['chrome', 'edge'];

  for (const tipo of ordem) {
    for (const candidato of CANDIDATOS_NAVEGADOR[tipo]) {
      if (fs.existsSync(candidato)) {
        return { navegador: tipo, executablePath: candidato };
      }
    }
  }

  throw new Error('Nenhum navegador compatível (Google Chrome ou Microsoft Edge) foi encontrado no sistema.');
}
