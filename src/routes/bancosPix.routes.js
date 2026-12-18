import { Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { confirmarSenhaProprietario, registrarAuditoria } from '../auth/auth.js';
import { exigirFlag } from '../middleware/autenticarSessao.js';
import { BANCO_INTER_CONFIG, obterConfigWebhookBancoInter } from '../config/bancoInterConfig.js';
import { atualizarItemBancoInterNaPluggy } from '../atualizacao_pluggy/atualizarItemBancoInter.js';
import { sincronizarBancoInter, listarContasBancoInter, listarTransacoesBancoInter } from '../extrato/sync.js';
import {
  validarAssinaturaWebhookBancoInter, processarEventoWebhookBancoInter,
  extrairNomeEventoWebhookBancoInter, listarEventosWebhookBancoInter, ehEventoWebhookSuportado,
} from '../pix/bancoInterWebhook.js';
import {
  obterOuCriarRecebedorPixBancoInter, atualizarStatusCobrancaRecebimentoPixBancoInter,
  listarCobrancasRecebimentoPixBancoInter, gerarCobrancaRecebimentoPixComAtualizacaoInteligente,
  listarCobrancasParaValidacaoPix, inutilizarCobrancaPix, desfazerInutilizacaoCobrancaPix,
  inutilizarCobrancasPixEmLote, desfazerInutilizacaoCobrancasPixEmLote,
} from '../pix/bancoInterPix.js';
import {
  listarChavesPix, criarChavePix, atualizarChavePix, removerChavePix,
  listarBancosCadastrados, criarBancoCadastrado, atualizarBancoCadastrado,
  removerBancoCadastrado, obterBancoCadastradoPorId, listarCredenciaisWebhookBancos,
} from '../pix/cadastrosPixBancos.js';
import {
  listarConciliacao, obterResumoConciliacao, conciliarGrupo,
  desfazerConciliacaoGrupo, salvarGruposCaixaExtrato,
} from '../conciliacao/conciliacao.js';
import { exigirConfirmacaoSenha, ipDoReq, obterConfiguracao } from './helpers.js';

const LOGO_MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
};

function normalizarDataSync(valor, nomeCampo) {
  if (valor === undefined || valor === null || valor === '') return undefined;
  const texto = String(valor).trim();
  const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(texto);
  const isoDateTime = /^\d{4}-\d{2}-\d{2}T/.test(texto);
  if (!isoDate && !isoDateTime) {
    throw Object.assign(new Error(`Parâmetro ${nomeCampo} inválido. Use YYYY-MM-DD.`), { status: 400 });
  }
  const data = new Date(isoDate ? `${texto}T00:00:00.000Z` : texto);
  if (Number.isNaN(data.getTime())) {
    throw Object.assign(new Error(`Parâmetro ${nomeCampo} inválido. Use uma data válida.`), { status: 400 });
  }
  return texto;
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

export function criarRouterBancosPix({ caminhoUploadsBancos }) {
  const router = Router();
  fs.mkdirSync(caminhoUploadsBancos, { recursive: true });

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
    if (fs.existsSync(abs)) { try { fs.unlinkSync(abs); } catch {} }
  }

  router.post(BANCO_INTER_CONFIG.rotas.atualizarItemPluggy, async (req, res, next) => {
    try {
      const itemId = req.body?.itemId || req.query?.itemId || BANCO_INTER_CONFIG.pluggy.itemId;
      res.json(await atualizarItemBancoInterNaPluggy(itemId));
    } catch (erro) { next(erro); }
  });

  router.post(BANCO_INTER_CONFIG.rotas.syncPluggy, async (req, res, next) => {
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
        if (inicio > fim) throw Object.assign(new Error('Período inválido: dateFrom não pode ser maior que dateTo.'), { status: 400 });
      }
      res.json(await sincronizarBancoInter({ itemId, dateFrom, dateTo }));
    } catch (erro) { next(erro); }
  });

  router.post(BANCO_INTER_CONFIG.rotas.webhookBancoInter, async (req, res) => {
    try {
      const configWebhook = obterConfigWebhookBancoInter();
      const bancosWebhook = await listarCredenciaisWebhookBancos();
      let resultadoValidacao = { ok: false, status: 503, erro: 'Nenhuma conta bancária possui webhook secret cadastrado.' };
      let clientIdEsperado = null;

      if (bancosWebhook.length > 0) {
        for (const bancoCred of bancosWebhook) {
          const tentativa = validarAssinaturaWebhookBancoInter({
            rawBody: req.rawBody,
            headers: req.headers,
            secretPluggy: bancoCred.webhookSecret,
            toleranciaTimestampSegundos: configWebhook.toleranciaTimestampSegundos,
          });
          resultadoValidacao = tentativa;
          clientIdEsperado = bancoCred.clientId || null;
          if (tentativa.ok) break;
        }
      } else {
        resultadoValidacao = validarAssinaturaWebhookBancoInter({
          rawBody: req.rawBody,
          headers: req.headers,
          secretPluggy: '',
          toleranciaTimestampSegundos: configWebhook.toleranciaTimestampSegundos,
        });
      }

      const evento = extrairNomeEventoWebhookBancoInter(req.body);
      if (!resultadoValidacao.ok) {
        try {
          await processarEventoWebhookBancoInter({
            evento, payload: req.body, headers: req.headers, assinaturaValida: false,
            formato: resultadoValidacao.formato || null,
            provedor: resultadoValidacao.provedor || 'DESCONHECIDO',
            clientIdEsperado,
          });
        } catch {}
        return res.status(resultadoValidacao.status || 401).json({
          ok: false, error: resultadoValidacao.erro || 'Assinatura de webhook inválida.',
        });
      }

      const resultado = await processarEventoWebhookBancoInter({
        evento, payload: req.body, headers: req.headers, assinaturaValida: true,
        formato: resultadoValidacao.formato || null,
        provedor: resultadoValidacao.provedor || 'DESCONHECIDO',
        clientIdEsperado,
      });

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
      return res.status(500).json({ ok: false, error: 'Erro interno ao processar webhook.' });
    }
  });

  router.get(BANCO_INTER_CONFIG.rotas.webhookEventos, async (req, res, next) => {
    try {
      const limite = req.query?.limite ?? req.query?.limit ?? 20;
      res.json({ ok: true, eventos: await listarEventosWebhookBancoInter(limite) });
    } catch (erro) { next(erro); }
  });

  router.post(BANCO_INTER_CONFIG.rotas.pixRecebedor, async (req, res, next) => {
    try {
      const bancoId = String(req.body?.bancoId || '').trim();
      res.json({ ok: true, ...(await obterOuCriarRecebedorPixBancoInter(bancoId ? { bancoId } : {})) });
    } catch (erro) { next(erro); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.cadastrosChavesPix, async (_req, res, next) => {
    try { res.json({ ok: true, chaves: await listarChavesPix() }); } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.cadastrosChavesPix, async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para cadastrar a chave Pix.')) return;
      res.status(201).json({ ok: true, chave: await criarChavePix(req.body || {}) });
    } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.cadastrosChavesPixItem, async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para editar a chave Pix.')) return;
      res.json({ ok: true, chave: await atualizarChavePix(req.params.id, req.body || {}) });
    } catch (e) { next(e); }
  });
  router.delete(BANCO_INTER_CONFIG.rotas.cadastrosChavesPixItem, async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para remover a chave Pix.')) return;
      await removerChavePix(req.params.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.cadastrosBancos, async (_req, res, next) => {
    try { res.json({ ok: true, bancos: await listarBancosCadastrados() }); } catch (e) { next(e); }
  });
  router.post('/api/cadastros/bancos/logo', uploadLogoBancoMiddleware, async (req, res, next) => {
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
      res.status(201).json({ ok: true, logoUrl: `/uploads/bancos/${req.file.filename}` });
    } catch (e) {
      if (req.file?.filename) removerArquivoLogo(`/uploads/bancos/${req.file.filename}`);
      next(e);
    }
  });
  router.post(BANCO_INTER_CONFIG.rotas.cadastrosBancos, async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para cadastrar o banco.')) return;
      const payload = { ...(req.body || {}) };
      payload.logoUrl = validarLogoUrlBanco(payload.logoUrl);
      res.status(201).json({ ok: true, banco: await criarBancoCadastrado(payload) });
    } catch (e) { next(e); }
  });
  router.put(BANCO_INTER_CONFIG.rotas.cadastrosBancosItem, async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para editar o banco.')) return;
      const payload = { ...(req.body || {}) };
      if (payload.logoUrl !== undefined) payload.logoUrl = validarLogoUrlBanco(payload.logoUrl);
      res.json({ ok: true, banco: await atualizarBancoCadastrado(req.params.id, payload) });
    } catch (e) { next(e); }
  });
  router.delete(BANCO_INTER_CONFIG.rotas.cadastrosBancosItem, async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para remover o banco.')) return;
      const atual = await obterBancoCadastradoPorId(req.params.id).catch(() => null);
      await removerBancoCadastrado(req.params.id);
      if (atual?.logo_url) removerArquivoLogo(atual.logo_url);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.post(BANCO_INTER_CONFIG.rotas.pixCobrancas, async (req, res, next) => {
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
    } catch (erro) { next(erro); }
  });

  router.get('/api/pix/cobrancas/validacao', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
    try {
      res.json({
        ok: true,
        ...(await listarCobrancasParaValidacaoPix({
          limite: req.query?.limite ?? req.query?.limit ?? 200,
          dataInicial: String(req.query?.dataInicial || '').trim() || null,
          dataFinal: String(req.query?.dataFinal || '').trim() || null,
          statusConciliacao: String(req.query?.statusConciliacao || 'TODOS').trim().toUpperCase(),
        })),
      });
    } catch (erro) { next(erro); }
  });
  router.post('/api/pix/cobrancas/inutilizar-lote', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para inutilizar as cobranças Pix selecionadas.')) return;
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      const r = await inutilizarCobrancasPixEmLote(ids);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCAS_INUTILIZADAS_LOTE', detalhe: `Inutilizadas em lote: ${r.inutilizados}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (erro) { next(erro); }
  });
  router.post('/api/pix/cobrancas/desfazer-inutilizacao-lote', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para desfazer a inutilização das cobranças Pix selecionadas.')) return;
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      const r = await desfazerInutilizacaoCobrancasPixEmLote(ids);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCAS_INUTILIZACAO_DESFEITA_LOTE', detalhe: `Inutilização desfeita em lote: ${r.desfeitos}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (erro) { next(erro); }
  });
  router.post('/api/pix/cobrancas/:id/inutilizar', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para inutilizar a cobrança Pix.')) return;
      const r = await inutilizarCobrancaPix(req.params.id);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCA_INUTILIZADA', detalhe: `Cobrança Pix inutilizada: ${String(req.params.id || '')}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (erro) { next(erro); }
  });
  router.post('/api/pix/cobrancas/:id/desfazer-inutilizacao', exigirFlag('flag_validacao_pix'), async (req, res, next) => {
    try {
      if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para desfazer a inutilização da cobrança Pix.')) return;
      const r = await desfazerInutilizacaoCobrancaPix(req.params.id);
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'PIX_COBRANCA_INUTILIZACAO_DESFEITA', detalhe: `Inutilização desfeita da cobrança Pix: ${String(req.params.id || '')}`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (erro) { next(erro); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.pixCobrancas, async (req, res, next) => {
    try {
      res.json({ ok: true, cobrancas: await listarCobrancasRecebimentoPixBancoInter(req.query?.limite ?? req.query?.limit ?? 20) });
    } catch (erro) { next(erro); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.pixCobrancaAtualizar, async (req, res, next) => {
    try {
      res.json({ ok: true, cobranca: await atualizarStatusCobrancaRecebimentoPixBancoInter(req.params.id) });
    } catch (erro) { next(erro); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.contas, async (req, res, next) => {
    try {
      const senhaConfirmacao = String(req.headers['x-confirm-password'] || '');
      if (!senhaConfirmacao) return res.status(400).json({ ok: false, error: 'Confirme sua senha para consultar contas/saldo.' });
      await confirmarSenhaProprietario(req.usuarioAutenticado.id, senhaConfirmacao);
      const itemId = String(req.query?.itemId || '').trim();
      res.json(await listarContasBancoInter({ itemId: itemId || undefined }));
    } catch (erro) { next(erro); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.conciliacaoResumo, exigirFlag('flag_conciliacao'), async (_req, res, next) => {
    try { res.json({ ok: true, resumo: await obterResumoConciliacao() }); } catch (e) { next(e); }
  });
  router.get(BANCO_INTER_CONFIG.rotas.conciliacaoLancamentos, exigirFlag('flag_conciliacao'), async (req, res, next) => {
    try {
      const itemId = String(req.query?.itemId || '').trim();
      res.json({
        ok: true,
        ...(await listarConciliacao({
          limite: req.query?.limite || 200,
          itemId: itemId || null,
          dataInicial: String(req.query?.dataInicial || '').trim() || null,
          dataFinal: String(req.query?.dataFinal || '').trim() || null,
          pixDataInicial: String(req.query?.pixDataInicial || '').trim() || null,
          pixDataFinal: String(req.query?.pixDataFinal || '').trim() || null,
          pixDatasSeparadas: req.query?.pixDataInicial !== undefined || req.query?.pixDataFinal !== undefined,
        })),
      });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.conciliacaoConciliar, exigirFlag('flag_conciliacao'), async (req, res, next) => {
    try {
      const r = await conciliarGrupo({ ...(req.body || {}), usuario: req.usuarioAutenticado });
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'CONCILIACAO_GRUPO', detalhe: `Grupo ${r.grupoNumero} conciliado (extrato=${r.totalExtrato} pix=${r.totalPix})`, ip: ipDoReq(req) });
      res.json({ ok: true, resultado: r });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.conciliacaoDesfazer, exigirFlag('flag_conciliacao'), async (req, res, next) => {
    try {
      const r = await desfazerConciliacaoGrupo(req.params.id, {
        motivo: req.body?.motivo || null,
        usuario: req.usuarioAutenticado,
      });
      await registrarAuditoria({ usuarioId: req.usuarioAutenticado?.id, username: req.usuarioAutenticado?.username, acao: 'CONCILIACAO_DESFEITA', detalhe: `Grupo ${req.params.id} desfeito`, ip: ipDoReq(req) });
      res.json({ ok: true, ...r });
    } catch (e) { next(e); }
  });
  router.post(BANCO_INTER_CONFIG.rotas.conciliacaoGruposCaixa, exigirFlag('flag_conciliacao'), async (req, res, next) => {
    try {
      const itens = Array.isArray(req.body?.itens) ? req.body.itens : [];
      res.json({ ok: true, ...(await salvarGruposCaixaExtrato(itens)) });
    } catch (e) { next(e); }
  });

  router.get(BANCO_INTER_CONFIG.rotas.transacoes, async (req, res, next) => {
    try {
      const senhaConfirmacao = String(req.headers['x-confirm-password'] || '');
      if (!senhaConfirmacao) return res.status(400).json({ ok: false, error: 'Confirme sua senha para consultar o extrato.' });
      await confirmarSenhaProprietario(req.usuarioAutenticado.id, senhaConfirmacao);
      const { accountId, tipoConta, dateFrom, dateTo, categoria, itemId } = req.query;
      const itemIdFiltro = String(itemId || '').trim();
      res.json(await listarTransacoesBancoInter({
        accountId, tipoConta, dateFrom, dateTo, categoria, itemId: itemIdFiltro || undefined,
      }));
    } catch (erro) { next(erro); }
  });

  return router;
}
