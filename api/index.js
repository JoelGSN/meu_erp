let appPromise = null;

export default async function handler(req, res) {
  try {
    if (!appPromise) {
      appPromise = import('../src/core/server.js').then((m) => m.default);
    }
    const app = await appPromise;
    return app(req, res);
  } catch (err) {
    appPromise = null;
    console.error('[vercel-handler-erro]', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      ok: false,
      erro: err?.message || 'Erro interno ao inicializar servidor.',
    }));
  }
}
