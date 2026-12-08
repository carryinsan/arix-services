import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../local-dev.mjs';
import { ArixUnifiedClient } from '../sdk/arix-unified.mjs';
import { DEFAULT_HARDCODED_API_KEY } from '../lib/auth.js';

process.env.ARIX_STORE_MODE = 'memory';

let server;
let baseUrl;
let userApiKey;
let sessionToken;
let createdKeyId;

test.before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('1. Health & Unified 102-Tool Catalog (vendor-free)', async () => {
  const client = new ArixUnifiedClient({ baseUrl });
  const health = await client.health();
  assert.equal(health.ok, true);
  assert.equal(health.totalTools, 102);
  assert.equal(health.suites.length, 4);
  const healthText = JSON.stringify(health).toLowerCase();
  for (const forbidden of ['redis', 'upstash', 'vercel', 'tesseract', 'docker']) {
    assert.equal(healthText.includes(forbidden), false, `Health leaked vendor term: ${forbidden}`);
  }

  const catalog = await client.catalog();
  assert.equal(catalog.ok, true);
  assert.equal(catalog.totalTools, 102);
  const catalogText = JSON.stringify(catalog).toLowerCase();
  for (const forbidden of ['redis', 'upstash', 'vercel', 'tesseract', 'docker', 'playwright']) {
    assert.equal(catalogText.includes(forbidden), false, `Catalog leaked vendor term: ${forbidden}`);
  }
});

test('2. Gmail + Password Registration, Login, Key Rotation, Create & Revoke', async () => {
  const client = new ArixUnifiedClient({ baseUrl });
  const reg = await client.register({
    email: 'developer.test@gmail.com',
    password: 'StrongPassword2026!',
    name: 'Arix Dev'
  });
  assert.equal(reg.ok, true);
  assert.ok(reg.apiKey.startsWith('arx_live_'));
  assert.ok(reg.sessionToken.startsWith('arx_sess_'));
  userApiKey = reg.apiKey;
  sessionToken = reg.sessionToken;

  // Duplicate registration rejected
  await assert.rejects(
    () => client.register({ email: 'developer.test@gmail.com', password: 'StrongPassword2026!' }),
    (err) => err.status === 409
  );

  // Wrong password rejected
  await assert.rejects(
    () => client.login({ email: 'developer.test@gmail.com', password: 'WrongPassword!' }),
    (err) => err.status === 401
  );

  // Valid login returns same active key
  const login = await client.login({ email: 'developer.test@gmail.com', password: 'StrongPassword2026!' });
  assert.equal(login.ok, true);
  assert.equal(login.apiKey, userApiKey);

  // Create additional named key
  const createRes = await fetch(`${baseUrl}/api/v1/keys/create`, {
    method: 'POST',
    headers: { 'X-Session-Token': sessionToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'Staging Key' })
  });
  const created = await createRes.json();
  assert.equal(createRes.status, 201);
  assert.ok(created.key.apiKey.startsWith('arx_live_'));
  createdKeyId = created.key.id;

  // Revoke additional key
  const delRes = await fetch(`${baseUrl}/api/v1/keys/${createdKeyId}`, {
    method: 'DELETE',
    headers: { 'X-Session-Token': sessionToken }
  });
  const delData = await delRes.json();
  assert.equal(delRes.status, 200);
  assert.equal(delData.revoked, true);

  // Revoked key is rejected
  const revokedClient = new ArixUnifiedClient({ baseUrl, apiKey: created.key.apiKey });
  await assert.rejects(
    () => revokedClient.compute('precision-calculator', { expression: '2+2' }),
    (err) => err.status === 401
  );
});

test('3. Hardcoded Default Unified Key Works Out of the Box', async () => {
  const client = new ArixUnifiedClient({ baseUrl, apiKey: DEFAULT_HARDCODED_API_KEY });
  const res = await client.compute('precision-calculator', { expression: '21 * 2' });
  assert.equal(res.ok, true);
  assert.equal(res.result.result, 42);
});

test('4. Suite 1 — Artifact Generation (PDF, DOCX, XLSX, PPTX, Chart SVG, ZIP)', async () => {
  const client = new ArixUnifiedClient({ baseUrl, apiKey: userApiKey });

  const pdf = await client.artifact('pdf-generator', {
    title: 'Test Brief',
    blocks: [{ type: 'paragraph', text: 'Hello unified PDF.' }]
  });
  assert.equal(pdf.ok, true);
  assert.equal(pdf.mimeType, 'application/pdf');
  const pdfBuf = ArixUnifiedClient.decodeArtifact(pdf);
  assert.equal(pdfBuf.subarray(0, 4).toString('ascii'), '%PDF');

  const docx = await client.artifact('docx-generator', {
    title: 'Docx Test',
    blocks: [{ type: 'paragraph', text: 'Word content' }]
  });
  assert.equal(docx.ok, true);
  assert.equal(ArixUnifiedClient.decodeArtifact(docx).subarray(0, 2).toString('ascii'), 'PK');

  const xlsx = await client.artifact('xlsx-generator', {
    sheets: [{ name: 'Data', rows: [['A', 'B'], [10, 20]] }]
  });
  assert.equal(xlsx.ok, true);
  assert.equal(ArixUnifiedClient.decodeArtifact(xlsx).subarray(0, 2).toString('ascii'), 'PK');

  const chart = await client.artifact('chart-renderer', {
    chartType: 'bar',
    title: 'Sales',
    data: [{ label: 'Q1', value: 10 }, { label: 'Q2', value: 25 }]
  });
  assert.equal(chart.ok, true);
  assert.ok(ArixUnifiedClient.decodeArtifact(chart).toString('utf8').includes('<svg'));

  const zip = await client.artifact('zip-tar-packager', {
    format: 'zip',
    files: [{ path: 'hello.txt', content: 'hello world' }]
  });
  assert.equal(zip.ok, true);
  assert.equal(ArixUnifiedClient.decodeArtifact(zip).subarray(0, 2).toString('ascii'), 'PK');
});

test('5. Suite 2 — Document Intelligence & Resumable Chunked Upload', async () => {
  const client = new ArixUnifiedClient({ baseUrl, apiKey: userApiKey });

  const csv = await client.doc('csv-reader', { text: 'name,score\nAsha,98\nRohan,95' });
  assert.equal(csv.ok, true);
  assert.equal(csv.result.rows.length, 3);

  const norm = await client.doc('text-normalizer', { text: 'Hello\u200B   World  ' }, { collapseWhitespace: true, removeZeroWidth: true, trim: true });
  assert.equal(norm.ok, true);
  assert.equal(norm.result.text, 'Hello World');

  const chunks = await client.doc('document-chunker', { text: 'Arix Unified API '.repeat(25) }, { maxChars: 120, overlapChars: 20 });
  assert.equal(chunks.ok, true);
  assert.ok(chunks.result.chunks.length >= 2);

  const hash = await client.doc('checksum-generator', { text: 'arix' }, { algorithm: 'sha256' });
  assert.equal(hash.ok, true);
  assert.equal(hash.result.checksum.length, 64);

  // Resumable upload flow
  const rawContent = Buffer.from('col1,col2\nalpha,100\nbeta,200\n', 'utf8');
  const startRes = await fetch(`${baseUrl}/api/v1/uploads/start`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'test.csv', mimeType: 'text/csv', totalBytes: rawContent.length })
  });
  const started = await startRes.json();
  assert.equal(startRes.status, 201);

  const putRes = await fetch(`${baseUrl}/api/v1/uploads/${started.uploadId}/0`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${userApiKey}` },
    body: rawContent
  });
  assert.equal(putRes.status, 200);

  const doneRes = await fetch(`${baseUrl}/api/v1/uploads/${started.uploadId}/complete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool: 'csv-reader' })
  });
  const done = await doneRes.json();
  assert.equal(doneRes.status, 200);
  assert.equal(done.result.rows.length, 3);
});

test('6. Suite 3 — Deterministic Compute Engines', async () => {
  const client = new ArixUnifiedClient({ baseUrl, apiKey: userApiKey });

  const eq = await client.compute('equation-solver', { equation: '2*x^2 - 5*x + 2 = 0', variable: 'x' });
  assert.equal(eq.ok, true);

  const mat = await client.compute('matrix-engine', { action: 'determinant', matrix: [[4, 7], [2, 6]] });
  assert.equal(mat.ok, true);
  assert.equal(mat.result.result, 10);

  const sql = await client.compute('sql-query-engine', {
    query: 'SELECT team, SUM(pts) AS total FROM data GROUP BY team ORDER BY total DESC',
    data: [{ team: 'A', pts: 10 }, { team: 'A', pts: 15 }, { team: 'B', pts: 12 }]
  });
  assert.equal(sql.ok, true);
  assert.equal(sql.result.rows[0].team, 'A');
  assert.equal(sql.result.rows[0].total, 25);

  const fin = await client.compute('financial-computation', { action: 'loanPayment', principal: 100000, annualRate: 6, months: 120 });
  assert.equal(fin.ok, true);
  assert.ok(fin.result.monthlyPayment > 1100);

  const graph = await client.compute('graph-computation', {
    action: 'shortestPath',
    nodes: ['A', 'B', 'C'],
    edges: [{ from: 'A', to: 'B', weight: 2 }, { from: 'B', to: 'C', weight: 3 }, { from: 'A', to: 'C', weight: 10 }],
    start: 'A',
    target: 'C'
  });
  assert.equal(graph.ok, true);
  assert.equal(graph.result.distance, 5);
});

test('7. Suite 4 — Developer Tools, Universal /run, and MCP JSON-RPC', async () => {
  const client = new ArixUnifiedClient({ baseUrl, apiKey: userApiKey });

  // Cloud project filesystem
  const wr = await client.tool('file_system_manager', { action: 'write', path: 'hello.txt', content: 'Arix Workspace OK' });
  assert.equal(wr.ok, true);
  const rd = await client.tool('file_system_manager', { action: 'read', path: 'hello.txt' });
  assert.equal(rd.result.content, 'Arix Workspace OK');

  // HMAC code signing (works out of the box with hardcoded secret)
  const signed = await client.tool('code_signing_integrity_checker', { action: 'sign', content: 'release-v2' });
  assert.equal(signed.ok, true);
  const verified = await client.tool('code_signing_integrity_checker', { action: 'verify', content: 'release-v2', signature: signed.result.signature });
  assert.equal(verified.result.valid, true);

  // Serverless JS Sandbox
  const jsRun = await client.tool('javascript_runtime', { action: 'run', code: 'console.log("hi"); 7 * 6;' });
  assert.equal(jsRun.ok, true);
  assert.equal(jsRun.result.exitCode, 0);
  assert.equal(jsRun.result.returnValue, 42);

  // Diff Engine
  const diff = await client.tool('code_diff_engine', { action: 'diff', before: 'a\n', after: 'b\n' });
  assert.equal(diff.ok, true);
  assert.equal(diff.result.changed, true);

  // Universal /api/v1/run endpoint
  const uni = await client.run('unit-conversion-engine', { value: 100, from: 'cm', to: 'm' });
  assert.equal(uni.ok, true);
  assert.equal(uni.suite, 'compute');
  assert.equal(uni.result.result, 1);

  // MCP JSON-RPC tools/list & tools/call
  const mcpListRes = await fetch(`${baseUrl}/api/v1/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  });
  const mcpList = await mcpListRes.json();
  assert.equal(mcpList.result.tools.length, 102);

  const mcpCallRes = await fetch(`${baseUrl}/api/v1/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'precision-calculator', arguments: { expression: '5+5' } } })
  });
  const mcpCall = await mcpCallRes.json();
  assert.equal(mcpCall.result.isError, false);
  assert.equal(JSON.parse(mcpCall.result.content[0].text).result.result, 10);
});

test('8. Live Analytics Tracks All 4 Suites Accurately', async () => {
  const client = new ArixUnifiedClient({ baseUrl, apiKey: userApiKey });
  const data = await client.analytics();
  assert.equal(data.ok, true);
  const a = data.analytics;
  assert.ok(a.totals.calls >= 15);
  assert.ok(a.bySuite.artifacts >= 5);
  assert.ok(a.bySuite.docs >= 4);
  assert.ok(a.bySuite.compute >= 5);
  assert.ok(a.bySuite.tools >= 4);
  assert.equal(a.dailySeries.length, 7);
  assert.ok(a.recentRequests.length > 0);
  assert.ok(a.topTools.length > 0);
});

test('9. Static Portal UI & Integration Guide Served Cleanly', async () => {
  for (const path of ['/', '/assets/styles.css', '/assets/app.js', '/openapi.json', '/INTEGRATION-GUIDE.md', '/favicon.svg']) {
    const res = await fetch(`${baseUrl}${path}`);
    assert.equal(res.status, 200, `Expected 200 for ${path}`);
  }
});
