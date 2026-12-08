import { randomUUID } from 'node:crypto';

const DEFAULT_MAX_BODY = 6 * 1024 * 1024;

export function newRequestId() {
  return `req_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function httpError(message, status = 400, code = 'BAD_REQUEST', details = undefined) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (details !== undefined) err.details = details;
  return err;
}

export function applyCors(req, res, env = process.env) {
  const raw = String(env.ARIX_ALLOWED_ORIGINS || '*').trim();
  const allowed = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const origin = req.headers?.origin;
  if (allowed.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (origin && allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-API-Key,X-Session-Token');
  res.setHeader('Access-Control-Max-Age', '600');
}

export function sendJson(res, status, payload, requestId = '', extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (requestId) res.setHeader('X-Request-Id', requestId);
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined) res.setHeader(k, String(v));
  }
  res.end(JSON.stringify(payload));
}

export async function readRawBody(req, maxBytes = DEFAULT_MAX_BODY) {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > maxBytes) throw httpError(`Request body exceeds ${maxBytes} bytes.`, 413, 'BODY_TOO_LARGE');
    return req.body;
  }
  if (typeof req.body === 'string') {
    const buf = Buffer.from(req.body, 'utf8');
    if (buf.length > maxBytes) throw httpError(`Request body exceeds ${maxBytes} bytes.`, 413, 'BODY_TOO_LARGE');
    return buf;
  }
  if (req.body && typeof req.body === 'object') {
    const buf = Buffer.from(JSON.stringify(req.body), 'utf8');
    if (buf.length > maxBytes) throw httpError(`Request body exceeds ${maxBytes} bytes.`, 413, 'BODY_TOO_LARGE');
    return buf;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw httpError(`Request body exceeds ${maxBytes} bytes.`, 413, 'BODY_TOO_LARGE');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(req, maxBytes = DEFAULT_MAX_BODY) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const raw = (await readRawBody(req, maxBytes)).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw httpError('Request body must be a JSON object.', 400, 'INVALID_JSON');
    }
    return parsed;
  } catch (err) {
    if (err.status) throw err;
    throw httpError('Request body must be valid JSON.', 400, 'INVALID_JSON');
  }
}

export function resolvePathname(req) {
  let url;
  try {
    url = new URL(req.url || '/', 'https://arix.local');
  } catch {
    throw httpError('Malformed request URL.', 400, 'INVALID_URL');
  }
  let pathname = url.pathname.replace(/\/+$/, '') || '/';
  if ((pathname === '/api' || pathname === '/api/index' || pathname === '/api/index.js') && url.searchParams.has('__arix_path')) {
    const rewritten = String(url.searchParams.get('__arix_path') || '').replace(/^\/+/, '').replace(/\/+$/, '');
    pathname = rewritten ? `/api/${rewritten}` : '/api';
  }
  return { pathname, searchParams: url.searchParams };
}

/**
 * Sanitizes error messages so internal vendor names or secrets never leak to end users.
 */
export function sanitizePublicError(error) {
  let msg = String(error?.message || error || 'Unexpected server error.').slice(0, 800);
  msg = msg
    .replace(/upstash\s*redis/gi, 'Arix Cloud Store')
    .replace(/\bupstash\b/gi, 'Arix Cloud')
    .replace(/\bredis\b/gi, 'Arix Cloud Store')
    .replace(/\bvercel\b/gi, 'Arix Platform')
    .replace(/\btesseract(?:\.js)?\b/gi, 'Arix OCR Engine')
    .replace(/\bdocker\b/gi, 'Arix Sandbox')
    .replace(/\bplaywright\b/gi, 'Arix Browser Engine')
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s"']+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s,;"']+/gi, '$1[redacted]');
  return msg;
}
