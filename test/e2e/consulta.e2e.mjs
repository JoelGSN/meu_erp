import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { iniciarNavegadorE2E } from './navegadorHelper.js';
import { iniciarServidorIsolado } from './servidorIsolado.js';
import {
  abrirContasReceberAutenticado,
  cadastrarELogarDono,
  criarTituloE2E,
} from './massaContasReceber.js';

let srv;
let nav;
let db;
let dono;
let tituloA;
let tituloB;

before(async () => {
  srv = await iniciarServidorIsolado();
  db = await import('../../src/core/db.js');
  dono = await cadastrarELogarDono(srv.baseUrl, 'dono_cons_e2e');

  tituloA = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Alfa Comércio E2E',
    descricao: 'Consultoria Alfa E2E',
    origem: 'MANUAL',
    valorOriginal: '150.00',
    dataEmissao: '2026-12-01',
    primeiroVencimento: '2026-12-20',
  });
  tituloB = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Beta Serviços E2E',
    descricao: 'Licença Beta E2E',
    origem: 'OUTRA_ORIGEM',
    valorOriginal: '250.00',
    dataEmissao: '2026-12-02',
    primeiroVencimento: '2026-12-25',
  });

  nav = await iniciarNavegadorE2E({ headless: true });
});

after(async () => {
  if (nav) await nav.encerrar();
  if (srv) await srv.encerrar();
});

test('CONSULTA-01 e CONSULTA-02: listagem, indicadores e detalhamento conferem com SQLite temporário', async () => {
  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);
    await page.waitForFunction(() => document.getElementById('indTotalTitulos')?.textContent === '2');

    const indTotal = await page.textContent('#indTotalTitulos');
    const indEmAberto = await page.textContent('#indEmAberto');
    assert.equal(indTotal, '2');
    assert.ok(indEmAberto.includes('400,00'), `Esperado R$ 400,00 em aberto, obtido: ${indEmAberto}`);

    const rowCount = await page.locator('#tbodyContasReceber tr').count();
    assert.equal(rowCount, 2);

    const dbCount = await db.get('SELECT COUNT(*) AS total FROM contas_receber');
    assert.equal(Number(dbCount.total), 2);

    // Abre detalhamento do primeiro título exibido
    await page.locator('#tbodyContasReceber .btn-ver').first().click();
    await page.waitForSelector('#painelDetalheCR:not([hidden])');

    const detNumero = await page.textContent('#detNumero');
    assert.ok([tituloA.numero, tituloB.numero].includes(detNumero));
    assert.equal(await page.locator('#tbodyParcelas tr').count(), 1);
    assert.equal(await page.locator('#tbodyHistoricoCR tr').count(), 1);
  } finally {
    await ctx.close();
  }
});

test('CONSULTA-03: filtros por busca, origem, período, estado vazio e limpeza', async () => {
  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);

    await page.fill('#filtroBusca', 'Alfa Comércio');
    await page.selectOption('#filtroOrigem', 'MANUAL');
    await page.fill('#filtroDataInicial', '2026-12-19');
    await page.fill('#filtroDataFinal', '2026-12-21');
    await page.click('#btnAtualizar');

    await page.waitForFunction(() => document.querySelectorAll('#tbodyContasReceber tr').length === 1);
    const textoLinha = await page.textContent('#tbodyContasReceber');
    assert.ok(textoLinha.includes('Alfa Comércio E2E'));

    // Busca sem resultados
    await page.fill('#filtroBusca', 'NAO_EXISTE_E2E_XYZ');
    await page.click('#btnAtualizar');
    await page.waitForFunction(() => {
      const txt = document.getElementById('tbodyContasReceber')?.textContent || '';
      return txt.includes('Nenhum título encontrado');
    });

    // Limpeza restaura os 2 títulos
    await page.click('#btnLimparFiltros');
    await page.waitForFunction(() => document.querySelectorAll('#tbodyContasReceber tr').length === 2);
  } finally {
    await ctx.close();
  }
});

test('CONSULTA-04: falha HTTP 500 controlada exibe erro e recupera após restabelecimento', async () => {
  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);

    let falhar = true;
    await page.route('**/api/financeiro/contas-receber?*', async (route) => {
      if (falhar) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'Erro simulado 500 na consulta E2E' }),
        });
      } else {
        await route.continue();
      }
    });

    await page.click('#btnAtualizar');
    await page.waitForFunction(() => {
      const st = document.getElementById('statusContasReceber');
      return st && st.classList.contains('status-erro') && st.textContent.includes('Erro simulado 500');
    });

    falhar = false;
    await page.click('#btnAtualizar');
    await page.waitForFunction(() => {
      const st = document.getElementById('statusContasReceber');
      return st && !st.classList.contains('status-erro') && st.textContent === '';
    });
    assert.equal(await page.locator('#tbodyContasReceber tr').count(), 2);
  } finally {
    await ctx.close();
  }
});
