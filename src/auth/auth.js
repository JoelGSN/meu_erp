/*
  ARQUIVO: src/auth.js
  Autenticacao multiusuario com perfil PROPRIETARIO e flags por modulo.
  - Senha nunca em texto puro (scrypt + salt).
  - Sessao por token aleatorio (hash no banco).
  - Auditoria de acesso/acoes com retencao de ~5 dias.
*/
import crypto from 'node:crypto';
import { all, get, run } from '../core/db.js';
import {
  CODIGOS_PERMISSOES_CATALOGO,
  registrarHistoricoPermissao,
  resolverPermissoesRbacUsuario,
  sincronizarPermissoesIndividuaisUsuario,
} from './rbac.js';

const SESSAO_HORAS = 8;
const PERMISSOES_ESPECIAIS = {
  'compras.solicitacao.criar': 'compras_solicitacao_criar',
  'compras.ordem.criar': 'compras_ordem_criar',
  'compras.ordem.criar_sem_solicitacao': 'compras_ordem_criar_sem_solicitacao',
  'cadastros.grupos_caixa.acessar': 'cadastros_grupos_caixa_acessar',
  'cadastros.contas.acessar': 'cadastros_contas_acessar',
  'cadastros.fornecedores.acessar': 'cadastros_fornecedores_acessar',
  'cadastros.produtos.acessar': 'cadastros_produtos_acessar',
  'cadastros.categorias_produtos.acessar': 'cadastros_categorias_produtos_acessar',
  'cadastros.centros_custo.acessar': 'cadastros_centros_custo_acessar',
  'cadastros.condicoes_pagamento.acessar': 'cadastros_condicoes_pagamento_acessar',
  'cadastros.depositos.acessar': 'cadastros_depositos_acessar',
  'cadastros.motivos_estoque.acessar': 'cadastros_motivos_estoque_acessar',
  'cadastros.parametros_estoque.acessar': 'cadastros_parametros_estoque_acessar',
  'cadastros.tipos_documento.acessar': 'cadastros_tipos_documento_acessar',
  'cadastros.categorias_despesa.acessar': 'cadastros_categorias_despesa_acessar',
  'dashboard.estoque.visualizar': 'dashboard_estoque_visualizar',
  'dashboard.compras.visualizar': 'dashboard_compras_visualizar',
  'dashboard.financeiro.visualizar': 'dashboard_financeiro_visualizar',
  'fiscal.nf.lancar': 'fiscal_nf_lancar',
  'estoque.posicao.visualizar': 'estoque_posicao_visualizar',
  'estoque.movimentacao.registrar': 'estoque_movimentacao_registrar',
  'estoque.movimentacao.consultar': 'estoque_movimentacao_consultar',
  'estoque.entrada.registrar': 'estoque_entrada_registrar',
  'estoque.saida.registrar': 'estoque_saida_registrar',
  'estoque.ajuste.registrar': 'estoque_ajuste_registrar',
  'estoque.transferencia.registrar': 'estoque_transferencia_registrar',
  'estoque.inventario.gerenciar': 'estoque_inventario_gerenciar',
  'estoque.inventario.visualizar': 'estoque_inventario_visualizar',
  'estoque.inventario.realizar': 'estoque_inventario_realizar',
  'estoque.inventario.excluir': 'estoque_inventario_excluir',
  'estoque.relatorios.visualizar': 'estoque_relatorios_visualizar',
  'financeiro.contas_pagar.visualizar': 'financeiro_contas_pagar_visualizar',
  'financeiro.contas_pagar.criar': 'financeiro_contas_pagar_criar',
  'financeiro.contas_pagar.editar': 'financeiro_contas_pagar_editar',
  'financeiro.contas_pagar.pagar': 'financeiro_contas_pagar_pagar',
  'financeiro.contas_pagar.estornar': 'financeiro_contas_pagar_estornar',
  'financeiro.contas_pagar.cancelar': 'financeiro_contas_pagar_cancelar',
  'financeiro.contas_pagar.relatorios': 'financeiro_contas_pagar_relatorios',
  'financeiro.contas_pagar.conferir': 'financeiro_contas_pagar_conferir',
  'financeiro.contas_pagar.exportar': 'financeiro_contas_pagar_exportar',
};

function agoraIso() { return new Date().toISOString(); }
function hashToken(token) { return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex'); }
function timingSafeEqualTexto(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) { const d = bb.length ? bb : Buffer.from([0]); crypto.timingSafeEqual(d,d); return false; }
  return crypto.timingSafeEqual(ba, bb);
}
function normalizarUsername(username) { return String(username || '').trim().toLowerCase(); }
function validarSenhaForte(senha) {
  const s = String(senha || '');
  if (s.length < 8) return 'A senha deve ter pelo menos 8 caracteres.';
  if (s.length > 128) return 'Senha invalida.';
  return null;
}
function criarHashSenha(senha) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  return { hash, salt };
}
function verificarSenha(senha, hashSalvo, saltSalvo) {
  try {
    const esperado = Buffer.from(String(hashSalvo || ''), 'hex');
    const calculado = crypto.scryptSync(String(senha || ''), String(saltSalvo || ''), 64);
    if (esperado.length !== calculado.length) return false;
    return crypto.timingSafeEqual(esperado, calculado);
  } catch { return false; }
}
function boolFlag(v, padrao = 0) {
  if (v === true || v === 1 || v === '1' || v === 'on') return 1;
  if (v === false || v === 0 || v === '0' || v === 'off') return 0;
  return padrao;
}
function sanitizarUsuario(row) {
  if (!row) return null;
  const admin = ['ADMIN','PROPRIETARIO'].includes(String(row.perfil));
  const temCadastro = (coluna) => admin || Number(row[coluna]) === 1;
  return {
    id: row.id,
    username: row.username,
    nomeExibicao: row.nome_exibicao || row.username,
    perfil: row.perfil,
    ativo: Number(row.ativo) === 1,
    flags: {
      flag_extrato: admin || Number(row.flag_extrato) === 1,
      flag_recebimento: admin || Number(row.flag_recebimento) === 1,
      flag_cadastros: admin || [
        'cadastros_grupos_caixa_acessar','cadastros_contas_acessar','cadastros_fornecedores_acessar',
        'cadastros_produtos_acessar','cadastros_categorias_produtos_acessar','cadastros_centros_custo_acessar',
        'cadastros_condicoes_pagamento_acessar','cadastros_depositos_acessar',
        'cadastros_motivos_estoque_acessar','cadastros_parametros_estoque_acessar',
        'cadastros_tipos_documento_acessar',
        'cadastros_categorias_despesa_acessar',
      ].some(temCadastro),
      flag_opcoes: admin || Number(row.flag_opcoes) === 1,
      flag_conciliacao: admin || Number(row.flag_conciliacao) === 1,
      flag_validacao_pix: admin || Number(row.flag_validacao_pix) === 1,
      ...Object.fromEntries(Object.entries(PERMISSOES_ESPECIAIS).map(([nome, coluna]) => [nome, admin || Number(row[coluna]) === 1])),
    },
    criadoEm: row.criado_em,
    atualizadoEm: row.atualizado_em,
  };
}

export function usuarioTemFlag(usuario, flag) {
  if (!usuario) return false;
  if (String(usuario.perfil) === 'PROPRIETARIO' || String(usuario.perfil) === 'ADMIN') return true;
  return Number(usuario[flag] ?? usuario?.flags?.[flag]) === 1;
}

export function usuarioTemPermissaoEspecial(usuario, permissao) {
  if (!usuario) return false;
  if (String(usuario.perfil) === 'PROPRIETARIO' || String(usuario.perfil) === 'ADMIN') return true;
  const flags = usuario.flags || {};
  if (flags[permissao] === true || flags[permissao] === 1) return true;
  const coluna = PERMISSOES_ESPECIAIS[permissao];
  if (!coluna) return false;
  return Number(usuario[coluna]) === 1;
}

async function garantirMigracaoLegado() {
  const qtd = await get('SELECT COUNT(*) AS total FROM usuarios');
  if (Number(qtd?.total || 0) > 0) return;
  const legado = await get('SELECT * FROM usuarios_proprietario ORDER BY criado_em ASC LIMIT 1');
  if (!legado) return;
  const ts = agoraIso();
  await run(`INSERT OR IGNORE INTO usuarios (id, username, nome_exibicao, perfil, password_hash, password_salt, ativo,
      flag_extrato, flag_recebimento, flag_cadastros, flag_opcoes, flag_conciliacao, flag_validacao_pix, criado_em, atualizado_em)
      VALUES (?, ?, ?, 'PROPRIETARIO', ?, ?, 1, 1,1,1,1,1,1, ?, ?)`,
[legado.id, legado.username, legado.username, legado.password_hash, legado.password_salt, legado.criado_em || ts, legado.atualizado_em || ts]);
}

export async function registrarAuditoria({ usuarioId = null, username = null, acao, detalhe = null, ip = null }) {
  try {
    await run(`INSERT INTO logs_acesso (id, usuario_id, username, acao, detalhe, ip, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), usuarioId, username, String(acao || 'ACAO').slice(0, 80), detalhe ? String(detalhe).slice(0, 500) : null, ip ? String(ip).slice(0, 80) : null, agoraIso()]);
  } catch { /* auditoria nao pode quebrar fluxo principal */ }
}

export async function limparAuditoriaAntiga(dias = 5) {
  try {
    const limite = new Date(Date.now() - dias * 24 * 60 * 60 * 1000).toISOString();
    await run('DELETE FROM logs_acesso WHERE criado_em < ?', [limite]);
  } catch { /* noop */ }
}

export async function listarAuditoria({ limite = 100, usuarioId = null } = {}) {
  await limparAuditoriaAntiga(5);
  const lim = Math.min(Math.max(Number(limite) || 100, 1), 500);
  if (usuarioId) {
    return all('SELECT id, usuario_id, username, acao, detalhe, ip, criado_em FROM logs_acesso WHERE usuario_id = ? ORDER BY datetime(criado_em) DESC LIMIT ?', [usuarioId, lim]);
  }
  return all('SELECT id, usuario_id, username, acao, detalhe, ip, criado_em FROM logs_acesso ORDER BY datetime(criado_em) DESC LIMIT ?', [lim]);
}

async function obterUsuarioPorId(id) {
  return get('SELECT * FROM usuarios WHERE id = ? LIMIT 1', [id]);
}
async function obterUsuarioPorUsername(username) {
  return get('SELECT * FROM usuarios WHERE lower(username) = lower(?) LIMIT 1', [normalizarUsername(username)]);
}

export async function obterStatusCadastroProprietario() {
  await garantirMigracaoLegado();
  const dono = await get("SELECT id FROM usuarios WHERE perfil = 'PROPRIETARIO' LIMIT 1");
  if (dono) return { cadastroPermitido: false, proprietarioCadastrado: true };
  const legado = await get('SELECT id FROM usuarios_proprietario ORDER BY criado_em ASC LIMIT 1');
  return { cadastroPermitido: !legado, proprietarioCadastrado: Boolean(legado) };
}

export async function cadastrarProprietario({ username, senha, nomeExibicao }) {
  await garantirMigracaoLegado();
  const existente = await get("SELECT id FROM usuarios WHERE perfil = 'PROPRIETARIO' LIMIT 1");
  const legado = await get('SELECT id FROM usuarios_proprietario ORDER BY criado_em ASC LIMIT 1');
  if (existente || legado) { const err = new Error('Cadastro bloqueado: o proprietario ja esta cadastrado.'); err.status = 403; throw err; }
  const usernameNormalizado = normalizarUsername(username);
  if (!usernameNormalizado) { const err = new Error('Informe um usuario.'); err.status = 400; throw err; }
  const erroSenha = validarSenhaForte(senha);
  if (erroSenha) { const err = new Error(erroSenha); err.status = 400; throw err; }
  const { hash, salt } = criarHashSenha(senha);
  const id = crypto.randomUUID();
  const ts = agoraIso();
  await run(`INSERT INTO usuarios (id, username, nome_exibicao, perfil, password_hash, password_salt, ativo,
    flag_extrato, flag_recebimento, flag_cadastros, flag_opcoes, flag_conciliacao, flag_validacao_pix, criado_em, atualizado_em)
    VALUES (?, ?, ?, 'PROPRIETARIO', ?, ?, 1, 1,1,1,1,1,1, ?, ?)`,
    [id, usernameNormalizado, String(nomeExibicao || usernameNormalizado).trim().slice(0, 80), hash, salt, ts, ts]);
  // mantem compatibilidade com tabela legada
  await run(`INSERT OR IGNORE INTO usuarios_proprietario (id, username, password_hash, password_salt, criado_em, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?)`, [id, usernameNormalizado, hash, salt, ts, ts]);
  await registrarAuditoria({ usuarioId: id, username: usernameNormalizado, acao: 'CADASTRO_PROPRIETARIO', detalhe: 'Proprietario cadastrado' });
  return { id, username: usernameNormalizado };
}

async function criarSessao(usuarioId) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const id = crypto.randomUUID();
  const criadoEm = agoraIso();
  const expiraEm = new Date(Date.now() + SESSAO_HORAS * 60 * 60 * 1000).toISOString();
  await run(`INSERT INTO sessoes_autenticacao (id, usuario_id, token_hash, criado_em, expira_em, revogado_em)
    VALUES (?, ?, ?, ?, ?, NULL)`, [id, usuarioId, tokenHash, criadoEm, expiraEm]);
  return { token, expiraEm, sessaoId: id };
}

export async function loginProprietario({ username, senha, ip }) {
  await garantirMigracaoLegado();
  const usernameNormalizado = normalizarUsername(username);
  let usuario = await obterUsuarioPorUsername(usernameNormalizado);
  if (!usuario) {
    // fallback legado
    const dono = await get('SELECT * FROM usuarios_proprietario ORDER BY criado_em ASC LIMIT 1');
    if (dono && timingSafeEqualTexto(usernameNormalizado, dono.username) && verificarSenha(senha, dono.password_hash, dono.password_salt)) {
      // migra na hora
      const ts = agoraIso();
      await run(`INSERT OR IGNORE INTO usuarios (id, username, nome_exibicao, perfil, password_hash, password_salt, ativo, flag_extrato, flag_recebimento, flag_cadastros, flag_opcoes, flag_conciliacao, flag_validacao_pix, criado_em, atualizado_em)
        VALUES (?, ?, ?, 'PROPRIETARIO', ?, ?, 1,1,1,1,1,1,1, ?, ?)`, [dono.id, dono.username, dono.username, dono.password_hash, dono.password_salt, dono.criado_em || ts, dono.atualizado_em || ts]);
      usuario = await obterUsuarioPorId(dono.id);
    }
  }
  if (!usuario) {
    await registrarAuditoria({ username: usernameNormalizado, acao: 'LOGIN_FALHA', detalhe: 'Usuario nao encontrado', ip });
    const err = new Error('Credenciais invalidas.'); err.status = 401; throw err;
  }
  if (Number(usuario.ativo) !== 1) {
    await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'LOGIN_BLOQUEADO', detalhe: 'Usuario inativo', ip });
    const err = new Error('Usuario inativo.'); err.status = 403; throw err;
  }
  if (!verificarSenha(senha, usuario.password_hash, usuario.password_salt)) {
    await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'LOGIN_FALHA', detalhe: 'Senha invalida', ip });
    const err = new Error('Credenciais invalidas.'); err.status = 401; throw err;
  }
  const sessao = await criarSessao(usuario.id);
  await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'LOGIN_OK', detalhe: 'Login realizado', ip });
  const usuarioSan = sanitizarUsuario(usuario);
  const rbac = await resolverPermissoesRbacUsuario(usuario.id, usuarioSan.flags, usuarioSan.perfil);
  usuarioSan.flags = rbac.flags;
  usuarioSan.alcadas = rbac.alcadas;
  usuarioSan.perfisRbac = rbac.perfis;
  return { autenticado: true, usuario: usuarioSan, tokenSessao: sessao.token, expiraEm: sessao.expiraEm };
}

export async function validarSessaoPorToken(tokenSessao) {
  await garantirMigracaoLegado();
  const token = String(tokenSessao || '').trim();
  if (!token) return null;
  const tokenHash = hashToken(token);
  const sessao = await get(
    `SELECT s.id, s.usuario_id, s.expira_em, s.revogado_em,
            u.id as u_id, u.username, u.nome_exibicao, u.perfil, u.ativo,
            u.flag_extrato, u.flag_recebimento, u.flag_cadastros, u.flag_opcoes, u.flag_conciliacao, u.flag_validacao_pix,
            u.compras_solicitacao_criar, u.compras_ordem_criar, u.compras_ordem_criar_sem_solicitacao,
            u.cadastros_grupos_caixa_acessar, u.cadastros_contas_acessar, u.cadastros_fornecedores_acessar,
            u.cadastros_produtos_acessar, u.cadastros_categorias_produtos_acessar,
            u.cadastros_centros_custo_acessar, u.cadastros_condicoes_pagamento_acessar, u.cadastros_depositos_acessar,
            u.cadastros_motivos_estoque_acessar, u.cadastros_parametros_estoque_acessar,
            u.cadastros_tipos_documento_acessar,
            u.cadastros_categorias_despesa_acessar,
            u.dashboard_estoque_visualizar, u.dashboard_compras_visualizar, u.dashboard_financeiro_visualizar,
            u.fiscal_nf_lancar,
            u.estoque_posicao_visualizar, u.estoque_movimentacao_registrar, u.estoque_movimentacao_consultar,
            u.estoque_entrada_registrar, u.estoque_saida_registrar, u.estoque_ajuste_registrar,
            u.estoque_transferencia_registrar, u.estoque_inventario_gerenciar,
            u.estoque_inventario_visualizar, u.estoque_inventario_realizar, u.estoque_inventario_excluir,
            u.estoque_relatorios_visualizar,
            u.financeiro_contas_pagar_visualizar, u.financeiro_contas_pagar_criar, u.financeiro_contas_pagar_editar,
            u.financeiro_contas_pagar_pagar, u.financeiro_contas_pagar_estornar, u.financeiro_contas_pagar_cancelar,
            u.financeiro_contas_pagar_relatorios, u.financeiro_contas_pagar_conferir, u.financeiro_contas_pagar_exportar
     FROM sessoes_autenticacao s
     JOIN usuarios u ON u.id = s.usuario_id
     WHERE s.token_hash = ?
     LIMIT 1`,
    [tokenHash]
  );
  if (sessao) {
    if (sessao.revogado_em) return null;
    if (new Date(sessao.expira_em).getTime() <= Date.now()) return null;
    if (Number(sessao.ativo) !== 1) return null;
    const usuarioSan = sanitizarUsuario({
        id: sessao.u_id, username: sessao.username, nome_exibicao: sessao.nome_exibicao, perfil: sessao.perfil, ativo: sessao.ativo,
        flag_extrato: sessao.flag_extrato, flag_recebimento: sessao.flag_recebimento, flag_cadastros: sessao.flag_cadastros,
        flag_opcoes: sessao.flag_opcoes, flag_conciliacao: sessao.flag_conciliacao, flag_validacao_pix: sessao.flag_validacao_pix,
        compras_solicitacao_criar: sessao.compras_solicitacao_criar, compras_ordem_criar: sessao.compras_ordem_criar,
        compras_ordem_criar_sem_solicitacao: sessao.compras_ordem_criar_sem_solicitacao,
        cadastros_grupos_caixa_acessar: sessao.cadastros_grupos_caixa_acessar,
        cadastros_contas_acessar: sessao.cadastros_contas_acessar,
        cadastros_fornecedores_acessar: sessao.cadastros_fornecedores_acessar,
        cadastros_produtos_acessar: sessao.cadastros_produtos_acessar,
        cadastros_categorias_produtos_acessar: sessao.cadastros_categorias_produtos_acessar,
        cadastros_centros_custo_acessar: sessao.cadastros_centros_custo_acessar,
        cadastros_condicoes_pagamento_acessar: sessao.cadastros_condicoes_pagamento_acessar,
        cadastros_depositos_acessar: sessao.cadastros_depositos_acessar,
        cadastros_motivos_estoque_acessar: sessao.cadastros_motivos_estoque_acessar,
        cadastros_parametros_estoque_acessar: sessao.cadastros_parametros_estoque_acessar,
        cadastros_tipos_documento_acessar: sessao.cadastros_tipos_documento_acessar,
        cadastros_categorias_despesa_acessar: sessao.cadastros_categorias_despesa_acessar,
        dashboard_estoque_visualizar: sessao.dashboard_estoque_visualizar,
        dashboard_compras_visualizar: sessao.dashboard_compras_visualizar,
        dashboard_financeiro_visualizar: sessao.dashboard_financeiro_visualizar,
        fiscal_nf_lancar: sessao.fiscal_nf_lancar,
        estoque_posicao_visualizar: sessao.estoque_posicao_visualizar,
        estoque_movimentacao_registrar: sessao.estoque_movimentacao_registrar,
        estoque_movimentacao_consultar: sessao.estoque_movimentacao_consultar,
        estoque_entrada_registrar: sessao.estoque_entrada_registrar,
        estoque_saida_registrar: sessao.estoque_saida_registrar,
        estoque_ajuste_registrar: sessao.estoque_ajuste_registrar,
        estoque_transferencia_registrar: sessao.estoque_transferencia_registrar,
        estoque_inventario_gerenciar: sessao.estoque_inventario_gerenciar,
        estoque_inventario_visualizar: sessao.estoque_inventario_visualizar,
        estoque_inventario_realizar: sessao.estoque_inventario_realizar,
        estoque_inventario_excluir: sessao.estoque_inventario_excluir,
        estoque_relatorios_visualizar: sessao.estoque_relatorios_visualizar,
        financeiro_contas_pagar_visualizar: sessao.financeiro_contas_pagar_visualizar,
        financeiro_contas_pagar_criar: sessao.financeiro_contas_pagar_criar,
        financeiro_contas_pagar_editar: sessao.financeiro_contas_pagar_editar,
        financeiro_contas_pagar_pagar: sessao.financeiro_contas_pagar_pagar,
        financeiro_contas_pagar_estornar: sessao.financeiro_contas_pagar_estornar,
        financeiro_contas_pagar_cancelar: sessao.financeiro_contas_pagar_cancelar,
        financeiro_contas_pagar_relatorios: sessao.financeiro_contas_pagar_relatorios,
        financeiro_contas_pagar_conferir: sessao.financeiro_contas_pagar_conferir,
        financeiro_contas_pagar_exportar: sessao.financeiro_contas_pagar_exportar,
      });
    const rbac = await resolverPermissoesRbacUsuario(sessao.u_id, usuarioSan.flags, usuarioSan.perfil);
    usuarioSan.flags = rbac.flags;
    usuarioSan.alcadas = rbac.alcadas;
    usuarioSan.perfisRbac = rbac.perfis;
    return {
      sessaoId: sessao.id,
      usuarioId: sessao.u_id,
      username: sessao.username,
      expiraEm: sessao.expira_em,
      usuario: usuarioSan,
    };
  }
  // fallback legado (sessoes antigas vinculadas a usuarios_proprietario)
  const sessaoLeg = await get(
    `SELECT s.id, s.usuario_id, s.expira_em, s.revogado_em, u.username
     FROM sessoes_autenticacao s
     JOIN usuarios_proprietario u ON u.id = s.usuario_id
     WHERE s.token_hash = ?
     LIMIT 1`,
    [tokenHash]
  );
  if (!sessaoLeg) return null;
  if (sessaoLeg.revogado_em) return null;
  if (new Date(sessaoLeg.expira_em).getTime() <= Date.now()) return null;
  // garante migracao
  const dono = await get('SELECT * FROM usuarios_proprietario WHERE id = ? LIMIT 1', [sessaoLeg.usuario_id]);
  if (dono) {
    const ts = agoraIso();
    await run(`INSERT OR IGNORE INTO usuarios (id, username, nome_exibicao, perfil, password_hash, password_salt, ativo, flag_extrato, flag_recebimento, flag_cadastros, flag_opcoes, flag_conciliacao, flag_validacao_pix, criado_em, atualizado_em)
      VALUES (?, ?, ?, 'PROPRIETARIO', ?, ?, 1,1,1,1,1,1,1, ?, ?)`, [dono.id, dono.username, dono.username, dono.password_hash, dono.password_salt, dono.criado_em || ts, dono.atualizado_em || ts]);
    const migrado = await obterUsuarioPorId(dono.id);
    if (migrado) return { sessaoId: sessaoLeg.id, usuarioId: migrado.id, username: migrado.username, expiraEm: sessaoLeg.expira_em, usuario: sanitizarUsuario(migrado) };
  }
  return { sessaoId: sessaoLeg.id, usuarioId: sessaoLeg.usuario_id, username: sessaoLeg.username, expiraEm: sessaoLeg.expira_em, usuario: { id: sessaoLeg.usuario_id, username: sessaoLeg.username, perfil: 'PROPRIETARIO', flags: { flag_extrato:true, flag_recebimento:true, flag_cadastros:true, flag_opcoes:true, flag_conciliacao:true, flag_validacao_pix:true }, ativo: true } };
}

export async function revogarSessao(tokenSessao) {
  const token = String(tokenSessao || '').trim();
  if (!token) return { ok: true };
  const tokenHash = hashToken(token);
  const sessao = await get(`SELECT s.id, s.usuario_id, u.username FROM sessoes_autenticacao s LEFT JOIN usuarios u ON u.id=s.usuario_id WHERE s.token_hash=? LIMIT 1`, [tokenHash]);
  await run('UPDATE sessoes_autenticacao SET revogado_em = ? WHERE token_hash = ? AND revogado_em IS NULL', [agoraIso(), tokenHash]);
  if (sessao) await registrarAuditoria({ usuarioId: sessao.usuario_id, username: sessao.username, acao: 'LOGOUT', detalhe: 'Sessao encerrada' });
  return { ok: true };
}

export async function encerrarTodasSessoes() {
  await run('UPDATE sessoes_autenticacao SET revogado_em = ? WHERE revogado_em IS NULL', [agoraIso()]);
  return { ok: true };
}

export async function confirmarSenhaProprietario(usuarioId, senha) {
  // Compatibilidade de nome: confirma senha do usuario autenticado.
  let dono = await get('SELECT id, username, password_hash, password_salt FROM usuarios WHERE id = ? LIMIT 1', [usuarioId]);
  if (!dono) {
    dono = await get('SELECT id, username, password_hash, password_salt FROM usuarios_proprietario WHERE id = ? LIMIT 1', [usuarioId]);
  }
  if (!dono) { const err = new Error('Sessao invalida.'); err.status = 401; throw err; }
  if (!verificarSenha(senha, dono.password_hash, dono.password_salt)) {
    const err = new Error('Senha de confirmacao invalida.'); err.status = 401; throw err;
  }
  return true;
}

export function extrairTokenSessao(req) {
  const h = req.headers?.['x-session-token'];
  if (typeof h === 'string' && h.trim()) return h.trim();
  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

function extrairPermissoesRbacPayload(payload) {
  const resultado = {};
  for (const codigo of CODIGOS_PERMISSOES_CATALOGO) {
    if (codigo.startsWith('flag_') || Object.prototype.hasOwnProperty.call(PERMISSOES_ESPECIAIS, codigo)) continue;
    if (payload?.[codigo] !== undefined) {
      resultado[codigo] = boolFlag(payload[codigo], 0) === 1;
    }
  }
  return resultado;
}

async function enriquecerUsuarioComRbac(usuario) {
  if (!usuario) return null;
  const rbac = await resolverPermissoesRbacUsuario(usuario.id, usuario.flags, usuario.perfil);
  usuario.flags = rbac.flags;
  usuario.alcadas = rbac.alcadas;
  usuario.perfisRbac = rbac.perfis;
  return usuario;
}

export async function listarUsuarios() {
  await garantirMigracaoLegado();
  const rows = await all(`SELECT *
    FROM usuarios ORDER BY CASE perfil WHEN 'PROPRIETARIO' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END, username ASC`);
  return Promise.all(rows.map((row) => enriquecerUsuarioComRbac(sanitizarUsuario(row))));
}

export async function criarUsuario(payload, ator) {
  await garantirMigracaoLegado();
  const username = normalizarUsername(payload?.username);
  if (!username || username.length < 3) { const err = new Error('Usuario deve ter pelo menos 3 caracteres.'); err.status = 400; throw err; }
  if (!/^[a-z0-9._-]+$/.test(username)) { const err = new Error('Usuario invalido. Use letras, numeros, ponto, _ ou -.'); err.status = 400; throw err; }
  const existente = await obterUsuarioPorUsername(username);
  if (existente) { const err = new Error('Ja existe um usuario com esse nome.'); err.status = 409; throw err; }
  const senha = String(payload?.senha || '');
  const erroSenha = validarSenhaForte(senha);
  if (erroSenha) { const err = new Error(erroSenha); err.status = 400; throw err; }
  const perfilBruto = String(payload?.perfil || 'OPERADOR').trim().toUpperCase();
  if (perfilBruto !== 'OPERADOR' && perfilBruto !== 'CONSULTA' && perfilBruto !== 'ADMIN' && perfilBruto !== 'PROPRIETARIO') { const err = new Error('Perfil invalido.'); err.status = 400; throw err; }
  const perfil = perfilBruto;
  if ((perfil === 'ADMIN' || perfil === 'PROPRIETARIO') && String(ator?.perfil) !== 'PROPRIETARIO') {
    const err = new Error('Somente o proprietario pode criar usuario ADMIN ou PROPRIETARIO.'); err.status = 403; throw err;
  }
  if (perfil === 'PROPRIETARIO') {
    const ja = await get("SELECT id FROM usuarios WHERE perfil='PROPRIETARIO' LIMIT 1");
    if (ja) { const err = new Error('Ja existe um proprietario.'); err.status = 409; throw err; }
  }
  if (String(ator?.perfil || '') !== 'PROPRIETARIO' && boolFlag(payload?.flag_opcoes, 0) === 1) {
    const err = new Error('Somente o proprietario pode conceder flag_opcoes.'); err.status = 403; throw err;
  }
  const { hash, salt } = criarHashSenha(senha);
  const id = crypto.randomUUID();
  const ts = agoraIso();
  const flags = {
    flag_extrato: perfil === 'PROPRIETARIO' || perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_extrato, 0),
    flag_recebimento: perfil === 'PROPRIETARIO' || perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_recebimento, 0),
    flag_cadastros: perfil === 'PROPRIETARIO' || perfil === 'ADMIN' ? 1 : 0,
    flag_opcoes: perfil === 'PROPRIETARIO' || perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_opcoes, 0),
    flag_conciliacao: perfil === 'PROPRIETARIO' || perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_conciliacao, 0),
    flag_validacao_pix: perfil === 'PROPRIETARIO' || perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_validacao_pix, 0),
  };
  const flagsEspeciais = Object.fromEntries(Object.entries(PERMISSOES_ESPECIAIS).map(([nome, coluna]) => [coluna, perfil === 'ADMIN' || perfil === 'PROPRIETARIO' ? 1 : boolFlag(payload?.[nome], 0)]));
  const ativo = boolFlag(payload?.ativo, 1);
  if (!ativo && !['ADMIN','PROPRIETARIO'].includes(String(ator?.perfil || ''))) {
    const err = new Error('Somente ADMIN ou PROPRIETARIO pode criar usuario inativo.'); err.status = 403; throw err;
  }
  const colunasEspecializadas = Object.values(PERMISSOES_ESPECIAIS);
  const colunasUsuario = ['id','username','nome_exibicao','perfil','password_hash','password_salt','ativo','flag_extrato','flag_recebimento','flag_cadastros','flag_opcoes','flag_conciliacao','flag_validacao_pix',...colunasEspecializadas,'criado_em','atualizado_em'];
  const valoresUsuario = [id, username, String(payload?.nomeExibicao || username).trim().slice(0,80), perfil, hash, salt, ativo,
    flags.flag_extrato, flags.flag_recebimento, flags.flag_cadastros, flags.flag_opcoes, flags.flag_conciliacao, flags.flag_validacao_pix,
    ...colunasEspecializadas.map((coluna) => flagsEspeciais[coluna]), ts, ts];
  await run(`INSERT INTO usuarios (${colunasUsuario.join(',')}) VALUES (${colunasUsuario.map(() => '?').join(',')})`, valoresUsuario);
  if (perfil !== 'ADMIN' && perfil !== 'PROPRIETARIO') {
    await sincronizarPermissoesIndividuaisUsuario(id, extrairPermissoesRbacPayload(payload), ator);
  }
  await registrarAuditoria({ usuarioId: ator?.id, username: ator?.username, acao: 'USUARIO_CRIADO', detalhe: `Usuario criado: ${username} (${perfil})` });
  return enriquecerUsuarioComRbac(sanitizarUsuario(await obterUsuarioPorId(id)));
}

export async function atualizarUsuario(id, payload, ator) {
  await garantirMigracaoLegado();
  const atual = await obterUsuarioPorId(id);
  if (!atual) { const err = new Error('Usuario nao encontrado.'); err.status = 404; throw err; }
  if (String(atual.perfil) === 'ADMIN' && String(ator?.perfil) !== 'PROPRIETARIO') {
    const err = new Error('Somente o proprietario pode editar um usuario ADMIN.'); err.status = 403; throw err;
  }
  if (String(atual.perfil) === 'PROPRIETARIO') {
    const nome = String(payload?.nomeExibicao ?? atual.nome_exibicao ?? atual.username).trim().slice(0,80);
    let hash = atual.password_hash, salt = atual.password_salt;
    if (String(payload?.senha || '').trim()) {
      const erroSenha = validarSenhaForte(payload.senha);
      if (erroSenha) { const err = new Error(erroSenha); err.status = 400; throw err; }
      const hs = criarHashSenha(payload.senha); hash = hs.hash; salt = hs.salt;
    }
    const ts = agoraIso();
    await run(`UPDATE usuarios SET nome_exibicao=?, password_hash=?, password_salt=?, atualizado_em=? WHERE id=?`,
      [nome, hash, salt, ts, atual.id]);
    await registrarAuditoria({ usuarioId: ator?.id, username: ator?.username, acao: 'USUARIO_EDITADO', detalhe: `Proprietario editado: ${atual.username}` });
    return sanitizarUsuario(await obterUsuarioPorId(atual.id));
  }
  const nome = String(payload?.nomeExibicao ?? atual.nome_exibicao ?? atual.username).trim().slice(0,80);
  const username = normalizarUsername(payload?.username ?? atual.username);
  if (!username || username.length < 3) { const err = new Error('Usuario deve ter pelo menos 3 caracteres.'); err.status = 400; throw err; }
  if (!/^[a-z0-9._-]+$/.test(username)) { const err = new Error('Usuario invalido. Use letras, numeros, ponto, _ ou -.'); err.status = 400; throw err; }
  const usuarioComMesmoLogin = await obterUsuarioPorUsername(username);
  if (usuarioComMesmoLogin && usuarioComMesmoLogin.id !== atual.id) { const err = new Error('Ja existe um usuario com esse nome.'); err.status = 409; throw err; }
  const perfil = String(payload?.perfil ?? atual.perfil).trim().toUpperCase();
  if (perfil !== 'OPERADOR' && perfil !== 'CONSULTA' && perfil !== 'ADMIN') { const err = new Error('Perfil invalido.'); err.status = 400; throw err; }
  if (perfil === 'ADMIN' && String(ator?.perfil) !== 'PROPRIETARIO') {
    const err = new Error('Somente o proprietario pode definir o perfil ADMIN.'); err.status = 403; throw err;
  }
  const ativo = boolFlag(payload?.ativo, Number(atual.ativo));
  const atorEhProprietario = String(ator?.perfil || '') === 'PROPRIETARIO';
  const editandoPropriaConta = Boolean(ator?.id && String(ator.id) === String(atual.id));
  const permissoesRbacPayload = extrairPermissoesRbacPayload(payload);
  const antesEnriquecido = await enriquecerUsuarioComRbac(sanitizarUsuario(atual));
  if (!atorEhProprietario && editandoPropriaConta) {
    const tentouAlterarPrivilegio =
      (payload?.perfil !== undefined && perfil !== String(atual.perfil)) ||
      (payload?.ativo !== undefined && ativo !== Number(atual.ativo)) ||
      ['flag_extrato', 'flag_recebimento', 'flag_cadastros', 'flag_opcoes', 'flag_conciliacao', 'flag_validacao_pix']
        .some((f) => payload?.[f] !== undefined && boolFlag(payload[f], Number(atual[f])) !== Number(atual[f])) ||
      Object.entries(PERMISSOES_ESPECIAIS)
        .some(([nome, coluna]) => payload?.[nome] !== undefined && boolFlag(payload[nome], Number(atual[coluna] || 0)) !== Number(atual[coluna] || 0)) ||
      Object.entries(permissoesRbacPayload)
        .some(([nome, ativoNovo]) => Boolean(antesEnriquecido?.flags?.[nome]) !== ativoNovo);
    if (tentouAlterarPrivilegio) {
      const err = new Error('Nao e permitido alterar os proprios privilegios ou perfil.'); err.status = 403; throw err;
    }
  }
  if (!atorEhProprietario && boolFlag(payload?.flag_opcoes, Number(atual.flag_opcoes)) !== Number(atual.flag_opcoes)) {
    const err = new Error('Somente o proprietario pode conceder ou revogar flag_opcoes.'); err.status = 403; throw err;
  }
  if (ativo !== Number(atual.ativo)) {
    const perfilAtor = String(ator?.perfil || '');
    if (perfilAtor !== 'ADMIN' && perfilAtor !== 'PROPRIETARIO') {
      const err = new Error('Somente ADMIN ou PROPRIETARIO pode alterar o status dos usuarios.'); err.status = 403; throw err;
    }
    if (!ativo && ator?.id === atual.id) { const err = new Error('Voce nao pode inativar sua propria conta.'); err.status = 400; throw err; }
  }
  const flags = {
    flag_extrato: perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_extrato, atual.flag_extrato),
    flag_recebimento: perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_recebimento, atual.flag_recebimento),
    flag_cadastros: perfil === 'ADMIN' ? 1 : 0,
    flag_opcoes: perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_opcoes, atual.flag_opcoes),
    flag_conciliacao: perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_conciliacao, atual.flag_conciliacao),
    flag_validacao_pix: perfil === 'ADMIN' ? 1 : boolFlag(payload?.flag_validacao_pix, atual.flag_validacao_pix),
  };
  const flagsEspeciais = Object.fromEntries(Object.entries(PERMISSOES_ESPECIAIS).map(([nome, coluna]) => [coluna, perfil === 'ADMIN' ? 1 : boolFlag(payload?.[nome], Number(atual[coluna] || 0))]));
  let hash = atual.password_hash, salt = atual.password_salt;
  if (String(payload?.senha || '').trim()) {
    const erroSenha = validarSenhaForte(payload.senha);
    if (erroSenha) { const err = new Error(erroSenha); err.status = 400; throw err; }
    const hs = criarHashSenha(payload.senha); hash = hs.hash; salt = hs.salt;
  }
  const ts = agoraIso();
  const assignmentsEspecializadas = Object.values(PERMISSOES_ESPECIAIS).map((coluna) => `${coluna}=?`).join(',');
  await run(`UPDATE usuarios SET username=?, nome_exibicao=?, perfil=?, ativo=?, flag_extrato=?, flag_recebimento=?, flag_cadastros=?, flag_opcoes=?, flag_conciliacao=?, flag_validacao_pix=?, ${assignmentsEspecializadas}, password_hash=?, password_salt=?, atualizado_em=? WHERE id=?`,
    [username, nome, perfil, ativo, flags.flag_extrato, flags.flag_recebimento, flags.flag_cadastros, flags.flag_opcoes, flags.flag_conciliacao, flags.flag_validacao_pix,
      ...Object.values(PERMISSOES_ESPECIAIS).map((coluna) => flagsEspeciais[coluna]), hash, salt, ts, atual.id]);
  if (!ativo) await run('UPDATE sessoes_autenticacao SET revogado_em=? WHERE usuario_id=? AND revogado_em IS NULL', [ts, atual.id]);
  if (perfil !== 'ADMIN') {
    await sincronizarPermissoesIndividuaisUsuario(atual.id, permissoesRbacPayload, ator);
  }
  const atualizado = await enriquecerUsuarioComRbac(sanitizarUsuario(await obterUsuarioPorId(atual.id)));
  await registrarHistoricoPermissao({
    usuarioId: atual.id,
    usuarioUsername: atualizado.username,
    ator,
    tipoAlteracao: 'FLAGS_ATUALIZADAS',
    antes: antesEnriquecido?.flags || sanitizarUsuario(atual).flags,
    depois: atualizado.flags,
    motivo: 'Edição de usuário e permissões',
  });
  await registrarAuditoria({ usuarioId: ator?.id, username: ator?.username, acao: 'USUARIO_EDITADO', detalhe: `Usuario editado: ${atual.username}` });
  return atualizado;
}

export async function alterarStatusUsuario(id, ativoSolicitado, ator) {
  await garantirMigracaoLegado();
  const perfilAtor = String(ator?.perfil || '');
  if (perfilAtor !== 'ADMIN' && perfilAtor !== 'PROPRIETARIO') {
    const err = new Error('Somente ADMIN ou PROPRIETARIO pode alterar o status dos usuarios.'); err.status = 403; throw err;
  }
  const atual = await obterUsuarioPorId(id);
  if (!atual) { const err = new Error('Usuario nao encontrado.'); err.status = 404; throw err; }
  if (String(atual.perfil) === 'PROPRIETARIO') { const err = new Error('O usuario PROPRIETARIO nao pode ser inativado.'); err.status = 403; throw err; }
  if (ator?.id && ator.id === atual.id) { const err = new Error('Voce nao pode inativar sua propria conta.'); err.status = 400; throw err; }
  const ativo = boolFlag(ativoSolicitado, Number(atual.ativo));
  const ts = agoraIso();
  await run('UPDATE usuarios SET ativo=?, atualizado_em=? WHERE id=?', [ativo, ts, atual.id]);
  if (!ativo) await run('UPDATE sessoes_autenticacao SET revogado_em=? WHERE usuario_id=? AND revogado_em IS NULL', [ts, atual.id]);
  await registrarAuditoria({ usuarioId: ator?.id, username: ator?.username, acao: ativo ? 'USUARIO_ATIVADO' : 'USUARIO_INATIVADO', detalhe: `Usuario ${ativo ? 'ativado' : 'inativado'}: ${atual.username}` });
  return sanitizarUsuario(await obterUsuarioPorId(atual.id));
}

export async function removerUsuario(id, ator) {
  await garantirMigracaoLegado();
  const atual = await obterUsuarioPorId(id);
  if (!atual) { const err = new Error('Usuario nao encontrado.'); err.status = 404; throw err; }
  if (String(atual.perfil) === 'PROPRIETARIO') { const err = new Error('Nao e permitido remover o proprietario.'); err.status = 403; throw err; }
  if (ator?.id && ator.id === atual.id) { const err = new Error('Voce nao pode remover o proprio usuario.'); err.status = 400; throw err; }
  await run('UPDATE sessoes_autenticacao SET revogado_em=? WHERE usuario_id=? AND revogado_em IS NULL', [agoraIso(), atual.id]);
  await run('DELETE FROM usuarios WHERE id=?', [atual.id]);
  await registrarAuditoria({ usuarioId: ator?.id, username: ator?.username, acao: 'USUARIO_REMOVIDO', detalhe: `Usuario removido: ${atual.username}` });
  return { ok: true };
}

export async function atualizarProprioPerfil(usuarioId, { nomeExibicao, senhaAtual, novaSenha } = {}) {
  await garantirMigracaoLegado();
  const atual = await obterUsuarioPorId(usuarioId);
  if (!atual) { const err = new Error('Usuario nao encontrado.'); err.status = 404; throw err; }

  const nome = nomeExibicao !== undefined
    ? String(nomeExibicao || '').trim().slice(0, 80)
    : (atual.nome_exibicao || atual.username);
  if (!nome) { const err = new Error('Informe um nome de exibicao valido.'); err.status = 400; throw err; }

  let hash = atual.password_hash;
  let salt = atual.password_salt;
  const querAlterarSenha = String(novaSenha || '').trim().length > 0;
  if (querAlterarSenha) {
    if (!String(senhaAtual || '')) {
      const err = new Error('Informe a senha atual para alterar a senha.'); err.status = 400; throw err;
    }
    if (!verificarSenha(senhaAtual, atual.password_hash, atual.password_salt)) {
      const err = new Error('Senha atual invalida.'); err.status = 401; throw err;
    }
    const erroSenha = validarSenhaForte(novaSenha);
    if (erroSenha) { const err = new Error(erroSenha); err.status = 400; throw err; }
    const hs = criarHashSenha(novaSenha);
    hash = hs.hash;
    salt = hs.salt;
  }

  const ts = agoraIso();
  await run(
    'UPDATE usuarios SET nome_exibicao = ?, password_hash = ?, password_salt = ?, atualizado_em = ? WHERE id = ?',
    [nome, hash, salt, ts, atual.id]
  );
  await registrarAuditoria({
    usuarioId: atual.id,
    username: atual.username,
    acao: 'PERFIL_PROPRIO_ATUALIZADO',
    detalhe: querAlterarSenha ? 'Nome e senha atualizados pelo proprio usuario' : 'Nome de exibicao atualizado pelo proprio usuario',
  });
  const atualizado = sanitizarUsuario(await obterUsuarioPorId(atual.id));
  const rbac = await resolverPermissoesRbacUsuario(atual.id, atualizado.flags, atualizado.perfil);
  atualizado.flags = rbac.flags;
  atualizado.alcadas = rbac.alcadas;
  atualizado.perfisRbac = rbac.perfis;
  return atualizado;
}

const SEGREDO_OPERADOR_PDV = crypto.randomBytes(32);

export function verificarTokenOperadorPdv(token) {
  const bruto = String(token || '').trim();
  const partes = bruto.split('.');
  if (partes.length !== 2) return null;
  const [payloadB64, sigB64] = partes;
  const esperado = crypto.createHmac('sha256', SEGREDO_OPERADOR_PDV).update(payloadB64).digest('base64url');
  const a = Buffer.from(sigB64);
  const b = Buffer.from(esperado);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const dados = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!dados?.id || !dados?.username || !dados?.exp || Date.now() > Number(dados.exp)) return null;
    return dados;
  } catch {
    return null;
  }
}

export async function autenticarOperadorPdv({ username, senha, ip = null } = {}) {
  const usernameNormalizado = normalizarUsername(username);
  if (!usernameNormalizado || !String(senha || '')) {
    const err = new Error('Informe usuário e senha do operador.');
    err.status = 400;
    throw err;
  }
  const usuario = await obterUsuarioPorUsername(usernameNormalizado);
  if (!usuario) {
    await registrarAuditoria({ username: usernameNormalizado, acao: 'PDV_OPERADOR_FALHA', detalhe: 'Operador nao encontrado', ip });
    const err = new Error('Credenciais de operador inválidas.');
    err.status = 401;
    throw err;
  }
  if (Number(usuario.ativo) !== 1) {
    await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'PDV_OPERADOR_BLOQUEADO', detalhe: 'Operador inativo', ip });
    const err = new Error('Operador inativo.');
    err.status = 403;
    throw err;
  }
  if (!verificarSenha(String(senha), usuario.password_hash, usuario.password_salt)) {
    await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'PDV_OPERADOR_FALHA', detalhe: 'Senha invalida', ip });
    const err = new Error('Credenciais de operador inválidas.');
    err.status = 401;
    throw err;
  }

  const operador = {
    id: usuario.id,
    username: usuario.username,
    nomeExibicao: usuario.nome_exibicao || usuario.username,
    perfil: usuario.perfil,
  };
  const payloadB64 = Buffer.from(JSON.stringify({
    ...operador,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  })).toString('base64url');
  const sigB64 = crypto.createHmac('sha256', SEGREDO_OPERADOR_PDV).update(payloadB64).digest('base64url');
  await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'PDV_OPERADOR_OK', detalhe: 'Sublogin PDV autenticado', ip });
  return { operador, operadorToken: `${payloadB64}.${sigB64}` };
}
