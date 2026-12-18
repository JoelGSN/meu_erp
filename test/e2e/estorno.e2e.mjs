import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { iniciarNavegadorE2E } from './navegadorHelper.js';
import { iniciarServidorIsolado } from './servidorIsolado.js';
import {
  abrirContasReceberAutenticado,
  cadastrarELogarDono,
  criarTituloE2E,
  reqJson,
} from './massaContasReceber.js';

let srv;
let nav;
let db;
let dono;

before(async () => {
  srv = await iniciarServidorIsolado();
  db = await import('../../src/core/db.js');
  dono = await cadastrarELogarDono(srv.baseUrl, 'dono_est_e2e');
  nav = await iniciarNavegadorE2E({ headless: true });
});

after(async () => {
  if (nav) await nav.encerrar();
  if (srv) await srv.encerrar();
});

async function abrirDetalhePorNumero(page, numero) {
  const linha = page.locator('#tbodyContasReceber tr', { hasText: numero });
  await linha.locator('.btn-ver').click();
  await page.waitForFunction((n) => document.getElementById('detNumero')?.textContent === n, numero);
}

test('ESTORNO-01: estorno válido preserva recebimento original, restaura saldo, grava histórico e Outbox', async () => {
  const titulo = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Cliente Estorno E2E',
    descricao: 'Título Estorno R$ 90,00',
    valorOriginal: '90.00',
  });

  const rec = await reqJson(
    srv.baseUrl,
    `/api/financeiro/contas-receber/${titulo.id}/parcelas/${titulo.parcelas[0].id}/receber`,
    {
      method: 'POST',
      token: dono.token,
      body: {
        operacaoId: 'e2e-estorno-prep-1',
        valorCentavos: 9000,
        formaPagamento: 'PIX',
        dataRecebimento: new Date().toISOString().slice(0, 10),
      },
    }
  );
  assert.equal(rec.resp.status, 200);

  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);
    await abrirDetalhePorNumero(page, titulo.numero);

    await page.locator('#tbodyRecebimentos .btn-est').first().click();
    await page.waitForSelector('#dialogEstorno[open]');

    // Tentativa sem justificativa deve falhar na UI
    await page.click('#btnConfirmarEstorno');
    await page.waitForFunction(() => document.getElementById('statusDialogEst')?.classList.contains('status-erro'));

    await page.fill('#estJustificativa', 'Estorno E2E por pagamento duplicado');
    await page.click('#btnConfirmarEstorno');
    await page.waitForSelector('#dialogEstorno', { state: 'hidden' });
    await page.waitForFunction(() => {
      const txt = document.getElementById('statusContasReceber')?.textContent || '';
      return txt.includes('estornado') || txt.includes('Estorno');
    });

    const detSaldo = await page.textContent('#detSaldo');
    assert.ok(detSaldo.includes('90,00'), `Saldo restaurado esperado 90,00, obtido: ${detSaldo}`);
    assert.equal(await page.locator('#tbodyRecebimentos .btn-est').count(), 0);

    const rows = await db.all(
      'SELECT r.* FROM contas_receber_recebimentos r JOIN contas_receber_parcelas p ON p.id=r.parcela_id WHERE p.conta_id=? ORDER BY r.criado_em ASC',
      [titulo.id]
    );
    assert.equal(rows.length, 2, 'Recebimento original deve ser preservado junto com registro ESTORNO');
    const orig = rows.find((r) => r.tipo === 'RECEBIMENTO');
    const est = rows.find((r) => r.tipo === 'ESTORNO');
    assert.ok(orig && est);
    assert.equal(est.recebimento_original_id, orig.id);
    assert.equal(Number(est.valor_centavos), 9000);

    const contaDb = await db.get('SELECT status FROM contas_receber WHERE id = ?', [titulo.id]);
    assert.equal(contaDb.status, 'EM_ABERTO');

    const hist = await db.all("SELECT * FROM contas_receber_historico WHERE conta_id=? AND evento='RECEBIMENTO_ESTORNADO'", [titulo.id]);
    assert.equal(hist.length, 1);

    const outbox = await db.all("SELECT * FROM outbox_eventos WHERE tipo='RECEBIMENTO_ESTORNADO' AND entidade_id=?", [est.id]);
    assert.equal(outbox.length, 1);
  } finally {
    await ctx.close();
  }
});

test('ESTORNO-02: timeout pós-commit + reenvio idempotente e bloqueio de estorno inválido/duplicado', async () => {
  const titulo = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Cliente Estorno Idemp E2E',
    descricao: 'Título Estorno Idemp R$ 120,00',
    valorOriginal: '120.00',
  });

  const rec = await reqJson(
    srv.baseUrl,
    `/api/financeiro/contas-receber/${titulo.id}/parcelas/${titulo.parcelas[0].id}/receber`,
    {
      method: 'POST',
      token: dono.token,
      body: {
        operacaoId: 'e2e-estorno-prep-2',
        valorCentavos: 12000,
        formaPagamento: 'PIX',
        dataRecebimento: new Date().toISOString().slice(0, 10),
      },
    }
  );
  const recId = rec.data.recebimentoId;

  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  const opIds = [];
  let abortarPrimeira = true;

  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);
    await abrirDetalhePorNumero(page, titulo.numero);

    await page.route('**/api/financeiro/contas-receber/*/recebimentos/*/estorno', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      opIds.push(body.operacaoId);
      if (abortarPrimeira) {
        abortarPrimeira = false;
        const realResp = await route.fetch();
        assert.equal(realResp.status(), 200);
        await route.abort('timedout');
      } else {
        await route.continue();
      }
    });

    await page.locator('#tbodyRecebimentos .btn-est').first().click();
    await page.waitForSelector('#dialogEstorno[open]');
    await page.fill('#estJustificativa', 'Estorno com timeout simulado');
    await page.click('#btnConfirmarEstorno');

    await page.waitForFunction(() => {
      const st = document.getElementById('statusDialogEst')?.textContent || '';
      return st.includes('reconsultado no servidor');
    });

    // Reenvia mesma operação
    await page.click('#btnConfirmarEstorno');
    await page.waitForSelector('#dialogEstorno', { state: 'hidden' });
    await page.waitForFunction(() => {
      const txt = document.getElementById('statusContasReceber')?.textContent || '';
      return txt.includes('estornado') || txt.includes('Estorno');
    });

    const msgGeral = await page.textContent('#statusContasReceber');
    assert.ok(msgGeral.includes('Estorno já havia sido registrado anteriormente'));
    assert.equal(opIds.length, 2);
    assert.equal(opIds[0], opIds[1]);

    // Tentativa de estornar novamente com outro operacaoId deve retornar 409 e não alterar banco
    const dupOutroOp = await reqJson(
      srv.baseUrl,
      `/api/financeiro/contas-receber/${titulo.id}/recebimentos/${recId}/estorno`,
      {
        method: 'POST',
        token: dono.token,
        body: { operacaoId: 'e2e-estorno-dup-outro-op', justificativa: 'Tentativa duplicada' },
      }
    );
    assert.equal(dupOutroOp.resp.status, 409);

    // Tentativa em recebimento inexistente -> 404
    const inexistente = await reqJson(
      srv.baseUrl,
      `/api/financeiro/contas-receber/${titulo.id}/recebimentos/id-inexistente-e2e/estorno`,
      {
        method: 'POST',
        token: dono.token,
        body: { operacaoId: 'e2e-estorno-inexistente', justificativa: 'Recebimento inexistente' },
      }
    );
    assert.equal(inexistente.resp.status, 404);

    const estornos = await db.all(
      "SELECT id FROM contas_receber_recebimentos WHERE recebimento_original_id = ? AND tipo = 'ESTORNO'",
      [recId]
    );
    assert.equal(estornos.length, 1, 'Deve existir exatamente 1 estorno');
  } finally {
    await ctx.close();
  }
});
