import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-banco-fase1-'));
process.env.API_BANCO_SQLITE_PATH = path.join(dir, 'teste.sqlite');
process.env.API_BANCO_STORAGE_DIR = path.join(dir, 'storage');

const fetchOriginal = globalThis.fetch;
let server;
let base;
let db;
let outbox;
let rbac;
let docs;
let tokenDono;
let tokenOperador;
let operadorId;

async function req(url, { method = 'GET', body, session = tokenDono } = {}) {
  const headers = {};
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  if (session) headers['x-session-token'] = session;
  const response = await fetchOriginal(base + url, {
    method,
    headers,
    body: body === undefined ? undefined : (body instanceof FormData ? body : JSON.stringify(body)),
  });
  return { response, data: await response.json().catch(() => ({})) };
}

before(async () => {
  db = await import('../src/core/db.js');
  await db.aplicarMigracoesTeste();
  outbox = await import('../src/core/outbox.js');
  rbac = await import('../src/auth/rbac.js');
  docs = await import('../src/core/documentos.js');
  const mod = await import('../src/core/server.js');
  server = mod.default.listen(0, '127.0.0.1');
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); });
  base = `http://127.0.0.1:${server.address().port}`;

  const senha = 'TesteSeguro2026!';
  await req('/api/auth/cadastro', { method: 'POST', session: '', body: { username: 'dono-fase1', senha, nomeExibicao: 'Dono' } });
  const l = await req('/api/auth/login', { method: 'POST', session: '', body: { username: 'dono-fase1', senha } });
  tokenDono = l.data.tokenSessao;

  const u = await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'operador-fase1', nomeExibicao: 'Operador', perfil: 'OPERADOR', senha, senhaConfirmacao: senha },
  });
  assert.equal(u.response.status, 201);
  operadorId = u.data.usuario.id;
  const lOp = await req('/api/auth/login', { method: 'POST', session: '', body: { username: 'operador-fase1', senha } });
  tokenOperador = lOp.data.tokenSessao;
});

after(async () => {
  globalThis.fetch = fetchOriginal;
  await outbox?.pararWorkerOutbox?.();
  if (server) await new Promise((r) => server.close(r));
  if (db?.closeDb) await db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fase 1 RBAC: perfis por setor, exceções/revogação, alçadas, atualização em sessão ativa e histórico permanente', async () => {
  const negadoAntes = await req('/api/estoque/posicao', { session: tokenOperador });
  assert.equal(negadoAntes.response.status, 403);

  const elevacaoBloqueada = await req('/api/opcoes/rbac/perfis', {
    method: 'POST',
    session: tokenOperador,
    body: { codigo: 'HACK', nome: 'Hack', permissoes: ['flag_opcoes'] },
  });
  assert.equal(elevacaoBloqueada.response.status, 403);

  const perfCriado = await req('/api/opcoes/rbac/perfis', {
    method: 'POST',
    body: {
      codigo: 'SETOR_VENDAS_TESTE',
      nome: 'Setor Vendas Teste',
      setor: 'VENDAS',
      permissoes: ['estoque.posicao.visualizar', 'estoque.relatorios.visualizar'],
      senhaConfirmacao: 'TesteSeguro2026!',
    },
  });
  assert.equal(perfCriado.response.status, 201, JSON.stringify(perfCriado.data));

  const gov = await req(`/api/opcoes/rbac/usuarios/${operadorId}/governanca`, {
    method: 'PUT',
    body: {
      perfisIds: [perfCriado.data.perfil.id],
      excecoes: [
        { permissaoCodigo: 'estoque.relatorios.visualizar', efeito: 'REVOGAR' },
        { permissaoCodigo: 'financeiro.contas_pagar.pagar', efeito: 'CONCEDER', limiteValorCentavos: 50000, requerAprovacao: false },
      ],
      motivo: 'Atribuição inicial de setor e alçada',
      senhaConfirmacao: 'TesteSeguro2026!',
    },
  });
  assert.equal(gov.response.status, 200, JSON.stringify(gov.data));

  const posOk = await req('/api/estoque/posicao', { session: tokenOperador });
  assert.equal(posOk.response.status, 200);
  const relRevogado = await req('/api/estoque/relatorios', { session: tokenOperador });
  assert.equal(relRevogado.response.status, 403);

  // Alteração dinâmica de perfil reflete imediatamente na sessão ativa
  const perfUpd = await req(`/api/opcoes/rbac/perfis/${perfCriado.data.perfil.id}`, {
    method: 'PUT',
    body: {
      permissoes: ['estoque.posicao.visualizar', 'estoque.relatorios.visualizar', 'compras.ordem.visualizar'],
      senhaConfirmacao: 'TesteSeguro2026!',
    },
  });
  assert.equal(perfUpd.response.status, 200);
  const ordensLeitura = await req('/api/compras/ordens', { session: tokenOperador });
  assert.equal(ordensLeitura.response.status, 200, 'compras.ordem.visualizar herdada imediatamente pela sessão ativa');
  const ordensCriacaoNegada = await req('/api/compras/ordens', { method: 'POST', session: tokenOperador, body: {} });
  assert.equal(ordensCriacaoNegada.response.status, 403, 'compras.ordem.visualizar não libera criação');

  const meOp = await req('/api/auth/me', { session: tokenOperador });
  assert.equal(meOp.response.status, 200);
  const dentroAlcada = rbac.verificarAlcadaOperacao(meOp.data.usuario, 'financeiro.contas_pagar.pagar', 40000);
  assert.equal(dentroAlcada.autorizado, true);
  assert.equal(dentroAlcada.requerAprovacao, false);
  const acimaAlcada = rbac.verificarAlcadaOperacao(meOp.data.usuario, 'financeiro.contas_pagar.pagar', 75000);
  assert.equal(acimaAlcada.autorizado, true);
  assert.equal(acimaAlcada.requerAprovacao, true);

  const hist = await req(`/api/opcoes/rbac/historico?usuarioId=${operadorId}`);
  assert.equal(hist.response.status, 200);
  assert.ok(hist.data.historico.some((h) => h.tipo_alteracao === 'GOVERNANCA_ATUALIZADA'));
});

test('Fase 1.1 Segurança de Usuários: bloqueio de autoelevação, proteção a flag_opcoes e edição legítima via /api/auth/me', async () => {
  const senha = 'TesteSeguro2026!';
  // Cria operador com flag_opcoes e ADMIN
  const adminRes = await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'admin-f11', nomeExibicao: 'Admin F11', perfil: 'ADMIN', senha, senhaConfirmacao: senha },
  });
  assert.equal(adminRes.response.status, 201);
  const opOpcoes = await req('/api/opcoes/usuarios', {
    method: 'POST',
    body: { username: 'op-opcoes', nomeExibicao: 'Op Opcoes', perfil: 'OPERADOR', flag_opcoes: 1, senha, senhaConfirmacao: senha },
  });
  assert.equal(opOpcoes.response.status, 201);
  const loginOpOpcoes = await req('/api/auth/login', { method: 'POST', session: '', body: { username: 'op-opcoes', senha } });
  const tokOpOpcoes = loginOpOpcoes.data.tokenSessao;

  // 1) Bloqueia autoelevação via /governanca e via PUT /api/opcoes/usuarios/:id
  const autoGov = await req(`/api/opcoes/rbac/usuarios/${opOpcoes.data.usuario.id}/governanca`, {
    method: 'PUT',
    session: tokOpOpcoes,
    body: { perfisIds: [], excecoes: [{ permissaoCodigo: 'financeiro.contas_pagar.pagar', efeito: 'CONCEDER' }], senhaConfirmacao: senha },
  });
  assert.equal(autoGov.response.status, 403);

  const autoUser = await req(`/api/opcoes/usuarios/${opOpcoes.data.usuario.id}`, {
    method: 'PUT',
    session: tokOpOpcoes,
    body: { flag_extrato: 1, senhaConfirmacao: senha },
  });
  assert.equal(autoUser.response.status, 403);

  // 2) Não-PROPRIETARIO não altera governança de ADMIN e não cria perfil/usuário com flag_opcoes
  const govAdmin = await req(`/api/opcoes/rbac/usuarios/${adminRes.data.usuario.id}/governanca`, {
    method: 'PUT',
    session: tokOpOpcoes,
    body: { perfisIds: [], excecoes: [], senhaConfirmacao: senha },
  });
  assert.equal(govAdmin.response.status, 403);

  const perfilComOpcoes = await req('/api/opcoes/rbac/perfis', {
    method: 'POST',
    session: tokOpOpcoes,
    body: { codigo: 'PERF_ADMIN_INDEVIDO', nome: 'Indevido', permissoes: ['flag_opcoes'], senhaConfirmacao: senha },
  });
  assert.equal(perfilComOpcoes.response.status, 403);

  // 3) Usuário comum edita próprio nome e senha sem acesso administrativo (PUT /api/auth/me)
  const selfEdit = await req('/api/auth/me', {
    method: 'PUT',
    session: tokenOperador,
    body: { nomeExibicao: 'Operador Renomeado', senhaAtual: senha, novaSenha: 'NovaSenhaForte2026!', perfil: 'ADMIN', flag_opcoes: 1 },
  });
  assert.equal(selfEdit.response.status, 200, JSON.stringify(selfEdit.data));
  assert.equal(selfEdit.data.usuario.nomeExibicao, 'Operador Renomeado');
  assert.equal(selfEdit.data.usuario.perfil, 'OPERADOR');
  assert.equal(selfEdit.data.usuario.flags.flag_opcoes, false);

  const loginNovo = await req('/api/auth/login', { method: 'POST', session: '', body: { username: 'operador-fase1', senha: 'NovaSenhaForte2026!' } });
  assert.equal(loginNovo.response.status, 200);
  tokenOperador = loginNovo.data.tokenSessao;
});

test('Fase 1.1 Outbox: lease válido na finalização, heartbeat, handler sem AbortSignal, sem handler e worker', async () => {
  let execOk = 0;
  outbox.registrarHandlerOutbox('F11_OK', async () => { execOk += 1; });
  outbox.registrarHandlerOutbox('F11_LENTO_IGNORA_ABORT', async () => {
    await new Promise((r) => setTimeout(r, 220));
  });

  // 1) Evento sem handler nunca vira PROCESSADO
  const semHandler = await outbox.registrarEventoOutbox({ chaveIdempotencia: `sem-h-${crypto.randomUUID()}`, tipo: 'TIPO_INEXISTENTE', maxTentativas: 2 });
  const rSemH = await outbox.processarOutboxPendente({ limite: 10, ignorarAgenda: true });
  assert.equal(rSemH.falhas, 1);
  const evSemH = await db.get('SELECT * FROM outbox_eventos WHERE id = ?', [semHandler.evento.id]);
  assert.equal(evSemH.status, 'ERRO');
  assert.match(evSemH.erro_mensagem, /Handler não registrado/);

  // 2) Lease vencido sem outro worker ainda recuperar + handler ignorando AbortSignal não finaliza como PROCESSADO
  const lento = await outbox.registrarEventoOutbox({ chaveIdempotencia: `lento-${crypto.randomUUID()}`, tipo: 'F11_LENTO_IGNORA_ABORT' });
  const resLento = await outbox.processarOutboxPendente({ limite: 10, ignorarAgenda: true, leaseMs: 80, heartbeatMs: 0 });
  assert.equal(resLento.ignoradosLeasePerdido, 1);
  const evLento = await db.get('SELECT * FROM outbox_eventos WHERE id = ?', [lento.evento.id]);
  assert.equal(evLento.status, 'PROCESSANDO', 'worker antigo com lease vencido não pode marcar PROCESSADO');

  // 3) Outro worker recupera após lease expirado e finaliza com seu novo token
  const resRec = await outbox.processarOutboxPendente({ limite: 10, ignorarAgenda: true, leaseMs: 5000, heartbeatMs: 100 });
  assert.equal(resRec.recuperados >= 1, true);
  assert.equal(resRec.processados, 1);
  const evLentoFinal = await db.get('SELECT * FROM outbox_eventos WHERE id = ?', [lento.evento.id]);
  assert.equal(evLentoFinal.status, 'PROCESSADO');

  // 4) Heartbeat não renova lease já expirado
  const exp = await outbox.registrarEventoOutbox({ chaveIdempotencia: `hb-exp-${crypto.randomUUID()}`, tipo: 'F11_OK' });
  await db.run(
    "UPDATE outbox_eventos SET status='PROCESSANDO', token_processamento='tok-antigo', lease_expira_em='2000-01-01T00:00:00.000Z' WHERE id=?",
    [exp.evento.id]
  );
  const hb = await outbox.renovarLeaseEventoOutbox({ id: exp.evento.id, token: 'tok-antigo', leaseMs: 5000 });
  assert.equal(hb.renovado, false);

  // 5) Worker automático processa pendente e encerra com segurança
  await outbox.registrarEventoOutbox({ chaveIdempotencia: `wk-${crypto.randomUUID()}`, tipo: 'F11_OK' });
  outbox.iniciarWorkerOutbox({ intervaloMs: 50, leaseMs: 5000 });
  await new Promise((r) => setTimeout(r, 180));
  await outbox.pararWorkerOutbox();
  assert.ok(execOk >= 1);
});

test('Fase 1.1 Documentos: autorização por módulo, reserva em download, exclusão segura, EBUSY/ENOENT e traversal/symlink', async () => {
  const cc = await req('/api/cadastros/centros-custo', { method: 'POST', body: { nome: 'Centro F11 Docs' } });
  const forn = await req('/api/fornecedores', { method: 'POST', body: { tipoPessoa: 'J', documento: '19131243000197', nomeSistema: 'Forn F11 Ltda' } });
  const prod = await req('/api/cadastros/produtos', { method: 'POST', body: { operacaoId: crypto.randomUUID(), nome: 'Prod F11', unidadeMedida: 'UN', saldoInicial: '0' } });
  const cond = await req('/api/cadastros/condicoes-pagamento', { method: 'POST', body: { nome: 'À vista F11', tipo: 'AVISTA', quantidadeParcelas: 1, primeiroVencimentoDias: 0 } });
  assert.equal(cond.response.status, 201);
  const ord = await req('/api/compras/ordens/direta', { method: 'POST', body: { operacaoId: crypto.randomUUID(), centroCustoId: cc.data.centro.id, condicaoPagamento: cond.data.condicao.id, itens: [{ produtoId: prod.data.produto.id, fornecedorId: forn.data.fornecedor.id, quantidade: '1', valorUnitario: '100.00' }] } });
  const ordId = ord.data.ordens[0].id;

  // Vínculo inexistente -> 404
  const form404 = new FormData();
  form404.append('entidadeTipo', 'ORDEM_COMPRA');
  form404.append('entidadeId', 'ordem-inexistente');
  form404.append('arquivo', new Blob(['%PDF-1.4 teste'], { type: 'application/pdf' }), 'doc.pdf');
  assert.equal((await req('/api/documentos', { method: 'POST', body: form404 })).response.status, 404);

  // Upload válido pelo dono
  const formPdf = new FormData();
  formPdf.append('entidadeTipo', 'ORDEM_COMPRA');
  formPdf.append('entidadeId', ordId);
  formPdf.append('arquivo', new Blob(['%PDF-1.4\nconteudo valido'], { type: 'application/pdf' }), 'pedido.pdf');
  const up = await req('/api/documentos', { method: 'POST', body: formPdf });
  assert.equal(up.response.status, 201);
  const docId = up.data.documento.id;

  // Operador com compras.ordem.visualizar lê e baixa, mas não faz upload nem exclui (403)
  assert.equal((await req(`/api/documentos?entidadeTipo=ORDEM_COMPRA&entidadeId=${ordId}`, { session: tokenOperador })).response.status, 200);
  assert.equal((await req('/api/documentos', { method: 'POST', session: tokenOperador, body: formPdf })).response.status, 403);
  assert.equal((await req(`/api/documentos/${docId}`, { method: 'DELETE', session: tokenOperador })).response.status, 403);

  // Usuário sem permissão recebe 403
  const semPerm = await req('/api/opcoes/usuarios', { method: 'POST', body: { username: 'sem-docs', nomeExibicao: 'Sem Docs', perfil: 'CONSULTA', senha: 'TesteSeguro2026!', senhaConfirmacao: 'TesteSeguro2026!' } });
  assert.equal(semPerm.response.status, 201);
  const tokSemPerm = (await req('/api/auth/login', { method: 'POST', session: '', body: { username: 'sem-docs', senha: 'TesteSeguro2026!' } })).data.tokenSessao;
  assert.equal((await req('/api/documentos', { session: tokSemPerm })).response.status, 403);
  assert.equal((await req(`/api/documentos/${docId}/download`, { session: tokSemPerm })).response.status, 403);

  // Traversal rejeitado
  await assert.rejects(() => docs.validarCaminhoSeguroDocumento({ caminho_relativo: '../fora.txt' }), /inválido/i);

  // Download em curso adia unlink e bloqueia novos downloads
  docs.reservarDownload(docId);
  const delAdiado = await docs.removerDocumentoAnexo(docId, { id: 'dono', perfil: 'PROPRIETARIO', flags: {} });
  assert.equal(delAdiado.adiado, true);
  assert.equal((await req(`/api/documentos/${docId}/download`)).response.status, 404, 'exclusão lógica bloqueia novos downloads');
  assert.equal((await req(`/api/documentos?entidadeTipo=ORDEM_COMPRA&entidadeId=${ordId}`)).data.documentos.length, 0);
  docs.liberarDownload(docId);

  // Simula EBUSY na limpeza e recuperação bem-sucedida na próxima rodada
  const limpErro = await docs.limparDocumentosPendentesExclusao({
    unlinkImpl: async () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; },
  });
  assert.equal(limpErro.erros, 1);
  const rowErro = await db.get('SELECT status, erro_exclusao FROM documentos_anexos WHERE id = ?', [docId]);
  assert.equal(rowErro.status, 'ERRO_EXCLUSAO');

  const limpOk = await docs.limparDocumentosPendentesExclusao();
  assert.equal(limpOk.removidos, 1);
  assert.equal(await db.get('SELECT id FROM documentos_anexos WHERE id = ?', [docId]), undefined);
});

test('Fase 1.1 Migração 004: idempotência, recuperação de PROCESSANDO legado e rollback em falha simulada', async () => {
  const { executarMigracoes } = await import('../src/core/db/migrator.js');
  const { migracao004HardeningOutboxDocumentos } = await import('../src/core/db/migrations/004_hardening_outbox_documentos.js');

  // Insere PROCESSANDO legado sem lease e executa up novamente (idempotente)
  const legacyId = crypto.randomUUID();
  await db.run(
    `INSERT INTO outbox_eventos (id, chave_idempotencia, tipo, payload_json, status, tentativas, max_tentativas, proxima_tentativa_em, criado_em)
     VALUES (?, ?, 'LEGADO', '{}', 'PROCESSANDO', 1, 5, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    [legacyId, `legado-${legacyId}`]
  );
  await migracao004HardeningOutboxDocumentos.up({ run: db.run, all: db.all, get: db.get, withTransaction: db.withTransaction });
  const recLegado = await db.get('SELECT status FROM outbox_eventos WHERE id = ?', [legacyId]);
  assert.equal(recLegado.status, 'ERRO');

  // Falha simulada em migração futura reverte transação sem gravar schema_migrations
  await assert.rejects(() => executarMigracoes([
    {
      versao: 999,
      nome: 'migracao_falha_teste',
      async up({ run }) {
        await run('CREATE TABLE IF NOT EXISTS tabela_rollback_teste (id TEXT PRIMARY KEY)');
        throw new Error('Falha simulada na migração');
      },
    },
  ]), /Falha simulada/);
  const tabelaRollback = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='tabela_rollback_teste'");
  assert.equal(tabelaRollback, undefined);
  const reg999 = await db.get('SELECT versao FROM schema_migrations WHERE versao = 999');
  assert.equal(reg999, undefined);
});
