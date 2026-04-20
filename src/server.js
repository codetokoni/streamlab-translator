// StreamLab Translator — Main server
// - HTTP endpoints for controlling sessions (from StreamLab PHP)
// - WebSocket endpoint for viewers to receive live captions
// - Health + status endpoints

import 'dotenv/config';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import cors from '@fastify/cors';
import { logger } from './logger.js';
import { sessionManager } from './session.js';
import { TARGET_LANGS, LANG_BY_CODE } from './languages.js';
import swagger from '@fastify/swagger'
import swaggerUI from '@fastify/swagger-ui'
import { readFileSync } from 'node:fs'
import { load as yamlLoad } from 'js-yaml'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// ---- Config ----
const CONFIG = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  sharedSecret: process.env.STREAMLAB_SHARED_SECRET || '',
  amsHlsBase: (process.env.AMS_HLS_BASE || 'https://ingest.streamlab.cloud/LiveApp/streams').replace(/\/+$/, ''),
};

// ---- Validate required env on startup ----
const REQUIRED = ['DEEPGRAM_API_KEY', 'ANTHROPIC_API_KEY', 'STREAMLAB_SHARED_SECRET'];
for (const key of REQUIRED) {
  if (!process.env[key]) {
    console.error(`FATAL: missing required env var: ${key}`);
    process.exit(1);
  }
}

// ---- Fastify app ----
const app = Fastify({
  logger: false, // we use our own pino logger
  trustProxy: true,
});

await app.register(cors, { origin: true });
await app.register(websocket, {
  options: {
    maxPayload: 1024 * 64,
    clientTracking: true,
  },
})

// ---- Swagger UI at /docs ----
const __filename_docs = fileURLToPath(import.meta.url)
const __dirname_docs  = dirname(__filename_docs)
try {
  const specPath = resolve(__dirname_docs, '../docs/openapi.yaml')
  const openapiDoc = yamlLoad(readFileSync(specPath, 'utf8'))
  await app.register(swagger, { mode: 'static', specification: { document: openapiDoc } })
  await app.register(swaggerUI, { routePrefix: '/docs' })
  logger.info({ route: '/docs' }, 'swagger ui mounted')
} catch (err) {
  logger.warn({ err: err.message }, 'swagger ui not mounted (openapi.yaml missing?)')
}
;

// ---- Auth helper for protected endpoints ----
function requireSecret(req, reply) {
  const provided = req.headers['x-streamlab-secret'] || req.query?.secret;
  if (provided !== CONFIG.sharedSecret) {
    reply.code(401).send({ error: 'unauthorized' });
    return false;
  }
  return true;
}

// ============================================================
// Public endpoints
// ============================================================

app.get('/', async () => ({
  service: 'streamlab-translator',
  version: '1.0.0',
  uptime: process.uptime(),
  sessions: sessionManager.all().length,
  languages: TARGET_LANGS.map(l => ({ code: l.code, name: l.name, flag: l.flag })),
}));

app.get('/health', async () => ({
  status: 'ok',
  sessions: sessionManager.all().length,
  uptime: process.uptime(),
  memory: Math.round(process.memoryUsage().rss / 1024 / 1024) + 'MB',
}));

app.get('/languages', async () => ({
  languages: TARGET_LANGS.map(l => ({
    code: l.code,
    name: l.name,
    nativeName: l.nativeName,
    flag: l.flag,
    rtl: l.rtl || false,
  })),
}));

// ============================================================
// Protected control endpoints (called by StreamLab PHP cron)
// ============================================================

// Start a translation session for a stream going live
app.post('/sessions/start', async (req, reply) => {
  if (!requireSecret(req, reply)) return;

  const { streamKey, slug, hlsUrl: customHls } = req.body || {};
  if (!streamKey) return reply.code(400).send({ error: 'streamKey required' });

  // Default HLS URL derived from streamKey unless explicitly overridden
  const hlsUrl = customHls || `${CONFIG.amsHlsBase}/${streamKey}.m3u8`;

  const session = sessionManager.start({ streamKey, slug, hlsUrl });
  return { ok: true, session: session.snapshot() };
});

// Stop a translation session
app.post('/sessions/stop', async (req, reply) => {
  if (!requireSecret(req, reply)) return;
  const { streamKey } = req.body || {};
  if (!streamKey) return reply.code(400).send({ error: 'streamKey required' });
  const ok = sessionManager.stop(streamKey);
  return { ok };
});

// Full snapshot of all sessions (admin)
app.get('/sessions', async (req, reply) => {
  if (!requireSecret(req, reply)) return;
  return {
    sessions: sessionManager.all().map(s => s.snapshot()),
  };
});

// Single session status
app.get('/sessions/:streamKey', async (req, reply) => {
  const session = sessionManager.get(req.params.streamKey);
  if (!session) return reply.code(404).send({ error: 'session_not_found' });
  // This endpoint is public (read-only) so viewer pages can check if translation is live
  return {
    streamKey: session.streamKey,
    slug: session.slug,
    active: true,
    subscribers: session.totalSubscribers(),
    uptimeSec: Math.round((Date.now() - session.startedAt.getTime()) / 1000),
  };
});

// ============================================================
// WebSocket endpoint for viewers
// ============================================================
// URL: wss://translator.streamlab.cloud/captions?stream=HealingSchool&lang=yo

app.register(async function (scope) {
  scope.get('/captions', { websocket: true }, (socket, req) => {
    const streamKey = req.query.stream;
    const lang = req.query.lang;

    if (!streamKey || !lang) {
      try { socket.send(JSON.stringify({ type: 'error', error: 'stream and lang required' })); } catch (e) {}
      try { socket.close(1003, 'Missing params'); } catch (e) {}
      return;
    }

    if (!LANG_BY_CODE[lang]) {
      try { socket.send(JSON.stringify({ type: 'error', error: `unknown language: ${lang}` })); } catch (e) {}
      try { socket.close(1003, 'Unknown language'); } catch (e) {}
      return;
    }

    const session = sessionManager.get(streamKey);
    if (!session) {
      try {
        socket.send(JSON.stringify({
          type: 'no_session',
          message: 'Translation not active for this stream. Captions will appear when broadcast begins.',
        }));
      } catch (e) {}
      // Keep socket open — client can poll for session start
      // Close after 60s if no session appears
      setTimeout(() => {
        if (!sessionManager.get(streamKey)) {
          try { socket.close(1011, 'no_session'); } catch (e) {}
        }
      }, 60000);
      return;
    }

    // Ready — subscribe
    session.subscribe(lang, socket);
    try {
      socket.send(JSON.stringify({
        type: 'subscribed',
        lang,
        langName: LANG_BY_CODE[lang].nativeName,
        streamKey,
      }));
    } catch (e) {}

    // Client can send language change without reconnecting
    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'setLang' && LANG_BY_CODE[msg.lang]) {
          session.unsubscribe(lang, socket);
          session.subscribe(msg.lang, socket);
          socket.send(JSON.stringify({ type: 'subscribed', lang: msg.lang }));
        } else if (msg.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong' }));
        }
      } catch (e) {}
    });

    socket.on('close', () => {
      session.unsubscribe(lang, socket);
    });
  });
});

// ============================================================
// Graceful shutdown
// ============================================================
const shutdown = async (signal) => {
  logger.info({ signal }, 'shutting down');
  for (const session of sessionManager.all()) session.stop();
  try { await app.close(); } catch (e) {}
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ============================================================
// Start
// ============================================================
try {
  await app.listen({ port: CONFIG.port, host: CONFIG.host });
  logger.info({
    port: CONFIG.port,
    languages: TARGET_LANGS.length,
    amsHlsBase: CONFIG.amsHlsBase,
  }, '🎙 StreamLab Translator listening');
} catch (err) {
  logger.error({ err: err.message }, 'server failed to start');
  process.exit(1);
}
