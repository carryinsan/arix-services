export const config = {
  api: {
    bodyParser: false,
    responseLimit: '8mb'
  }
};

let routerPromise;

export default async function handler(req, res) {
  try {
    if (!routerPromise) {
      routerPromise = import('../lib/router.js');
    }
    const { handleApiRequest } = await routerPromise;
    return await handleApiRequest(req, res);
  } catch (err) {
    routerPromise = undefined;
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Arix Unified API encountered an unexpected error. Please retry.'
        }
      }));
    }
  }
}
