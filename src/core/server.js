/*
  ============================================================
  ARQUIVO: src/server.js
  ============================================================
  PARA QUE SERVE?
  - Subir a API HTTP com Express.
  - Servir o frontend (pasta frontend).
  - Expor rotas para sincronizar e consultar dados do Banco Inter.

  SEGURANÇA:
  - Não expõe segredos do .env.
  - Retorna mensagens seguras em erros 5xx.
  - Desativa x-powered-by e adiciona headers básicos.
  - Valida assinatura de webhook usando rawBody + crypto.timingSafeEqual.
  - Protege rotas /api/* com token (x-api-token/Bearer), exceto webhook por assinatura.
*/

import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import multer from 'multer';
import { fileURLToPath } from 'node:url';

import { initDb, closeDb } from './db.js';
import {
  sincronizarBancoInter,
  listarContasBancoInter,
  listarTransacoesBancoInter,
} from '../extrato/sync.js';
import { atualizarItemBancoInterNaPluggy } from '../atualizacao_pluggy/atualizarItemBancoInter.js';
import {
  BANCO_INTER_CONFIG,
  obterUrlLocal,
  obterConfigWebhookBancoInter,
} from '../config/bancoInterConfig.js';
import {
  validarAssinaturaWebhookBancoInter,
  processarEventoWebhookBancoInter,
  extrairNomeEventoWebhookBancoInter,
  listarEventosWebhookBancoInter,
  ehEventoWebhookSuportado,
} from '../pix/bancoInterWebhook.js';
import { obterCredenciaisPluggy } from '../config/bancoInterConfig.js';
import { autenticarSessao, exigirFlag } from '../middleware/autenticarSessao.js';
import {
  obterStatusCadastroProprietario,
  cadastrarProprietario,
  loginProprietario,
  revogarSessao,
  confirmarSenhaProprietario,
  extrairTokenSessao,
  validarSessaoPorToken,
  listarUsuarios,
  criarUsuario,
  atualizarUsuario,
  alterarStatusUsuario,
  removerUsuario,
  listarAuditoria,
  limparAuditoriaAntiga,
  registrarAuditoria,
  encerrarTodasSessoes,
} from '../auth/auth.js';
import { get, run } from './db.js';
import { listarConciliacao, obterResumoConciliacao, conciliarGrupo, desfazerConciliacaoGrupo, salvarGruposCaixaExtrato } from '../conciliacao/conciliacao.js';
import {
  obterOuCriarRecebedorPixBancoInter,
  atualizarStatusCobrancaRecebimentoPixBancoInter,
  listarCobrancasRecebimentoPixBancoInter,
  gerarCobrancaRecebimentoPixComAtualizacaoInteligente,
  listarCobrancasParaValidacaoPix,
  inutilizarCobrancaPix,
  desfazerInutilizacaoCobrancaPix,
  inutilizarCobrancasPixEmLote,
  desfazerInutilizacaoCobrancasPixEmLote,
} from '../pix/bancoInterPix.js';
import {
  listarChavesPix, criarChavePix, atualizarChavePix, removerChavePix,
  listarBancosCadastrados, criarBancoCadastrado, atualizarBancoCadastrado, removerBancoCadastrado, obterBancoCadastradoPorId,
} from '../pix/cadastrosPixBancos.js';
import {
  listarGruposCaixa, criarGrupoCaixa, atualizarGrupoCaixa, removerGrupoCaixa,
} from '../cadastros/gruposCaixa.js';
import {
  listarCategoriasProdutos, criarCategoriaProduto, atualizarCategoriaProduto,
  listarProdutos, obterProduto, criarProduto, atualizarProduto,
  registrarMovimentacaoEstoque, listarMovimentacoesEstoque,
} from '../cadastros/produtos.js';
import {
  listarFornecedores, obterFornecedor, criarFornecedor, atualizarFornecedor, consultarCnpj,
} from '../cadastros/fornecedores.js';
import {
  listarTiposDocumento, criarTipoDocumento, atualizarTipoDocumento,
} from '../cadastros/tiposDocumento.js';
import {
  listarDepositos, criarDeposito, atualizarDeposito, excluirDeposito, listarPosicaoEstoque, obterIndicadoresEstoque,
  listarMovimentacoesEstoqueGeral, transferirEstoque,
  listarMotivosMovimentacao, criarMotivoMovimentacao, atualizarMotivoMovimentacao,
  listarParametrosEstoque, criarParametroEstoque, atualizarParametroEstoque, excluirParametroEstoque,
} from '../estoque/estoque.js';
import {
  listarInventarios, obterInventario, listarProdutosAtivosParaContagem,
  salvarInventarioTresContagens, excluirInventario, exportarInventarioCsv,
} from '../estoque/inventario.js';
import { gerarRelatorioEstoque, exportarRelatorioCsv } from '../estoque/relatorios.js';
import { obterDashboardPorUsuario } from './dashboard.js';
import { usuarioTemPermissaoEspecial } from '../auth/auth.js';
import {
  listarCentrosCusto, criarCentroCusto, atualizarCentroCusto, atualizarStatusCentroCusto,
  listarCondicoesPagamento, criarCondicaoPagamento, atualizarCondicaoPagamento, atualizarStatusCondicaoPagamento,
  listarCategoriasDespesa, criarCategoriaDespesa, atualizarCategoriaDespesa,
  buscarProdutosCompras, listarProdutosReposicaoCompras, criarSolicitacaoCompra, obterSolicitacaoCompra, listarSolicitacoesCompra,
  listarFornecedoresCompras, criarOrdensCompra, obterOrdemCompra, listarOrdensCompra, cancelarOrdemCompra, registrarRecebimentoCompra, estornarRecebimentoCompra, listarHistoricoCompras,
} from '../compras/compras.js';
import {
  criarContaPagar, obterContaPagar, listarContasPagar, registrarPagamento, registrarPagamentoEmLote, estornarPagamento,
  cancelarContaPagar, editarDadosContaPagar, conferirContaPagar, listarRelatorioContasPagar,
  exportarRelatorioContasPagarCsv, listarOrdensParaReconhecimento, listarRecebimentosPendentesNF,
} from '../financeiro/contasPagar.js';

// Descobre diretório atual deste arquivo (src/)
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Cria a aplicação Express.
const app = express();

// Caminho da pasta do frontend (estrutura modular).
const caminhoFrontend = path.join(__dirname, '..', '..', 'frontend');
const caminhoUploadsBancos = path.join(caminhoFrontend, 'uploads', 'bancos');
fs.mkdirSync(caminhoUploadsBancos, { recursive: true });

const LOGO_MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
};
const uploadLogoBanco = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, caminhoUploadsBancos),
    filename: (_req, file, cb) => {
      const ext = LOGO_MIME_EXT[file.mimetype] || '.bin';
      cb(null, `banco-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (LOGO_MIME_EXT[file.mimetype]) return cb(null, true);
    return cb(Object.assign(new Error('Tipo de imagem inválido. Use PNG, JPEG, WEBP ou SVG.'), { status: 400 }));
  },
});

function uploadLogoBancoMiddleware(req, res, next) {
  uploadLogoBanco.single('logo')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ ok: false, error: 'A logo deve ter no máximo 2 MB.' });
    return next(err);
  });
}

function removerArquivoLogo(relPath) {
  const rel = String(relPath || '').trim();
  if (!rel.startsWith('/uploads/bancos/')) return;
  const nome = path.basename(rel);
  const abs = path.join(caminhoUploadsBancos, nome);
  if (fs.existsSync(abs)) { try { fs.unlinkSync(abs); } catch { /* ignora */ } }
}

function validarAssinaturaImagem(filePath, mimetype) {
  const buf = fs.readFileSync(filePath);
  if (!buf || buf.length === 0) return false;
  if (mimetype === 'image/png') return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (mimetype === 'image/jpeg') return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mimetype === 'image/webp') return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  if (mimetype === 'image/svg+xml') {
    const txt = buf.toString('utf8', 0, Math.min(buf.length, 4096)).toLowerCase();
    return (txt.includes('<svg') || txt.includes('<?xml')) && !txt.includes('<script') && !txt.includes('javascript:') && !txt.includes('onload=');
  }
  return false;
}

function validarLogoUrlBanco(logoUrl) {
  const v = String(logoUrl || '').trim();
  if (!v) return null;
  if (!/^\/uploads\/bancos\/[a-zA-Z0-9._-]+$/.test(v)) {
    throw Object.assign(new Error('logoUrl inválida.'), { status: 400 });
  }
  return v;
}

async function obterConfiguracao(chave, padrao = null) {
  const row = await get('SELECT valor FROM configuracoes_sistema WHERE chave = ? LIMIT 1', [chave]);
  return row ? row.valor : padrao;
}
async function salvarConfiguracao(chave, valor) {
  const agora = new Date().toISOString();
  await run(`INSERT INTO configuracoes_sistema (chave, valor, atualizado_em) VALUES (?, ?, ?)
    ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor, atualizado_em=excluded.atualizado_em`, [chave, String(valor), agora]);
}
function ipDoReq(req) { return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').slice(0, 120); }

// Remove header que revela tecnologia do servidor.
app.disable('x-powered-by');

// CORS: neste projeto o frontend é servido pelo mesmo servidor, então não precisamos liberar origens externas.
/*
  CORS em producao (Vercel):
  - Defina CORS_ORIGENS_PERMITIDAS com lista separada por virgula.
  - Se vazio, mantem origin:false (mais restrito; bom quando front e API estao no mesmo dominio).
*/
const origensCors = String(process.env.CORS_ORIGENS_PERMITIDAS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
app.use(cors(origensCors.length > 0 ? { origin: origensCors } : { origin: false }));

// Limita tamanho do JSON recebido para evitar payload exagerado.
// "verify" captura o rawBody antes do parse para validar assinatura de webhook.
app.use(express.json({
  limit: '100kb',
  verify: (req, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
}));

// Middleware simples para adicionar headers básicos de segurança.
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Serve os arquivos estáticos do frontend (módulos + compartilhado + uploads).
// Serve os arquivos estáticos do frontend (módulos + compartilhado + uploads).
app.use('/uploads', express.static(path.join(caminhoFrontend, 'uploads'), {
  dotfiles: 'deny',
  index: false,
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
  },
}));
app.use('/compartilhado', express.static(path.join(caminhoFrontend, 'compartilhado'), { dotfiles: 'deny', index: false }));
app.use('/modulos', express.static(path.join(caminhoFrontend, 'modulos'), { dotfiles: 'deny', index: false }));

// Mapeamento explícito das rotas públicas de HTML para frontend/modulos/*.
const paginasHtml = {
  '/': 'modulos/acesso/login/login.html',
  '/login.html': 'modulos/acesso/login/login.html',
  '/menu.html': 'modulos/navegacao/menu/menu.html',
  '/menu-estoque.html': 'modulos/navegacao/menu/menu-estoque.html',
  '/estoque.html': 'modulos/menu_inicial/estoque/operacoes/estoque.html',
  '/inventario.html': 'modulos/menu_inicial/estoque/inventario/inventario.html',
  '/relatorios-estoque.html': 'modulos/menu_inicial/estoque/relatorios/relatorios-estoque.html',
  '/cadastros-depositos.html': 'modulos/menu_inicial/cadastros/depositos/depositos.html',
  '/cadastros-motivos-estoque.html': 'modulos/menu_inicial/cadastros/motivos-estoque/motivos-estoque.html',
  '/cadastros-parametros-estoque.html': 'modulos/menu_inicial/cadastros/parametros-estoque/parametros-estoque.html',
  '/cadastros-tipos-documento.html': 'modulos/menu_inicial/cadastros/tipos-documento/tipos-documento.html',
  '/menu-financeiro.html': 'modulos/navegacao/menu/menu-financeiro.html',
  '/menu-contas-receber.html': 'modulos/navegacao/menu/menu-contas-receber.html',
  '/menu-cadastros.html': 'modulos/navegacao/menu/menu-cadastros.html',
  '/produtos.html': 'modulos/menu_inicial/cadastros/produtos/produtos.html',
  '/categorias-produtos.html': 'modulos/menu_inicial/cadastros/produtos/categorias-produtos.html',
  '/categorias-despesa.html': 'modulos/menu_inicial/cadastros/categorias-despesa/categorias-despesa.html',
  '/centros-custo.html': 'modulos/menu_inicial/cadastros/centros-custo/centros-custo.html',
  '/condicoes-pagamento.html': 'modulos/menu_inicial/cadastros/condicoes-pagamento/condicoes-pagamento.html',
  '/fornecedores.html': 'modulos/menu_inicial/cadastros/fornecedores/fornecedores.html',
  '/menu-compras.html': 'modulos/navegacao/menu/menu-compras.html',
  '/solicitacao-compra.html': 'modulos/menu_inicial/compras/solicitacao/solicitacao.html',
  '/ordens-compra.html': 'modulos/menu_inicial/compras/ordens/ordens.html',
  '/recebimentos-compra.html': 'modulos/menu_inicial/compras/recebimentos/recebimentos.html',
  '/contas-pagar.html': 'modulos/menu_inicial/financeiro/contas-a-pagar/contas-pagar.html',
  '/index.html': 'modulos/menu_inicial/financeiro/contas-a-receber/extrato/extrato.html',
  '/extrato.html': 'modulos/menu_inicial/financeiro/contas-a-receber/extrato/extrato.html',
  '/recebimento-pix.html': 'modulos/menu_inicial/financeiro/contas-a-receber/recebimento-pix/recebimento-pix.html',
  '/cadastro.html': 'modulos/menu_inicial/cadastros/cadastro_contas/cadastro.html',
  '/grupos-caixa.html': 'modulos/menu_inicial/cadastros/grupos-caixa/grupos-caixa.html',
  '/conciliacao.html': 'modulos/menu_inicial/financeiro/contas-a-receber/conciliacao/conciliacao.html',
  '/validacao-pix.html': 'modulos/menu_inicial/financeiro/contas-a-receber/validacao-pix/validacao-pix.html',
  '/opcoes.html': 'modulos/menu_inicial/configuracoes/opcoes/opcoes.html',
};
for (const [rotaPublica, arquivoRelativo] of Object.entries(paginasHtml)) {
  app.get(rotaPublica, (_req, res) => {
    res.sendFile(path.join(caminhoFrontend, arquivoRelativo));
  });
}

/*
  ROTA: GET /health
  - Usada para testar se o servidor está no ar.
  - Pública (sem token) para monitoramento simples.
*/
app.get(BANCO_INTER_CONFIG.rotas.health, (_req, res) => {
  res.json({ ok: true, banco: BANCO_INTER_CONFIG.banco.codigo });
});

/*
  Rotas de autenticacao.
  - /api/auth/status e cadastro/login publicas (cadastro bloqueia apos 1o proprietario).
  - Demais /api/* exigem sessao autenticada, exceto webhook Pluggy (assinatura).
*/
app.get('/api/auth/status', async (req, res, next) => {
  try {
    await limparAuditoriaAntiga(5);
    const status = await obterStatusCadastroProprietario();
    const token = extrairTokenSessao(req);
    let sessaoValida = false;
    let usuario = null;
    if (token) {
      const sessao = await validarSessaoPorToken(token);
      sessaoValida = Boolean(sessao);
      usuario = sessao?.usuario || null;
    }
    res.json({ ok: true, ...status, sessaoValida, usuario });
  } catch (erro) { next(erro); }
});

app.get('/api/auth/me', autenticarSessao, async (req, res) => {
  res.json({ ok: true, usuario: req.usuarioAutenticado || null });
});

app.post('/api/auth/cadastro', async (req, res, next) => {
  try {
    const { username, senha, nomeExibicao } = req.body || {};
    const usuario = await cadastrarProprietario({ username, senha, nomeExibicao });
    res.status(201).json({ ok: true, usuario: { username: usuario.username } });
  } catch (erro) { next(erro); }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const { username, senha } = req.body || {};
    const resultado = await loginProprietario({ username, senha, ip: ipDoReq(req) });
    res.json({ ok: true, ...resultado });
  } catch (erro) { next(erro); }
});

app.post('/api/auth/logout', async (req, res, next) => {
  try {
    await revogarSessao(extrairTokenSessao(req));
    res.json({ ok: true });
  } catch (erro) { next(erro); }
});

// Middleware de sessao para rotas /api/* (exceto auth publicas e webhook por assinatura).
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  if (req.path === BANCO_INTER_CONFIG.rotas.webhookBancoInter) return next();
  if (req.path === '/api/auth/status' || req.path === '/api/auth/cadastro' || req.path === '/api/auth/login') return next();
  return autenticarSessao(req, res, next);
});

function exigirPermissaoEspecial(nome) {
  return (req, res, next) => usuarioTemPermissaoEspecial(req.usuarioAutenticado, nome)
    ? next()
    : res.status(403).json({ ok: false, error: 'Acesso negado para esta operação.' });
}
function exigirAlgumaPermissaoEspecial(nomes) {
  return (req, res, next) => nomes.some((nome) => usuarioTemPermissaoEspecial(req.usuarioAutenticado, nome))
    ? next()
    : res.status(403).json({ ok: false, error: 'Acesso negado para esta operação.' });
}

// Bloqueio por flag de modulo (backend).
app.use('/api', (req, res, next) => {
  const p = req.path || '';
  if (p === '/auth/status' || p === '/auth/cadastro' || p === '/auth/login' || p === '/auth/logout' || p === '/auth/me') return next();
  if (p === BANCO_INTER_CONFIG.rotas.webhookBancoInter) return next();
  const u = req.usuarioAutenticado;
  if (!u) return next();
  if (String(u.perfil) === 'PROPRIETARIO' || String(u.perfil) === 'ADMIN') return next();
  const f = u.flags || {};
  const cadastro = (nome) => usuarioTemPermissaoEspecial(u, `cadastros.${nome}.acessar`);
  const leituraBancosCompartilhada = req.method === 'GET' && (
    !!f.flag_conciliacao || !!f.flag_recebimento || !!f.flag_extrato || usuarioTemPermissaoEspecial(u,'financeiro.contas_pagar.pagar')
  );
  const leituraFornecedoresCompartilhada = req.method === 'GET' && [
    'compras.ordem.criar','financeiro.contas_pagar.visualizar','financeiro.contas_pagar.criar'
  ].some((nome) => usuarioTemPermissaoEspecial(u, nome));
  if (p.startsWith('/cadastros/produtos/') && /\/movimentacoes\/?$/.test(p)) {
    const permissao = req.method === 'GET' ? 'estoque.movimentacao.consultar' : 'estoque.movimentacao.registrar';
    if (!usuarioTemPermissaoEspecial(u, permissao)) return res.status(403).json({ ok: false, error: 'Acesso negado para esta operação.' });
    return next();
  }
  const ok =
    (p.startsWith('/pluggy') || p.startsWith('/contas') || p.startsWith('/transacoes')) ? !!f.flag_extrato :
    (p.startsWith('/pix/cobrancas/validacao') || p.includes('desfazer-inutilizacao') || p.includes('/inutilizar')) ? !!f.flag_validacao_pix :
    (p.startsWith('/pix')) ? !!f.flag_recebimento :
    (p.startsWith('/cadastros/chaves-pix') || p.startsWith('/cadastros/bancos')) ? (cadastro('contas') || leituraBancosCompartilhada) :
    (p.startsWith('/cadastros/grupos-caixa')) ? (cadastro('grupos_caixa') || req.method === 'GET' && !!f.flag_conciliacao) :
    (p.startsWith('/cadastros/centros-custo')) ? (cadastro('centros_custo') || (req.method === 'GET' && (cadastro('categorias_produtos') || cadastro('categorias_despesa') || !!f.flag_opcoes))) :
    (p.startsWith('/cadastros/categorias-despesa')) ? (cadastro('categorias_despesa') || !!f.flag_opcoes) :
    (p.startsWith('/cadastros/condicoes-pagamento')) ? cadastro('condicoes_pagamento') :
    (p.startsWith('/cadastros/categorias-produtos')) ? (cadastro('categorias_produtos') || req.method === 'GET' && cadastro('produtos')) :
    (p.startsWith('/cadastros/produtos')) ? cadastro('produtos') :
    (p.startsWith('/cadastros/tipos-documento')) ? (cadastro('tipos_documento') || (req.method === 'GET' && ['compras.ordem.criar','financeiro.contas_pagar.visualizar','financeiro.contas_pagar.criar'].some((nome) => usuarioTemPermissaoEspecial(u, nome)))) :
    (p.startsWith('/fornecedores')) ? (cadastro('fornecedores') || leituraFornecedoresCompartilhada) :
    (p.startsWith('/cadastros')) ? false :
    (p.startsWith('/opcoes')) ? !!f.flag_opcoes :
    (p.startsWith('/conciliacao')) ? !!f.flag_conciliacao : true;
  if (!ok) return res.status(403).json({ ok: false, error: 'Acesso negado para este modulo.' });
  return next();
});

/*
  ROTA: POST /api/pluggy/item/atualizar
  - Pede para a Pluggy atualizar o Item (conexão) no banco/instituição.
  - IMPORTANTE: isso NÃO grava automaticamente no SQLite local.
  - Depois de atualizar, chame POST /api/pluggy/sync para puxar e salvar no SQLite.
*/
app.post(BANCO_INTER_CONFIG.rotas.atualizarItemPluggy, async (req, res, next) => {
  try {
    const itemId = req.body?.itemId || req.query?.itemId || BANCO_INTER_CONFIG.pluggy.itemId;
    const resultado = await atualizarItemBancoInterNaPluggy(itemId);
    res.json(resultado);
  } catch (erro) {
    next(erro); // Envia para o middleware de erro abaixo
  }
});

function normalizarDataSync(valor, nomeCampo) {
  if (valor === undefined || valor === null || valor === '') return undefined;
  const texto = String(valor).trim();
  const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(texto);
  const isoDateTime = /^\d{4}-\d{2}-\d{2}T/.test(texto);
  if (!isoDate && !isoDateTime) {
    const erro = new Error(`Parâmetro ${nomeCampo} inválido. Use YYYY-MM-DD.`);
    erro.status = 400;
    throw erro;
  }
  const data = new Date(isoDate ? `${texto}T00:00:00.000Z` : texto);
  if (Number.isNaN(data.getTime())) {
    const erro = new Error(`Parâmetro ${nomeCampo} inválido. Use uma data válida.`);
    erro.status = 400;
    throw erro;
  }
  return texto;
}

/*
  ROTA: POST /api/pluggy/sync
  - Dispara sincronização do Banco Inter com a Pluggy.
  - Aceita itemId/dateFrom/dateTo no body ou query (opcionais).
*/
app.post(BANCO_INTER_CONFIG.rotas.syncPluggy, async (req, res, next) => {
  try {
    const itemIdInformado = req.body?.itemId ?? req.query?.itemId;
    const temItemIdInformado = !(itemIdInformado === undefined || itemIdInformado === null || String(itemIdInformado).trim() === '');
    const itemId = temItemIdInformado ? String(itemIdInformado).trim() : BANCO_INTER_CONFIG.pluggy.itemId;
    if (!temItemIdInformado && !String(itemId || '').trim()) {
      return res.status(400).json({ ok: false, error: 'Informe o itemId do banco/conexao para sincronizar.' });
    }
    const dateFrom = normalizarDataSync(req.body?.dateFrom ?? req.query?.dateFrom, 'dateFrom');
    const dateTo = normalizarDataSync(req.body?.dateTo ?? req.query?.dateTo, 'dateTo');

    if (dateFrom && dateTo) {
      const inicio = new Date(/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) ? `${dateFrom}T00:00:00.000Z` : dateFrom).getTime();
      const fim = new Date(/^\d{4}-\d{2}-\d{2}$/.test(dateTo) ? `${dateTo}T23:59:59.999Z` : dateTo).getTime();
      if (inicio > fim) {
        const erro = new Error('Período inválido: dateFrom não pode ser maior que dateTo.');
        erro.status = 400;
        throw erro;
      }
    }

    const resumo = await sincronizarBancoInter({ itemId, dateFrom, dateTo });
    res.json(resumo);
  } catch (erro) {
    next(erro); // Envia para o middleware de erro abaixo
  }
});

/*
  ROTA: POST /api/webhook/banco-inter
  - Recebe eventos de webhook do Banco Inter.
  - Valida assinatura com rawBody (antes de reserializar JSON).
  - Rejeita assinatura ausente/inválida com 401 (400 para payload/header malformado).
  - Registra auditoria no SQLite sem expor segredo.
*/
app.post(BANCO_INTER_CONFIG.rotas.webhookBancoInter, async (req, res) => {
  try {
    // Secret vem exclusivamente do ambiente via config central (nunca hardcode/log).
    const configWebhook = obterConfigWebhookBancoInter();
    const resultadoValidacao = validarAssinaturaWebhookBancoInter({
      rawBody: req.rawBody, // corpo bruto capturado pelo express.json verify
      headers: req.headers,
      secretPluggy: configWebhook.secretPluggy,
      toleranciaTimestampSegundos: configWebhook.toleranciaTimestampSegundos,
    });

    const evento = extrairNomeEventoWebhookBancoInter(req.body);
    const cred = obterCredenciaisPluggy();
    const clientIdEsperado = String(cred?.clientId || '').trim() || null;

    if (!resultadoValidacao.ok) {
      try {
        await processarEventoWebhookBancoInter({
          evento,
          payload: req.body,
          headers: req.headers,
          assinaturaValida: false,
          formato: resultadoValidacao.formato || null,
          provedor: resultadoValidacao.provedor || 'DESCONHECIDO',
          clientIdEsperado,
        });
      } catch {
        // Mantém resposta segura mesmo se auditoria falhar.
      }
      return res.status(resultadoValidacao.status || 401).json({
        ok: false,
        error: resultadoValidacao.erro || 'Assinatura de webhook inválida.',
      });
    }

    const resultado = await processarEventoWebhookBancoInter({
      evento,
      payload: req.body,
      headers: req.headers,
      assinaturaValida: true,
      formato: resultadoValidacao.formato || null,
      provedor: resultadoValidacao.provedor || 'DESCONHECIDO',
      clientIdEsperado,
    });

    // Log seguro: sem segredo, sem payload sensível.
    console.log('[webhook-pluggy] evento recebido e validado', {
      evento,
      suportado: ehEventoWebhookSuportado(evento),
      provedor: resultadoValidacao.provedor || 'PLUGGY',
      duplicado: Boolean(resultado?.duplicado),
    });

    return res.status(200).json({
      ok: true,
      recebido: true,
      duplicado: Boolean(resultado?.duplicado),
      eventoSuportado: ehEventoWebhookSuportado(evento),
    });
  } catch (_erro) {
    return res.status(500).json({ ok: false, error: 'Erro interno ao processar webhook do Banco Inter.' });
  }
});

/*
  ROTA: GET /api/webhook/eventos
  - Lista eventos de webhook salvos no SQLite (rota privada por token).
*/
app.get(BANCO_INTER_CONFIG.rotas.webhookEventos, async (req, res, next) => {
  try {
    const limite = req.query?.limite ?? req.query?.limit ?? 20;
    const eventos = await listarEventosWebhookBancoInter(limite);
    res.json({ ok: true, eventos });
  } catch (erro) {
    next(erro);
  }
});

/*
  ROTA: POST /api/pix/recebedor
  - Cria/obtém recebedor Pix do Banco Inter na Pluggy Payments (destino do recebimento).
*/
app.post(BANCO_INTER_CONFIG.rotas.pixRecebedor, async (req, res, next) => {
  try {
    const bancoId = String(req.body?.bancoId || '').trim();
    const resultado = await obterOuCriarRecebedorPixBancoInter(bancoId ? { bancoId } : {});
    res.json({ ok: true, ...resultado });
  } catch (erro) {
    next(erro);
  }
});

async function exigirConfirmacaoSenha(req, res, mensagem) {
  const senha = String(req.body?.senhaConfirmacao || req.headers['x-confirm-password'] || '');
  if (!senha) {
    res.status(400).json({ ok: false, error: mensagem || 'Confirme sua senha para continuar.' });
    return false;
  }
  await confirmarSenhaProprietario(req.usuarioAutenticado.id, senha);
  return true;
}

/*
  ROTAS DE CADASTRO (Chave Pix / Banco) - editavel pela interface, sem mexer no codigo.
  Acoes sensiveis (criar/editar/remover) exigem confirmacao de senha no backend.
*/
app.get(BANCO_INTER_CONFIG.rotas.cadastrosChavesPix, async (_req, res, next) => {
  try { res.json({ ok: true, chaves: await listarChavesPix() }); } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.cadastrosChavesPix, async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para cadastrar a chave Pix.')) return;
    const chave = await criarChavePix(req.body || {});
    res.status(201).json({ ok: true, chave });
  } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.cadastrosChavesPixItem, async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para editar a chave Pix.')) return;
    const chave = await atualizarChavePix(req.params.id, req.body || {});
    res.json({ ok: true, chave });
  } catch (e) { next(e); }
});
app.delete(BANCO_INTER_CONFIG.rotas.cadastrosChavesPixItem, async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para remover a chave Pix.')) return;
    await removerChavePix(req.params.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.get(BANCO_INTER_CONFIG.rotas.cadastrosBancos, async (_req, res, next) => {
  try { res.json({ ok: true, bancos: await listarBancosCadastrados() }); } catch (e) { next(e); }
});
app.post('/api/cadastros/bancos/logo', uploadLogoBancoMiddleware, async (req, res, next) => {
  try {
    const senhaConfirmacao = String(req.body?.senhaConfirmacao || req.headers['x-confirm-password'] || '');
    if (!senhaConfirmacao) {
      if (req.file?.filename) removerArquivoLogo(`/uploads/bancos/${req.file.filename}`);
      return res.status(400).json({ ok: false, error: 'Confirme sua senha para enviar a logo.' });
    }
    await confirmarSenhaProprietario(req.usuarioAutenticado.id, senhaConfirmacao);
    if (!req.file) return res.status(400).json({ ok: false, error: 'Selecione um arquivo de imagem válido.' });
    const abs = path.join(caminhoUploadsBancos, req.file.filename);
    if (!validarAssinaturaImagem(abs, req.file.mimetype)) {
      removerArquivoLogo(`/uploads/bancos/${req.file.filename}`);
      return res.status(400).json({ ok: false, error: 'Arquivo inválido ou não é uma imagem suportada.' });
    }
    const logoUrl = `/uploads/bancos/${req.file.filename}`;
    res.status(201).json({ ok: true, logoUrl });
  } catch (e) {
    if (req.file?.filename) removerArquivoLogo(`/uploads/bancos/${req.file.filename}`);
    next(e);
  }
});
app.post(BANCO_INTER_CONFIG.rotas.cadastrosBancos, async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para cadastrar o banco.')) return;
    const payload = { ...(req.body || {}) };
    payload.logoUrl = validarLogoUrlBanco(payload.logoUrl);
    const banco = await criarBancoCadastrado(payload);
    res.status(201).json({ ok: true, banco });
  } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.cadastrosBancosItem, async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para editar o banco.')) return;
    const payload = { ...(req.body || {}) };
    if (payload.logoUrl !== undefined) payload.logoUrl = validarLogoUrlBanco(payload.logoUrl);
    const banco = await atualizarBancoCadastrado(req.params.id, payload);
    res.json({ ok: true, banco });
  } catch (e) { next(e); }
});
app.delete(BANCO_INTER_CONFIG.rotas.cadastrosBancosItem, async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para remover o banco.')) return;
    const atual = await obterBancoCadastradoPorId(req.params.id).catch(() => null);
    await removerBancoCadastrado(req.params.id);
    if (atual?.logo_url) removerArquivoLogo(atual.logo_url);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ===== Grupos de Fluxo de Caixa ===== */
app.get(BANCO_INTER_CONFIG.rotas.cadastrosGruposCaixa, async (_req, res, next) => {
  try { res.json({ ok: true, grupos: await listarGruposCaixa() }); } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.cadastrosGruposCaixa, async (req, res, next) => {
  try {
    const grupo = await criarGrupoCaixa(req.body || {});
    res.status(201).json({ ok: true, grupo });
  } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.cadastrosGruposCaixaItem, async (req, res, next) => {
  try {
    const grupo = await atualizarGrupoCaixa(req.params.id, req.body || {});
    res.json({ ok: true, grupo });
  } catch (e) { next(e); }
});
app.delete(BANCO_INTER_CONFIG.rotas.cadastrosGruposCaixaItem, async (req, res, next) => {
  try {
    await removerGrupoCaixa(req.params.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ===== Produtos, categorias e estoque ===== */
app.get(BANCO_INTER_CONFIG.rotas.categoriasProdutos, async (req, res, next) => {
  try {
    const categorias = await listarCategoriasProdutos({ q: req.query?.q, incluirInativas: req.query?.ativas !== '1' });
    res.json({ ok: true, categorias });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.categoriasProdutos, async (req, res, next) => {
  try { res.status(201).json({ ok: true, categoria: await criarCategoriaProduto(req.body || {}) }); } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.categoriaProdutoItem, async (req, res, next) => {
  try { res.json({ ok: true, categoria: await atualizarCategoriaProduto(req.params.id, req.body || {}) }); } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.produtos, async (req, res, next) => {
  try {
    res.json({ ok: true, ...(await listarProdutos({
      q: req.query?.q, categoriaId: req.query?.categoriaId, status: req.query?.status,
      estoqueZero: req.query?.estoqueZero, pagina: req.query?.pagina, limite: req.query?.limite,
    })) });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.produtos, async (req, res, next) => {
  try { res.status(201).json({ ok: true, produto: await criarProduto(req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.produtoMovimentacoes, async (req, res, next) => {
  try {
    res.json({ ok: true, ...(await listarMovimentacoesEstoque(req.params.id, {
      dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal,
      tipo: req.query?.tipo, pagina: req.query?.pagina, limite: req.query?.limite,
    })) });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.produtoMovimentacoes, async (req, res, next) => {
  try {
    const resultado = await registrarMovimentacaoEstoque(req.params.id, req.body || {}, req.usuarioAutenticado);
    if (!resultado.repetida) {
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id,
        username: req.usuarioAutenticado?.username,
        acao: 'ESTOQUE_MOVIMENTADO',
        detalhe: `${resultado.movimentacao.tipo} produto=${req.params.id} quantidade=${resultado.movimentacao.quantidade} ${resultado.movimentacao.unidadeMedida}`,
        ip: ipDoReq(req),
      });
    }
    res.json({ ok: true, ...resultado });
  } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.produtoItem, async (req, res, next) => {
  try { res.json({ ok: true, produto: await obterProduto(req.params.id) }); } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.produtoItem, async (req, res, next) => {
  try { res.json({ ok: true, produto: await atualizarProduto(req.params.id, req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
});

/* ===== Estoque ===== */
app.get(BANCO_INTER_CONFIG.rotas.estoquePosicao, exigirAlgumaPermissaoEspecial([
  'estoque.posicao.visualizar', 'estoque.movimentacao.registrar',
  'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar',
  'estoque.transferencia.registrar', 'estoque.inventario.gerenciar', 'estoque.relatorios.visualizar',
]), async (req, res, next) => {
  try {
    res.json({ ok: true, ...(await listarPosicaoEstoque({
      q: req.query?.q, marca: req.query?.marca, modelo: req.query?.modelo,
      depositoId: req.query?.depositoId, status: req.query?.status,
      situacao: req.query?.situacao, saldoFiltro: req.query?.saldoFiltro,
      pagina: req.query?.pagina, limite: req.query?.limite,
    })) });
  } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.estoqueIndicadores, exigirAlgumaPermissaoEspecial([
  'estoque.posicao.visualizar', 'estoque.movimentacao.registrar', 'estoque.relatorios.visualizar',
]), async (req, res, next) => {
  try { res.json({ ok: true, indicadores: await obterIndicadoresEstoque() }); } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.estoqueDepositos, exigirAlgumaPermissaoEspecial([
  'cadastros.depositos.acessar', 'cadastros.parametros_estoque.acessar',
  'estoque.posicao.visualizar', 'estoque.movimentacao.registrar', 'estoque.movimentacao.consultar',
  'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar',
  'estoque.transferencia.registrar', 'estoque.inventario.gerenciar', 'estoque.relatorios.visualizar',
  'compras.ordem.criar',
]), async (req, res, next) => {
  try { res.json({ ok: true, depositos: await listarDepositos({ incluirInativos: req.query?.ativos !== '1', q: req.query?.q }) }); } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.estoqueDepositos, exigirPermissaoEspecial('cadastros.depositos.acessar'), async (req, res, next) => {
  try { res.status(201).json({ ok: true, deposito: await criarDeposito(req.body || {}, req.usuarioAutenticado) }); } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.estoqueDepositoItem, exigirPermissaoEspecial('cadastros.depositos.acessar'), async (req, res, next) => {
  try { res.json({ ok: true, deposito: await atualizarDeposito(req.params.id, req.body || {}) }); } catch (e) { next(e); }
});
app.delete(BANCO_INTER_CONFIG.rotas.estoqueDepositoItem, exigirPermissaoEspecial('cadastros.depositos.acessar'), async (req, res, next) => {
  try { res.json({ ok: true, ...(await excluirDeposito(req.params.id)) }); } catch (e) { next(e); }
});

app.get(BANCO_INTER_CONFIG.rotas.estoqueMotivos, exigirAlgumaPermissaoEspecial([
  'cadastros.motivos_estoque.acessar', 'estoque.movimentacao.registrar', 'estoque.movimentacao.consultar',
  'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar', 'estoque.inventario.gerenciar',
]), async (req, res, next) => {
  try {
    res.json({ ok: true, motivos: await listarMotivosMovimentacao({ tipo: req.query?.tipo, incluirInativos: req.query?.ativos !== '1', q: req.query?.q }) });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.estoqueMotivos, exigirPermissaoEspecial('cadastros.motivos_estoque.acessar'), async (req, res, next) => {
  try { res.status(201).json({ ok: true, motivo: await criarMotivoMovimentacao(req.body || {}) }); } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.estoqueMotivoItem, exigirPermissaoEspecial('cadastros.motivos_estoque.acessar'), async (req, res, next) => {
  try { res.json({ ok: true, motivo: await atualizarMotivoMovimentacao(req.params.id, req.body || {}) }); } catch (e) { next(e); }
});

app.get('/api/cadastros/tipos-documento', exigirAlgumaPermissaoEspecial([
  'cadastros.tipos_documento.acessar', 'compras.ordem.criar', 'financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar',
]), async (req, res, next) => {
  try {
    res.json({
      ok: true,
      tipos: await listarTiposDocumento({ q: req.query?.q, categoria: req.query?.categoria, ativos: req.query?.ativos === '1' }),
    });
  } catch (e) { next(e); }
});
app.post('/api/cadastros/tipos-documento', exigirPermissaoEspecial('cadastros.tipos_documento.acessar'), async (req, res, next) => {
  try {
    const tipo = await criarTipoDocumento(req.body || {});
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'TIPO_DOCUMENTO_CRIADO', detalhe: `${tipo.codigoFormatado} ${tipo.sigla}`, ip: ipDoReq(req) });
    res.status(201).json({ ok: true, tipo });
  } catch (e) { next(e); }
});
app.put('/api/cadastros/tipos-documento/:id', exigirPermissaoEspecial('cadastros.tipos_documento.acessar'), async (req, res, next) => {
  try {
    const tipo = await atualizarTipoDocumento(req.params.id, req.body || {});
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'TIPO_DOCUMENTO_ATUALIZADO', detalhe: `${tipo.codigoFormatado} ${tipo.sigla} (${tipo.status})`, ip: ipDoReq(req) });
    res.json({ ok: true, tipo });
  } catch (e) { next(e); }
});

app.get(BANCO_INTER_CONFIG.rotas.estoqueParametros, exigirAlgumaPermissaoEspecial([
  'cadastros.parametros_estoque.acessar', 'estoque.posicao.visualizar', 'estoque.relatorios.visualizar',
]), async (req, res, next) => {
  try {
    res.json({ ok: true, parametros: await listarParametrosEstoque({ q: req.query?.q, depositoId: req.query?.depositoId, status: req.query?.status }) });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.estoqueParametros, exigirPermissaoEspecial('cadastros.parametros_estoque.acessar'), async (req, res, next) => {
  try { res.status(201).json({ ok: true, parametro: await criarParametroEstoque(req.body || {}) }); } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.estoqueParametroItem, exigirPermissaoEspecial('cadastros.parametros_estoque.acessar'), async (req, res, next) => {
  try { res.json({ ok: true, parametro: await atualizarParametroEstoque(req.params.id, req.body || {}) }); } catch (e) { next(e); }
});
app.delete(BANCO_INTER_CONFIG.rotas.estoqueParametroItem, exigirPermissaoEspecial('cadastros.parametros_estoque.acessar'), async (req, res, next) => {
  try { res.json({ ok: true, ...(await excluirParametroEstoque(req.params.id)) }); } catch (e) { next(e); }
});

app.get(BANCO_INTER_CONFIG.rotas.estoqueMovimentacoes, exigirPermissaoEspecial('estoque.movimentacao.consultar'), async (req, res, next) => {
  try {
    res.json({ ok: true, ...(await listarMovimentacoesEstoqueGeral({
      pagina: req.query?.pagina, limite: req.query?.limite,
      dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal,
      produtoId: req.query?.produtoId, tipo: req.query?.tipo,
      depositoId: req.query?.depositoId, usuarioId: req.query?.usuarioId,
      motivo: req.query?.motivo, origem: req.query?.origem,
    })) });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.estoqueMovimentacoes, exigirAlgumaPermissaoEspecial([
  'estoque.movimentacao.registrar', 'estoque.entrada.registrar', 'estoque.saida.registrar', 'estoque.ajuste.registrar',
]), async (req, res, next) => {
  try {
    const tipo = String(req.body?.tipo || '').trim().toUpperCase();
    const mapaPerm = { ENTRADA: 'estoque.entrada.registrar', SAIDA: 'estoque.saida.registrar', AJUSTE: 'estoque.ajuste.registrar' };
    const permEspecifica = mapaPerm[tipo];
    if (permEspecifica && !usuarioTemPermissaoEspecial(req.usuarioAutenticado, permEspecifica) && !usuarioTemPermissaoEspecial(req.usuarioAutenticado, 'estoque.movimentacao.registrar')) {
      return res.status(403).json({ ok: false, error: 'Acesso negado para este tipo de movimentação.' });
    }
    const resultado = await registrarMovimentacaoEstoque(req.body?.produtoId, req.body || {}, req.usuarioAutenticado);
    if (!resultado.repetida) await registrarAuditoria({
      usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username,
      acao: 'ESTOQUE_MOVIMENTADO',
      detalhe: `${resultado.movimentacao.tipo} produto=${req.body.produtoId} quantidade=${resultado.movimentacao.quantidade} ${resultado.movimentacao.unidadeMedida}`,
      ip: ipDoReq(req),
    });
    res.json({ ok: true, ...resultado });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.estoqueTransferencias, exigirAlgumaPermissaoEspecial([
  'estoque.transferencia.registrar', 'estoque.movimentacao.registrar',
]), async (req, res, next) => {
  try {
    const resultado = await transferirEstoque(req.body || {}, req.usuarioAutenticado);
    if (!resultado.repetida) await registrarAuditoria({
      usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username,
      acao: 'ESTOQUE_TRANSFERIDO', detalhe: `Transferência ${resultado.transferenciaId}`, ip: ipDoReq(req),
    });
    res.json({ ok: true, ...resultado });
  } catch (e) { next(e); }
});

app.get(BANCO_INTER_CONFIG.rotas.estoqueInventarios, exigirAlgumaPermissaoEspecial(['estoque.inventario.visualizar', 'estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (req, res, next) => {
  try {
    res.json({ ok: true, inventarios: await listarInventarios({
      dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal, usuario: req.query?.usuario,
    }) });
  } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.estoqueInventarioProdutos, exigirAlgumaPermissaoEspecial(['estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (_req, res, next) => {
  try { res.json({ ok: true, produtos: await listarProdutosAtivosParaContagem() }); } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.estoqueInventarios, exigirAlgumaPermissaoEspecial(['estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (req, res, next) => {
  try {
    const resultado = await salvarInventarioTresContagens(req.body || {}, req.usuarioAutenticado);
    if (!resultado.repetido) {
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username,
        acao: 'INVENTARIO_SALVO', detalhe: `Inventário ${resultado.inventario.codigo} (${resultado.inventario.dataInventario})`, ip: ipDoReq(req),
      });
    }
    res.status(resultado.repetido ? 200 : 201).json({ ok: true, ...resultado });
  } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.estoqueInventarioItem, exigirAlgumaPermissaoEspecial(['estoque.inventario.visualizar', 'estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (req, res, next) => {
  try { res.json({ ok: true, inventario: await obterInventario(req.params.id) }); } catch (e) { next(e); }
});
app.delete(BANCO_INTER_CONFIG.rotas.estoqueInventarioItem, exigirAlgumaPermissaoEspecial(['estoque.inventario.excluir', 'estoque.inventario.gerenciar']), async (req, res, next) => {
  try {
    const resDel = await excluirInventario(req.params.id);
    await registrarAuditoria({
      usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username,
      acao: 'INVENTARIO_EXCLUIDO',
      detalhe: `Inventário ${resDel.codigo} (${resDel.dataInventario}, ${resDel.totalItens} item(ns)) excluído`,
      ip: ipDoReq(req),
    });
    res.json({ ok: true, ...resDel });
  } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.estoqueInventarioExportar, exigirAlgumaPermissaoEspecial(['estoque.inventario.visualizar', 'estoque.inventario.realizar', 'estoque.inventario.gerenciar']), async (req, res, next) => {
  try {
    const inv = await obterInventario(req.params.id);
    const csv = exportarInventarioCsv(inv);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="inventario-${String(inv.codigo || 'resultado').toLowerCase()}.csv"`);
    res.send(csv);
  } catch (e) { next(e); }
});

app.get(BANCO_INTER_CONFIG.rotas.estoqueRelatorios, exigirPermissaoEspecial('estoque.relatorios.visualizar'), async (req, res, next) => {
  try {
    const relatorio = await gerarRelatorioEstoque({
      tipo: req.query?.tipo, dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal,
      depositoId: req.query?.depositoId, produtoId: req.query?.produtoId,
      motivo: req.query?.motivo, status: req.query?.status,
    });
    res.json({ ok: true, relatorio });
  } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.estoqueRelatoriosExportar, exigirPermissaoEspecial('estoque.relatorios.visualizar'), async (req, res, next) => {
  try {
    const relatorio = await gerarRelatorioEstoque({
      tipo: req.query?.tipo, dataInicial: req.query?.dataInicial, dataFinal: req.query?.dataFinal,
      depositoId: req.query?.depositoId, produtoId: req.query?.produtoId,
      motivo: req.query?.motivo, status: req.query?.status,
    });
    const csv = exportarRelatorioCsv(relatorio);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="relatorio-estoque-${String(relatorio.tipo || 'geral').toLowerCase()}.csv"`);
    res.send(csv);
  } catch (e) { next(e); }
});

/* ===== Fornecedores ===== */
app.get(BANCO_INTER_CONFIG.rotas.fornecedores, async (req, res, next) => {
  try {
    const fornecedores = await listarFornecedores({ q: req.query?.q, tipo: req.query?.tipo, somenteAtivos: req.query?.ativos === '1' });
    res.json({ ok: true, fornecedores });
  } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.fornecedorItem, async (req, res, next) => {
  try { res.json({ ok: true, fornecedor: await obterFornecedor(req.params.id) }); } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.consultaCnpjFornecedor, async (req, res, next) => {
  try { res.json({ ok: true, dados: await consultarCnpj(req.body?.cnpj) }); } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.fornecedores, async (req, res, next) => {
  try { res.status(201).json({ ok: true, fornecedor: await criarFornecedor(req.body || {}) }); } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.fornecedorItem, async (req, res, next) => {
  try { res.json({ ok: true, fornecedor: await atualizarFornecedor(req.params.id, req.body || {}) }); } catch (e) { next(e); }
});

/* ===== Compras ===== */
app.get(BANCO_INTER_CONFIG.rotas.comprasCentrosCusto, exigirAlgumaPermissaoEspecial([
  'compras.solicitacao.criar','compras.ordem.criar','financeiro.contas_pagar.visualizar','financeiro.contas_pagar.criar'
]), async (_req,res,next)=>{try{res.json({ok:true,centros:await listarCentrosCusto()});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.comprasCentrosCusto, exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async(req,res,next)=>{try{res.status(201).json({ok:true,centro:await criarCentroCusto(req.body||{},req.usuarioAutenticado)});}catch(e){next(e);}});
app.patch(BANCO_INTER_CONFIG.rotas.comprasCentroCustoItem, exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async(req,res,next)=>{try{res.json({ok:true,centro:await atualizarStatusCentroCusto(req.params.id,req.body?.status)});}catch(e){next(e);}});
app.get('/api/cadastros/centros-custo', exigirAlgumaPermissaoEspecial(['cadastros.centros_custo.acessar','cadastros.categorias_produtos.acessar','cadastros.categorias_despesa.acessar']), async(req,res,next)=>{try{res.json({ok:true,centros:await listarCentrosCusto({incluirInativos:true,q:req.query?.q,status:req.query?.status})});}catch(e){next(e);}});
app.post('/api/cadastros/centros-custo', exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async(req,res,next)=>{try{res.status(201).json({ok:true,centro:await criarCentroCusto(req.body||{},req.usuarioAutenticado)});}catch(e){next(e);}});
app.put('/api/cadastros/centros-custo/:id', exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async(req,res,next)=>{try{res.json({ok:true,centro:await atualizarCentroCusto(req.params.id,req.body||{})});}catch(e){next(e);}});
app.patch('/api/cadastros/centros-custo/:id/status', exigirPermissaoEspecial('cadastros.centros_custo.acessar'), async(req,res,next)=>{try{res.json({ok:true,centro:await atualizarStatusCentroCusto(req.params.id,req.body?.status)});}catch(e){next(e);}});
app.get('/api/cadastros/condicoes-pagamento', exigirPermissaoEspecial('cadastros.condicoes_pagamento.acessar'), async(req,res,next)=>{try{res.json({ok:true,condicoes:await listarCondicoesPagamento({q:req.query?.q,status:req.query?.status})});}catch(e){next(e);}});
app.post('/api/cadastros/condicoes-pagamento', exigirPermissaoEspecial('cadastros.condicoes_pagamento.acessar'), async(req,res,next)=>{try{res.status(201).json({ok:true,condicao:await criarCondicaoPagamento(req.body||{},req.usuarioAutenticado)});}catch(e){next(e);}});
app.put('/api/cadastros/condicoes-pagamento/:id', exigirPermissaoEspecial('cadastros.condicoes_pagamento.acessar'), async(req,res,next)=>{try{res.json({ok:true,condicao:await atualizarCondicaoPagamento(req.params.id,req.body||{})});}catch(e){next(e);}});
app.patch('/api/cadastros/condicoes-pagamento/:id/status', exigirPermissaoEspecial('cadastros.condicoes_pagamento.acessar'), async(req,res,next)=>{try{res.json({ok:true,condicao:await atualizarStatusCondicaoPagamento(req.params.id,req.body?.status)});}catch(e){next(e);}});
app.get(BANCO_INTER_CONFIG.rotas.comprasProdutos, exigirAlgumaPermissaoEspecial(['compras.solicitacao.criar','compras.ordem.criar']), async(req,res,next)=>{try{res.json({ok:true,produtos:await buscarProdutosCompras({q:req.query?.q,categoriaId:req.query?.categoriaId})});}catch(e){next(e);}});
app.get('/api/compras/produtos-reposicao', exigirAlgumaPermissaoEspecial(['compras.solicitacao.criar','compras.ordem.criar']), async(_req,res,next)=>{try{res.json({ok:true,produtos:await listarProdutosReposicaoCompras()});}catch(e){next(e);}});
app.get('/api/compras/fornecedores', exigirPermissaoEspecial('compras.ordem.criar'), async(req,res,next)=>{try{res.json({ok:true,fornecedores:await listarFornecedoresCompras({q:req.query?.q})});}catch(e){next(e);}});
app.get('/api/compras/condicoes-pagamento', exigirPermissaoEspecial('compras.ordem.criar'), async(_req,res,next)=>{try{res.json({ok:true,condicoes:await listarCondicoesPagamento({status:'ATIVA'})});}catch(e){next(e);}});
app.get(BANCO_INTER_CONFIG.rotas.comprasSolicitacoes, exigirAlgumaPermissaoEspecial(['compras.solicitacao.criar','compras.ordem.criar']), async(req,res,next)=>{try{res.json({ok:true,solicitacoes:await listarSolicitacoesCompra(req.query||{})});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.comprasSolicitacoes, exigirPermissaoEspecial('compras.solicitacao.criar'), async(req,res,next)=>{try{const solicitacao=await criarSolicitacaoCompra(req.body||{},req.usuarioAutenticado);await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'COMPRAS_SOLICITACAO_CRIADA',detalhe:`Solicitação ${solicitacao.numero} finalizada`,ip:ipDoReq(req)});res.status(201).json({ok:true,solicitacao});}catch(e){next(e);}});
app.get(BANCO_INTER_CONFIG.rotas.comprasSolicitacaoItem, exigirAlgumaPermissaoEspecial(['compras.solicitacao.criar','compras.ordem.criar']), async(req,res,next)=>{try{res.json({ok:true,solicitacao:await obterSolicitacaoCompra(req.params.id)});}catch(e){next(e);}});
app.get(BANCO_INTER_CONFIG.rotas.comprasOrdens, exigirPermissaoEspecial('compras.ordem.criar'), async(req,res,next)=>{try{res.json({ok:true,ordens:await listarOrdensCompra(req.query||{})});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.comprasOrdens, exigirPermissaoEspecial('compras.ordem.criar'), async(req,res,next)=>{try{const resultado=await criarOrdensCompra(req.body||{},req.usuarioAutenticado,{permissao:'compras.ordem.criar'});for(const o of resultado.ordens)await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'COMPRAS_ORDEM_CONFIRMADA',detalhe:`Ordem ${o.numero} origem SOLICITACAO`,ip:ipDoReq(req)});res.status(201).json({ok:true,...resultado});}catch(e){next(e);}});
app.post('/api/compras/ordens/direta', exigirPermissaoEspecial('compras.ordem.criar'), exigirPermissaoEspecial('compras.ordem.criar_sem_solicitacao'), async(req,res,next)=>{try{const resultado=await criarOrdensCompra(req.body||{},req.usuarioAutenticado,{direta:true,permissao:'compras.ordem.criar+compras.ordem.criar_sem_solicitacao'});for(const o of resultado.ordens)await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'COMPRAS_ORDEM_DIRETA_CONFIRMADA',detalhe:`Ordem ${o.numero} origem DIRETA`,ip:ipDoReq(req)});res.status(201).json({ok:true,...resultado});}catch(e){next(e);}});
app.get(BANCO_INTER_CONFIG.rotas.comprasOrdemItem, exigirPermissaoEspecial('compras.ordem.criar'), async(req,res,next)=>{try{res.json({ok:true,ordem:await obterOrdemCompra(req.params.id),historico:await listarHistoricoCompras('ORDEM',req.params.id)});}catch(e){next(e);}});
app.delete(BANCO_INTER_CONFIG.rotas.comprasOrdemItem, exigirPermissaoEspecial('compras.ordem.criar'), async(req,res,next)=>{try{const resultado=await cancelarOrdemCompra(req.params.id,req.body||{},req.usuarioAutenticado);if(!resultado.repetido)await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'COMPRAS_ORDEM_CANCELADA',detalhe:`Ordem ${resultado.ordem.numero} cancelada`,ip:ipDoReq(req)});res.json({ok:true,...resultado});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.comprasRecebimento, exigirPermissaoEspecial('compras.ordem.criar'), async(req,res,next)=>{try{const resultado=await registrarRecebimentoCompra(req.params.id,req.body||{},req.usuarioAutenticado);if(!resultado.repetido)await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'COMPRAS_RECEBIMENTO',detalhe:`Recebimento registrado na Ordem ${resultado.ordem.numero}`,ip:ipDoReq(req)});res.json({ok:true,...resultado});}catch(e){next(e);}});
app.post('/api/compras/ordens/:id/recebimentos/:recebimentoId/estorno', exigirPermissaoEspecial('compras.ordem.criar'), async(req,res,next)=>{try{const resultado=await estornarRecebimentoCompra(req.params.id,req.params.recebimentoId,req.body||{},req.usuarioAutenticado);if(!resultado.repetido)await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'COMPRAS_RECEBIMENTO_ESTORNADO',detalhe:`Estornado recebimento ${req.params.recebimentoId} da Ordem ${resultado.ordem.numero}`,ip:ipDoReq(req)});res.json({ok:true,...resultado});}catch(e){next(e);}});

app.get('/api/dashboard', async (req, res, next) => {
  try {
    res.json({ ok: true, ...(await obterDashboardPorUsuario(req.usuarioAutenticado)) });
  } catch (e) { next(e); }
});

/* ===== Contas a Pagar ===== */
app.get('/api/financeiro/contas-pagar/referencias', exigirAlgumaPermissaoEspecial(['financeiro.contas_pagar.visualizar','financeiro.contas_pagar.criar']), async(_req,res,next)=>{try{res.json({ok:true,centros:await listarCentrosCusto(),categorias:await listarCategoriasDespesa(),categoriasProdutos:await listarCategoriasProdutos({incluirInativas:false}),gruposCaixa:await listarGruposCaixa(),fornecedores:await listarFornecedoresCompras({}),condicoesPagamento:await listarCondicoesPagamento({status:'ATIVA'}),tiposDocumento:await listarTiposDocumento({ativos:true}),formasPagamento:['PIX','TRANSFERENCIA','BOLETO','CARTAO','DINHEIRO','DEBITO_AUTOMATICO','OUTRO']});}catch(e){next(e);}});
app.get('/api/financeiro/contas-pagar/ordens-documentadas', exigirPermissaoEspecial('financeiro.contas_pagar.criar'), async(_req,res,next)=>{try{res.json({ok:true,ordens:await listarOrdensParaReconhecimento()});}catch(e){next(e);}});
app.get('/api/financeiro/contas-pagar/recebimentos-pendentes', exigirAlgumaPermissaoEspecial(['financeiro.contas_pagar.criar','financeiro.contas_pagar.visualizar']), async(_req,res,next)=>{try{res.json({ok:true,recebimentos:await listarRecebimentosPendentesNF()});}catch(e){next(e);}});
app.get(BANCO_INTER_CONFIG.rotas.comprasCategoriasDespesa, exigirAlgumaPermissaoEspecial(['financeiro.contas_pagar.visualizar','financeiro.contas_pagar.criar','cadastros.categorias_despesa.acessar']), async(req,res,next)=>{try{res.json({ok:true,categorias:await listarCategoriasDespesa({incluirInativas:req.query?.incluirInativas==='1'})});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.comprasCategoriasDespesa, exigirAlgumaPermissaoEspecial(['cadastros.categorias_despesa.acessar']), async(req,res,next)=>{try{res.status(201).json({ok:true,categoria:await criarCategoriaDespesa(req.body||{},req.usuarioAutenticado)});}catch(e){next(e);}});
app.put('/api/cadastros/categorias-despesa/:id', exigirPermissaoEspecial('cadastros.categorias_despesa.acessar'), async(req,res,next)=>{try{res.json({ok:true,categoria:await atualizarCategoriaDespesa(req.params.id,req.body||{})});}catch(e){next(e);}});
app.get(BANCO_INTER_CONFIG.rotas.contasPagar, exigirPermissaoEspecial('financeiro.contas_pagar.visualizar'), async(req,res,next)=>{try{res.json({ok:true,...await listarContasPagar(req.query||{})});}catch(e){next(e);}});
app.get('/api/financeiro/contas-pagar/relatorios', exigirPermissaoEspecial('financeiro.contas_pagar.relatorios'), async(req,res,next)=>{try{res.json({ok:true,...await listarRelatorioContasPagar(req.query||{})});}catch(e){next(e);}});
app.get('/api/financeiro/contas-pagar/relatorios/exportar', exigirPermissaoEspecial('financeiro.contas_pagar.exportar'), async(req,res,next)=>{try{const rel=await listarRelatorioContasPagar(req.query||{});const csv=exportarRelatorioContasPagarCsv(rel);res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition',`attachment; filename="relatorio-contas-pagar-${String(rel.tipo||'geral').toLowerCase()}.csv"`);res.send(csv);}catch(e){next(e);}});
app.post('/api/financeiro/contas-pagar/pagamentos-lote', exigirPermissaoEspecial('financeiro.contas_pagar.pagar'), async(req,res,next)=>{try{const resultado=await registrarPagamentoEmLote(req.body||{},req.usuarioAutenticado);if(!resultado.repetido)await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'CONTAS_PAGAR_PAGAMENTO_LOTE',detalhe:`Pagamento em lote de ${resultado.quantidade} parcela(s)`,ip:ipDoReq(req)});res.json({ok:true,...resultado});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.contasPagar, exigirPermissaoEspecial('financeiro.contas_pagar.criar'), async(req,res,next)=>{try{const conta=await criarContaPagar(req.body||{},req.usuarioAutenticado);await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'CONTAS_PAGAR_TITULO_CRIADO',detalhe:`Título ${conta.numero} criado (${conta.origem})`,ip:ipDoReq(req)});res.status(201).json({ok:true,conta});}catch(e){next(e);}});
app.get(BANCO_INTER_CONFIG.rotas.contasPagarItem, exigirPermissaoEspecial('financeiro.contas_pagar.visualizar'), async(req,res,next)=>{try{res.json({ok:true,conta:await obterContaPagar(req.params.id)});}catch(e){next(e);}});
app.put(BANCO_INTER_CONFIG.rotas.contasPagarItem, exigirPermissaoEspecial('financeiro.contas_pagar.editar'), async(req,res,next)=>{try{const conta=await editarDadosContaPagar(req.params.id,req.body||{},req.usuarioAutenticado);await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'CONTAS_PAGAR_TITULO_EDITADO',detalhe:`Título ${conta.numero} atualizado`,ip:ipDoReq(req)});res.json({ok:true,conta});}catch(e){next(e);}});
app.post('/api/financeiro/contas-pagar/:id/conferir', exigirPermissaoEspecial('financeiro.contas_pagar.conferir'), async(req,res,next)=>{try{const conta=await conferirContaPagar(req.params.id,req.body||{},req.usuarioAutenticado);await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'CONTAS_PAGAR_CONFERIDO',detalhe:`Título ${conta.numero} conferido`,ip:ipDoReq(req)});res.json({ok:true,conta});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.contasPagarPagamento, exigirPermissaoEspecial('financeiro.contas_pagar.pagar'), async(req,res,next)=>{try{const resultado=await registrarPagamento(req.params.id,req.params.parcelaId,req.body||{},req.usuarioAutenticado);if(!resultado.repetido)await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'CONTAS_PAGAR_PAGAMENTO',detalhe:`Pagamento registrado no título ${req.params.id}`,ip:ipDoReq(req)});res.json({ok:true,...resultado});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.contasPagarEstorno, exigirPermissaoEspecial('financeiro.contas_pagar.estornar'), async(req,res,next)=>{try{const resultado=await estornarPagamento(req.params.id,req.params.pagamentoId,req.body||{},req.usuarioAutenticado);if(!resultado.repetido)await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'CONTAS_PAGAR_ESTORNO',detalhe:`Estorno registrado no título ${req.params.id}`,ip:ipDoReq(req)});res.json({ok:true,...resultado});}catch(e){next(e);}});
app.post(BANCO_INTER_CONFIG.rotas.contasPagarCancelamento, exigirPermissaoEspecial('financeiro.contas_pagar.cancelar'), async(req,res,next)=>{try{const conta=await cancelarContaPagar(req.params.id,req.body?.justificativa,req.usuarioAutenticado);await registrarAuditoria({usuarioId:req.usuarioAutenticado.id,username:req.usuarioAutenticado.username,acao:'CONTAS_PAGAR_CANCELADO',detalhe:`Título ${conta.numero} cancelado`,ip:ipDoReq(req)});res.json({ok:true,conta});}catch(e){next(e);}});

/*
  ROTA: POST /api/pix/cobrancas
  - Exige bancoId + chavePixId cadastrados (selecionados na UI).
  - Atualiza pendentes e gera cobrança Pix usando cadastro salvo no SQLite.
*/
app.post(BANCO_INTER_CONFIG.rotas.pixCobrancas, async (req, res, next) => {
  try {
    const { valor, descricao, cobrarDe, bancoId, chavePixId, senhaConfirmacao } = req.body || {};
    if (!String(senhaConfirmacao || '')) return res.status(400).json({ ok: false, error: 'Confirme sua senha para gerar a cobranca/recebimento.' });
    await confirmarSenhaProprietario(req.usuarioAutenticado.id, senhaConfirmacao);
    if (!String(bancoId || '').trim()) return res.status(400).json({ ok: false, error: 'Selecione um banco cadastrado para gerar o QR Code.' });
    if (!String(chavePixId || '').trim()) return res.status(400).json({ ok: false, error: 'Selecione uma chave Pix cadastrada para gerar o QR Code.' });
    const cobrarDeLimpo = String(cobrarDe || '').trim().slice(0, 120);
    const modoPluggy = (await obterConfiguracao('pix_pluggy_ativo', '0')) === '1';
    const resultado = await gerarCobrancaRecebimentoPixComAtualizacaoInteligente({ valor, descricao, cobrarDe: cobrarDeLimpo, bancoId, chavePixId, modoPluggy });
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCA_CRIADA', detalhe: `Cobranca criada (${modoPluggy ? 'Pluggy' : 'Offline/local'})${cobrarDeLimpo ? ` cobrarDe=${cobrarDeLimpo}` : ''}`, ip: ipDoReq(req) });
    res.status(201).json({ ok: true, cobranca: resultado.cobranca, sincronizacao: resultado.sincronizacao });
  } catch (erro) {
    next(erro);
  }
});

app.get('/api/pix/cobrancas/validacao', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
  try {
    const dataInicial = String(req.query?.dataInicial || '').trim() || null;
    const dataFinal = String(req.query?.dataFinal || '').trim() || null;
    const statusConciliacao = String(req.query?.statusConciliacao || 'TODOS').trim().toUpperCase();
    const limite = req.query?.limite ?? req.query?.limit ?? 200;
    const resultado = await listarCobrancasParaValidacaoPix({ limite, dataInicial, dataFinal, statusConciliacao });
    res.json({ ok: true, ...resultado });
  } catch (erro) { next(erro); }
});

app.post('/api/pix/cobrancas/inutilizar-lote', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para inutilizar as cobranças Pix selecionadas.')) return;
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const r = await inutilizarCobrancasPixEmLote(ids);
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCAS_INUTILIZADAS_LOTE', detalhe: 'Inutilizadas em lote: ' + r.inutilizados + ' (solicitados ' + r.solicitados + ', conciliados ' + r.conciliados + ', já inutilizados ' + r.jaInutilizados + ')', ip: ipDoReq(req) });
    res.json({ ok: true, ...r });
  } catch (erro) { next(erro); }
});

app.post('/api/pix/cobrancas/desfazer-inutilizacao-lote', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para desfazer a inutilização das cobranças Pix selecionadas.')) return;
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const r = await desfazerInutilizacaoCobrancasPixEmLote(ids);
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCAS_INUTILIZACAO_DESFEITA_LOTE', detalhe: 'Inutilização desfeita em lote: ' + r.desfeitos + ' (solicitados ' + r.solicitados + ', não inutilizados ' + r.naoInutilizados + ')', ip: ipDoReq(req) });
    res.json({ ok: true, ...r });
  } catch (erro) { next(erro); }
});

app.post('/api/pix/cobrancas/:id/inutilizar', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para inutilizar a cobrança Pix.')) return;
    const r = await inutilizarCobrancaPix(req.params.id);
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCA_INUTILIZADA', detalhe: 'Cobrança Pix inutilizada: ' + String(req.params.id || ''), ip: ipDoReq(req) });
    res.json({ ok: true, ...r });
  } catch (erro) { next(erro); }
});

app.post('/api/pix/cobrancas/:id/desfazer-inutilizacao', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para desfazer a inutilização da cobrança Pix.')) return;
    const r = await desfazerInutilizacaoCobrancaPix(req.params.id);
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCA_INUTILIZACAO_DESFEITA', detalhe: 'Inutilização desfeita da cobrança Pix: ' + String(req.params.id || ''), ip: ipDoReq(req) });
    res.json({ ok: true, ...r });
  } catch (erro) { next(erro); }
});

app.get(BANCO_INTER_CONFIG.rotas.pixCobrancas, async (req, res, next) => {
  try {
    const limite = req.query?.limite ?? req.query?.limit ?? 20;
    const cobrancas = await listarCobrancasRecebimentoPixBancoInter(limite);
    res.json({ ok: true, cobrancas });
  } catch (erro) {
    next(erro);
  }
});

/*
  ROTA: POST /api/pix/cobrancas/:id/atualizar
  - Consulta status atualizado da cobrança de recebimento na Pluggy e salva no SQLite.
*/
app.post(BANCO_INTER_CONFIG.rotas.pixCobrancaAtualizar, async (req, res, next) => {
  try {
    const cobranca = await atualizarStatusCobrancaRecebimentoPixBancoInter(req.params.id);
    res.json({ ok: true, cobranca });
  } catch (erro) {
    next(erro);
  }
});

/*
  ROTA: GET /api/contas
  - Lista contas salvas no SQLite.
*/
app.get(BANCO_INTER_CONFIG.rotas.contas, async (req, res, next) => {
  try {
    const senhaConfirmacao = String(req.headers['x-confirm-password'] || '');
    if (!senhaConfirmacao) return res.status(400).json({ ok: false, error: 'Confirme sua senha para consultar contas/saldo.' });
    await confirmarSenhaProprietario(req.usuarioAutenticado.id, senhaConfirmacao);
    const itemId = String(req.query?.itemId || '').trim();
    const contas = await listarContasBancoInter({ itemId: itemId || undefined });
    res.json(contas);
  } catch (erro) {
    next(erro);
  }
});


/* ===== Opcoes / Admin usuarios ===== */
app.get('/api/opcoes/me', exigirFlag('flag_opcoes'), async (req, res) => {
  res.json({ ok: true, usuario: req.usuarioAutenticado || null });
});
app.get('/api/opcoes/usuarios', exigirFlag('flag_opcoes'), async (_req, res, next) => {
  try { res.json({ ok: true, usuarios: await listarUsuarios() }); } catch (e) { next(e); }
});
app.post('/api/opcoes/usuarios', exigirFlag('flag_opcoes'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para criar usuario.')) return;
    const usuario = await criarUsuario(req.body || {}, req.usuarioAutenticado);
    res.status(201).json({ ok: true, usuario });
  } catch (e) { next(e); }
});
app.put('/api/opcoes/usuarios/:id', exigirFlag('flag_opcoes'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para editar usuario.')) return;
    const usuario = await atualizarUsuario(req.params.id, req.body || {}, req.usuarioAutenticado);
    res.json({ ok: true, usuario });
  } catch (e) { next(e); }
});
app.patch('/api/opcoes/usuarios/:id/status', async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para alterar o status do usuario.')) return;
    const usuario = await alterarStatusUsuario(req.params.id, req.body?.ativo, req.usuarioAutenticado);
    res.json({ ok: true, usuario });
  } catch (e) { next(e); }
});
app.delete('/api/opcoes/usuarios/:id', exigirFlag('flag_opcoes'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para remover usuario.')) return;
    const r = await removerUsuario(req.params.id, req.usuarioAutenticado);
    res.json(r);
  } catch (e) { next(e); }
});
app.get('/api/opcoes/auditoria', exigirFlag('flag_opcoes'), async (req, res, next) => {
  try { res.json({ ok: true, logs: await listarAuditoria({ limite: req.query?.limite || 200 }) }); } catch (e) { next(e); }
});
app.post('/api/opcoes/sessoes/encerrar-todas', exigirFlag('flag_opcoes'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para encerrar as sessoes.')) return;
    await encerrarTodasSessoes();
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'SESSOES_ENCERRADAS', detalhe: 'Todas as sessoes encerradas', ip: ipDoReq(req) });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.get('/api/opcoes/configuracoes', exigirFlag('flag_opcoes'), async (_req, res, next) => {
  try {
    const pixPluggyAtivo = (await obterConfiguracao('pix_pluggy_ativo', '0')) === '1';
    res.json({ ok: true, configuracoes: { pixPluggyAtivo } });
  } catch (e) { next(e); }
});
app.post('/api/opcoes/configuracoes', exigirFlag('flag_opcoes'), async (req, res, next) => {
  try {
    if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para salvar configuracoes.')) return;
    const pixPluggyAtivo = req.body?.pixPluggyAtivo ? '1' : '0';
    await salvarConfiguracao('pix_pluggy_ativo', pixPluggyAtivo);
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'CONFIG_ALTERADA', detalhe: `pix_pluggy_ativo=${pixPluggyAtivo}`, ip: ipDoReq(req) });
    res.json({ ok: true, configuracoes: { pixPluggyAtivo: pixPluggyAtivo === '1' } });
  } catch (e) { next(e); }
});

/* ===== Conciliacao ===== */
app.get(BANCO_INTER_CONFIG.rotas.conciliacaoResumo, exigirFlag('flag_conciliacao'), async (_req, res, next) => {
  try { res.json({ ok: true, resumo: await obterResumoConciliacao() }); } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.conciliacaoLancamentos, exigirFlag('flag_conciliacao'), async (req, res, next) => {
  try {
    const itemId = String(req.query?.itemId || '').trim();
    const dataInicial = String(req.query?.dataInicial || '').trim() || null;
    const dataFinal = String(req.query?.dataFinal || '').trim() || null;
    const pixDatasSeparadas = req.query?.pixDataInicial !== undefined || req.query?.pixDataFinal !== undefined;
    const pixDataInicial = String(req.query?.pixDataInicial || '').trim() || null;
    const pixDataFinal = String(req.query?.pixDataFinal || '').trim() || null;
    res.json({
      ok: true,
      ...(await listarConciliacao({
        limite: req.query?.limite || 200,
        itemId: itemId || null,
        dataInicial,
        dataFinal,
        pixDataInicial,
        pixDataFinal,
        pixDatasSeparadas,
      })),
    });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.conciliacaoConciliar, exigirFlag('flag_conciliacao'), async (req, res, next) => {
  try {
    const r = await conciliarGrupo({ ...(req.body || {}), usuario: req.usuarioAutenticado });
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'CONCILIACAO_GRUPO', detalhe: `Grupo ${r.grupoNumero} conciliado (extrato=${r.totalExtrato} pix=${r.totalPix})`, ip: ipDoReq(req) });
    res.json({ ok: true, resultado: r });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.conciliacaoDesfazer, exigirFlag('flag_conciliacao'), async (req, res, next) => {
  try {
    const r = await desfazerConciliacaoGrupo(req.params.id);
    await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'CONCILIACAO_DESFEITA', detalhe: `Grupo ${req.params.id} desfeito`, ip: ipDoReq(req) });
    res.json({ ok: true, ...r });
  } catch (e) { next(e); }
});

app.post(BANCO_INTER_CONFIG.rotas.conciliacaoGruposCaixa, exigirFlag('flag_conciliacao'), async (req, res, next) => {
  try {
    const itens = Array.isArray(req.body?.itens) ? req.body.itens : [];
    const r = await salvarGruposCaixaExtrato(itens);
    res.json({ ok: true, ...r });
  } catch (e) { next(e); }
});

/*
  ROTA: GET /api/transacoes
  - Lista transações salvas no SQLite com filtros opcionais.
*/
app.get(BANCO_INTER_CONFIG.rotas.transacoes, async (req, res, next) => {
  try {
    const senhaConfirmacao = String(req.headers['x-confirm-password'] || '');
    if (!senhaConfirmacao) return res.status(400).json({ ok: false, error: 'Confirme sua senha para consultar o extrato.' });
    await confirmarSenhaProprietario(req.usuarioAutenticado.id, senhaConfirmacao);

    const { accountId, tipoConta, dateFrom, dateTo, categoria, itemId } = req.query;
    const itemIdFiltro = String(itemId || '').trim();
    const transacoes = await listarTransacoesBancoInter({
      accountId,
      tipoConta,
      dateFrom,
      dateTo,
      categoria,
      itemId: itemIdFiltro || undefined,
    });
    res.json(transacoes);
  } catch (erro) {
    next(erro);
  }
});

/*
  MIDDLEWARE DE ERRO (sempre por último)
  - Centraliza respostas de erro da API.
  - 4xx: mostra mensagem clara (sem segredo).
  - 5xx: mensagem genérica para não vazar detalhe interno.
*/
app.use((erro, _req, res, _next) => {
  // A SDK da Pluggy pode retornar erro em formatos diferentes (status, code, response.body).
  const statusBruto = erro?.status ?? erro?.code ?? erro?.response?.statusCode ?? erro?.statusCode;
  let status = Number.isInteger(Number(statusBruto)) ? Number(statusBruto) : 500;

  // Mensagens de rede/timeout da Pluggy não devem virar 500 genérico sem contexto seguro.
  const mensagemOriginal = String(erro?.message || erro?.response?.body?.message || erro?.body?.message || '').trim();
  const codigoDescricao = erro?.codeDescription || erro?.response?.body?.codeDescription || erro?.response?.body?.code || null;
  const ehErroRede = ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(String(erro?.code || '').toUpperCase())
    || /fetch failed|network|timeout/i.test(mensagemOriginal);

  if (status === 500 && ehErroRede) status = 503;

  // Extrai mensagem segura para 4xx/503 (não vaza segredo/stack).
  const detalhesPublicos = Array.isArray(erro?.detalhesPublicos) ? erro.detalhesPublicos : null;
  let mensagemSegura;
  if (status >= 400 && status < 500) {
    mensagemSegura = [mensagemOriginal || 'Requisição inválida', codigoDescricao].filter(Boolean).join(' | ');
  } else if (status === 503 && erro?.mensagemPublica) {
    mensagemSegura = erro.mensagemPublica;
  } else if (status === 503) {
    mensagemSegura = 'Serviço externo indisponível no momento (Pluggy/Banco Inter). Tente novamente em instantes.';
  } else {
    mensagemSegura = 'Erro interno ao processar a solicitação do Banco Inter.';
  }

  // Log interno no servidor (útil para debug). Não retorna stack/segredos ao cliente.
  console.error('[api-banco-inter]', {
    status,
    mensagem: mensagemOriginal || String(erro),
    codigoDescricao: codigoDescricao || null,
  });

  const corpo = { error: mensagemSegura };
  if (detalhesPublicos && detalhesPublicos.length > 0) corpo.detalhes = detalhesPublicos;
  res.status(status).json(corpo);
});

// Inicializa o banco (cria tabelas se necessário) antes de subir o servidor.
await initDb();

// Limpeza opcional de arquivos antigos de bancos legados (se existirem).
for (const nomeArquivoLegado of ['database.sqlite', 'pluggy.sqlite']) {
  const caminhoLegado = path.join(__dirname, '..', 'database', nomeArquivoLegado);
  if (fs.existsSync(caminhoLegado)) {
    try {
      fs.unlinkSync(caminhoLegado);
    } catch {
      // Se não conseguir apagar, não impede o servidor de iniciar.
    }
  }
}

/*
  Exporta o app para Vercel (serverless). Em execucao local (node src/server.js),
  sobe o servidor HTTP normalmente.
*/
export default app;

const ehExecucaoDireta = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const rodandoNaVercel = process.env.VERCEL === '1';

if (ehExecucaoDireta && !rodandoNaVercel) {
  const servidorHttp = app.listen(BANCO_INTER_CONFIG.servidor.porta, BANCO_INTER_CONFIG.servidor.host, () => {
    console.log(`API Banco Inter rodando em ${obterUrlLocal()}`);
    console.log('Pressione Ctrl+C para encerrar.');
  });

  let encerrandoServidor = false;

  async function encerrarServidor(sinal) {
    if (encerrandoServidor) return;
    encerrandoServidor = true;
    console.log(`\nEncerrando servidor (${sinal})...`);

    const forcarSaida = setTimeout(() => {
      console.error('Encerramento forçado por timeout.');
      process.exit(1);
    }, 5000);
    forcarSaida.unref?.();

    try {
      const fechamentoHttp = new Promise((resolve, reject) => {
        servidorHttp.close((erro) => (erro ? reject(erro) : resolve()));
      });
      // Evita que conexoes HTTP persistentes mantenham o processo aberto no Windows.
      servidorHttp.closeAllConnections?.();
      await fechamentoHttp;
    } catch (erro) {
      if (erro?.code !== 'ERR_SERVER_NOT_RUNNING') {
        console.error('Erro ao fechar servidor HTTP:', erro?.message || erro);
      }
    }

    try {
      await closeDb();
    } catch (erro) {
      console.error('Erro ao fechar SQLite:', erro?.message || erro);
    }

    clearTimeout(forcarSaida);
    process.exit(0);
  }

  servidorHttp.on('error', (erro) => {
    console.error(`Erro no servidor HTTP (porta ${BANCO_INTER_CONFIG.servidor.porta}): ${erro.code || erro.message}`);
    process.exit(1);
  });

  process.on('SIGINT', () => { void encerrarServidor('SIGINT'); });
  process.on('SIGTERM', () => { void encerrarServidor('SIGTERM'); });
  process.once('SIGUSR2', () => { void encerrarServidor('SIGUSR2'); });
}
