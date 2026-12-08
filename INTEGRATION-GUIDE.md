# Arix Unified API — Developer Integration Guide

Integrate **all 4 Arix suites (102 production tools)** into your web app, backend service, mobile app, or AI agent using **one base URL** and **one unified API key**.

---

## 1. Get Your Unified API Key (30 Seconds)

### Option A — Developer Portal (Recommended)
1. Open your deployed Arix Unified Portal (`/`).
2. Click **Sign In / Get API Key** and create an account with your **Gmail (or email) + password**.
3. Your personal **Unified API Key** (`arx_live_...`) is created immediately and unlocks all 102 tools across Artifacts, Documents, Compute, and Developer Tools.
4. Log back in anytime with your email and password to view, copy, rotate, create additional keys (up to 5), or inspect live analytics.

### Option B — Register Programmatically via REST
```bash
curl -X POST https://YOUR_DOMAIN/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "email": "developer@gmail.com",
    "password": "your-strong-password",
    "name": "My App"
  }'
```

### Option C — Built-in Starter Unified Key (Pre-configured)
For instant local testing or rapid prototyping, a pre-configured unified key is built in:
```
arx_live_arix_unified_master_2026_a7f3c9e1b5d28460f2a4c6e8b0d1f3a5
```
*(In production, create your own Gmail + password account so your usage analytics and workspace files are isolated to your account, or set `ARIX_DISABLE_DEFAULT_KEY=true`.)*

---

## 2. Authentication

Pass your unified API key on every request using **either** header:

```http
Authorization: Bearer arx_live_your_key_here
```
or
```http
X-API-Key: arx_live_your_key_here
```

Store your API key in server-side environment variables (`ARIX_API_KEY`) rather than exposing it in public browser bundles.

---

## 3. Unified Architecture — All 4 Suites Behind One Gateway

| Suite | Endpoint Prefix | Tools | What It Does |
| :--- | :--- | :---: | :--- |
| **Artifacts** | `POST /api/v1/artifacts/{tool}` | 25 | Generate PDF, DOCX, XLSX, PPTX, EPUB, HTML dashboards, SVG charts/diagrams/formulas, ZIP/TAR packages |
| **Documents** | `POST /api/v1/docs/{tool}` | 21 | Parse & OCR PDFs, Word, Excel, PowerPoint, CSV, JSON, XML, Markdown, EML, archives, checksums, text chunking |
| **Compute** | `POST /api/v1/compute/{tool}` | 23 | Symbolic math, equation solver, matrices, statistics, SQL, DataFrames, ETL, finance, geospatial, graph algorithms |
| **Dev Tools** | `POST /api/v1/tools/{tool}` | 33 | Cloud project filesystem, HMAC code signing, isolated JS sandbox, code diff, syntax checks, testing & security tools |

**Universal Endpoint:** You can also call `POST /api/v1/run` with `{ "tool": "<any-tool-id>", ...payload }` and the gateway automatically routes to the right suite.

---

## 4. Quickstart Examples

### JavaScript / Node.js (Using Official SDK)
Copy `sdk/arix-unified.mjs` into your project:

```js
import { ArixUnifiedClient } from './sdk/arix-unified.mjs';
import fs from 'node:fs/promises';

const arix = new ArixUnifiedClient({
  baseUrl: 'https://YOUR_DOMAIN',
  apiKey: process.env.ARIX_API_KEY
});

// 1. Compute Suite — Deterministic financial & math engine
const loan = await arix.compute('financial-computation', {
  action: 'loanPayment',
  principal: 250000,
  annualRate: 6.5,
  years: 15
});
console.log('Monthly payment:', loan.result);

// 2. Artifacts Suite — Generate a real PDF and save it
const pdf = await arix.artifact('pdf-generator', {
  title: 'Monthly Invoice',
  blocks: [
    { type: 'heading', text: 'Invoice #1042' },
    { type: 'paragraph', text: 'Thank you for using Arix Unified API.' }
  ]
});
await fs.writeFile('invoice.pdf', ArixUnifiedClient.decodeArtifact(pdf));

// 3. Documents Suite — Parse CSV into structured JSON
const parsed = await arix.doc('csv-reader', {
  text: 'name,plan,calls\nAsha,Pro,1420\nRohan,Pro,980'
});
console.log('Parsed rows:', parsed.result);

// 4. Developer Tools Suite — Isolated JS Sandbox execution
const exec = await arix.tool('javascript_runtime', {
  action: 'run',
  code: 'const sum = [10, 20, 30].reduce((a, b) => a + b, 0); console.log("Sum:", sum); sum;'
});
console.log('Sandbox output:', exec.result);

// 5. Real-time Analytics
const stats = await arix.analytics();
console.log('Usage summary:', stats.analytics.totals);
```

### Python (Using Official SDK)
Copy `sdk/arix_unified.py` into your project (zero external packages needed):

```python
import os
from arix_unified import ArixUnifiedClient

arix = ArixUnifiedClient(
    base_url="https://YOUR_DOMAIN",
    api_key=os.environ["ARIX_API_KEY"]
)

# Compute Engine
res = arix.compute("equation-solver", {"equation": "2*x^2 - 5*x + 2 = 0", "variable": "x"})
print("Roots:", res["result"])

# Generate Excel Workbook
xlsx = arix.artifact("xlsx-generator", {
    "sheets": [{"name": "Report", "rows": [["Item", "Cost"], ["API", 0], ["Compute", 0]]}]
})
ArixUnifiedClient.save_artifact(xlsx, "report.xlsx")

# Document Chunking for AI/RAG
chunks = arix.doc("document-chunker", {"text": "Your long document text..."}, {"maxChars": 500, "overlapChars": 50})
print("Chunks:", chunks["result"])
```

### Plain `fetch` (React / Next.js / Express / Edge)
```js
const response = await fetch('https://YOUR_DOMAIN/api/v1/run', {
  method: 'POST',
  headers: {
    'Authorization': `Bearer ${process.env.ARIX_API_KEY}`,
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    tool: 'chart-renderer',
    chartType: 'bar',
    title: 'Monthly Active Users',
    data: [
      { label: 'Jan', value: 1200 },
      { label: 'Feb', value: 1950 },
      { label: 'Mar', value: 2800 }
    ]
  })
});
const data = await response.json();
// data.data contains the base64-encoded SVG chart
```

### cURL
```bash
curl -X POST https://YOUR_DOMAIN/api/v1/compute/precision-calculator \
  -H "Authorization: Bearer arx_live_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"expression": "(1250 * 1.18) + sqrt(144)"}'
```

---

## 5. Large Document Uploads (Resumable Chunked Flow)

For files larger than 2.8 MB (up to 20 MB), use the 3-step resumable upload endpoints:
1. `POST /api/v1/uploads/start` with `{ "filename": "report.pdf", "mimeType": "application/pdf", "totalBytes": 5242880 }` -> returns `uploadId`, `chunkBytes` (262,144), and `parts`.
2. `PUT /api/v1/uploads/{uploadId}/{partIndex}` with raw binary chunk bytes for each part `0 .. parts-1`.
3. `POST /api/v1/uploads/{uploadId}/complete` with `{ "tool": "pdf-reader", "options": { "maxPages": 20 } }` -> returns parsed result and cleans up temporary chunks automatically.

---

## 6. AI Agent / MCP Integration

Connect any Model Context Protocol (MCP) compatible AI agent directly to `POST /api/v1/mcp` with your unified API key. All 102 tools across all 4 suites are automatically discoverable via `tools/list` and callable via `tools/call`:

```bash
curl -X POST https://YOUR_DOMAIN/api/v1/mcp \
  -H "Authorization: Bearer arx_live_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

---

## 7. Error Handling & Rate Limits

All errors return a consistent JSON structure:
```json
{
  "ok": false,
  "error": {
    "code": "RATE_LIMITED",
    "message": "Rate limit reached (minute). Usage: 121/2000 today..."
  },
  "requestId": "req_a1b2c3d4e5f67890"
}
```

| HTTP Status | Code | Recommended Handling |
| :---: | :--- | :--- |
| `400` | `INVALID_JSON` / `INVALID_INPUT` | Check request payload fields against `GET /api/v1/catalog` |
| `401` | `UNAUTHORIZED` | Verify your `Authorization: Bearer arx_live_...` header |
| `404` | `UNKNOWN_TOOL` | Confirm tool ID from `GET /api/v1/catalog` |
| `413` | `BODY_TOO_LARGE` / `USE_CHUNKED_UPLOAD` | Switch to `/api/v1/uploads/start` for large documents |
| `429` | `RATE_LIMITED` | Respect the `Retry-After` response header |

Default developer plan limits: **120 requests/minute**, **2,000 requests/day**, **50,000 requests/month**.

---

## 8. Running Locally & Deploying

```bash
# Install dependencies
npm install

# Run the unified server (Portal UI + API on port 3000)
npm start

# Run automated verification tests across all 4 suites
npm test
```

Deploy directly to any Node.js cloud host or serverless platform — cloud persistence, signing keys, and security headers are pre-configured out of the box with zero mandatory environment variables.
