const state = {
  sessionToken: localStorage.getItem('arix_session_token') || '',
  apiKey: localStorage.getItem('arix_api_key') || '',
  user: null,
  keys: [],
  suites: [],
  tools: [],
  activeSuiteFilter: 'all',
  authMode: 'register',
  revealOverviewKey: false,
  snippetLang: 'curl',
  guideLang: 'node',
  lastArtifact: null
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2600);
}

async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    showToast('Copy failed — select text manually');
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function apiFetch(path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({ ok: false, error: { message: `HTTP ${res.status}` } }));
  if (!res.ok || data.ok === false) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Navigation
const VIEW_META = {
  overview: ['Overview', 'One unified API key for Artifact Generation, Document Intelligence, Compute Engines, and Developer Tools.'],
  account: ['API Keys & Account', 'Sign in with Gmail and password to manage your unified API keys across all 4 suites.'],
  catalog: ['Feature Catalog', 'Browse and search all 102 tools across Artifacts, Documents, Compute, and Developer Tools.'],
  playground: ['API Playground', 'Test any of the 102 tools live, inspect responses, download artifacts, and generate code snippets.'],
  analytics: ['Live Analytics', 'Track request volume, latency, success rate, suite distribution, and recent activity.'],
  guide: ['Integration Guide', 'Plug the Arix Unified API into Node.js, Python, React, cURL, or AI Agents in minutes.']
};

function switchView(view) {
  document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
  document.querySelectorAll('.view').forEach((sec) => sec.classList.toggle('active', sec.id === `view-${view}`));
  const [title, sub] = VIEW_META[view] || VIEW_META.overview;
  $('pageTitle').textContent = title;
  $('pageSub').textContent = sub;
  if (view === 'analytics') loadAnalytics();
  if (view === 'guide') renderGuideCode();
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});
document.querySelectorAll('[data-goto]').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.goto));
});

// Theme toggle
$('themeToggle').addEventListener('click', () => {
  const root = document.documentElement;
  const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  root.setAttribute('data-theme', next);
  $('themeToggle').textContent = next === 'dark' ? 'Light Mode' : 'Dark Mode';
});

// Health & Catalog bootstrap
async function loadHealthAndCatalog() {
  try {
    const [health, catalog] = await Promise.all([
      apiFetch('/api/v1/health'),
      apiFetch('/api/v1/catalog')
    ]);
    $('healthText').textContent = `Operational · ${health.totalTools} tools`;
    $('navToolCount').textContent = String(health.totalTools);
    $('kpiTotalTools').textContent = String(health.totalTools);
    $('kpiTodayLimit').textContent = `Daily limit: ${(health.limits?.daily || 2000).toLocaleString()}`;

    state.suites = catalog.suites || [];
    state.tools = catalog.tools || [];
    renderSuiteGrid();
    renderCatalog();
    populatePlaygroundTools();
  } catch (err) {
    $('healthText').textContent = 'Gateway offline';
    showToast(err.message);
  }
}

function renderSuiteGrid() {
  const grid = $('suiteGrid');
  grid.innerHTML = state.suites.map((s) => `
    <div class="card suite-card" data-open-suite="${escapeHtml(s.id)}">
      <div class="suite-top">
        <span class="suite-tag">${escapeHtml(s.shortName)}</span>
        <span class="badge">${s.count} tools</span>
      </div>
      <h3>${escapeHtml(s.name)}</h3>
      <p class="muted" style="margin:0">${escapeHtml(s.tagline)}</p>
      <div class="tool-id">${escapeHtml(s.endpointPrefix)}/{tool}</div>
    </div>
  `).join('');

  grid.querySelectorAll('[data-open-suite]').forEach((card) => {
    card.addEventListener('click', () => {
      state.activeSuiteFilter = card.dataset.openSuite;
      document.querySelectorAll('#suiteFilterGroup .pill').forEach((p) => p.classList.toggle('active', p.dataset.suite === state.activeSuiteFilter));
      renderCatalog();
      switchView('catalog');
    });
  });
}

// Auth UI
function setAuthMode(mode) {
  state.authMode = mode;
  $('tabRegister').classList.toggle('active', mode === 'register');
  $('tabLogin').classList.toggle('active', mode === 'login');
  $('nameFieldWrap').hidden = mode === 'login';
  $('authSubmitBtn').textContent = mode === 'register' ? 'Create Account & Generate Unified Key' : 'Sign In to Developer Portal';
  $('authMsg').textContent = '';
}
$('tabRegister').addEventListener('click', () => setAuthMode('register'));
$('tabLogin').addEventListener('click', () => setAuthMode('login'));

$('topbarAuthBtn').addEventListener('click', () => switchView('account'));

$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('authMsg');
  msg.className = 'form-msg';
  msg.textContent = state.authMode === 'register' ? 'Creating account…' : 'Signing in…';
  try {
    const payload = {
      email: $('authEmail').value.trim(),
      password: $('authPassword').value
    };
    if (state.authMode === 'register') payload.name = $('authName').value.trim();

    const endpoint = state.authMode === 'register' ? '/api/v1/auth/register' : '/api/v1/auth/login';
    const data = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });

    state.sessionToken = data.sessionToken;
    state.user = data.user;
    state.keys = data.keys || (data.key ? [data.key] : []);
    state.apiKey = data.apiKey || state.keys.find((k) => !k.revoked)?.apiKey || '';
    localStorage.setItem('arix_session_token', state.sessionToken);
    if (state.apiKey) localStorage.setItem('arix_api_key', state.apiKey);

    $('authPassword').value = '';
    msg.className = 'form-msg ok';
    msg.textContent = 'Signed in! Your unified API key is ready.';
    updateAccountUI();
    loadAnalytics();
    showToast('Unified API key ready!');
  } catch (err) {
    msg.className = 'form-msg err';
    msg.textContent = err.message;
  }
});

async function restoreSession() {
  if (!state.sessionToken) {
    updateAccountUI();
    return;
  }
  try {
    const data = await apiFetch('/api/v1/auth/me', {
      headers: { 'X-Session-Token': state.sessionToken }
    });
    state.user = data.user;
    state.keys = data.keys || [];
    const active = state.keys.find((k) => !k.revoked && k.apiKey);
    if (active) {
      state.apiKey = active.apiKey;
      localStorage.setItem('arix_api_key', state.apiKey);
    }
  } catch {
    state.sessionToken = '';
    state.user = null;
    localStorage.removeItem('arix_session_token');
  }
  updateAccountUI();
  if (state.user) loadAnalytics();
}

function updateAccountUI() {
  const signedIn = Boolean(state.user);
  $('authSection').hidden = signedIn;
  $('signedInSection').hidden = !signedIn;
  $('topbarEmail').textContent = signedIn ? state.user.email : 'Not signed in';
  $('topbarAuthBtn').textContent = signedIn ? 'Manage Keys' : 'Get Unified Key';

  if (signedIn) {
    $('profileName').textContent = state.user.name || 'Developer';
    $('profileEmail').textContent = state.user.email;
    const activeKey = state.apiKey || state.keys.find((k) => !k.revoked)?.apiKey || '';
    $('overviewRevealBtn').hidden = !activeKey;
    $('overviewRevealBtn').textContent = state.revealOverviewKey ? 'Hide' : 'Reveal';
    $('overviewKeyValue').textContent = activeKey
      ? (state.revealOverviewKey ? activeKey : `${activeKey.slice(0, 14)}••••••••••••${activeKey.slice(-6)}`)
      : 'No active key';
    $('overviewCopyBtn').textContent = 'Copy Key';
    if (activeKey && !$('pgApiKey').value) $('pgApiKey').value = activeKey;
    renderKeysTable();
  } else {
    $('overviewRevealBtn').hidden = true;
    $('overviewKeyValue').textContent = 'Sign in with Gmail + Password to reveal your unified key';
    $('overviewCopyBtn').textContent = 'Get Key';
  }
  updateSnippet();
  renderGuideCode();
}

$('overviewRevealBtn').addEventListener('click', () => {
  state.revealOverviewKey = !state.revealOverviewKey;
  updateAccountUI();
});

$('overviewCopyBtn').addEventListener('click', () => {
  if (!state.apiKey) {
    switchView('account');
    return;
  }
  copyText(state.apiKey, 'Unified API key copied!');
});

function renderKeysTable() {
  const body = $('keysTableBody');
  if (!state.keys.length) {
    body.innerHTML = '<tr><td colspan="6" class="muted">No keys yet.</td></tr>';
    return;
  }
  body.innerHTML = state.keys.map((k) => `
    <tr>
      <td><strong>${escapeHtml(k.label)}</strong></td>
      <td><code>${escapeHtml(k.revoked ? k.masked : (k._revealed && k.apiKey ? k.apiKey : k.masked))}</code></td>
      <td><span class="badge badge-suite">All 4 Suites</span></td>
      <td><span class="badge ${k.revoked ? 'badge-err' : 'badge-ok'}">${k.revoked ? 'Revoked' : 'Active'}</span></td>
      <td class="muted">${new Date(k.createdAt).toLocaleDateString()}</td>
      <td class="right">
        ${k.revoked ? '<span class="muted">—</span>' : `
          <div class="row gap-xs" style="justify-content:flex-end">
            <button class="btn btn-ghost btn-xs" data-reveal-key="${escapeHtml(k.id)}" type="button">${k._revealed ? 'Hide' : 'Reveal'}</button>
            <button class="btn btn-secondary btn-xs" data-copy-key="${escapeHtml(k.id)}" type="button">Copy</button>
            <button class="btn btn-danger btn-xs" data-revoke-key="${escapeHtml(k.id)}" type="button">Revoke</button>
          </div>
        `}
      </td>
    </tr>
  `).join('');

  body.querySelectorAll('[data-reveal-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = state.keys.find((x) => x.id === btn.dataset.revealKey);
      if (k) { k._revealed = !k._revealed; renderKeysTable(); }
    });
  });
  body.querySelectorAll('[data-copy-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = state.keys.find((x) => x.id === btn.dataset.copyKey);
      if (k?.apiKey) copyText(k.apiKey, 'API key copied!');
    });
  });
  body.querySelectorAll('[data-revoke-key]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/v1/keys/${encodeURIComponent(btn.dataset.revokeKey)}`, {
          method: 'DELETE',
          headers: { 'X-Session-Token': state.sessionToken }
        });
        showToast('Key revoked');
        await restoreSession();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

$('createKeyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const label = $('newKeyLabel').value.trim() || 'Unified Key';
    await apiFetch('/api/v1/keys/create', {
      method: 'POST',
      headers: { 'X-Session-Token': state.sessionToken },
      body: JSON.stringify({ label })
    });
    $('newKeyLabel').value = '';
    showToast('Created new unified key');
    await restoreSession();
  } catch (err) {
    showToast(err.message);
  }
});

$('rotatePrimaryBtn').addEventListener('click', async () => {
  try {
    const res = await apiFetch('/api/v1/keys/rotate', {
      method: 'POST',
      headers: { 'X-Session-Token': state.sessionToken },
      body: JSON.stringify({})
    });
    if (res.key?.apiKey) {
      state.apiKey = res.key.apiKey;
      localStorage.setItem('arix_api_key', state.apiKey);
      $('pgApiKey').value = state.apiKey;
    }
    showToast('Primary key rotated');
    await restoreSession();
  } catch (err) {
    showToast(err.message);
  }
});

$('signOutBtn').addEventListener('click', () => {
  state.sessionToken = '';
  state.apiKey = '';
  state.user = null;
  state.keys = [];
  localStorage.removeItem('arix_session_token');
  localStorage.removeItem('arix_api_key');
  $('pgApiKey').value = '';
  updateAccountUI();
  showToast('Signed out');
});

// Feature Catalog
document.querySelectorAll('#suiteFilterGroup .pill').forEach((pill) => {
  pill.addEventListener('click', () => {
    state.activeSuiteFilter = pill.dataset.suite;
    document.querySelectorAll('#suiteFilterGroup .pill').forEach((p) => p.classList.toggle('active', p === pill));
    renderCatalog();
  });
});
$('catalogSearch').addEventListener('input', () => renderCatalog());

function renderCatalog() {
  const q = $('catalogSearch').value.trim().toLowerCase();
  const filtered = state.tools.filter((t) => {
    if (state.activeSuiteFilter !== 'all' && t.suite !== state.activeSuiteFilter) return false;
    if (!q) return true;
    return t.id.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q) || t.category.toLowerCase().includes(q);
  });

  $('catalogMeta').textContent = `Showing ${filtered.length} of ${state.tools.length} tools`;
  $('catalogGrid').innerHTML = filtered.map((t) => `
    <div class="card tool-card">
      <div class="row between">
        <span class="badge badge-suite">${escapeHtml(t.suite)}</span>
        <span class="badge">${escapeHtml(t.category)}</span>
      </div>
      <div>
        <h4>${escapeHtml(t.name)}</h4>
        <div class="tool-id">${escapeHtml(t.id)}</div>
      </div>
      <p class="tool-desc">${escapeHtml(t.description)}</p>
      <div class="tool-actions">
        <button class="btn btn-primary btn-xs grow" data-try-suite="${escapeHtml(t.suite)}" data-try-tool="${escapeHtml(t.id)}" type="button">Try in Playground</button>
        <button class="btn btn-ghost btn-xs" data-curl-suite="${escapeHtml(t.suite)}" data-curl-tool="${escapeHtml(t.id)}" type="button">Copy cURL</button>
      </div>
    </div>
  `).join('');

  $('catalogGrid').querySelectorAll('[data-try-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('pgSuite').value = btn.dataset.trySuite;
      populatePlaygroundTools(btn.dataset.tryTool);
      switchView('playground');
    });
  });

  $('catalogGrid').querySelectorAll('[data-curl-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tool = state.tools.find((x) => x.suite === btn.dataset.curlSuite && x.id === btn.dataset.curlTool);
      if (tool) copyText(buildSnippet('curl', tool, tool.samplePayload), `Copied cURL for ${tool.id}`);
    });
  });
}

// Playground
function getSelectedTool() {
  const suite = $('pgSuite').value;
  const id = $('pgTool').value;
  return state.tools.find((t) => t.suite === suite && t.id === id) || null;
}

function populatePlaygroundTools(selectId = null) {
  const suite = $('pgSuite').value;
  const list = state.tools.filter((t) => t.suite === suite);
  $('pgTool').innerHTML = list.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)} (${escapeHtml(t.id)})</option>`).join('');
  if (selectId && list.some((t) => t.id === selectId)) $('pgTool').value = selectId;
  $('pgFileWrap').hidden = suite !== 'docs';
  loadPlaygroundSample();
}

function loadPlaygroundSample() {
  const tool = getSelectedTool();
  if (!tool) return;
  $('pgEndpoint').textContent = `POST ${tool.endpoint}`;
  $('pgBody').value = JSON.stringify(tool.samplePayload || {}, null, 2);
  updateSnippet();
}

$('pgSuite').addEventListener('change', () => populatePlaygroundTools());
$('pgTool').addEventListener('change', () => loadPlaygroundSample());
$('pgSampleBtn').addEventListener('click', () => loadPlaygroundSample());
$('pgFormatBtn').addEventListener('click', () => {
  try {
    $('pgBody').value = JSON.stringify(JSON.parse($('pgBody').value || '{}'), null, 2);
    updateSnippet();
  } catch {
    showToast('Invalid JSON in request body');
  }
});
$('pgBody').addEventListener('input', () => updateSnippet());
$('pgApiKey').addEventListener('input', () => updateSnippet());

$('pgFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin);
  $('pgBody').value = JSON.stringify({ filename: file.name, mimeType: file.type || 'application/octet-stream', dataBase64: b64 }, null, 2);
  updateSnippet();
  showToast(`Loaded ${file.name} (${file.size.toLocaleString()} bytes)`);
});

function buildSnippet(lang, tool, bodyObj) {
  const origin = window.location.origin;
  const key = $('pgApiKey').value.trim() || state.apiKey || 'arx_live_YOUR_UNIFIED_KEY';
  const endpoint = tool ? tool.endpoint : '/api/v1/run';
  const jsonStr = JSON.stringify(bodyObj ?? {}, null, 2);

  if (lang === 'curl') {
    return `curl -X POST "${origin}${endpoint}" \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(bodyObj ?? {})}'`;
  }
  if (lang === 'js') {
    return `const res = await fetch("${origin}${endpoint}", {\n  method: "POST",\n  headers: {\n    "Authorization": "Bearer ${key}",\n    "Content-Type": "application/json"\n  },\n  body: JSON.stringify(${jsonStr})\n});\nconst data = await res.json();\nconsole.log(data);`;
  }
  return `import requests\n\nres = requests.post(\n    "${origin}${endpoint}",\n    headers={"Authorization": "Bearer ${key}"},\n    json=${jsonStr}\n)\nprint(res.json())`;
}

function updateSnippet() {
  const tool = getSelectedTool();
  let parsed = {};
  try { parsed = JSON.parse($('pgBody').value || '{}'); } catch { parsed = {}; }
  $('pgSnippet').textContent = buildSnippet(state.snippetLang, tool, parsed);
}

document.querySelectorAll('[data-lang]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.snippetLang = btn.dataset.lang;
    document.querySelectorAll('[data-lang]').forEach((b) => b.classList.toggle('active', b === btn));
    updateSnippet();
  });
});

$('pgCopySnippetBtn').addEventListener('click', () => copyText($('pgSnippet').textContent, 'Snippet copied!'));

$('pgRunBtn').addEventListener('click', async () => {
  const tool = getSelectedTool();
  if (!tool) return;
  const key = $('pgApiKey').value.trim() || state.apiKey;
  const token = key || state.sessionToken;
  if (!token) {
    showToast('Sign in with Gmail + Password or paste a unified API key first');
    switchView('account');
    return;
  }

  let body;
  try {
    body = JSON.parse($('pgBody').value || '{}');
  } catch {
    showToast('Request body must be valid JSON');
    return;
  }

  $('pgStatus').className = 'badge';
  $('pgStatus').textContent = 'Running…';
  $('pgDownloadBtn').hidden = true;
  $('pgPreviewBox').hidden = true;
  state.lastArtifact = null;

  const t0 = performance.now();
  try {
    const res = await fetch(tool.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    const elapsed = Math.round(performance.now() - t0);
    const data = await res.json();
    $('pgTime').textContent = `${elapsed} ms`;
    $('pgStatus').textContent = `HTTP ${res.status}`;
    $('pgStatus').className = `badge ${res.ok ? 'badge-ok' : 'badge-err'}`;

    if (data.ok && data.encoding === 'base64' && data.data) {
      state.lastArtifact = data;
      $('pgDownloadBtn').hidden = false;
      $('pgDownloadBtn').textContent = `Download ${data.filename || 'artifact'}`;
      if (String(data.mimeType || '').includes('svg')) {
        $('pgPreviewBox').innerHTML = atob(data.data);
        $('pgPreviewBox').hidden = false;
      }
      const display = { ...data, data: `<base64: ${data.bytes} bytes — click Download button above>` };
      $('pgOutput').textContent = JSON.stringify(display, null, 2);
    } else {
      $('pgOutput').textContent = JSON.stringify(data, null, 2);
    }
    loadAnalytics();
  } catch (err) {
    $('pgStatus').textContent = 'Error';
    $('pgStatus').className = 'badge badge-err';
    $('pgOutput').textContent = err.message;
  }
});

$('pgDownloadBtn').addEventListener('click', () => {
  const art = state.lastArtifact;
  if (!art?.data) return;
  const bin = atob(art.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: art.mimeType || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = art.filename || 'arix-artifact';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// Live Analytics
async function loadAnalytics() {
  const token = state.apiKey || state.sessionToken;
  if (!token) return;
  try {
    const data = await apiFetch('/api/v1/analytics', {
      headers: { Authorization: `Bearer ${token}` }
    });
    const a = data.analytics;
    $('kpiToday').textContent = a.quota.dailyUsed.toLocaleString();
    $('kpiTodayLimit').textContent = `Daily limit: ${a.quota.dailyLimit.toLocaleString()}`;
    $('kpiSuccessRate').textContent = `${a.totals.successRate}%`;
    $('kpiTotalCalls').textContent = `${a.totals.calls.toLocaleString()} total requests`;
    $('kpiLatency').textContent = `${a.totals.avgLatencyMs} ms`;

    $('anTotal').textContent = a.totals.calls.toLocaleString();
    $('anErrors').textContent = `${a.totals.errors.toLocaleString()} errors`;
    $('anSuccessRate').textContent = `${a.totals.successRate}%`;
    $('anLatency').textContent = `${a.totals.avgLatencyMs} ms`;
    $('anBytes').textContent = `${(a.totals.totalBytesOut / 1024).toFixed(1)} KB delivered`;
    $('anMonthly').textContent = `${a.quota.monthlyUsed.toLocaleString()} / ${a.quota.monthlyLimit.toLocaleString()}`;
    const pct = Math.min(100, (a.quota.monthlyUsed / Math.max(1, a.quota.monthlyLimit)) * 100);
    $('anMonthlyBar').style.width = `${pct.toFixed(1)}%`;

    renderDailyChart(a.dailySeries || []);
    renderSuiteBreakdown(a.bySuite || {});
    renderTopTools(a.topTools || []);
    renderRecentLogs(a.recentRequests || []);
  } catch {
    // Silent if not signed in
  }
}

$('refreshAnalyticsBtn').addEventListener('click', () => {
  loadAnalytics();
  showToast('Analytics refreshed');
});

function renderDailyChart(series) {
  const max = Math.max(1, ...series.map((d) => d.calls));
  const bars = series.map((d, idx) => {
    const h = Math.max(6, Math.round((d.calls / max) * 120));
    const x = idx * 62 + 16;
    const y = 140 - h;
    return `
      <g>
        <rect x="${x}" y="${y}" width="38" height="${h}" rx="6" fill="url(#barGrad)" />
        <text x="${x + 19}" y="${y - 6}" text-anchor="middle" fill="#94a3b8" font-size="11">${d.calls}</text>
        <text x="${x + 19}" y="158" text-anchor="middle" fill="#94a3b8" font-size="10">${d.date.slice(5)}</text>
      </g>
    `;
  }).join('');
  $('dailyChart').innerHTML = `
    <svg viewBox="0 0 460 170" width="100%" height="170" role="img" aria-label="7-Day Request Volume">
      <defs>
        <linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#06b6d4"/>
          <stop offset="100%" stop-color="#6366f1"/>
        </linearGradient>
      </defs>
      ${bars}
    </svg>
  `;
}

function renderSuiteBreakdown(bySuite) {
  const total = Math.max(1, Object.values(bySuite).reduce((s, n) => s + Number(n || 0), 0));
  const labels = {
    artifacts: 'Artifact Generation',
    docs: 'Document Intelligence',
    compute: 'Compute Engines',
    tools: 'Developer Tools'
  };
  $('suiteBreakdown').innerHTML = Object.entries(labels).map(([k, label]) => {
    const count = Number(bySuite[k]) || 0;
    const pct = Math.round((count / total) * 100);
    return `
      <div class="suite-bar-row">
        <div class="row between"><span>${label}</span><span class="muted">${count.toLocaleString()} (${pct}%)</span></div>
        <div class="progress"><div class="progress-fill" style="width:${pct}%"></div></div>
      </div>
    `;
  }).join('');
}

function renderTopTools(list) {
  if (!list.length) {
    $('topToolsBody').innerHTML = '<tr><td colspan="3" class="muted">No requests recorded yet.</td></tr>';
    return;
  }
  $('topToolsBody').innerHTML = list.map((item) => `
    <tr>
      <td><span class="badge badge-suite">${escapeHtml(item.suite)}</span></td>
      <td><code>${escapeHtml(item.tool)}</code></td>
      <td class="right"><strong>${item.calls}</strong></td>
    </tr>
  `).join('');
}

function renderRecentLogs(logs) {
  if (!logs.length) {
    $('recentLogsBody').innerHTML = '<tr><td colspan="4" class="muted">Run a tool in the Playground to populate live logs.</td></tr>';
    return;
  }
  $('recentLogsBody').innerHTML = logs.map((l) => `
    <tr>
      <td class="muted">${new Date(l.ts).toLocaleTimeString()}</td>
      <td><span class="badge badge-suite">${escapeHtml(l.suite)}</span> <code>${escapeHtml(l.tool)}</code></td>
      <td><span class="badge ${l.ok ? 'badge-ok' : 'badge-err'}">${l.status}</span></td>
      <td class="right">${l.durationMs} ms</td>
    </tr>
  `).join('');
}

// Integration Guide snippets
function renderGuideCode() {
  const origin = window.location.origin;
  const key = state.apiKey || 'arx_live_YOUR_UNIFIED_KEY';
  const templates = {
    node: `import { ArixUnifiedClient } from './sdk/arix-unified.mjs';\nimport fs from 'node:fs/promises';\n\nconst arix = new ArixUnifiedClient({\n  baseUrl: '${origin}',\n  apiKey: '${key}'\n});\n\n// 1. Compute Engine\nconst calc = await arix.compute('financial-computation', {\n  action: 'loanPayment', principal: 250000, annualRate: 6.5, months: 180\n});\n\n// 2. Artifact Generation (PDF)\nconst pdf = await arix.artifact('pdf-generator', {\n  title: 'Quarterly Brief',\n  blocks: [{ type: 'paragraph', text: 'Generated by Arix Unified API.' }]\n});\nawait fs.writeFile('brief.pdf', ArixUnifiedClient.decodeArtifact(pdf));\n\n// 3. Document Intelligence\nconst csv = await arix.doc('csv-reader', { text: 'name,score\\nAsha,98\\nRohan,95' });\n\n// 4. Developer Tools (JS Sandbox)\nconst run = await arix.tool('javascript_runtime', {\n  action: 'run', code: 'console.log("Hello Arix"); 42;'\n});`,
    python: `from arix_unified import ArixUnifiedClient\n\narix = ArixUnifiedClient(\n    base_url="${origin}",\n    api_key="${key}"\n)\n\n# Compute\nroots = arix.compute("equation-solver", {"equation": "2*x^2 - 5*x + 2 = 0", "variable": "x"})\nprint(roots["result"])\n\n# Artifacts\nxlsx = arix.artifact("xlsx-generator", {\n    "sheets": [{"name": "Summary", "rows": [["Metric", "Value"], ["Calls", 1250]]}]\n})\nArixUnifiedClient.save_artifact(xlsx, "summary.xlsx")\n\n# Documents\nchunks = arix.doc("document-chunker", {"text": "Long text..."}, {"maxChars": 400})`,
    fetch: `// Works in Next.js API routes, Express, Remix, Cloudflare Workers, or Node 18+\nconst response = await fetch('${origin}/api/v1/run', {\n  method: 'POST',\n  headers: {\n    'Authorization': 'Bearer ${key}',\n    'Content-Type': 'application/json'\n  },\n  body: JSON.stringify({\n    tool: 'chart-renderer',\n    chartType: 'bar',\n    title: 'Monthly Growth',\n    data: [{ label: 'Q1', value: 120 }, { label: 'Q2', value: 210 }]\n  })\n});\nconst artifact = await response.json();`,
    curl: `# Call any of the 102 tools using your single Unified API Key\ncurl -X POST "${origin}/api/v1/compute/precision-calculator" \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"expression": "(1250 * 1.18) + sqrt(144)"}'`,
    mcp: `# Connect any MCP-compatible AI Agent to all 102 tools with one endpoint\ncurl -X POST "${origin}/api/v1/mcp" \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`
  };
  $('guideCode').textContent = templates[state.guideLang] || templates.node;
}

document.querySelectorAll('#guideTabs [data-guide]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.guideLang = btn.dataset.guide;
    document.querySelectorAll('#guideTabs [data-guide]').forEach((b) => b.classList.toggle('active', b === btn));
    renderGuideCode();
  });
});
$('copyGuideCodeBtn').addEventListener('click', () => copyText($('guideCode').textContent, 'Integration snippet copied!'));

// Initialize
loadHealthAndCatalog();
restoreSession();
renderGuideCode();
