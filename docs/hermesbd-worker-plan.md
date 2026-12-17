# HermesBD Public Observer Worker Architecture (Future Plan)

**Goal:** Keep the local Windows **HermesBD** production service (`scripts/office-service.mjs`) running as-is — local SQLite telemetry collection, Cloudflare Mesh peer aggregation (`100.96.0.2`), local recording archive, and Windows display wake-up — while optionally mirroring sanitized live + historical observations to a Cloudflare Worker so external parties can observe HermesBD safely.

## 1. Why Push-to-Worker + Durable Object
- A Cloudflare Worker cannot spawn Python (`bridge/collect.py`), read `%LOCALAPPDATA%\hermes\state.db`, or directly dial private Mesh peers (`100.96.0.1` / `100.96.0.2`).
- Having the local daemon **push** validated snapshots/frames outbound avoids opening inbound tunnels to the desktop, keeps viewer traffic off the home network, and preserves last-known/stale status if the desktop restarts or goes offline.

## 2. Local Daemon Changes (`scripts/office-service.mjs`, `server/office-production.ts`)
- Add an optional outbound publisher configured via `--publish <worker-origin>` / `OFFICE_PUBLISH_URL` and `OFFICE_PUBLISH_TOKEN` (from env / `.env`, never hardcoded or logged).
- Whenever `createRecorder` commits a new `TraceFrame` (15s cadence) or `readStatus` produces a fresh snapshot, `POST <worker-origin>/api/ingest` with `Authorization: Bearer <token>` and `{ snapshot, frame }`.
- Local `127.0.0.1`, Mesh `100.96.0.1`, Mesh peer merging, local `recordings.sqlite3`, and `server/display-wake.ts` continue running unchanged.

## 3. Shared Schema Validator (`src/domain/`)
- Extract `validateSnapshot()` out of `server/office-api.ts` (which imports `node:net`, `node:child_process`, and `node:tls`) into a pure TypeScript module under `src/domain/` so both the Node production server and the Cloudflare Worker enforce the exact same strict allowlist (`ACTIVITIES`, `WARNINGS`, `p-<32hex>` participant IDs, and neutral display labels).

## 4. Cloudflare Worker + SQLite Durable Object (`wrangler.jsonc`, `worker/`)
- **Static Assets:** Serve the Vite production build (`dist/`) via the Workers `assets` binding.
- **Durable Object (`HermesBDState` with `new_sqlite_classes`):**
  - `POST /api/ingest`: verify bearer token via constant-time comparison (`crypto.subtle.timingSafeEqual`) against Wrangler secret `INGEST_TOKEN`; validate `snapshot` and `frame`; persist latest snapshot and append `frame` into `this.ctx.storage.sql` using the `states` + `samples` schema from `server/history.ts`, pruning rows beyond the retention window (e.g. 24h–7d).
  - `GET /api/office`: return the latest stored `OfficeSnapshot`; if the last ingest is older than `TRACE_HOLD_MS` (~35–45s), return `sourceHealth: 'unavailable'` or offline profiles instead of stale active claims.
  - `GET /api/office/history`: query `this.ctx.storage.sql` and return `parseTraceWindow(...)` for `?after=` and `?end=` queries.
  - Reject unsupported methods/paths with `405` / `404` and enforce `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

## 5. Frontend Branding & Access Control
- Rebrand visible copy from `Office Hours` / `Hermes office` to **HermesBD** (`index.html`, `src/Experience.tsx`, and `"Local bridge..."` status wording in `src/lib/status.ts` for remote observer builds).
- Top-level `/?view=ambient` and `/?view=editor` already work over same-origin `/api/office*` requests (`src/lib/office-read.ts`). Keep `embedded` iframe auto-demo behavior unless an explicit opt-in embed flag is added later.
- **Access modes:**
  - *Public showcase:* leave `GET /` and `GET /api/office*` open read-only (only coarse telemetry — `"Hermes"`, `"Laptop"`, `"Session ..."`, `"Working"` — is ever published; never prompts, titles, or file paths).
  - *Invited observers only:* place **Cloudflare Access** in front of the Worker hostname (with `/api/ingest` authenticated via `INGEST_TOKEN` or service token).
