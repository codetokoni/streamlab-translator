// StreamLab Translator — Claude batch translation client
// One transcript phrase → one Claude API call → 15 translations back.
// This is critical for cost: batching cuts API costs ~10x vs sequential calls.

import Anthropic from '@anthropic-ai/sdk';
import { TARGET_LANGS, TRANSLATE_CODES, LANG_BY_CODE } from './languages.js';
import { logger } from './logger.js';

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

// Build the system prompt once
const SYSTEM_PROMPT = `You are a real-time live-broadcast translator for a Christian ministry streaming platform (Healing School Network).

Your job: given an English sentence from live speech, produce fluent, natural translations into ${TRANSLATE_CODES.length} target languages simultaneously.

Rules:
- Translations must sound natural to a native speaker, NOT literal word-for-word.
- Preserve the speaker's tone: warm, pastoral, conversational — or urgent/celebratory when appropriate.
- For religious/biblical terms, use the standard translation in each language's most widely-used Bible version.
- For Yoruba, Igbo, and Hausa: use the natural Nigerian usage, not overly formal book language.
- Keep translations concise — caption bar is narrow. Prefer ~same length as the English source.
- Do NOT add explanations, notes, or anything outside the JSON.
- If the input is clearly noise, background speech, or not a meaningful sentence, return empty strings "" for all languages.

Output a single JSON object with exactly these keys: ${TRANSLATE_CODES.map(c => `"${c}"`).join(', ')}.
No markdown, no prose, no code fences. Just the raw JSON object.`;

// Keep a rolling context of recent transcripts for translation coherence
class ContextBuffer {
  constructor(maxItems = 4) {
    this.items = [];
    this.maxItems = maxItems;
  }
  add(text) {
    this.items.push(text);
    if (this.items.length > this.maxItems) this.items.shift();
  }
  recent() {
    return this.items.slice(0, -1); // exclude the current one
  }
}

export class BatchTranslator {
  constructor({ streamKey }) {
    this.streamKey = streamKey;
    this.context = new ContextBuffer();
    this.inFlight = 0;
    this.maxConcurrent = 3; // don't overwhelm Claude
    this.stats = {
      totalTranslations: 0,
      totalTokensIn: 0,
      totalTokensOut: 0,
      errors: 0,
    };
  }

  async translate(englishText, onResult) {
    englishText = (englishText || '').trim();
    if (!englishText || englishText.length < 2) return;

    // Back-pressure: if we're already running 3 translations, skip this one
    // (Deepgram will send a more recent one soon anyway — real-time trumps completeness)
    if (this.inFlight >= this.maxConcurrent) {
      logger.warn({ englishText }, 'translator backpressure — skipping');
      return;
    }

    this.context.add(englishText);
    this.inFlight++;
    const startTime = Date.now();

    try {
      const contextLines = this.context.recent();
      const contextBlock = contextLines.length
        ? `Recent context (for coherence only, don't translate these):\n${contextLines.map(l => `- ${l}`).join('\n')}\n\n`
        : '';

      const userMessage = `${contextBlock}Translate this current sentence into all ${TRANSLATE_CODES.length} target languages:\n\n"${englishText}"`;

      const response = await anthropic.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 2000,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userMessage }],
      });

      const elapsed = Date.now() - startTime;
      this.stats.totalTokensIn  += response.usage?.input_tokens  || 0;
      this.stats.totalTokensOut += response.usage?.output_tokens || 0;

      // Parse JSON from response
      const text = response.content[0]?.text || '';
      let parsed = null;
      try {
        // Strip any stray markdown fences just in case
        const clean = text.replace(/^```(?:json)?|```$/gm, '').trim();
        parsed = JSON.parse(clean);
      } catch (err) {
        logger.error({ text, err: err.message }, 'translator: JSON parse failed');
        this.stats.errors++;
        return;
      }

      // Assemble results and emit one caption per language (including English as-is)
      const captions = {
        en: englishText,
        ...parsed,
      };

      this.stats.totalTranslations++;
      logger.info({
        ms: elapsed,
        words: englishText.split(/\s+/).length,
        tokensIn: response.usage?.input_tokens,
        tokensOut: response.usage?.output_tokens,
      }, `translated: "${englishText.slice(0, 60)}${englishText.length > 60 ? '…' : ''}"`);

      // Emit to each language subscriber
      for (const [code, translatedText] of Object.entries(captions)) {
        if (typeof translatedText !== 'string') continue;
        const clean = translatedText.trim();
        if (!clean) continue;
        onResult(code, clean);
      }

    } catch (err) {
      this.stats.errors++;
      logger.error({ err: err.message, status: err.status }, 'translator API error');
    } finally {
      this.inFlight--;
    }
  }

  getStats() {
    return {
      ...this.stats,
      // Rough cost estimate — Haiku 4.5 pricing
      estimatedCostUSD: (this.stats.totalTokensIn * 1.00 + this.stats.totalTokensOut * 5.00) / 1_000_000,
    };
  }
}
