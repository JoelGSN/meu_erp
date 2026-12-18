import { chromium } from 'playwright-core';
import { resolverConfigNavegador } from './configNavegador.js';

/**
 * Inicializa uma instância isolada do navegador (perfil temporário efêmero),
 * cria contexto e página limpos e garante encerramento seguro em qualquer cenário.
 */
export async function iniciarNavegadorE2E({ headless = true } = {}) {
  const { navegador, executablePath } = resolverConfigNavegador();

  let browser = null;
  let context = null;
  let page = null;

  async function encerrar() {
    if (page) {
      await page.close().catch(() => {});
      page = null;
    }
    if (context) {
      await context.close().catch(() => {});
      context = null;
    }
    if (browser) {
      await browser.close().catch(() => {});
      browser = null;
    }
  }

  try {
    browser = await chromium.launch({
      executablePath,
      headless,
      args: ['--no-sandbox', '--disable-gpu'],
    });
    context = await browser.newContext();
    page = await context.newPage();

    return {
      navegador,
      executablePath,
      versao: browser.version(),
      browser,
      context,
      page,
      encerrar,
    };
  } catch (err) {
    await encerrar();
    throw new Error(`Falha ao inicializar navegador E2E (${navegador} em ${executablePath}): ${err.message}`);
  }
}
