import { randomBytes } from 'node:crypto';
import { ArixStore, storeKey } from './store.js';
import {
  applyCors,
  httpError,
  newRequestId,
  readJsonBody,
  readRawBody,
  resolvePathname,
  sanitizePublicError,
  sendJson
} from './http.js';
import {
  authenticateApiKey,
  createAdditionalKey,
  listUserKeys,
  loginAccount,
  registerAccount,
  requireSession,
  revokeUserKey,
  rotateUserKey
} from './auth.js';
import { checkAndMeter, getAnalytics, PLAN_LIMITS, recordAnalytics } from './analytics.js';
import { CATALOG_CACHE, findTool, SUITES } from './catalog.js';

import { runTool as runArtifactTool } from '../suites/artifacts/tools.js';
import { executeTool as executeDocTool } from '../suites/docs/tools.js';
import { runTool as runComputeTool, validateInputSize as validateComputeInput } from '../suites/compute/index.js';
import { TOOL_BY_NAME as DEV_TOOL_BY_NAME } from '../suites/tools/registry.js';
import { fileSystemTool } from '../suites/tools/files.js';
import { codeSigningIntegrity } from '../suites/tools/crypto-tools.js';
import {
  enqueueToolJob,
  readJob,
  readQueueDepth,
  readRunnerHeartbeat,
  runnerOfflineError
} from '../suites/tools/queue.js';
import { canRunInServerlessFallback, runInServerlessFallback } from '../suites/tools/serverless-fallback.js';
import { positiveInt, safeHexId } from '../suites/tools/validation.js';

const MAX_ARTIFACT_OUTPUT = 3 * 1024 * 1024;
const MAX_DOCS_DIRECT_BYTES = 2_900_000;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_CHUNK_BYTES = 256 * 1024;

const sharedStore = new ArixStore();

function normalizeDocPayload(body) {
  const input = body && typeof body.input === 'object' && body.input !== null && !Array.isArray(body.input)
    ? { ...body.input }
    : { ...body };
  const options = body && typeof body.options === 'object' && body.options !== null && !Array.isArray(body.options)
    ? { ...body.options }
    : {};
  delete input.tool;
  delete input.suite;
  delete input.options;
  return { input, options };
}

function estimateBase64Bytes(raw) {
  const clean = String(raw || '').replace(/^data:[^,]*;base64,/, '').replace(/\s/g, '');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - pad);
}

async function executeUnifiedTool(store, auth, suite, toolId, body, requestId, env = process.env) {
  const started = Date.now();
  const meter = await checkAndMeter(store, auth);
  if (!meter.allowed) {
    const retryAfter = meter.reason === 'minute' ? 60 : 3600;
    const err = httpError(
      `Rate limit reached (${meter.reason}). Usage: ${meter.dailyUsed}/${meter.limits.daily} today, ${meter.monthlyUsed}/${meter.limits.monthly} this month.`,
      429,
      'RATE_LIMITED',
      { ...meter, retryAfter }
    );
    err.retryAfter = retryAfter;
    throw err;
  }

  try {
    let payload;
    let status = 200;

    if (suite === 'artifacts') {
      const result = await runArtifactTool(toolId, body);
      if (result.buffer.length > MAX_ARTIFACT_OUTPUT) {
        throw httpError('Generated artifact exceeds the 3 MB response limit. Reduce input size or split output.', 413, 'OUTPUT_TOO_LARGE');
      }
      payload = {
        ok: true,
        suite: 'artifacts',
        tool: toolId,
        filename: result.filename,
        mimeType: result.mimeType,
        encoding: 'base64',
        data: result.buffer.toString('base64'),
        bytes: result.buffer.length,
        meta: result.meta || {},
        warnings: result.warnings || [],
        durationMs: Date.now() - started,
        usage: { dailyUsed: meter.dailyUsed, monthlyUsed: meter.monthlyUsed, limits: meter.limits },
        requestId
      };
    } else if (suite === 'docs') {
      const { input, options } = normalizeDocPayload(body);
      const rawB64 = input.dataBase64 ?? input.base64;
      if (rawB64 !== undefined && estimateBase64Bytes(rawB64) > MAX_DOCS_DIRECT_BYTES) {
        throw httpError(
          `Direct document requests are limited to ${MAX_DOCS_DIRECT_BYTES} bytes. Use /api/v1/uploads/start for larger files.`,
          413,
          'USE_CHUNKED_UPLOAD'
        );
      }
      const result = await executeDocTool(toolId, input, options);
      payload = {
        ok: true,
        suite: 'docs',
        tool: toolId,
        durationMs: Date.now() - started,
        result,
        usage: { dailyUsed: meter.dailyUsed, monthlyUsed: meter.monthlyUsed, limits: meter.limits },
        requestId
      };
    } else if (suite === 'compute') {
      const cleanBody = { ...body };
      delete cleanBody.suite;
      cleanBody.tool = toolId;
      validateComputeInput(cleanBody);
      const res = runComputeTool(cleanBody);
      payload = {
        ok: true,
        suite: 'compute',
        tool: toolId,
        toolNumber: res.toolNumber,
        durationMs: Date.now() - started,
        result: res.result,
        usage: { dailyUsed: meter.dailyUsed, monthlyUsed: meter.monthlyUsed, limits: meter.limits },
        requestId
      };
    } else if (suite === 'tools') {
      const devTool = DEV_TOOL_BY_NAME.get(toolId);
      if (!devTool) throw httpError(`Unknown developer tool: ${toolId}`, 404, 'UNKNOWN_TOOL');

      if (toolId === 'file_system_manager') {
        const result = await fileSystemTool(store, auth.userId, body, env);
        payload = {
          ok: true,
          suite: 'tools',
          tool: toolId,
          durationMs: Date.now() - started,
          result,
          usage: { dailyUsed: meter.dailyUsed, monthlyUsed: meter.monthlyUsed, limits: meter.limits },
          requestId
        };
      } else if (toolId === 'code_signing_integrity_checker') {
        const result = codeSigningIntegrity(body, env);
        payload = {
          ok: true,
          suite: 'tools',
          tool: toolId,
          durationMs: Date.now() - started,
          result,
          usage: { dailyUsed: meter.dailyUsed, monthlyUsed: meter.monthlyUsed, limits: meter.limits },
          requestId
        };
      } else {
        const heartbeat = await readRunnerHeartbeat(store, env);
        if (!heartbeat.online) {
          if (canRunInServerlessFallback(toolId, body)) {
            const result = await runInServerlessFallback(store, auth.userId, toolId, body);
            payload = {
              ok: true,
              suite: 'tools',
              tool: toolId,
              durationMs: Date.now() - started,
              result,
              usage: { dailyUsed: meter.dailyUsed, monthlyUsed: meter.monthlyUsed, limits: meter.limits },
              requestId
            };
          } else {
            const offline = runnerOfflineError();
            throw httpError(offline.message, 503, offline.code, { noJobQueued: true });
          }
        } else {
          if (body.allowNetwork === true && auth.networkAllowed !== true) {
            throw httpError('This API key does not have outbound network permission enabled.', 403, 'NETWORK_PERMISSION_REQUIRED');
          }
          const queueDepth = await readQueueDepth(store);
          const queueLimit = positiveInt(env.ARIX_MAX_QUEUE_DEPTH, 100);
          if (queueDepth >= queueLimit) {
            throw httpError(`Execution queue is busy (${queueDepth}/${queueLimit}). Retry shortly.`, 429, 'QUEUE_FULL');
          }
          const job = await enqueueToolJob(
            store,
            { record: { id: auth.userId, networkAllowed: auth.networkAllowed } },
            toolId,
            body,
            env,
            { preflightComplete: true }
          );
          status = 202;
          payload = {
            ok: true,
            suite: 'tools',
            tool: toolId,
            ...job,
            durationMs: Date.now() - started,
            usage: { dailyUsed: meter.dailyUsed, monthlyUsed: meter.monthlyUsed, limits: meter.limits },
            requestId
          };
        }
      }
    } else {
      throw httpError(`Unsupported suite: ${suite}`, 404, 'UNKNOWN_SUITE');
    }

    const bytesOut = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    await recordAnalytics(store, auth, {
      requestId,
      suite,
      tool: toolId,
      status,
      ok: true,
      durationMs: Date.now() - started,
      bytesOut
    }).catch(() => {});

    return { status, payload };
  } catch (err) {
    await recordAnalytics(store, auth, {
      requestId,
      suite,
      tool: toolId,
      status: Number(err.status) || 500,
      ok: false,
      durationMs: Date.now() - started,
      bytesOut: 0
    }).catch(() => {});
    throw err;
  }
}

async function handleMcp(req, res, store, requestId, env) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'MCP endpoint requires POST.' }, requestId }, requestId);
  }
  const auth = await authenticateApiKey(req, store, env);
  const body = await readJsonBody(req);
  const id = body.id ?? null;
  const respond = (result) => sendJson(res, 200, { jsonrpc: '2.0', id, result }, requestId);
  const fail = (code, message) => sendJson(res, 200, { jsonrpc: '2.0', id, error: { code, message } }, requestId);

  if (body.method === 'initialize') {
    return respond({
      protocolVersion: '2025-03-26',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'arix-unified-api', version: '2.0.0' }
    });
  }
  if (typeof body.method === 'string' && body.method.startsWith('notifications/')) {
    return sendJson(res, 202, {}, requestId);
  }
  if (body.method === 'ping') return respond({});
  if (body.method === 'tools/list') {
    return respond({
      tools: CATALOG_CACHE.map((t) => ({
        name: t.id,
        description: `[${t.suite}] ${t.description}`,
        inputSchema: t.inputSchema || { type: 'object', additionalProperties: true }
      }))
    });
  }
  if (body.method === 'tools/call') {
    const toolName = String(body.params?.name || '').trim();
    const args = body.params?.arguments && typeof body.params.arguments === 'object' ? body.params.arguments : {};
    const entry = findTool(toolName);
    if (!entry) return fail(-32602, `Unknown tool: ${toolName}`);
    try {
      const { payload } = await executeUnifiedTool(store, auth, entry.suite, entry.id, args, requestId, env);
      return respond({
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        isError: false
      });
    } catch (err) {
      return respond({
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: err.code || 'TOOL_ERROR', message: sanitizePublicError(err) } }) }],
        isError: true
      });
    }
  }
  return fail(-32601, `Unsupported MCP method: ${body.method}`);
}

export async function handleApiRequest(req, res, store = sharedStore, env = process.env) {
  const requestId = newRequestId();
  applyCors(req, res, env);

  if (String(req.method || 'GET').toUpperCase() === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const method = String(req.method || 'GET').toUpperCase();
    const { pathname, searchParams } = resolvePathname(req);

    // 1. Health check (public, vendor-free)
    if (method === 'GET' && (pathname === '/api/v1/health' || pathname === '/api/health')) {
      const storeReady = await store.ping().catch(() => false);
      return sendJson(res, 200, {
        ok: true,
        service: 'Arix Unified API',
        version: '2.0.0',
        status: 'operational',
        storage: storeReady ? 'connected' : 'degraded',
        runtime: `node-${process.versions.node}`,
        totalTools: CATALOG_CACHE.length,
        suites: SUITES.map((s) => ({ id: s.id, name: s.name, count: s.count })),
        limits: PLAN_LIMITS,
        requestId
      }, requestId);
    }

    // 2. Unified Feature Catalog (public)
    if (method === 'GET' && (pathname === '/api/v1/catalog' || pathname === '/api/v1/tools' || pathname === '/api/v1/features')) {
      const suiteFilter = String(searchParams.get('suite') || '').trim().toLowerCase();
      const query = String(searchParams.get('q') || '').trim().toLowerCase();
      let tools = CATALOG_CACHE;
      if (suiteFilter && suiteFilter !== 'all') {
        tools = tools.filter((t) => t.suite === suiteFilter);
      }
      if (query) {
        tools = tools.filter((t) =>
          t.id.toLowerCase().includes(query) ||
          t.name.toLowerCase().includes(query) ||
          t.description.toLowerCase().includes(query) ||
          t.category.toLowerCase().includes(query)
        );
      }
      return sendJson(res, 200, {
        ok: true,
        service: 'Arix Unified API',
        version: '2.0.0',
        totalTools: CATALOG_CACHE.length,
        matched: tools.length,
        suites: SUITES,
        limits: PLAN_LIMITS,
        tools,
        requestId
      }, requestId);
    }

    // 3. Gmail + Password Authentication & Account Management
    if (method === 'POST' && pathname === '/api/v1/auth/register') {
      const body = await readJsonBody(req);
      const result = await registerAccount(store, body, env);
      return sendJson(res, 201, { ok: true, ...result, limits: PLAN_LIMITS, requestId }, requestId);
    }

    if (method === 'POST' && pathname === '/api/v1/auth/login') {
      const body = await readJsonBody(req);
      const result = await loginAccount(store, body, env);
      return sendJson(res, 200, { ok: true, ...result, limits: PLAN_LIMITS, requestId }, requestId);
    }

    if (method === 'GET' && pathname === '/api/v1/auth/me') {
      const user = await requireSession(req, store, env);
      const keys = await listUserKeys(store, user.id, env);
      return sendJson(res, 200, {
        ok: true,
        user: { id: user.id, email: user.email, name: user.name, plan: user.plan, createdAt: user.createdAt },
        keys,
        limits: PLAN_LIMITS,
        requestId
      }, requestId);
    }

    if (method === 'POST' && pathname === '/api/v1/keys/create') {
      const user = await requireSession(req, store, env);
      const body = await readJsonBody(req);
      const created = await createAdditionalKey(store, user, body.label, env);
      return sendJson(res, 201, { ok: true, key: created, requestId }, requestId);
    }

    if (method === 'POST' && pathname === '/api/v1/keys/rotate') {
      const user = await requireSession(req, store, env);
      const body = await readJsonBody(req);
      const rotated = await rotateUserKey(store, user, body.keyId, env);
      return sendJson(res, 200, { ok: true, key: rotated, requestId }, requestId);
    }

    const keyDeleteMatch = pathname.match(/^\/api\/v1\/keys\/([a-zA-Z0-9_-]+)$/);
    if (method === 'DELETE' && keyDeleteMatch) {
      const user = await requireSession(req, store, env);
      const result = await revokeUserKey(store, user, keyDeleteMatch[1]);
      return sendJson(res, 200, { ok: true, ...result, requestId }, requestId);
    }

    // 4. Real-Time Analytics (works with Unified API Key OR Portal Session)
    if (method === 'GET' && (pathname === '/api/v1/analytics' || pathname === '/api/v1/usage')) {
      const auth = await authenticateApiKey(req, store, env);
      const analytics = await getAnalytics(store, auth.userId);
      return sendJson(res, 200, {
        ok: true,
        account: { email: auth.email, keyLabel: auth.label },
        analytics,
        requestId
      }, requestId);
    }

    // 5. Unified MCP JSON-RPC 2.0 Endpoint
    if (pathname === '/api/v1/mcp') {
      return await handleMcp(req, res, store, requestId, env);
    }

    // 6. Universal Single Execution Endpoint: POST /api/v1/run
    if (method === 'POST' && (pathname === '/api/v1/run' || pathname === '/api/v1/execute')) {
      const auth = await authenticateApiKey(req, store, env);
      const body = await readJsonBody(req);
      const requestedTool = String(body.tool || body.engine || '').trim();
      const requestedSuite = body.suite ? String(body.suite).trim().toLowerCase() : null;
      const entry = findTool(requestedTool, requestedSuite);
      if (!entry) {
        throw httpError(`Unknown tool '${requestedTool}'. Call GET /api/v1/catalog to list all 102 supported tools.`, 404, 'UNKNOWN_TOOL');
      }
      const payloadBody = body.input && typeof body.input === 'object' && entry.suite !== 'docs'
        ? { ...body.input }
        : body;
      const { status, payload } = await executeUnifiedTool(store, auth, entry.suite, entry.id, payloadBody, requestId, env);
      return sendJson(res, status, payload, requestId);
    }

    // 7. Suite-specific routes: /api/v1/{artifacts|docs|compute|tools}/{toolId}
    const suiteMatch = pathname.match(/^\/api\/v1\/(artifacts|docs|compute|tools)\/([a-zA-Z0-9_-]+)$/);
    if (method === 'POST' && suiteMatch) {
      const auth = await authenticateApiKey(req, store, env);
      const [, suiteName, rawTool] = suiteMatch;
      const entry = findTool(rawTool, suiteName);
      if (!entry) {
        throw httpError(`Unknown tool '${rawTool}' in suite '${suiteName}'. Call GET /api/v1/catalog for valid tool IDs.`, 404, 'UNKNOWN_TOOL');
      }
      const body = await readJsonBody(req);
      const { status, payload } = await executeUnifiedTool(store, auth, entry.suite, entry.id, body, requestId, env);
      return sendJson(res, status, payload, requestId);
    }

    // Legacy compute POST /api/v1/compute with { tool, ... }
    if (method === 'POST' && pathname === '/api/v1/compute') {
      const auth = await authenticateApiKey(req, store, env);
      const body = await readJsonBody(req);
      const toolId = String(body.tool || body.engine || '').trim();
      const entry = findTool(toolId, 'compute');
      if (!entry) throw httpError(`Unknown compute tool '${toolId}'.`, 404, 'UNKNOWN_TOOL');
      const { status, payload } = await executeUnifiedTool(store, auth, 'compute', entry.id, body, requestId, env);
      return sendJson(res, status, payload, requestId);
    }

    // 8. Job status polling for worker-backed dev tools
    const jobMatch = pathname.match(/^\/api\/v1\/jobs\/([a-f0-9]+)$/i);
    if (method === 'GET' && jobMatch) {
      const auth = await authenticateApiKey(req, store, env);
      if (!safeHexId(jobMatch[1], 8, 64)) throw httpError('Invalid job ID.', 400, 'INVALID_JOB_ID');
      const job = await readJob(store, jobMatch[1], auth.userId);
      if (!job) throw httpError('Job not found or expired.', 404, 'JOB_NOT_FOUND');
      return sendJson(res, 200, { ok: true, job, requestId }, requestId);
    }

    // 9. Resumable Chunked Document Uploads (for large PDF/Office files up to 20 MB)
    if (method === 'POST' && pathname === '/api/v1/uploads/start') {
      const auth = await authenticateApiKey(req, store, env);
      const body = await readJsonBody(req);
      const totalBytes = Number(body.totalBytes);
      const filename = String(body.filename || 'document.bin').slice(0, 180);
      const mimeType = String(body.mimeType || 'application/octet-stream').slice(0, 120);
      if (!Number.isInteger(totalBytes) || totalBytes < 1 || totalBytes > MAX_UPLOAD_BYTES) {
        throw httpError(`totalBytes must be an integer between 1 and ${MAX_UPLOAD_BYTES}.`, 413, 'UPLOAD_SIZE_INVALID');
      }
      const uploadId = randomBytes(12).toString('hex');
      const parts = Math.ceil(totalBytes / MAX_CHUNK_BYTES);
      await store.setJson(
        storeKey('uploadmeta', auth.userId, uploadId),
        { userId: auth.userId, filename, mimeType, totalBytes, parts, createdAt: Date.now() },
        3600
      );
      return sendJson(res, 201, { ok: true, uploadId, chunkBytes: MAX_CHUNK_BYTES, parts, expiresInSeconds: 3600, requestId }, requestId);
    }

    const uploadPartMatch = pathname.match(/^\/api\/v1\/uploads\/([a-f0-9]{24})\/(\d+)$/);
    if (method === 'PUT' && uploadPartMatch) {
      const auth = await authenticateApiKey(req, store, env);
      const [, uploadId, partStr] = uploadPartMatch;
      const part = Number(partStr);
      const meta = await store.getJson(storeKey('uploadmeta', auth.userId, uploadId));
      if (!meta) throw httpError('Upload session not found or expired.', 404, 'UPLOAD_NOT_FOUND');
      if (!Number.isInteger(part) || part < 0 || part >= meta.parts) {
        throw httpError('Chunk index out of range.', 400, 'INVALID_CHUNK_INDEX');
      }
      const raw = await readRawBody(req, MAX_CHUNK_BYTES);
      await store.command('SET', storeKey('uploadpart', auth.userId, uploadId, part), raw.toString('base64'), 'EX', 3600);
      return sendJson(res, 200, { ok: true, uploadId, part, bytesReceived: raw.length, requestId }, requestId);
    }

    const uploadCompleteMatch = pathname.match(/^\/api\/v1\/uploads\/([a-f0-9]{24})\/complete$/);
    if (method === 'POST' && uploadCompleteMatch) {
      const auth = await authenticateApiKey(req, store, env);
      const [, uploadId] = uploadCompleteMatch;
      const body = await readJsonBody(req);
      const toolId = String(body.tool || '').trim();
      const entry = findTool(toolId, 'docs');
      if (!entry) throw httpError(`Unknown document tool '${toolId}'.`, 404, 'UNKNOWN_TOOL');
      const meta = await store.getJson(storeKey('uploadmeta', auth.userId, uploadId));
      if (!meta) throw httpError('Upload session not found or expired.', 404, 'UPLOAD_NOT_FOUND');

      const cmds = Array.from({ length: meta.parts }, (_, i) => ['GET', storeKey('uploadpart', auth.userId, uploadId, i)]);
      const partValues = await store.pipeline(cmds);
      const chunks = [];
      for (let i = 0; i < partValues.length; i++) {
        if (!partValues[i]) throw httpError(`Missing upload chunk ${i}.`, 409, 'UPLOAD_INCOMPLETE');
        chunks.push(Buffer.from(String(partValues[i]), 'base64'));
      }
      const file = Buffer.concat(chunks);
      const started = Date.now();
      const result = await executeDocTool(toolId, { filename: meta.filename, mimeType: meta.mimeType, bytes: file }, body.options || {});

      const delKeys = [
        storeKey('uploadmeta', auth.userId, uploadId),
        ...Array.from({ length: meta.parts }, (_, i) => storeKey('uploadpart', auth.userId, uploadId, i))
      ];
      await store.command('DEL', ...delKeys).catch(() => {});

      const payload = { ok: true, suite: 'docs', tool: toolId, uploadId, durationMs: Date.now() - started, result, requestId };
      await recordAnalytics(store, auth, {
        requestId,
        suite: 'docs',
        tool: toolId,
        status: 200,
        ok: true,
        durationMs: Date.now() - started,
        bytesOut: Buffer.byteLength(JSON.stringify(payload), 'utf8')
      }).catch(() => {});
      return sendJson(res, 200, payload, requestId);
    }

    const uploadDeleteMatch = pathname.match(/^\/api\/v1\/uploads\/([a-f0-9]{24})$/);
    if (method === 'DELETE' && uploadDeleteMatch) {
      const auth = await authenticateApiKey(req, store, env);
      const [, uploadId] = uploadDeleteMatch;
      const meta = await store.getJson(storeKey('uploadmeta', auth.userId, uploadId));
      if (!meta) throw httpError('Upload session not found or expired.', 404, 'UPLOAD_NOT_FOUND');
      const delKeys = [
        storeKey('uploadmeta', auth.userId, uploadId),
        ...Array.from({ length: meta.parts }, (_, i) => storeKey('uploadpart', auth.userId, uploadId, i))
      ];
      await store.command('DEL', ...delKeys);
      return sendJson(res, 200, { ok: true, cancelled: true, uploadId, requestId }, requestId);
    }

    throw httpError('Route not found. Call GET /api/v1/catalog to explore all available endpoints.', 404, 'NOT_FOUND');
  } catch (error) {
    const status = Number(error?.status) || 500;
    const code = error?.code || (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
    const message = status >= 500 && !error?.code ? 'Internal server error.' : sanitizePublicError(error);
    const headers = error?.retryAfter ? { 'Retry-After': error.retryAfter } : {};
    return sendJson(res, status, {
      ok: false,
      error: {
        code,
        message,
        ...(error?.details ? { details: error.details } : {})
      },
      requestId
    }, requestId, headers);
  }
}
