// StreamLab Translator — Language definitions
// Source language is always English (what Deepgram transcribes from).
// Target languages are what Claude translates INTO.

export const SOURCE_LANG = { code: 'en', name: 'English', flag: '🇬🇧' };

export const TARGET_LANGS = [
  { code: 'en', name: 'English',    flag: '🇬🇧', nativeName: 'English'  },
  { code: 'es', name: 'Spanish',    flag: '🇪🇸', nativeName: 'Español'  },
  { code: 'fr', name: 'French',     flag: '🇫🇷', nativeName: 'Français' },
  { code: 'pt', name: 'Portuguese', flag: '🇵🇹', nativeName: 'Português'},
  { code: 'de', name: 'German',     flag: '🇩🇪', nativeName: 'Deutsch'  },
  { code: 'it', name: 'Italian',    flag: '🇮🇹', nativeName: 'Italiano' },
  { code: 'ru', name: 'Russian',    flag: '🇷🇺', nativeName: 'Русский'  },
  { code: 'ar', name: 'Arabic',     flag: '🇸🇦', nativeName: 'العربية', rtl: true },
  { code: 'zh', name: 'Mandarin',   flag: '🇨🇳', nativeName: '中文'     },
  { code: 'ja', name: 'Japanese',   flag: '🇯🇵', nativeName: '日本語'    },
  { code: 'ko', name: 'Korean',     flag: '🇰🇷', nativeName: '한국어'    },
  { code: 'hi', name: 'Hindi',      flag: '🇮🇳', nativeName: 'हिन्दी'    },
  { code: 'sw', name: 'Swahili',    flag: '🇰🇪', nativeName: 'Kiswahili'},
  { code: 'yo', name: 'Yoruba',     flag: '🇳🇬', nativeName: 'Yorùbá'   },
  { code: 'ig', name: 'Igbo',       flag: '🇳🇬', nativeName: 'Igbo'     },
  { code: 'ha', name: 'Hausa',      flag: '🇳🇬', nativeName: 'Hausa'    },
];

// Quick lookup
export const LANG_BY_CODE = Object.fromEntries(TARGET_LANGS.map(l => [l.code, l]));

// List of codes for batching (excludes source 'en' since it's already the input)
export const TRANSLATE_CODES = TARGET_LANGS.filter(l => l.code !== 'en').map(l => l.code);
