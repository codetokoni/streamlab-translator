// StreamLab Translator — Deepgram live transcription
// ffmpeg pulls audio from AMS HLS → raw PCM → Deepgram WebSocket → English text.

import { createClient, LiveTranscriptionEvents } from '@deepgram/sdk';
import { spawn } from 'child_process';
import { logger } from './logger.js';

const deepgram = createClient(process.env.DEEPGRAM_API_KEY);

export class LiveTranscriber {
  constructor({ hlsUrl, onFinal, onInterim, onError }) {
    this.hlsUrl = hlsUrl;
    this.onFinal = onFinal;
    this.onInterim = onInterim;
    this.onError = onError;
    this.connection = null;
    this.ffmpeg = null;
    this.running = false;
    this.keepAliveTimer = null;
    this.stats = {
      finalTranscripts: 0,
      interimTranscripts: 0,
      audioBytes: 0,
      startedAt: null,
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.stats.startedAt = Date.now();

    logger.info({ hlsUrl: this.hlsUrl }, 'transcriber: starting');
    this._startDeepgram();
    this._startFFmpeg();
  }

  _startDeepgram() {
    this.connection = deepgram.listen.live({
      model: 'nova-3',
      language: 'en-US',
      encoding: 'linear16',
      sample_rate: 16000,
      channels: 1,
      interim_results: true,
      smart_format: true,
      punctuate: true,
      endpointing: 300,     // ms of silence before finalizing
      utterance_end_ms: 1000,
      vad_events: true,
      filler_words: false,
      numerals: true,
    });

    this.connection.on(LiveTranscriptionEvents.Open, () => {
      logger.info('deepgram: connected');
      // Keepalive ping every 10s so Deepgram doesn't drop idle connections
      this.keepAliveTimer = setInterval(() => {
        try { this.connection.keepAlive(); } catch (e) {}
      }, 10000);
    });

    this.connection.on(LiveTranscriptionEvents.Transcript, (data) => {
      const transcript = data.channel?.alternatives?.[0]?.transcript || '';
      if (!transcript) return;

      if (data.is_final) {
        this.stats.finalTranscripts++;
        logger.info({ t: transcript }, 'deepgram: final');
        this.onFinal?.(transcript);
      } else {
        this.stats.interimTranscripts++;
        this.onInterim?.(transcript);
      }
    });

    this.connection.on(LiveTranscriptionEvents.UtteranceEnd, () => {
      // Optional: could trigger a flush of pending captions
    });

    this.connection.on(LiveTranscriptionEvents.Close, () => {
      logger.warn('deepgram: connection closed');
      this._cleanupDeepgram();
      if (this.running) {
        // Auto-reconnect after 3s
        setTimeout(() => { if (this.running) this._startDeepgram(); }, 3000);
      }
    });

    this.connection.on(LiveTranscriptionEvents.Error, (err) => {
      logger.error({ err: err.message }, 'deepgram: error');
      this.onError?.(err);
    });
  }

  _startFFmpeg() {
    const args = [
      '-hide_banner',
      '-loglevel', 'warning',
      '-re',                      // read at native rate (for live streams)
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '5',
      '-i', this.hlsUrl,
      '-vn',                      // no video
      '-acodec', 'pcm_s16le',
      '-ar', '16000',             // 16kHz sample rate (Deepgram-optimal)
      '-ac', '1',                 // mono
      '-f', 's16le',              // raw PCM output
      'pipe:1',
    ];

    logger.info('ffmpeg: spawning');
    this.ffmpeg = spawn('ffmpeg', args);

    this.ffmpeg.stdout.on('data', (chunk) => {
      this.stats.audioBytes += chunk.length;
      if (this.connection && this.connection.getReadyState() === 1) {
        try { this.connection.send(chunk); } catch (e) {
          logger.warn({ err: e.message }, 'failed to send audio chunk');
        }
      }
    });

    this.ffmpeg.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) logger.debug({ ffmpeg: msg }, 'ffmpeg stderr');
    });

    this.ffmpeg.on('close', (code) => {
      logger.warn({ code }, 'ffmpeg: process exited');
      this.ffmpeg = null;
      if (this.running) {
        // Auto-restart ffmpeg after 3s (stream may have dropped briefly)
        setTimeout(() => { if (this.running) this._startFFmpeg(); }, 3000);
      }
    });

    this.ffmpeg.on('error', (err) => {
      logger.error({ err: err.message }, 'ffmpeg: spawn error');
    });
  }

  _cleanupDeepgram() {
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null; }
    try { this.connection?.finish(); } catch (e) {}
    this.connection = null;
  }

  stop() {
    this.running = false;
    logger.info('transcriber: stopping');
    this._cleanupDeepgram();
    if (this.ffmpeg) {
      try { this.ffmpeg.kill('SIGTERM'); } catch (e) {}
      this.ffmpeg = null;
    }
  }

  getStats() {
    const secs = this.stats.startedAt ? (Date.now() - this.stats.startedAt) / 1000 : 0;
    return {
      ...this.stats,
      uptimeSec: Math.round(secs),
      audioMinutes: (this.stats.audioBytes / (16000 * 2)) / 60, // 16kHz * 2 bytes/sample = bytes/sec
    };
  }
}
