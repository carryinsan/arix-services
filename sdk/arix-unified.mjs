/**
 * Arix Unified API — Official JavaScript / Node.js SDK (Zero Dependencies)
 * Works across all 4 suites (Artifacts, Documents, Compute, Developer Tools) with one API key.
 */
export class ArixUnifiedClient {
  constructor({ baseUrl, apiKey, timeoutMs = 30000 } = {}) {
    if (!baseUrl) throw new Error('baseUrl is required (e.g. "https://your-api-domain.com" or "http://localhost:3000").');
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.apiKey = apiKey ? String(apiKey).trim() : '';
    this.timeoutMs = timeoutMs;
  }

  setApiKey(apiKey) {
    this.apiKey = String(apiKey || '').trim();
  }

  async _request(method, path, body = undefined, extraHeaders = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers = {
        Accept: 'application/json',
        ...extraHeaders
      };
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';

      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({ ok: false, error: { code: 'INVALID_RESPONSE', message: `HTTP ${res.status}` } }));
      if (!res.ok || data.ok === false) {
        const err = new Error(data?.error?.message || `Arix API request failed with status ${res.status}`);
        err.status = res.status;
        err.code = data?.error?.code || 'API_ERROR';
        err.details = data?.error?.details;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  // Platform & Discovery
  health() {
    return this._request('GET', '/api/v1/health');
  }

  catalog({ suite, q } = {}) {
    const params = new URLSearchParams();
    if (suite) params.set('suite', suite);
    if (q) params.set('q', q);
    const qs = params.toString();
    return this._request('GET', `/api/v1/catalog${qs ? `?${qs}` : ''}`);
  }

  analytics() {
    return this._request('GET', '/api/v1/analytics');
  }

  // Account Auth (Email + Password)
  async register({ email, password, name }) {
    const res = await this._request('POST', '/api/v1/auth/register', { email, password, name });
    if (res.apiKey) this.apiKey = res.apiKey;
    return res;
  }

  async login({ email, password }) {
    const res = await this._request('POST', '/api/v1/auth/login', { email, password });
    if (res.apiKey) this.apiKey = res.apiKey;
    return res;
  }

  // Universal Tool Execution (works for all 102 tools)
  run(tool, input = {}, suite = undefined) {
    return this._request('POST', '/api/v1/run', { tool, ...(suite ? { suite } : {}), ...input });
  }

  // Suite-specific Helpers
  artifact(tool, input = {}) {
    return this._request('POST', `/api/v1/artifacts/${encodeURIComponent(tool)}`, input);
  }

  doc(tool, input = {}, options = {}) {
    return this._request('POST', `/api/v1/docs/${encodeURIComponent(tool)}`, { input, options });
  }

  compute(tool, input = {}) {
    return this._request('POST', `/api/v1/compute/${encodeURIComponent(tool)}`, input);
  }

  tool(toolName, input = {}) {
    return this._request('POST', `/api/v1/tools/${encodeURIComponent(toolName)}`, input);
  }

  // Decode base64 artifact response into a Buffer (Node.js) or Uint8Array (Browser)
  static decodeArtifact(response) {
    if (!response?.data) throw new Error('Response does not contain base64 artifact data.');
    if (typeof Buffer !== 'undefined') return Buffer.from(response.data, 'base64');
    const bin = atob(response.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
}

export default ArixUnifiedClient;
