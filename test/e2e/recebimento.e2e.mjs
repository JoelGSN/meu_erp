import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { iniciarNavegadorE2E } from './navegadorHelper.js';
import { iniciarServidorIsolado } from './servidorIsolado.js';
import {
  abrirContasReceberAutenticado,
  cadastrarELogarDono,
  criarBancoAtivoE2E,
  criarTituloE2E,
} from './massaContasReceber.js';

let srv;
let nav;
let db;
let dono;
let banco;

before(async () => {
  srv = await iniciarServidorIsolado();
  db = await import('../../src/core/db.js');
  dono = await cadastrarELogarDono(srv.baseUrl, 'dono_rec_e2e');
  banco = await criarBancoAtivoE2E(db, 'Banco Recebimento E2E');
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

test('RECEBIMENTO-01 e RECEBIMENTO-02: parcial com juros/multa/desconto (fórmula real) e integral até RECEBIDO', async () => {
  const titulo = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Cliente Recebimento E2E',
    descricao: 'Título R$ 100,00 E2E',
    valorOriginal: '100.00',
  });

  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);
    await abrirDetalhePorNumero(page, titulo.numero);

    // 1. Parcial: saldo 100,00 + juros 5,00 + multa 2,00 - desconto 1,00 = 106,00; recebe 40,00 -> saldo 66,00
    await page.locator('#tbodyParcelas .btn-baixar').first().click();
    await page.waitForSelector('#dialogRecebimento[open]');

    await page.fill('#recValor', '40.00');
    await page.fill('#recJuros', '5.00');
    await page.fill('#recMulta', '2.00');
    await page.fill('#recDesconto', '1.00');
    await page.selectOption('#recForma', 'PIX');
    await page.selectOption('#recBanco', banco.id);
    await page.fill('#recDocumento', 'DOC-E2E-01');

    const previaSaldo = await page.textContent('#recPreviaSaldo');
    const previaValor = await page.textContent('#recPreviaValor');
    assert.ok(previaSaldo.includes('106,00'), `Prévia saldo esperada 106,00, obtida: ${previaSaldo}`);
    assert.ok(previaValor.includes('40,00'), `Prévia valor esperada 40,00, obtida: ${previaValor}`);

    await page.click('#btnConfirmarRecebimento');
    await page.waitForSelector('#dialogRecebimento', { state: 'hidden' });
    await page.waitForFunction(() => (document.getElementById('statusContasReceber')?.textContent || '').includes('Recebimento'));

    const detSaldoParcial = await page.textContent('#detSaldo');
    assert.ok(detSaldoParcial.includes('66,00'), `Saldo esperado 66,00, obtido: ${detSaldoParcial}`);

    const contaDb1 = await db.get('SELECT status FROM contas_receber WHERE id = ?', [titulo.id]);
    assert.equal(contaDb1.status, 'PARCIALMENTE_RECEBIDO');

    const recs1 = await db.all(
      'SELECT r.* FROM contas_receber_recebimentos r JOIN contas_receber_parcelas p ON p.id=r.parcela_id WHERE p.conta_id=?',
      [titulo.id]
    );
    assert.equal(recs1.length, 1);
    assert.equal(Number(recs1[0].valor_centavos), 4000);
    assert.equal(Number(recs1[0].juros_centavos), 500);
    assert.equal(Number(recs1[0].multa_centavos), 200);
    assert.equal(Number(recs1[0].desconto_centavos), 100);

    const outbox1 = await db.all("SELECT * FROM outbox_eventos WHERE tipo='RECEBIMENTO_EFETIVADO' AND entidade_id=?", [recs1[0].id]);
    assert.equal(outbox1.length, 1);

    // 2. Integral do restante (66,00) -> status RECEBIDO e saldo 0,00
    await page.locator('#tbodyParcelas .btn-baixar').first().click();
    await page.waitForSelector('#dialogRecebimento[open]');
    const valorSugerido = await page.inputValue('#recValor');
    assert.equal(valorSugerido, '66.00');
    await page.click('#btnConfirmarRecebimento');
    await page.waitForSelector('#dialogRecebimento', { state: 'hidden' });
    await page.waitForFunction(() => (document.getElementById('statusContasReceber')?.textContent || '').includes('Recebimento'));

    const detSaldoFinal = await page.textContent('#detSaldo');
    assert.ok(detSaldoFinal.includes('0,00'));
    assert.equal(await page.locator('#tbodyParcelas .btn-baixar').count(), 0);

    const contaDb2 = await db.get('SELECT status FROM contas_receber WHERE id = ?', [titulo.id]);
    assert.equal(contaDb2.status, 'RECEBIDO');
  } finally {
    await ctx.close();
  }
});

test('RECEBIMENTO-03: rejeições negativas preservam banco temporário intacto (recebimentos, saldo, histórico e Outbox)', async () => {
  const titulo = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Cliente Negativo E2E',
    descricao: 'Título R$ 50,00 Negativo',
    valorOriginal: '50.00',
  });

  const recsAntes = (await db.get('SELECT COUNT(*) AS n FROM contas_receber_recebimentos')).n;
  const histAntes = (await db.get('SELECT COUNT(*) AS n FROM contas_receber_historico WHERE conta_id = ?', [titulo.id])).n;
  const outboxAntes = (await db.get("SELECT COUNT(*) AS n FROM outbox_eventos WHERE tipo='RECEBIMENTO_EFETIVADO'")).n;

  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);
    await abrirDetalhePorNumero(page, titulo.numero);
    await page.locator('#tbodyParcelas .btn-baixar').first().click();
    await page.waitForSelector('#dialogRecebimento[open]');

    // Valor zero / inválido (barrado no frontend)
    await page.fill('#recValor', '0.00');
    await page.click('#btnConfirmarRecebimento');
    await page.waitForFunction(() => document.getElementById('statusDialogRec')?.classList.contains('status-erro'));

    // Valor acima do saldo (R$ 60,00 > R$ 50,00 -> rejeitado pelo backend HTTP 400)
    await page.fill('#recValor', '60.00');
    await page.click('#btnConfirmarRecebimento');
    await page.waitForFunction(() => {
      const txt = document.getElementById('statusDialogRec')?.textContent || '';
      return txt.includes('não pode superar');
    });

    // Desconto excessivo (R$ 60,00 > R$ 50,00 -> rejeitado pelo backend HTTP 400)
    await page.fill('#recValor', '10.00');
    await page.fill('#recDesconto', '60.00');
    await page.click('#btnConfirmarRecebimento');
    await page.waitForFunction(() => {
      const txt = document.getElementById('statusDialogRec')?.textContent || '';
      return txt.includes('Desconto não pode superar');
    });

    // Prova no SQLite temporário que nada foi gravado
    const recsDepois = (await db.get('SELECT COUNT(*) AS n FROM contas_receber_recebimentos')).n;
    const histDepois = (await db.get('SELECT COUNT(*) AS n FROM contas_receber_historico WHERE conta_id = ?', [titulo.id])).n;
    const outboxDepois = (await db.get("SELECT COUNT(*) AS n FROM outbox_eventos WHERE tipo='RECEBIMENTO_EFETIVADO'")).n;
    const contaAtual = await db.get('SELECT status FROM contas_receber WHERE id = ?', [titulo.id]);

    assert.equal(recsDepois, recsAntes);
    assert.equal(histDepois, histAntes);
    assert.equal(outboxDepois, outboxAntes);
    assert.equal(contaAtual.status, 'EM_ABERTO');
  } finally {
    await ctx.close();
  }
});

test('RECEBIMENTO-04: timeout pós-commit + reenvio preserva operacao_id e payload_hash sem duplicidade', async () => {
  const titulo = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Cliente Idempotência E2E',
    descricao: 'Título Idempotência R$ 70,00',
    valorOriginal: '70.00',
  });

  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  const opIdsCapturados = [];
  let interceptarPrimeira = true;

  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);
    await abrirDetalhePorNumero(page, titulo.numero);

    await page.route('**/api/financeiro/contas-receber/*/parcelas/*/receber', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      opIdsCapturados.push(body.operacaoId);
      if (interceptarPrimeira) {
        interceptarPrimeira = false;
        const realResp = await route.fetch();
        assert.equal(realResp.status(), 200, 'Servidor deve ter commitado o recebimento antes do timeout simulado');
        await route.abort('timedout');
      } else {
        await route.continue();
      }
    });

    await page.locator('#tbodyParcelas .btn-baixar').first().click();
    await page.waitForSelector('#dialogRecebimento[open]');
    await page.fill('#recValor', '70.00');
    await page.click('#btnConfirmarRecebimento');

    // Aguarda reconsulta após falha de rede manter o modal aberto com aviso
    await page.waitForFunction(() => {
      const st = document.getElementById('statusDialogRec')?.textContent || '';
      return st.includes('reconsultado no servidor');
    });

    // Reenvia clicando novamente em confirmar (deve usar mesmo operacaoId e recPayloadTravado)
    await page.click('#btnConfirmarRecebimento');
    await page.waitForSelector('#dialogRecebimento', { state: 'hidden' });
    await page.waitForFunction(() => (document.getElementById('statusContasReceber')?.textContent || '').includes('Recebimento'));

    const msgGeral = await page.textContent('#statusContasReceber');
    assert.ok(msgGeral.includes('já havia sido registrado anteriormente'));

    assert.equal(opIdsCapturados.length, 2);
    assert.equal(opIdsCapturados[0], opIdsCapturados[1], 'Reenvio deve preservar exatamente o mesmo operacaoId');

    const recs = await db.all(
      'SELECT r.id, r.operacao_id, r.payload_hash, r.valor_centavos FROM contas_receber_recebimentos r JOIN contas_receber_parcelas p ON p.id=r.parcela_id WHERE p.conta_id=?',
      [titulo.id]
    );
    assert.equal(recs.length, 1, 'Deve existir exatamente 1 recebimento gravado');
    assert.equal(recs[0].operacao_id, opIdsCapturados[0]);
    assert.ok(recs[0].payload_hash && recs[0].payload_hash.length >= 32);

    const outbox = await db.all("SELECT id FROM outbox_eventos WHERE tipo='RECEBIMENTO_EFETIVADO' AND entidade_id=?", [recs[0].id]);
    assert.equal(outbox.length, 1, 'Deve existir exatamente 1 evento Outbox');
  } finally {
    await ctx.close();
  }
});

test('RECEBIMENTO-05 (E2E-52-02): duplo clique na UI + concorrência real no backend (Promise.all) sem duplicidade', async () => {
  const titulo = await criarTituloE2E(srv.baseUrl, dono.token, {
    sacado: 'Cliente Duplo Clique E2E',
    descricao: 'Título Duplo Clique R$ 100,00',
    valorOriginal: '100.00',
  });

  const ctx = await nav.browser.newContext();
  const page = await ctx.newPage();
  let requisicoesBrowser = 0;
  let respostasBackendConcorrentes = [];
  let liberarPrimeira;
  const barreiraPrimeira = new Promise((resolve) => { liberarPrimeira = resolve; });
  let notificarEmVoo;
  const primeiraEmVoo = new Promise((resolve) => { notificarEmVoo = resolve; });
  let interceptarConcorrencia = true;

  try {
    await abrirContasReceberAutenticado(page, srv.baseUrl, dono.token);
    await abrirDetalhePorNumero(page, titulo.numero);

    await page.route('**/api/financeiro/contas-receber/*/parcelas/*/receber', async (route) => {
      requisicoesBrowser += 1;
      if (interceptarConcorrencia) {
        interceptarConcorrencia = false;
        notificarEmVoo();
        await barreiraPrimeira;

        // Dispara DUAS requisições HTTP simultâneas reais diretamente ao backend Express com o mesmo payload/operacaoId
        const url = route.request().url();
        const headers = route.request().headers();
        const postData = route.request().postData();
        const [r1, r2] = await Promise.all([
          fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-session-token': headers['x-session-token'] }, body: postData }),
          fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-session-token': headers['x-session-token'] }, body: postData }),
        ]);
        const d1 = await r1.json();
        const d2 = await r2.json();
        respostasBackendConcorrentes = [{ status: r1.status, body: d1 }, { status: r2.status, body: d2 }];

        await route.fulfill({
          status: r1.status,
          contentType: 'application/json',
          body: JSON.stringify(d1),
        });
      } else {
        await route.continue();
      }
    });

    await page.locator('#tbodyParcelas .btn-baixar').first().click();
    await page.waitForSelector('#dialogRecebimento[open]');
    await page.fill('#recValor', '40.00');

    // 1) Proteção na UI: 1º clique desabilita botão e bloqueia 2º clique forçado / programático
    const clique1 = page.click('#btnConfirmarRecebimento');
    await primeiraEmVoo;

    assert.equal(await page.isDisabled('#btnConfirmarRecebimento'), true, 'Botão deve ficar disabled durante processamento');
    await page.click('#btnConfirmarRecebimento', { force: true });
    await page.evaluate(() => document.getElementById('btnConfirmarRecebimento')?.click());
    assert.equal(requisicoesBrowser, 1, 'UI deve bloquear 2ª requisição originada de duplo clique');

    // 2) Libera barreira: backend recebe as 2 requisições simultâneas via Promise.all
    liberarPrimeira();
    await clique1;
    await page.waitForSelector('#dialogRecebimento', { state: 'hidden' });
    await page.waitForFunction(() => (document.getElementById('statusContasReceber')?.textContent || '').includes('Recebimento'));

    assert.equal(respostasBackendConcorrentes.length, 2, 'Backend deve ter processado 2 requisições concorrentes');
    assert.equal(respostasBackendConcorrentes[0].status, 200);
    assert.equal(respostasBackendConcorrentes[1].status, 200);
    const flagsRepetido = respostasBackendConcorrentes.map((r) => Boolean(r.body.repetido)).sort();
    assert.deepEqual(flagsRepetido, [false, true], 'Uma requisição deve efetivar (repetido:false) e a concorrente retornar idempotente (repetido:true)');

    // 3) Conferência financeira no SQLite temporário: exatamente 1 recebimento e 1 Outbox
    const detSaldo1 = await page.textContent('#detSaldo');
    assert.ok(detSaldo1.includes('60,00'), `Saldo esperado R$ 60,00, obtido: ${detSaldo1}`);

    const recs1 = await db.all(
      'SELECT r.id, r.operacao_id, r.payload_hash, r.valor_centavos FROM contas_receber_recebimentos r JOIN contas_receber_parcelas p ON p.id=r.parcela_id WHERE p.conta_id=?',
      [titulo.id]
    );
    assert.equal(recs1.length, 1, 'Deve existir exatamente 1 recebimento gravado após concorrência');
    assert.equal(Number(recs1[0].valor_centavos), 4000);

    const outbox1 = await db.all("SELECT id FROM outbox_eventos WHERE tipo='RECEBIMENTO_EFETIVADO' AND entidade_id=?", [recs1[0].id]);
    assert.equal(outbox1.length, 1, 'Deve existir exatamente 1 evento Outbox');

    // 4) Nova operação legítima após conclusão (recebe R$ 60,00 restantes -> RECEBIDO)
    await page.locator('#tbodyParcelas .btn-baixar').first().click();
    await page.waitForSelector('#dialogRecebimento[open]');
    assert.equal(await page.isDisabled('#btnConfirmarRecebimento'), false, 'Botão deve estar habilitado em nova operação');
    await page.click('#btnConfirmarRecebimento');
    await page.waitForSelector('#dialogRecebimento', { state: 'hidden' });
    await page.waitForFunction(() => (document.getElementById('statusContasReceber')?.textContent || '').includes('Recebimento'));

    assert.equal(requisicoesBrowser, 2);
    const contaFinal = await db.get('SELECT status FROM contas_receber WHERE id = ?', [titulo.id]);
    assert.equal(contaFinal.status, 'RECEBIDO');

    const recsFinal = await db.all(
      'SELECT r.valor_centavos FROM contas_receber_recebimentos r JOIN contas_receber_parcelas p ON p.id=r.parcela_id WHERE p.conta_id=?',
      [titulo.id]
    );
    assert.equal(recsFinal.length, 2);
    const somaRecebida = recsFinal.reduce((s, r) => s + Number(r.valor_centavos), 0);
    assert.equal(somaRecebida, 10000);
  } finally {
    await ctx.close();
  }
});
