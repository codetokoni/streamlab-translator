// StreamLab Translator — Session orchestrator
// One session per active stream. Each session manages:
//   - LiveTranscriber (ffmpeg + Deepgram)
//   - BatchTranslator (Claude)
//   - Connected viewer WebSockets grouped by language

import { LiveTranscriber } from './transcriber.js';
import { BatchTranslator } from './translator.js';
import { TARGET_LANGS, LANG_BY_CODE } from './languages.js';
import { logger } from './logger.js';

export class TranslationSession {
  constructor({ streamKey, slug, hlsUrl }) {
    this.streamKey = streamKey;
    this.slug = slug;
    this.hlsUrl = hlsUrl;
    this.startedAt = new Date();
    this.lastActivityAt = Date.now();

    // Rolling buffer of last N captions per language (for late-joining viewers)
    this.captionHistory = new Map(); // lang -> [{text, ts}, ...]
    this.maxHistory = 10;

    // Subscribers: Map<lang, Set<WebSocket>>
    this.subscribers = new Map();
    for (const lang of TARGET_LANGS) this.subscribers.set(lang.code, new Set());

    this.translator = new BatchTranslator({ streamKey });

    this.transcriber = new LiveTranscriber({
      hlsUrl,
      onFinal: (text) => this._handleFinalTranscript(text),
      onInterim: (text) => { /* could stream interim to "English" subscribers */ },
      onError: (err) => logger.error({ err: err.message, streamKey }, 'session: transcriber error'),
    });
  }

  start() {
    logger.info({ streamKey: this.streamKey, slug: this.slug }, 'session: started');
    this.transcriber.start();
  }

  stop() {
    logger.info({ streamKey: this.streamKey }, 'session: stopping');
    this.transcriber.stop();
    // Close all viewer subscriptions
    for (const [lang, sockets] of this.subscribers) {
      for (const ws of sockets) {
        try { ws.close(1001, 'Stream ended'); } catch (e) {}
      }
      sockets.clear();
    }
  }

  subscribe(lang, ws) {
    if (!this.subscribers.has(lang)) this.subscribers.set(lang, new Set());
    this.subscribers.get(lang).add(ws);
    this.lastActivityAt = Date.now();

    // Send recent captions to catch up the new viewer
    const recent = this.captionHistory.get(lang) || [];
    for (const cap of recent.slice(-3)) {
      try {
        ws.send(JSON.stringify({ type: 'caption', lang, text: cap.text, ts: cap.ts, historical: true }));
      } catch (e) {}
    }

    logger.info({ streamKey: this.streamKey, lang, total: this.subscribers.get(lang).size },
      'session: subscriber joined');
  }

  unsubscribe(lang, ws) {
    const set = this.subscribers.get(lang);
    if (set) set.delete(ws);
  }

  totalSubscribers() {
    let n = 0;
    for (const set of this.subscribers.values()) n += set.size;
    return n;
  }

  async _handleFinalTranscript(text) {
    this.lastActivityAt = Date.now();

    await this.translator.translate(text, (langCode, translatedText) => {
      // Persist to history
      if (!this.captionHistory.has(langCode)) this.captionHistory.set(langCode, []);
      const hist = this.captionHistory.get(langCode);
      hist.push({ text: translatedText, ts: Date.now() });
      if (hist.length > this.maxHistory) hist.shift();

      // Broadcast to subscribers
      const sockets = this.subscribers.get(langCode);
      if (!sockets || sockets.size === 0) return;

      const payload = JSON.stringify({
        type: 'caption',
        lang: langCode,
        text: translatedText,
        ts: Date.now(),
      });

      let sent = 0;
      for (const ws of sockets) {
        try {
          if (ws.readyState === 1 /* OPEN */) {
            ws.send(payload);
            sent++;
          }
        } catch (e) {
          sockets.delete(ws);
        }
      }

      if (sent > 0) logger.debug({ lang: langCode, sent }, 'caption broadcast');
    });
  }

  snapshot() {
    return {
      streamKey: this.streamKey,
      slug: this.slug,
      hlsUrl: this.hlsUrl,
      startedAt: this.startedAt,
      uptimeSec: Math.round((Date.now() - this.startedAt.getTime()) / 1000),
      subscribers: Object.fromEntries(
        [...this.subscribers.entries()].map(([k, v]) => [k, v.size])
      ),
      transcriber: this.transcriber.getStats(),
      translator: this.translator.getStats(),
    };
  }
}

// ---- Session registry ----
class SessionManager {
  constructor() {
    this.sessions = new Map(); // streamKey -> TranslationSession
    this.idleCheckInterval = setInterval(() => this._reapIdle(), 60_000);
  }

  get(streamKey) {
    return this.sessions.get(streamKey);
  }

  start({ streamKey, slug, hlsUrl }) {
    if (this.sessions.has(streamKey)) {
      logger.warn({ streamKey }, 'session already exists — returning existing');
      return this.sessions.get(streamKey);
    }
    const session = new TranslationSession({ streamKey, slug, hlsUrl });
    session.start();
    this.sessions.set(streamKey, session);
    return session;
  }

  stop(streamKey) {
    const session = this.sessions.get(streamKey);
    if (!session) return false;
    session.stop();
    this.sessions.delete(streamKey);
    return true;
  }

  all() {
    return [...this.sessions.values()];
  }

  _reapIdle() {
    // Stop sessions with no activity for > 30 min AND no subscribers
    const now = Date.now();
    for (const [streamKey, session] of this.sessions) {
      const idleMin = (now - session.lastActivityAt) / 60_000;
      if (idleMin > 30 && session.totalSubscribers() === 0) {
        logger.info({ streamKey, idleMin }, 'reaping idle session');
        this.stop(streamKey);
      }
    }
  }
}

export const sessionManager = new SessionManager();
