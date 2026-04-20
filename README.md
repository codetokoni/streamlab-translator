# StreamLab Translator

Real-time multilingual caption service for [StreamLab AI](https://streamlab.cloud).

Pulls live audio from Ant Media Server, transcribes with Deepgram, translates to 16 languages in parallel using Claude Haiku, and broadcasts captions over WebSocket.

## Architecture

```
StreamLab PHP (cron) ──POST /sessions/start──► Translator Service ──ffmpeg──► AMS HLS
                                                      │                           │
                                                      ▼                           ▼
                                                Deepgram (STT)            Raw PCM audio
                                                      │
                                                      ▼
                                           Claude Haiku (translate)
                                                      │
                                                      ▼
                              WebSocket broadcast per language → /watch/<slug> viewers
```

## 16 Languages

English, Spanish, French, Portuguese, German, Italian, Russian, Arabic, Mandarin, Japanese, Korean, Hindi, Swahili, Yoruba, Igbo, Hausa.

## API

### Public

- `GET /` — service info + language list
- `GET /health` — healthcheck (used by Railway)
- `GET /languages` — list of supported languages with flags + native names
- `GET /sessions/:streamKey` — check if translation is active for a stream (read-only)

### WebSocket (viewer)

```
wss://translator.streamlab.cloud/captions?stream=HealingSchool&lang=yo
```

Messages from server:
```json
{"type":"subscribed","lang":"yo","langName":"Yorùbá","streamKey":"HealingSchool"}
{"type":"caption","lang":"yo","text":"Oro Olorun ti wa nibi","ts":1729382719103}
{"type":"no_session","message":"Translation not active for this stream."}
```

Messages from client (optional):
```json
{"type":"setLang","lang":"es"}
{"type":"ping"}
```

### Protected (requires `X-Streamlab-Secret` header)

- `POST /sessions/start` body: `{streamKey, slug, hlsUrl?}`
- `POST /sessions/stop` body: `{streamKey}`
- `GET /sessions` — all active sessions with full stats

## Deployment to Railway

### 1. Create project
```
railway login
railway init
```

### 2. Set env vars in Railway Dashboard
Copy from `.env.example`:
- `DEEPGRAM_API_KEY`
- `ANTHROPIC_API_KEY`
- `STREAMLAB_SHARED_SECRET` (must match StreamLab's PHP .env)
- `AMS_HLS_BASE` (defaults to https://ingest.streamlab.cloud/LiveApp/streams)

### 3. Deploy
Railway auto-detects the Dockerfile. Push to the linked branch and it will build + deploy.

### 4. Add custom domain
In Railway: Settings → Networking → Custom Domain → `translator.streamlab.cloud`. Then in Cloudflare add a CNAME record pointing to the Railway domain.

### 5. Verify
```
curl https://translator.streamlab.cloud/health
```

## Local development

```
cp .env.example .env
# edit .env with your real keys
npm install
npm run dev
```

## Cost per 2-hour broadcast

- **Deepgram**: ~$0.50 (nova-3 @ $0.0043/min)
- **Claude Haiku**: ~$1.50 (batched 15-language translation)
- **Railway**: ~free (within $5 credit)

Total: **~$2 per 2hr service**.

## License

Proprietary — part of StreamLab AI platform. Contact StreamLab for licensing.
