import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual
} from 'node:crypto';
import { storeKey } from './store.js';
import { httpError } from './http.js';

// Hardcoded production defaults so the unified platform works immediately without manual env setup.
export const DEFAULT_MASTER_SECRET = 'arix_unified_master_secret_2026_9c4e8a1f3b7d502e6a4c8f1b3d5e7a9c';
export const DEFAULT_SIGNING_SECRET = 'arix_unified_signing_secret_2026_7a3f9c2e5b8d104a6c9e2f4b8d0a3c5e';
export const DEFAULT_HARDCODED_API_KEY = 'arx_live_arix_unified_master_2026_a7f3c9e1b5d28460f2a4c6e8b0d1f3a5';

const KEY_PREFIX = 'arx_live_';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_KEYS_PER_ACCOUNT = 5;

function getMasterSecret(env = process.env) {
  return String(env.ARIX_MASTER_SECRET || DEFAULT_MASTER_SECRET).trim();
}

function deriveAesKey(env = process.env) {
  return createHash('sha256').update(getMasterSecret(env)).digest();
}

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function encryptSecret(plaintext, env = process.env) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveAesKey(env), iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}.${tag.toString('hex')}.${enc.toString('hex')}`;
}

function decryptSecret(packed, env = process.env) {
  try {
    const [ivHex, tagHex, dataHex] = String(packed || '').split('.');
    if (!ivHex || !tagHex || !dataHex) return null;
    const decipher = createDecipheriv('aes-256-gcm', deriveAesKey(env), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const derived = scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  const [salt, expectedHex] = String(stored || '').split(':');
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function normalizeEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 160) {
    throw httpError('Please enter a valid email address (for example, yourname@gmail.com).', 400, 'INVALID_EMAIL');
  }
  return email;
}

export function validatePassword(raw) {
  const password = String(raw || '');
  if (password.length < 6 || password.length > 128) {
    throw httpError('Password must be between 6 and 128 characters.', 400, 'INVALID_PASSWORD');
  }
  return password;
}

export function maskApiKey(rawKey) {
  const s = String(rawKey || '');
  if (s.length <= 16) return `${s.slice(0, 9)}••••`;
  return `${s.slice(0, 14)}••••••••${s.slice(-6)}`;
}

export function createSessionToken(user, env = process.env) {
  const payload = {
    uid: user.id,
    email: user.email,
    exp: Date.now() + SESSION_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getMasterSecret(env)).update(encoded).digest('base64url');
  return `arx_sess_${encoded}.${sig}`;
}

export function verifySessionToken(token, env = process.env) {
  const raw = String(token || '').trim();
  if (!raw.startsWith('arx_sess_')) return null;
  const body = raw.slice('arx_sess_'.length);
  const dot = body.lastIndexOf('.');
  if (dot <= 0) return null;
  const encoded = body.slice(0, dot);
  const sig = body.slice(dot + 1);
  const expected = createHmac('sha256', getMasterSecret(env)).update(encoded).digest('base64url');
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload?.uid || !payload?.email || Number(payload.exp) < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function extractBearer(req) {
  const auth = String(req.headers?.authorization || '').trim();
  if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim();
  const apiKeyHeader = String(req.headers?.['x-api-key'] || '').trim();
  if (apiKeyHeader) return apiKeyHeader;
  const sessionHeader = String(req.headers?.['x-session-token'] || '').trim();
  if (sessionHeader) return sessionHeader;
  return '';
}

function generateRawApiKey() {
  return `${KEY_PREFIX}${randomBytes(24).toString('hex')}`;
}

async function createKeyRecord(store, user, label = 'Unified Master Key', env = process.env) {
  const rawKey = generateRawApiKey();
  const keyId = `key_${randomBytes(8).toString('hex')}`;
  const hash = sha256(rawKey);
  const now = new Date().toISOString();
  const record = {
    id: keyId,
    hash,
    userId: user.id,
    email: user.email,
    label: String(label || 'Unified API Key').trim().slice(0, 60) || 'Unified API Key',
    prefix: rawKey.slice(0, 14),
    masked: maskApiKey(rawKey),
    encryptedKey: encryptSecret(rawKey, env),
    createdAt: now,
    revoked: false,
    scopes: ['artifacts', 'docs', 'compute', 'tools'],
    networkAllowed: false
  };
  await store.setJson(storeKey('apikey', hash), record);
  await store.setJson(storeKey('keyid', keyId), { hash, userId: user.id });
  await store.command('SADD', storeKey('user_keys', user.id), keyId);
  return { rawKey, record };
}

export async function listUserKeys(store, userId, env = process.env) {
  const ids = (await store.command('SMEMBERS', storeKey('user_keys', userId))) || [];
  const items = [];
  for (const id of ids) {
    const map = await store.getJson(storeKey('keyid', id));
    if (!map?.hash) continue;
    const rec = await store.getJson(storeKey('apikey', map.hash));
    if (!rec) continue;
    const rawKey = rec.revoked ? null : decryptSecret(rec.encryptedKey, env);
    items.push({
      id: rec.id,
      label: rec.label,
      prefix: rec.prefix,
      masked: rec.masked,
      apiKey: rawKey,
      createdAt: rec.createdAt,
      revoked: Boolean(rec.revoked),
      revokedAt: rec.revokedAt || null,
      scopes: rec.scopes || ['artifacts', 'docs', 'compute', 'tools']
    });
  }
  return items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function registerAccount(store, body, env = process.env) {
  const email = normalizeEmail(body.email);
  const password = validatePassword(body.password);
  const name = String(body.name || email.split('@')[0]).trim().slice(0, 80) || 'Developer';

  const existing = await store.getJson(storeKey('user_email', email));
  if (existing) {
    throw httpError('An account with this email already exists. Please sign in with your password.', 409, 'ACCOUNT_EXISTS');
  }

  const user = {
    id: `usr_${randomBytes(10).toString('hex')}`,
    email,
    name,
    passwordHash: hashPassword(password),
    plan: 'developer',
    createdAt: new Date().toISOString()
  };

  await store.setJson(storeKey('user_email', email), user);
  await store.setJson(storeKey('user_id', user.id), { id: user.id, email: user.email, name: user.name, plan: user.plan, createdAt: user.createdAt });

  const { rawKey, record } = await createKeyRecord(store, user, 'Unified Primary Key', env);
  const sessionToken = createSessionToken(user, env);

  return {
    user: { id: user.id, email: user.email, name: user.name, plan: user.plan, createdAt: user.createdAt },
    sessionToken,
    apiKey: rawKey,
    key: {
      id: record.id,
      label: record.label,
      masked: record.masked,
      apiKey: rawKey,
      createdAt: record.createdAt,
      revoked: false,
      scopes: record.scopes
    }
  };
}

export async function loginAccount(store, body, env = process.env) {
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');
  if (!password) throw httpError('Password is required.', 400, 'INVALID_PASSWORD');

  const user = await store.getJson(storeKey('user_email', email));
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw httpError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  let keys = await listUserKeys(store, user.id, env);
  const active = keys.filter((k) => !k.revoked);
  if (active.length === 0) {
    await createKeyRecord(store, user, 'Unified Primary Key', env);
    keys = await listUserKeys(store, user.id, env);
  }

  const sessionToken = createSessionToken(user, env);
  const primary = keys.find((k) => !k.revoked) || keys[0];

  return {
    user: { id: user.id, email: user.email, name: user.name, plan: user.plan, createdAt: user.createdAt },
    sessionToken,
    apiKey: primary?.apiKey || null,
    keys
  };
}

export async function requireSession(req, store, env = process.env) {
  const token = String(req.headers?.['x-session-token'] || '').trim() || extractBearer(req);
  const payload = verifySessionToken(token, env);
  if (!payload) {
    throw httpError('Sign in with your email and password to access account settings.', 401, 'SESSION_REQUIRED');
  }
  const user = await store.getJson(storeKey('user_email', payload.email));
  if (!user) throw httpError('Account not found. Please sign in again.', 401, 'SESSION_INVALID');
  return user;
}

export async function createAdditionalKey(store, user, label, env = process.env) {
  const keys = await listUserKeys(store, user.id, env);
  const activeCount = keys.filter((k) => !k.revoked).length;
  if (activeCount >= MAX_KEYS_PER_ACCOUNT) {
    throw httpError(`Maximum of ${MAX_KEYS_PER_ACCOUNT} active unified keys per account reached. Revoke an unused key first.`, 400, 'MAX_KEYS_REACHED');
  }
  const { rawKey, record } = await createKeyRecord(store, user, label || `Unified Key ${activeCount + 1}`, env);
  return {
    id: record.id,
    label: record.label,
    masked: record.masked,
    apiKey: rawKey,
    createdAt: record.createdAt,
    revoked: false,
    scopes: record.scopes
  };
}

export async function rotateUserKey(store, user, keyId, env = process.env) {
  const keys = await listUserKeys(store, user.id, env);
  const target = keyId ? keys.find((k) => k.id === keyId && !k.revoked) : keys.find((k) => !k.revoked);
  if (target) {
    await revokeUserKey(store, user, target.id);
  }
  const { rawKey, record } = await createKeyRecord(store, user, target?.label || 'Unified Primary Key', env);
  return {
    id: record.id,
    label: record.label,
    masked: record.masked,
    apiKey: rawKey,
    createdAt: record.createdAt,
    revoked: false,
    scopes: record.scopes
  };
}

export async function revokeUserKey(store, user, keyId) {
  const map = await store.getJson(storeKey('keyid', keyId));
  if (!map || map.userId !== user.id) {
    throw httpError('API key not found for this account.', 404, 'KEY_NOT_FOUND');
  }
  const rec = await store.getJson(storeKey('apikey', map.hash));
  if (!rec) throw httpError('API key not found.', 404, 'KEY_NOT_FOUND');
  rec.revoked = true;
  rec.revokedAt = new Date().toISOString();
  rec.encryptedKey = '';
  await store.setJson(storeKey('apikey', map.hash), rec);
  return { id: rec.id, revoked: true, revokedAt: rec.revokedAt };
}

export async function authenticateApiKey(req, store, env = process.env) {
  const raw = extractBearer(req);
  if (!raw) {
    throw httpError('Missing unified API key. Send Authorization: Bearer arx_live_... or X-API-Key header.', 401, 'UNAUTHORIZED');
  }

  // Support hardcoded default unified key unless explicitly disabled
  const staticKey = String(env.ARIX_STATIC_API_KEY || DEFAULT_HARDCODED_API_KEY).trim();
  const staticDisabled = String(env.ARIX_DISABLE_DEFAULT_KEY || '').toLowerCase() === 'true';
  if (!staticDisabled && staticKey && raw === staticKey) {
    return {
      keyId: 'key_builtin_default',
      userId: 'usr_builtin_default',
      email: 'developer@arix.local',
      label: 'Built-in Unified Key',
      hash: sha256(staticKey),
      scopes: ['artifacts', 'docs', 'compute', 'tools'],
      networkAllowed: false,
      isDefaultKey: true
    };
  }

  // Also allow signed portal session tokens to call API endpoints seamlessly from the Developer Playground
  if (raw.startsWith('arx_sess_')) {
    const payload = verifySessionToken(raw, env);
    if (!payload) throw httpError('Session expired. Please sign in again.', 401, 'SESSION_EXPIRED');
    return {
      keyId: `sess_${payload.uid}`,
      userId: payload.uid,
      email: payload.email,
      label: 'Portal Session',
      hash: sha256(payload.uid),
      scopes: ['artifacts', 'docs', 'compute', 'tools'],
      networkAllowed: false,
      isSession: true
    };
  }

  const hash = sha256(raw);
  const rec = await store.getJson(storeKey('apikey', hash));
  if (!rec || rec.revoked) {
    throw httpError('Invalid or revoked Arix Unified API key.', 401, 'UNAUTHORIZED');
  }
  return {
    keyId: rec.id,
    userId: rec.userId,
    email: rec.email,
    label: rec.label,
    hash: rec.hash,
    scopes: rec.scopes || ['artifacts', 'docs', 'compute', 'tools'],
    networkAllowed: Boolean(rec.networkAllowed)
  };
}
