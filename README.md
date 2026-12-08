# Arix Unified API Platform

**One unified API, one developer portal, and one API key for all 102 tools across 4 complete suites:**

1. **Artifact Generation Suite (25 tools)** — PDF, DOCX, XLSX, PPTX, EPUB, HTML dashboards, SVG charts, diagrams, formulas, JS bundler, ZIP/TAR packaging, compression.
2. **Document Intelligence & OCR Suite (21 tools)** — PDF reader & page renderer, OCR, table extraction, Word/Excel/PowerPoint/CSV/JSON/XML/Markdown/EPUB/EML readers, archive extractor, checksums, text normalizer, AI document chunker, resumable uploads up to 20 MB.
3. **Deterministic Compute Suite (23 tools)** — Precision calculator, symbolic math, equation solver, matrix engine, numerical integration, statistics, spreadsheet evaluator, SQL query engine, DataFrames, ETL, data cleaning/validation/profiling, Monte Carlo simulation, finance, geospatial, graph algorithms.
4. **Developer Runtime & Workspace Suite (33 tools)** — Isolated cloud project filesystem, HMAC-SHA256 code signing, serverless JS sandbox, unified code diff, syntax checking, runtime inventory, plus full MCP JSON-RPC 2.0 support across all 102 tools.

## Quickstart

```bash
npm install
npm start
```

Open `http://localhost:3000` to access the **Arix Unified Developer Portal** with:
- Simple **Gmail / Email + Password** signup & login to obtain and manage your unified API key
- Interactive **102-Tool Feature Catalog** with live search and suite filters
- **Live API Playground** with file upload support, binary artifact downloads, and auto-generated cURL / JavaScript / Python snippets
- **Real-Time Analytics Dashboard** (requests, success rate, average latency, 7-day trend, per-suite breakdown, top tools, recent request log)
- Built-in **Integration Guide** (`INTEGRATION-GUIDE.md`) and zero-dependency JS (`sdk/arix-unified.mjs`) & Python (`sdk/arix_unified.py`) SDKs

## Verification

```bash
npm run check
npm test
```
