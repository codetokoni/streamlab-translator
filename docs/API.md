# StreamLab Translator â€” API Reference

**Base URL:** `https://translator.streamlab.cloud`
**WebSocket URL:** `wss://translator.streamlab.cloud`
**Version:** 1.0.0
**Transport:** HTTP/1.1 + HTTP/2 (Fastify), JSON bodies, UTF-8.
**CORS:** `Access-Control-Allow-Origin: *` on every endpoint.

## 1. Authentication

| Class | Auth | Who calls it |
|---|---|---|
| Public | none | Viewers, health checks |
| Protected | `X-Streamlab-Secret` header (or `?secret=` query) must equal `STREAMLAB_SHARED_SECRET` | StreamLab PHP cron / admin |

Protected endpoints return `401 {"error":"unauthorized"}` on bad secret.

## 2. Public Endpoints

### GET /
Service info + language list.

### GET /health
`{ "status": "ok", "sessions": 0, "uptime": 123.4, "memory": "67MB" }`

### GET /languages
Full list of 16 languages with `code, name, nativeName, flag, rtl`.
Codes: `en, es, fr, pt, de, it, ru, ar, zh, ja, ko, hi, sw, yo, ig, ha`. `ar` is RTL.

### GET /sessions/:streamKey
Public read-only status. 404 with `{"error":"session_not_found"}` if no session.

## 3. Protected Endpoints

All require `X-Streamlab-Secret: <shared secret>`.

### POST /sessions/start
Body: `{ "streamKey": "HealingSchool", "slug": "healing-school", "hlsUrl": "..." }`
- `streamKey` required; `slug` and `hlsUrl` optional.
- `hlsUrl` defaults to `${AMS_HLS_BASE}/${streamKey}.m3u8`.
- Idempotent â€” returns the existing session if one is already running.
Response: `{ "ok": true, "session": SessionSnapshot }`.

### POST /sessions/stop
Body: `{ "streamKey": "HealingSchool" }` â†’ `{ "ok": true }`. Idempotent.

### GET /sessions
Full snapshot of every active session: `{ "sessions": SessionSnapshot[] }`.

## 4. WebSocket API

Connect: `wss://translator.streamlab.cloud/captions?stream=<key>&lang=<code>`
Both query params required. Public (no auth). Max payload 64 KB.

**Server â†’ client:**
- `{ "type":"subscribed", "lang":"yo", "langName":"YorÃ¹bÃ¡", "streamKey":"..." }`
- `{ "type":"caption", "lang":"yo", "text":"...", "ts": 1729382719103 }`
- `{ "type":"no_session", "message":"Translation not active..." }` (socket kept open 60s then 1011)
- `{ "type":"error", "error":"..." }` (server closes with 1003)

**Client â†’ server (optional):**
- `{ "type":"setLang", "lang":"es" }` â€” switch language without reconnecting
- `{ "type":"ping" }`

**Close codes:** `1003` bad params / unknown language; `1011` `no_session` expired.

## 5. Data Models

**SessionSnapshot**
```ts
{
  streamKey: string;
  slug?: string;
  hlsUrl: string;
  startedAt: string;          // ISO-8601
  uptimeSec: number;
  subscribers: { [code: string]: number };
  transcriber: object;        // Deepgram stats
  translator:  object;        // Claude stats
}
```

**PublicSessionStatus**
```ts
{ streamKey: string; slug?: string; active: true; subscribers: number; uptimeSec: number; }
```

**Error envelope:** `{ "error": "unauthorized" | "streamKey required" | "session_not_found" }`

## 6. Environment Variables

| Var | Required | Default | Purpose |
|---|---|---|---|
| `DEEPGRAM_API_KEY` | yes | â€” | Nova-3 STT |
| `ANTHROPIC_API_KEY` | yes | â€” | Claude Haiku translation |
| `STREAMLAB_SHARED_SECRET` | yes | â€” | Auth secret for protected endpoints |
| `AMS_HLS_BASE` | no | `https://ingest.streamlab.cloud/LiveApp/streams` | HLS base URL |
| `PORT` | no | `3000` | Listen port |
| `HOST` | no | `0.0.0.0` | Bind address |
| `LOG_LEVEL` | no | `info` | Pino level |
| `NODE_ENV` | no | `development` | Standard |

## 7. Interactive docs

- Live Swagger UI: https://translator.streamlab.cloud/docs
- Raw OpenAPI JSON: https://translator.streamlab.cloud/docs/json
- WebSocket schema: see [asyncapi.yaml](./asyncapi.yaml) â€” paste into https://studio.asyncapi.com/
- Postman: import [postman_collection.json](./postman_collection.json)