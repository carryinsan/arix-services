const DEFAULT_CLOUD_STORE_URL = 'https://immortal-eagle-36171.upstash.io';
const DEFAULT_CLOUD_STORE_TOKEN = 'AY1LAAIgcDE5MjFiMmNkNGQ4M2M0ODQ2YWNhYjU0YmFmMzlhNjliNw';
const DEFAULT_TIMEOUT_MS = 6000;

function parseTimeout(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1000) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.floor(n), 20000);
}

/**
 * In-memory failsafe store implementing the exact command subset used by Arix Unified API.
 * Used automatically in local offline environments or if cloud persistence is temporarily unreachable.
 */
class MemoryEngine {
  constructor() {
    this.strings = new Map();
    this.hashes = new Map();
    this.lists = new Map();
    this.sets = new Map();
    this.expires = new Map();
  }

  _purgeIfExpired(key) {
    const exp = this.expires.get(key);
    if (exp && Date.now() > exp) {
      this.strings.delete(key);
      this.hashes.delete(key);
      this.lists.delete(key);
      this.sets.delete(key);
      this.expires.delete(key);
    }
  }

  exec(args) {
    const cmd = String(args[0] || '').toUpperCase();
    const key = args[1] !== undefined ? String(args[1]) : '';
    if (key) this._purgeIfExpired(key);

    switch (cmd) {
      case 'PING':
        return 'PONG';
      case 'GET':
        return this.strings.has(key) ? this.strings.get(key) : null;
      case 'SET': {
        const val = String(args[2] ?? '');
        let nx = false;
        let ttlSec = 0;
        for (let i = 3; i < args.length; i++) {
          const flag = String(args[i]).toUpperCase();
          if (flag === 'NX') nx = true;
          else if (flag === 'EX' && args[i + 1] !== undefined) {
            ttlSec = Number(args[i + 1]) || 0;
            i++;
          }
        }
        if (nx && this.strings.has(key)) return null;
        this.strings.set(key, val);
        if (ttlSec > 0) this.expires.set(key, Date.now() + ttlSec * 1000);
        else this.expires.delete(key);
        return 'OK';
      }
      case 'DEL': {
        let count = 0;
        for (let i = 1; i < args.length; i++) {
          const k = String(args[i]);
          const existed = this.strings.delete(k) || this.hashes.delete(k) || this.lists.delete(k) || this.sets.delete(k);
          this.expires.delete(k);
          if (existed) count++;
        }
        return count;
      }
      case 'EXPIRE': {
        const sec = Number(args[2]) || 0;
        if (sec > 0) this.expires.set(key, Date.now() + sec * 1000);
        return 1;
      }
      case 'INCR': {
        const next = (Number(this.strings.get(key)) || 0) + 1;
        this.strings.set(key, String(next));
        return next;
      }
      case 'INCRBY': {
        const delta = Number(args[2]) || 0;
        const next = (Number(this.strings.get(key)) || 0) + delta;
        this.strings.set(key, String(next));
        return next;
      }
      case 'HGETALL': {
        const map = this.hashes.get(key);
        if (!map) return [];
        const out = [];
        for (const [f, v] of map.entries()) out.push(f, v);
        return out;
      }
      case 'HSET': {
        let map = this.hashes.get(key);
        if (!map) {
          map = new Map();
          this.hashes.set(key, map);
        }
        let added = 0;
        for (let i = 2; i + 1 < args.length; i += 2) {
          const f = String(args[i]);
          if (!map.has(f)) added++;
          map.set(f, String(args[i + 1] ?? ''));
        }
        return added;
      }
      case 'HDEL': {
        const map = this.hashes.get(key);
        if (!map) return 0;
        let removed = 0;
        for (let i = 2; i < args.length; i++) {
          if (map.delete(String(args[i]))) removed++;
        }
        return removed;
      }
      case 'HINCRBY': {
        let map = this.hashes.get(key);
        if (!map) {
          map = new Map();
          this.hashes.set(key, map);
        }
        const f = String(args[2]);
        const delta = Number(args[3]) || 0;
        const next = (Number(map.get(f)) || 0) + delta;
        map.set(f, String(next));
        return next;
      }
      case 'LPUSH': {
        let list = this.lists.get(key);
        if (!list) {
          list = [];
          this.lists.set(key, list);
        }
        for (let i = 2; i < args.length; i++) list.unshift(String(args[i] ?? ''));
        return list.length;
      }
      case 'LTRIM': {
        const list = this.lists.get(key);
        if (!list) return 'OK';
        const start = Number(args[2]) || 0;
        const stop = Number(args[3]);
        const end = stop < 0 ? list.length + stop + 1 : stop + 1;
        this.lists.set(key, list.slice(Math.max(0, start), Math.max(0, end)));
        return 'OK';
      }
      case 'LRANGE': {
        const list = this.lists.get(key) || [];
        const start = Number(args[2]) || 0;
        const stop = Number(args[3]);
        const end = stop < 0 ? list.length + stop + 1 : stop + 1;
        return list.slice(Math.max(0, start), Math.max(0, end));
      }
      case 'LLEN':
        return (this.lists.get(key) || []).length;
      case 'SADD': {
        let set = this.sets.get(key);
        if (!set) {
          set = new Set();
          this.sets.set(key, set);
        }
        let added = 0;
        for (let i = 2; i < args.length; i++) {
          const v = String(args[i]);
          if (!set.has(v)) {
            set.add(v);
            added++;
          }
        }
        return added;
      }
      case 'SREM': {
        const set = this.sets.get(key);
        if (!set) return 0;
        let removed = 0;
        for (let i = 2; i < args.length; i++) {
          if (set.delete(String(args[i]))) removed++;
        }
        return removed;
      }
      case 'SMEMBERS':
        return Array.from(this.sets.get(key) || []);
      default:
        return null;
    }
  }
}

const sharedMemory = new MemoryEngine();

export function storeKey(...parts) {
  return ['arix_unified', ...parts.map((p) => String(p).replace(/[^a-zA-Z0-9:._@-]/g, '_'))].join(':');
}

export class ArixStore {
  constructor(env = process.env) {
    const mode = String(env.ARIX_STORE_MODE || '').toLowerCase();
    this.forceMemory = mode === 'memory';
    const rawUrl = env.ARIX_STORE_URL || env.UPSTASH_REDIS_REST_URL || DEFAULT_CLOUD_STORE_URL;
    const rawToken = env.ARIX_STORE_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || DEFAULT_CLOUD_STORE_TOKEN;
    this.url = String(rawUrl).trim().replace(/\/+$/, '');
    this.token = String(rawToken).trim();
    this.timeoutMs = parseTimeout(env.ARIX_STORE_TIMEOUT_MS);
    this.memory = sharedMemory;
    this.degradedUntil = 0;
  }

  get mode() {
    if (this.forceMemory || !this.url || !this.token) return 'local';
    if (Date.now() < this.degradedUntil) return 'local-fallback';
    return 'cloud';
  }

  async command(...args) {
    if (this.forceMemory || !this.url || !this.token || Date.now() < this.degradedUntil) {
      return this.memory.exec(args);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(args),
        signal: controller.signal
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.error) {
        throw new Error('Cloud persistence request failed');
      }
      return data.result;
    } catch {
      // Failsafe: transparently fall back to local memory for 60s so API never crashes
      this.degradedUntil = Date.now() + 60_000;
      return this.memory.exec(args);
    } finally {
      clearTimeout(timer);
    }
  }

  async pipeline(commands) {
    if (!Array.isArray(commands) || commands.length === 0) return [];
    if (this.forceMemory || !this.url || !this.token || Date.now() < this.degradedUntil) {
      return commands.map((cmd) => this.memory.exec(cmd));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.url}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(commands),
        signal: controller.signal
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data)) {
        throw new Error('Cloud persistence batch failed');
      }
      return data.map((item) => (item && typeof item === 'object' ? item.result : null));
    } catch {
      this.degradedUntil = Date.now() + 60_000;
      return commands.map((cmd) => this.memory.exec(cmd));
    } finally {
      clearTimeout(timer);
    }
  }

  async getJson(key) {
    const raw = await this.command('GET', key);
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'object') return raw;
    try {
      return JSON.parse(String(raw));
    } catch {
      return null;
    }
  }

  async setJson(key, value, ttlSeconds = 0) {
    const serialized = JSON.stringify(value);
    const ttl = Math.floor(Number(ttlSeconds));
    if (Number.isFinite(ttl) && ttl > 0) {
      return this.command('SET', key, serialized, 'EX', ttl);
    }
    return this.command('SET', key, serialized);
  }

  async ping() {
    const res = await this.command('PING');
    return res === 'PONG';
  }
}

export { storeKey as redisKey };
