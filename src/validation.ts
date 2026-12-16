/**
 * Validation of client requests (before any upstream work) and of model
 * output (before anything is returned or cached).
 */
import { BridgeError, ErrorCodes, InvalidModelOutputError } from './errors.ts';
import {
  type Language,
  type SourceLanguage,
  resolveSource,
  resolveTarget,
} from './languages.ts';
import { StrictJsonError, hasLoneSurrogate, isPlainObject, parseStrictJson } from './strict-json.ts';

export interface RequestLimits {
  maxSegments: number;
  maxSegmentChars: number;
  maxRequestChars: number;
}

export interface TranslateRequest {
  /** `from` exactly as the client sent it (echoed back; translate.js keys on it). */
  fromRaw: string;
  source: SourceLanguage;
  /** `to` exactly as the client sent it (echoed back). */
  toRaw: string;
  target: Language;
  texts: string[];
}

const invalid = (message: string): BridgeError =>
  new BridgeError(400, ErrorCodes.invalidRequest, message);

function decodeUtf8(body: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body);
  } catch {
    throw invalid('request body is not valid UTF-8');
  }
}

/** Media type without parameters, lower-cased. */
export function mediaType(contentType: string | undefined): string {
  return (contentType ?? '').split(';')[0]!.trim().toLowerCase();
}

interface RawFields {
  from: string | undefined;
  to: unknown;
  text: unknown;
}

function readForm(body: string): RawFields {
  const params = new URLSearchParams(body);
  const single = (name: string): string | undefined => {
    const all = params.getAll(name);
    if (all.length > 1) throw invalid(`field "${name}" must appear at most once`);
    return all[0];
  };
  return { from: single('from'), to: single('to'), text: single('text') };
}

function readJson(body: string): RawFields {
  let value;
  try {
    value = parseStrictJson(body);
  } catch (err) {
    throw invalid(err instanceof StrictJsonError ? 'request body is not valid JSON' : 'invalid request body');
  }
  if (!isPlainObject(value)) throw invalid('request body must be a JSON object');
  const from = value['from'];
  if (from !== undefined && typeof from !== 'string') throw invalid('field "from" must be a string');
  return { from, to: value['to'], text: value['text'] };
}

function parseTexts(text: unknown): unknown {
  // translate.js sends `text` as a JSON-encoded array string. JSON clients
  // may send the array itself; both mean the same thing.
  if (typeof text === 'string') {
    try {
      return parseStrictJson(text);
    } catch {
      throw invalid('field "text" must be a JSON array of strings');
    }
  }
  return text;
}

export function parseTranslateRequest(
  contentType: string | undefined,
  body: Buffer,
  limits: RequestLimits,
): TranslateRequest {
  const type = mediaType(contentType);
  const decoded = decodeUtf8(body);
  let fields: RawFields;
  if (type === 'application/x-www-form-urlencoded') fields = readForm(decoded);
  else if (type === 'application/json') fields = readJson(decoded);
  else {
    throw new BridgeError(
      415,
      ErrorCodes.unsupportedMediaType,
      'use application/x-www-form-urlencoded or application/json',
    );
  }

  if (typeof fields.to !== 'string' || fields.to.trim() === '') {
    throw invalid('field "to" (target language) is required');
  }
  const target = resolveTarget(fields.to);
  if (!target) {
    throw new BridgeError(400, ErrorCodes.unsupportedLanguage, 'unsupported target language');
  }
  const source = resolveSource(fields.from);
  if (!source) {
    throw new BridgeError(400, ErrorCodes.unsupportedLanguage, 'unsupported source language');
  }
  if (source.kind === 'fixed' && source.language.id === target.id) {
    throw invalid('source and target language are the same');
  }

  if (fields.text === undefined) throw invalid('field "text" is required');
  const texts = parseTexts(fields.text);
  if (!Array.isArray(texts)) throw invalid('field "text" must be a JSON array of strings');
  if (texts.length === 0) throw invalid('field "text" must contain at least one string');
  if (texts.length > limits.maxSegments) {
    throw new BridgeError(413, ErrorCodes.payloadTooLarge, `at most ${limits.maxSegments} strings per request`);
  }
  let total = 0;
  for (const t of texts) {
    if (typeof t !== 'string') throw invalid('field "text" must contain only strings');
    if (hasLoneSurrogate(t)) throw invalid('text contains invalid unicode');
    if (t.length > limits.maxSegmentChars) {
      throw new BridgeError(
        413,
        ErrorCodes.payloadTooLarge,
        `each string must be at most ${limits.maxSegmentChars} characters`,
      );
    }
    total += t.length;
  }
  if (total > limits.maxRequestChars) {
    throw new BridgeError(
      413,
      ErrorCodes.payloadTooLarge,
      `request text must be at most ${limits.maxRequestChars} characters in total`,
    );
  }
  return {
    fromRaw: fields.from ?? 'auto',
    source,
    toRaw: fields.to,
    target,
    texts: texts as string[],
  };
}

// ---------------------------------------------------------------------------
// Model output validation
// ---------------------------------------------------------------------------

export interface Segment {
  id: string;
  text: string;
}

/**
 * Tokens that must survive translation unchanged, as a multiset:
 * {name}, {{name}}, ${name}, printf-style %s / %1$s / %d, and http(s) URLs.
 */
const PROTECTED_TOKEN =
  /\$\{[^{}\s]{1,64}\}|\{\{[^{}\s]{1,64}\}\}|\{[A-Za-z0-9_.-]{1,64}\}|%(?:\d+\$)?[sdif]|https?:\/\/[^\s"'<>]+[^\s"'<>.,;:!?)\]}]/g;

export function protectedTokens(text: string): string[] {
  return (text.match(PROTECTED_TOKEN) ?? []).sort();
}

function sameMultiset(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The one documented normalization: if the *entire* reply is a single
 * Markdown code fence (``` or ```json), its body is used. Nothing else is
 * stripped or searched for; any other surrounding text is rejected.
 */
const WHOLE_FENCE = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/;

export function unwrapFence(content: string): string {
  const trimmed = content.trim();
  const m = WHOLE_FENCE.exec(trimmed);
  return m ? m[1]! : trimmed;
}

/** Output length bound per segment: generous, but blocks runaway output. */
export function maxOutputChars(sourceText: string): number {
  return sourceText.length * 4 + 256;
}

/**
 * Validate one model reply against the batch it answers. Returns
 * translations keyed by id. Throws InvalidModelOutputError otherwise.
 */
export function validateModelOutput(
  content: string,
  finishReason: string | null | undefined,
  segments: readonly Segment[],
): Map<string, string> {
  if (finishReason === 'length') throw new InvalidModelOutputError('output truncated by token limit', true);
  if (finishReason !== 'stop') throw new InvalidModelOutputError('unexpected finish reason');

  let parsed;
  try {
    parsed = parseStrictJson(unwrapFence(content));
  } catch (err) {
    throw new InvalidModelOutputError(err instanceof StrictJsonError ? 'not strict JSON' : 'unparseable');
  }
  if (!isPlainObject(parsed)) throw new InvalidModelOutputError('top level is not an object');
  const keys = Object.keys(parsed);
  if (keys.length !== 1 || keys[0] !== 'translations') {
    throw new InvalidModelOutputError('top level must contain only "translations"');
  }
  const list = parsed['translations'];
  if (!Array.isArray(list)) throw new InvalidModelOutputError('"translations" is not an array');
  if (list.length !== segments.length) throw new InvalidModelOutputError('wrong number of translations');

  const expected = new Map(segments.map((s) => [s.id, s.text]));
  const out = new Map<string, string>();
  for (const item of list) {
    if (!isPlainObject(item)) throw new InvalidModelOutputError('translation entry is not an object');
    const itemKeys = Object.keys(item).sort();
    if (itemKeys.length !== 2 || itemKeys[0] !== 'id' || itemKeys[1] !== 'text') {
      throw new InvalidModelOutputError('translation entry must have exactly "id" and "text"');
    }
    const id = item['id'];
    const text = item['text'];
    if (typeof id !== 'string' || typeof text !== 'string') {
      throw new InvalidModelOutputError('translation id and text must be strings');
    }
    const source = expected.get(id);
    if (source === undefined) throw new InvalidModelOutputError('unexpected id');
    if (out.has(id)) throw new InvalidModelOutputError('duplicate id');
    if (text.length > maxOutputChars(source)) throw new InvalidModelOutputError('translation too long');
    if (source.trim() !== '' && text.trim() === '') throw new InvalidModelOutputError('empty translation');
    if (!sameMultiset(protectedTokens(source), protectedTokens(text))) {
      throw new InvalidModelOutputError('placeholder or URL not preserved');
    }
    out.set(id, text);
  }
  if (out.size !== segments.length) throw new InvalidModelOutputError('missing id');
  return out;
}
