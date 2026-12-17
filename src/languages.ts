/**
 * Explicit language table. IDs are the identifiers translate.js itself uses
 * (audited at xnx3/translate 93d61fe1, see docs/upstream-contracts.md).
 * Only the fixed English `prompt` names below are ever placed in a prompt;
 * client-supplied language strings never are.
 */
export interface Language {
  /** translate.js language id, e.g. "chinese_simplified". */
  readonly id: string;
  /** English name used in the model instruction. */
  readonly prompt: string;
  /** Display name returned by /language.json. */
  readonly name: string;
  /** Lower-case aliases accepted from clients (ISO codes, common names). */
  readonly aliases: readonly string[];
}

const TABLE: readonly Language[] = [
  { id: 'english', prompt: 'English', name: 'English', aliases: ['en', 'en-us', 'en-gb', 'eng'] },
  { id: 'chinese_simplified', prompt: 'Simplified Chinese', name: '简体中文', aliases: ['zh', 'zh-cn', 'zh-hans', 'zh-chs'] },
  { id: 'chinese_traditional', prompt: 'Traditional Chinese', name: '繁體中文', aliases: ['zh-tw', 'zh-hk', 'zh-hant', 'zh-cht'] },
  { id: 'japanese', prompt: 'Japanese', name: '日本語', aliases: ['ja', 'jp'] },
  { id: 'korean', prompt: 'Korean', name: '한국어', aliases: ['ko', 'kr'] },
  { id: 'french', prompt: 'French', name: 'Français', aliases: ['fr'] },
  { id: 'deutsch', prompt: 'German', name: 'Deutsch', aliases: ['de', 'german'] },
  { id: 'spanish', prompt: 'Spanish', name: 'Español', aliases: ['es'] },
  { id: 'portuguese', prompt: 'Portuguese', name: 'Português', aliases: ['pt', 'pt-br', 'pt-pt'] },
  { id: 'italian', prompt: 'Italian', name: 'Italiano', aliases: ['it'] },
  { id: 'dutch', prompt: 'Dutch', name: 'Nederlands', aliases: ['nl'] },
  { id: 'russian', prompt: 'Russian', name: 'Русский', aliases: ['ru'] },
  { id: 'ukrainian', prompt: 'Ukrainian', name: 'Українська', aliases: ['uk'] },
  { id: 'polish', prompt: 'Polish', name: 'Polski', aliases: ['pl'] },
  { id: 'czech', prompt: 'Czech', name: 'Čeština', aliases: ['cs'] },
  { id: 'turkish', prompt: 'Turkish', name: 'Türkçe', aliases: ['tr'] },
  { id: 'greek', prompt: 'Greek', name: 'Ελληνικά', aliases: ['el'] },
  { id: 'arabic', prompt: 'Arabic', name: 'العربية', aliases: ['ar'] },
  { id: 'hebrew', prompt: 'Hebrew', name: 'עברית', aliases: ['he', 'iw'] },
  { id: 'persian', prompt: 'Persian', name: 'فارسی', aliases: ['fa'] },
  { id: 'hindi', prompt: 'Hindi', name: 'हिन्दी', aliases: ['hi'] },
  { id: 'bengali', prompt: 'Bengali', name: 'বাংলা', aliases: ['bn'] },
  { id: 'urdu', prompt: 'Urdu', name: 'اردو', aliases: ['ur'] },
  { id: 'thai', prompt: 'Thai', name: 'ไทย', aliases: ['th'] },
  { id: 'vietnamese', prompt: 'Vietnamese', name: 'Tiếng Việt', aliases: ['vi'] },
  { id: 'indonesian', prompt: 'Indonesian', name: 'Bahasa Indonesia', aliases: ['id', 'in'] },
  { id: 'malay', prompt: 'Malay', name: 'Bahasa Melayu', aliases: ['ms'] },
  { id: 'filipino', prompt: 'Filipino', name: 'Filipino', aliases: ['fil', 'tl'] },
  { id: 'swedish', prompt: 'Swedish', name: 'Svenska', aliases: ['sv'] },
  { id: 'danish', prompt: 'Danish', name: 'Dansk', aliases: ['da'] },
  { id: 'norwegian', prompt: 'Norwegian', name: 'Norsk', aliases: ['no', 'nb'] },
  { id: 'finnish', prompt: 'Finnish', name: 'Suomi', aliases: ['fi'] },
  { id: 'hungarian', prompt: 'Hungarian', name: 'Magyar', aliases: ['hu'] },
  { id: 'romanian', prompt: 'Romanian', name: 'Română', aliases: ['ro'] },
  { id: 'bulgarian', prompt: 'Bulgarian', name: 'Български', aliases: ['bg'] },
  { id: 'croatian', prompt: 'Croatian', name: 'Hrvatski', aliases: ['hr'] },
  { id: 'slovak', prompt: 'Slovak', name: 'Slovenčina', aliases: ['sk'] },
  { id: 'slovene', prompt: 'Slovenian', name: 'Slovenščina', aliases: ['sl', 'slovenian'] },
  { id: 'lithuanian', prompt: 'Lithuanian', name: 'Lietuvių', aliases: ['lt'] },
  { id: 'latvian', prompt: 'Latvian', name: 'Latviešu', aliases: ['lv'] },
  { id: 'estonian', prompt: 'Estonian', name: 'Eesti', aliases: ['et'] },
  { id: 'catalan', prompt: 'Catalan', name: 'Català', aliases: ['ca'] },
  { id: 'swahili', prompt: 'Swahili', name: 'Kiswahili', aliases: ['sw'] },
];

/**
 * Source-language values translate.js may send that do not name one language:
 * - "auto": explicit automatic detection.
 * - "romance": translate.js's client-side detector label for Latin-script
 *   text that is not identified as English (translate.js maps it to French
 *   for its Edge channel; we let the model identify the language instead).
 */
const AUTO_SOURCE_IDS = new Set(['auto', 'romance']);

const BY_KEY = new Map<string, Language>();
for (const lang of TABLE) {
  BY_KEY.set(lang.id, lang);
  for (const alias of lang.aliases) BY_KEY.set(alias, lang);
}

export const LANGUAGES: readonly Language[] = TABLE;

/** Maximum accepted length of a language identifier string. */
const MAX_LANGUAGE_ID_LENGTH = 32;

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

/** Resolve a target language. Returns undefined when unsupported. */
export function resolveTarget(value: string): Language | undefined {
  if (value.length === 0 || value.length > MAX_LANGUAGE_ID_LENGTH) return undefined;
  return BY_KEY.get(normalizeKey(value));
}

export type SourceLanguage = { kind: 'auto' } | { kind: 'fixed'; language: Language };

/**
 * Resolve a source language. Missing/empty, "auto" and translate.js's
 * "romance" detector label mean automatic detection by the model.
 */
export function resolveSource(value: string | undefined): SourceLanguage | undefined {
  if (value === undefined) return { kind: 'auto' };
  const key = normalizeKey(value);
  if (key.length === 0 || AUTO_SOURCE_IDS.has(key)) return { kind: 'auto' };
  if (value.length > MAX_LANGUAGE_ID_LENGTH) return undefined;
  const language = BY_KEY.get(key);
  return language ? { kind: 'fixed', language } : undefined;
}

/** Response list for POST /language.json (translate.js language selector). */
export function languageList(): Array<{ id: string; name: string }> {
  return TABLE.map((l) => ({ id: l.id, name: l.name }));
}
