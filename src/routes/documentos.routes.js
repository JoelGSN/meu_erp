import { Router } from 'express';
import multer from 'multer';
import { registrarAuditoria } from '../auth/auth.js';
import {
  exigirPermissaoDocumento,
  liberarDownload,
  LIMITE_BYTES_DOCUMENTO,
  listarDocumentosAnexos,
  obterDocumentoAnexoPorId,
  removerDocumentoAnexo,
  reservarDownload,
  resolverCaminhoAbsolutoDocumento,
  salvarDocumentoAnexo,
  verificarDocumentoAtivo,
} from '../core/documentos.js';
import { ipDoReq } from './helpers.js';

const uploadDocumento = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIMITE_BYTES_DOCUMENTO },
});

function uploadDocumentoMiddleware(req, res, next) {
  uploadDocumento.single('arquivo')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ ok: false, error: 'Arquivo excede o limite de 10 MB.' });
    }
    return res.status(400).json({ ok: false, error: err.message || 'Falha ao processar arquivo.' });
  });
}

export function criarRouterDocumentos() {
  const router = Router();

  router.get('/api/documentos', async (req, res, next) => {
    try {
      const resultado = await listarDocumentosAnexos({
        usuario: req.usuarioAutenticado,
        entidadeTipo: req.query?.entidadeTipo,
        entidadeId: req.query?.entidadeId,
        pagina: req.query?.pagina,
        limite: req.query?.limite,
      });
      res.json({ ok: true, ...resultado });
    } catch (e) { next(e); }
  });

  router.post('/api/documentos', uploadDocumentoMiddleware, async (req, res, next) => {
    try {
      if (!req.file) return res.status(400).json({ ok: false, error: 'Envie o arquivo no campo "arquivo".' });
      const documento = await salvarDocumentoAnexo({
        entidadeTipo: req.body?.entidadeTipo,
        entidadeId: req.body?.entidadeId,
        categoria: req.body?.categoria || 'GERAL',
        nomeOriginal: req.file.originalname,
        buffer: req.file.buffer,
        usuario: req.usuarioAutenticado,
      });
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id,
        username: req.usuarioAutenticado?.username,
        acao: 'DOCUMENTO_ANEXADO',
        detalhe: `${documento.entidade_tipo}:${documento.entidade_id} (${documento.nome_original})`,
        ip: ipDoReq(req),
      });
      res.status(201).json({ ok: true, documento });
    } catch (e) { next(e); }
  });

  router.get('/api/documentos/:id/download', async (req, res, next) => {
    try {
      const doc = await obterDocumentoAnexoPorId(req.params.id);
      exigirPermissaoDocumento(req.usuarioAutenticado, doc.entidade_tipo, 'leitura');
      const abs = await resolverCaminhoAbsolutoDocumento(doc);

      reservarDownload(doc.id);
      let liberado = false;
      const liberar = () => {
        if (liberado) return;
        liberado = true;
        liberarDownload(doc.id);
      };

      try {
        const aindaAtivo = await verificarDocumentoAtivo(doc.id);
        if (!aindaAtivo) {
          liberar();
          return res.status(404).json({ ok: false, error: 'Documento não encontrado.' });
        }

        res.once('finish', liberar);
        res.once('close', liberar);
        res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${String(doc.nome_original || 'documento').replace(/"/g, '')}"`);
        return res.sendFile(abs, (err) => {
          if (err) {
            liberar();
            if (!res.headersSent) next(err);
          }
        });
      } catch (e) {
        liberar();
        return next(e);
      }
    } catch (e) { next(e); }
  });

  router.delete('/api/documentos/:id', async (req, res, next) => {
    try {
      const r = await removerDocumentoAnexo(req.params.id, req.usuarioAutenticado);
      await registrarAuditoria({
        usuarioId: req.usuarioAutenticado?.id,
        username: req.usuarioAutenticado?.username,
        acao: 'DOCUMENTO_REMOVIDO',
        detalhe: `Documento ${req.params.id} removido`,
        ip: ipDoReq(req),
      });
      res.json(r);
    } catch (e) { next(e); }
  });

  return router;
}
