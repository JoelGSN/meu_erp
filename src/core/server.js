import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { initDb, closeDb } from './db.js';
import { anexarCorrelationId, tratadorErros } from './erros.js';
import { iniciarWorkerOutbox, pararWorkerOutbox, processarOutboxPendente } from './outbox.js';
import { registrarHandlersOutboxFinanceiro } from '../financeiro/outboxHandlers.js';
import { limparDocumentosPendentesExclusao } from './documentos.js';
import { BANCO_INTER_CONFIG, obterUrlLocal } from '../config/bancoInterConfig.js';
import { autenticarSessao } from '../middleware/autenticarSessao.js';
import {
  obterStatusCadastroProprietario, cadastrarProprietario, loginProprietario,
  revogarSessao, encerrarTodasSessoes, extrairTokenSessao, validarSessaoPorToken, limparAuditoriaAntiga,
  usuarioTemPermissaoEspecial, atualizarProprioPerfil,
} from '../auth/auth.js';
import { ipDoReq } from '../routes/helpers.js';
import { criarRouterBancosPix } from '../routes/bancosPix.routes.js';
import { criarRouterCadastros } from '../routes/cadastros.routes.js';
import { criarRouterEstoque } from '../routes/estoque.routes.js';
import { criarRouterCompras } from '../routes/compras.routes.js';
import { criarRouterVendas } from '../routes/vendas.routes.js';
import { criarRouterFinanceiroFiscal } from '../routes/financeiroFiscal.routes.js';
import { criarRouterOpcoes } from '../routes/opcoes.routes.js';
import { criarRouterDocumentos } from '../routes/documentos.routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

const caminhoFrontend = path.join(__dirname, '..', '..', 'frontend');
const caminhoUploadsBancos = path.join(caminhoFrontend, 'uploads', 'bancos');

app.disable('x-powered-by');

const origensCors = String(process.env.CORS_ORIGENS_PERMITIDAS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
app.use(cors(origensCors.length > 0 ? { origin: origensCors } : { origin: false }));

app.use(anexarCorrelationId);
app.use(express.json({
  limit: '100kb',
  verify: (req, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
}));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use('/uploads', express.static(path.join(caminhoFrontend, 'uploads'), {
  dotfiles: 'deny',
  index: false,
  setHeaders: (res) => { res.setHeader('X-Content-Type-Options', 'nosniff'); },
}));
app.use('/compartilhado', express.static(path.join(caminhoFrontend, 'compartilhado'), { dotfiles: 'deny', index: false }));
app.use('/modulos', express.static(path.join(caminhoFrontend, 'modulos'), { dotfiles: 'deny', index: false }));

const paginasHtml = {
  '/': 'modulos/acesso/login/login.html',
  '/login.html': 'modulos/acesso/login/login.html',
  '/menu.html': 'modulos/navegacao/menu/menu.html',
  '/mapa-site.html': 'modulos/navegacao/mapa-site/mapa-site.html',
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
  '/cadastros-margens-lucro.html': 'modulos/menu_inicial/cadastros/margens-lucro/margens-lucro.html',
  '/categorias-produtos.html': 'modulos/menu_inicial/cadastros/categorias-produtos/categorias-produtos.html',
  '/categorias-despesa.html': 'modulos/menu_inicial/cadastros/categorias-despesa/categorias-despesa.html',
  '/centros-custo.html': 'modulos/menu_inicial/cadastros/centros-custo/centros-custo.html',
  '/condicoes-pagamento.html': 'modulos/menu_inicial/cadastros/condicoes-pagamento/condicoes-pagamento.html',
  '/fornecedores.html': 'modulos/menu_inicial/cadastros/fornecedores/fornecedores.html',
  '/clientes.html': 'modulos/menu_inicial/cadastros/clientes/clientes.html',
  '/menu-compras.html': 'modulos/navegacao/menu/menu-compras.html',
  '/solicitacao-compra.html': 'modulos/menu_inicial/compras/solicitacao/solicitacao.html',
  '/ordens-compra.html': 'modulos/menu_inicial/compras/ordens/ordens.html',
  '/recebimentos-compra.html': 'modulos/menu_inicial/compras/recebimentos/recebimentos.html',
  '/vendas-orcamentos.html': 'modulos/menu_inicial/vendas/orcamentos/orcamentos.html',
  '/vendas-pedidos.html': 'modulos/menu_inicial/vendas/pedidos/pedidos.html',
  '/vendas-pdv.html': 'modulos/menu_inicial/vendas/pdv/pdv.html',
  '/pdv.html': 'modulos/menu_inicial/vendas/pdv/pdv.html',
  '/vendas-relatorios.html': 'modulos/menu_inicial/vendas/relatorios/relatorios-vendas.html',
  '/fiscal-lancamento-nf.html': 'modulos/menu_inicial/fiscal/lancamento-nf/lancamento-nf.html',
  '/fiscal-sped.html': 'modulos/menu_inicial/fiscal/sped/sped.html',
  '/fiscal-dre.html': 'modulos/menu_inicial/fiscal/dre/dre.html',
  '/fiscal-fechamento.html': 'modulos/menu_inicial/fiscal/fechamento/fechamento.html',
  '/fiscal-consulta-documento.html': 'modulos/menu_inicial/fiscal/consulta-documento/consulta-documento.html',
  '/contas-pagar.html': 'modulos/menu_inicial/financeiro/contas-a-pagar/contas-pagar.html',
  '/contas-receber.html': 'modulos/menu_inicial/financeiro/contas-a-receber/titulos/contas-receber.html',
  '/bancos-movimentacoes.html': 'modulos/menu_inicial/financeiro/bancos-movimentacoes/bancos-movimentacoes.html',
  '/fluxo-caixa.html': 'modulos/menu_inicial/financeiro/fluxo-caixa/fluxo-caixa.html',
  '/relatorios-financeiro.html': 'modulos/menu_inicial/financeiro/relatorios/relatorios-financeiro.html',
  '/index.html': 'modulos/menu_inicial/financeiro/contas-a-receber/extrato/extrato.html',
  '/extrato.html': 'modulos/menu_inicial/financeiro/contas-a-receber/extrato/extrato.html',
  '/recebimento-pix.html': 'modulos/menu_inicial/financeiro/contas-a-receber/recebimento-pix/recebimento-pix.html',
  '/cadastro.html': 'modulos/menu_inicial/cadastros/cadastro_contas/cadastro.html',
  '/grupos-caixa.html': 'modulos/menu_inicial/cadastros/grupos-caixa/grupos-caixa.html',
  '/conciliacao.html': 'modulos/menu_inicial/financeiro/contas-a-receber/conciliacao/conciliacao.html',
  '/validacao-pix.html': 'modulos/menu_inicial/financeiro/contas-a-receber/validacao-pix/validacao-pix.html',
  '/pix-divergencias.html': 'modulos/menu_inicial/financeiro/contas-a-receber/pix-divergencias/pix-divergencias.html',
  '/opcoes.html': 'modulos/menu_inicial/configuracoes/opcoes/opcoes.html',
};
for (const [rotaPublica, arquivoRelativo] of Object.entries(paginasHtml)) {
  app.get(rotaPublica, (_req, res) => {
    res.sendFile(path.join(caminhoFrontend, arquivoRelativo));
  });
}

app.get(BANCO_INTER_CONFIG.rotas.health, (_req, res) => {
  res.json({ ok: true, banco: BANCO_INTER_CONFIG.banco.codigo });
});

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

app.put('/api/auth/me', autenticarSessao, async (req, res, next) => {
  try {
    const usuario = await atualizarProprioPerfil(req.usuarioAutenticado.id, req.body || {});
    res.json({ ok: true, usuario });
  } catch (erro) { next(erro); }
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

app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  if (req.path === BANCO_INTER_CONFIG.rotas.webhookBancoInter) return next();
  if (req.path === '/api/auth/status' || req.path === '/api/auth/cadastro' || req.path === '/api/auth/login') return next();
  return autenticarSessao(req, res, next);
});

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
    !!f.flag_conciliacao || !!f.flag_recebimento || !!f.flag_extrato
    || usuarioTemPermissaoEspecial(u, 'financeiro.contas_pagar.pagar')
    || usuarioTemPermissaoEspecial(u, 'financeiro.contas_receber.receber')
    || usuarioTemPermissaoEspecial(u, 'financeiro.bancos.movimentacoes.visualizar')
    || usuarioTemPermissaoEspecial(u, 'financeiro.fluxo_caixa.visualizar')
    || usuarioTemPermissaoEspecial(u, 'vendas.pdv.operar')
  );
  const leituraFornecedoresCompartilhada = req.method === 'GET' && [
    'compras.ordem.visualizar', 'compras.ordem.criar', 'financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar',
  ].some((nome) => usuarioTemPermissaoEspecial(u, nome));
  const leituraVendasCompartilhada = req.method === 'GET' && [
    'vendas.orcamento.visualizar', 'vendas.orcamento.criar', 'vendas.orcamento.aprovar', 'vendas.orcamento.reabrir', 'vendas.orcamento.cancelar',
    'vendas.pedido.visualizar', 'vendas.pedido.criar', 'vendas.pedido.confirmar', 'vendas.pedido.cancelar',
    'vendas.pdv.operar',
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
    (p.startsWith('/cadastros/grupos-caixa')) ? (cadastro('grupos_caixa') || (req.method === 'GET' && !!f.flag_conciliacao)) :
    (p.startsWith('/cadastros/centros-custo')) ? (cadastro('centros_custo') || (req.method === 'GET' && (cadastro('categorias_produtos') || cadastro('categorias_despesa') || !!f.flag_opcoes))) :
    (p.startsWith('/cadastros/categorias-despesa')) ? (cadastro('categorias_despesa') || !!f.flag_opcoes) :
    (p.startsWith('/cadastros/condicoes-pagamento')) ? (cadastro('condicoes_pagamento') || leituraVendasCompartilhada) :
    (p.startsWith('/cadastros/categorias-produtos')) ? (cadastro('categorias_produtos') || (req.method === 'GET' && cadastro('produtos'))) :
    (p.startsWith('/cadastros/produtos')) ? (cadastro('produtos') || leituraVendasCompartilhada) :
    (p.startsWith('/cadastros/tipos-documento')) ? (cadastro('tipos_documento') || (req.method === 'GET' && ['compras.ordem.visualizar', 'compras.ordem.criar', 'fiscal.nf.lancar', 'financeiro.contas_pagar.visualizar', 'financeiro.contas_pagar.criar', 'financeiro.contas_pagar.conferir'].some((nome) => usuarioTemPermissaoEspecial(u, nome)))) :
    (p.startsWith('/fornecedores')) ? (cadastro('fornecedores') || leituraFornecedoresCompartilhada) :
    (p.startsWith('/clientes')) ? (cadastro('clientes') || leituraVendasCompartilhada) :
    (p.startsWith('/cadastros')) ? false :
    (p.startsWith('/opcoes')) ? !!f.flag_opcoes :
    (p.startsWith('/conciliacao')) ? !!f.flag_conciliacao : true;
  if (!ok) return res.status(403).json({ ok: false, error: 'Acesso negado para este modulo.' });
  return next();
});

if (process.env.VERCEL === '1') {
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.on('finish', () => {
        if (res.statusCode < 400) {
          processarOutboxPendente({ limite: 20 }).catch(() => {});
        }
      });
    }
    next();
  });
}

app.use(criarRouterBancosPix({ caminhoUploadsBancos }));
app.use(criarRouterCadastros());
app.use(criarRouterEstoque());
app.use(criarRouterCompras());
app.use(criarRouterVendas());
app.use(criarRouterFinanceiroFiscal());
app.use(criarRouterOpcoes());
app.use(criarRouterDocumentos());

app.use(tratadorErros);

try {
  await initDb();
  if (process.env.VERCEL !== '1') {
    await encerrarTodasSessoes();
  }
} catch (erro) {
  console.error(`[startup-bloqueado] ${erro?.message || erro}`);
  try { await closeDb(); } catch {}
  if (process.env.VERCEL === '1') throw erro;
  process.exit(1);
}
registrarHandlersOutboxFinanceiro();

for (const nomeArquivoLegado of ['database.sqlite', 'pluggy.sqlite']) {
  const caminhoLegado = path.join(__dirname, '..', 'database', nomeArquivoLegado);
  if (fs.existsSync(caminhoLegado)) {
    try { fs.unlinkSync(caminhoLegado); } catch {}
  }
}

export default app;

const ehExecucaoDireta = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const rodandoNaVercel = process.env.VERCEL === '1';

if (ehExecucaoDireta && !rodandoNaVercel) {
  iniciarWorkerOutbox({
    intervaloMs: 5000,
    onCicloExtra: () => limparDocumentosPendentesExclusao(),
  });

  const servidorHttp = app.listen(BANCO_INTER_CONFIG.servidor.porta, BANCO_INTER_CONFIG.servidor.host, () => {
    console.log(`API ERP rodando em ${obterUrlLocal()}`);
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
      servidorHttp.closeAllConnections?.();
      await fechamentoHttp;
    } catch (erro) {
      if (erro?.code !== 'ERR_SERVER_NOT_RUNNING') {
        console.error('Erro ao fechar servidor HTTP:', erro?.message || erro);
      }
    }

    try {
      await pararWorkerOutbox();
    } catch (erro) {
      console.error('Erro ao parar worker do Outbox:', erro?.message || erro);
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
