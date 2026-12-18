import crypto from 'node:crypto';

export class AppError extends Error {
  constructor(message, status = 400, { code = null, detalhesPublicos = null, mensagemPublica = null } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.detalhesPublicos = detalhesPublicos;
    this.mensagemPublica = mensagemPublica;
  }
}

export function anexarCorrelationId(req, res, next) {
  const recebido = String(req.headers['x-correlation-id'] || '').trim().slice(0, 80);
  const correlationId = recebido || crypto.randomUUID();
  req.correlationId = correlationId;
  res.setHeader('X-Correlation-Id', correlationId);
  next();
}

export function tratadorErros(erro, req, res, _next) {
  const statusBruto = erro?.status ?? erro?.code ?? erro?.response?.statusCode ?? erro?.statusCode;
  let status = Number.isInteger(Number(statusBruto)) ? Number(statusBruto) : 500;
  if (status < 400 || status > 599) status = 500;

  const mensagemOriginal = String(erro?.message || erro?.response?.body?.message || erro?.body?.message || '').trim();
  const codigoDescricao = erro?.codeDescription || erro?.response?.body?.codeDescription || erro?.response?.body?.code || null;
  const ehErroRede = ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(String(erro?.code || '').toUpperCase())
    || /fetch failed|network|timeout/i.test(mensagemOriginal);

  if (status === 500 && ehErroRede) status = 503;

  const detalhesPublicos = Array.isArray(erro?.detalhesPublicos) ? erro.detalhesPublicos : null;
  let mensagemSegura;
  if (status >= 400 && status < 500) {
    mensagemSegura = [mensagemOriginal || 'Requisição inválida.', codigoDescricao].filter(Boolean).join(' | ');
  } else if (status === 503 && erro?.mensagemPublica) {
    mensagemSegura = erro.mensagemPublica;
  } else if (status === 503) {
    mensagemSegura = 'Serviço externo indisponível no momento. Tente novamente em instantes.';
  } else {
    mensagemSegura = 'Erro interno ao processar a solicitação.';
  }

  console.error('[erp-erro]', {
    correlationId: req?.correlationId || null,
    rota: req?.originalUrl || null,
    metodo: req?.method || null,
    status,
    mensagem: mensagemOriginal || String(erro),
    codigoDescricao,
  });

  res.status(status).json({
    ok: false,
    error: mensagemSegura,
    correlationId: req?.correlationId || null,
    ...(detalhesPublicos ? { detalhes: detalhesPublicos } : {}),
  });
}
