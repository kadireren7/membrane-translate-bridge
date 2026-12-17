/**
 * Configuration from environment variables. Validation fails closed: any
 * missing secret, missing model, unsafe address or out-of-range limit is a
 * startup error. Nothing here ever invents a default model ID.
 */
import { isIP } from 'node:net';

export interface BridgeConfig {
  host: string;
  port: number;
  membraneBaseUrl: string;
  model: string;
  apiKey: string;
  allowedOrigins: readonly string[];
  maxConcurrency: number;
  maxQueue: number;
  requestTimeoutMs: number;
  queueTimeoutMs: number;
  upstreamTimeoutMs: number;
  drainPollMs: number;
  maxBodyBytes: number;
  maxSegments: number;
  maxSegmentChars: number;
  maxRequestChars: number;
  batchMaxSegments: number;
  batchMaxInputTokens: number;
  maxOutputTokens: number;
  maxUpstreamResponseBytes: number;
  maxRetries: number;
  cacheEnabled: boolean;
  cacheMaxEntries: number;
  cacheMaxBytes: number;
  cacheTtlMs: number;
  logFormat: 'text' | 'json';
  /**
   * 'auto': use MEMBRANE's grammar-enforced JSON output when it advertises it
   * (v1.3+). Default 'off': in the only measurement (Qwen2.5-1.5B, CPU) it
   * was ~35% slower and changed no structural outcome; strict validation
   * runs either way.
   */
  structuredOutput: 'auto' | 'off';
  /** Optional MEMBRANE client key (`membrane profile add-client`); selects a workload profile. */
  membraneApiKey: string | undefined;
}

export class ConfigError extends Error {
  readonly problems: readonly string[];
  constructor(problems: string[]) {
    super(`invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** Minimum API key length (characters). keygen produces 43. */
export const MIN_API_KEY_LENGTH = 32;

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  if (LOOPBACK_HOSTNAMES.has(h)) return true;
  // Any 127.0.0.0/8 address is loopback.
  return isIP(h) === 4 && h.startsWith('127.');
}

interface IntSpec {
  env: string;
  def: number;
  min: number;
  max: number;
}

const INT_SPECS = {
  port: { env: 'BRIDGE_PORT', def: 8643, min: 1, max: 65535 },
  maxConcurrency: { env: 'BRIDGE_MAX_CONCURRENCY', def: 2, min: 1, max: 8 },
  maxQueue: { env: 'BRIDGE_MAX_QUEUE', def: 16, min: 1, max: 1024 },
  requestTimeoutMs: { env: 'BRIDGE_REQUEST_TIMEOUT_MS', def: 60_000, min: 1_000, max: 600_000 },
  queueTimeoutMs: { env: 'BRIDGE_QUEUE_TIMEOUT_MS', def: 30_000, min: 100, max: 600_000 },
  upstreamTimeoutMs: { env: 'BRIDGE_UPSTREAM_TIMEOUT_MS', def: 45_000, min: 1_000, max: 600_000 },
  drainPollMs: { env: 'BRIDGE_DRAIN_POLL_MS', def: 1_000, min: 100, max: 60_000 },
  maxBodyBytes: { env: 'BRIDGE_MAX_BODY_BYTES', def: 1_048_576, min: 1_024, max: 16_777_216 },
  maxSegments: { env: 'BRIDGE_MAX_SEGMENTS', def: 500, min: 1, max: 10_000 },
  maxSegmentChars: { env: 'BRIDGE_MAX_SEGMENT_CHARS', def: 2_000, min: 1, max: 100_000 },
  maxRequestChars: { env: 'BRIDGE_MAX_REQUEST_CHARS', def: 50_000, min: 1, max: 4_000_000 },
  batchMaxSegments: { env: 'BRIDGE_BATCH_MAX_SEGMENTS', def: 24, min: 1, max: 500 },
  batchMaxInputTokens: { env: 'BRIDGE_BATCH_MAX_INPUT_TOKENS', def: 1_200, min: 64, max: 100_000 },
  maxOutputTokens: { env: 'BRIDGE_MAX_OUTPUT_TOKENS', def: 2_048, min: 64, max: 32_768 },
  maxUpstreamResponseBytes: { env: 'BRIDGE_MAX_UPSTREAM_RESPONSE_BYTES', def: 1_048_576, min: 4_096, max: 16_777_216 },
  maxRetries: { env: 'BRIDGE_MAX_RETRIES', def: 2, min: 0, max: 5 },
  cacheMaxEntries: { env: 'BRIDGE_CACHE_MAX_ENTRIES', def: 5_000, min: 1, max: 1_000_000 },
  cacheMaxBytes: { env: 'BRIDGE_CACHE_MAX_BYTES', def: 16_777_216, min: 1_024, max: 1_073_741_824 },
  cacheTtlMs: { env: 'BRIDGE_CACHE_TTL_MS', def: 3_600_000, min: 1_000, max: 604_800_000 },
} satisfies Record<string, IntSpec>;

type Env = Record<string, string | undefined>;

function readInt(env: Env, spec: IntSpec, problems: string[]): number {
  const raw = env[spec.env];
  if (raw === undefined || raw.trim() === '') return spec.def;
  if (!/^\d+$/.test(raw.trim())) {
    problems.push(`${spec.env} must be a whole number between ${spec.min} and ${spec.max}`);
    return spec.def;
  }
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < spec.min || n > spec.max) {
    problems.push(`${spec.env} must be between ${spec.min} and ${spec.max}`);
    return spec.def;
  }
  return n;
}

function readBool(env: Env, name: string, def: boolean, problems: string[]): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return def;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  problems.push(`${name} must be true or false`);
  return def;
}

/** Parse and validate an exact-match origin like "http://127.0.0.1:8080". */
export function validateOrigin(origin: string): string | undefined {
  if (origin === '*' || origin.toLowerCase() === 'null') return undefined;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username || url.password || url.search || url.hash) return undefined;
  if (url.pathname !== '/' ) return undefined;
  // Origins are compared exactly as browsers serialize them.
  if (url.origin !== origin) return undefined;
  return url.origin;
}

function validateUpstream(raw: string | undefined, problems: string[]): string {
  if (raw === undefined || raw.trim() === '') {
    problems.push('MEMBRANE_BASE_URL is required (for example http://127.0.0.1:8642/v1)');
    return '';
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    problems.push('MEMBRANE_BASE_URL is not a valid URL');
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    problems.push('MEMBRANE_BASE_URL must use http or https');
  }
  if (url.username || url.password) problems.push('MEMBRANE_BASE_URL must not contain credentials');
  if (url.search || url.hash) problems.push('MEMBRANE_BASE_URL must not contain a query or fragment');
  if (!isLoopbackHost(url.hostname)) {
    problems.push('MEMBRANE_BASE_URL must point to a loopback address (127.0.0.1, ::1 or localhost)');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/v1')) problems.push('MEMBRANE_BASE_URL must end with /v1');
  return `${url.protocol}//${url.host}${path}`;
}

export function loadConfig(env: Env = process.env): BridgeConfig {
  const problems: string[] = [];

  const host = (env.BRIDGE_HOST ?? '127.0.0.1').trim();
  if (!isLoopbackHost(host)) {
    problems.push(
      'BRIDGE_HOST must be a loopback address (127.0.0.1, ::1 or localhost); remote binding is not supported by this prototype',
    );
  }

  const ints = Object.fromEntries(
    Object.entries(INT_SPECS).map(([k, spec]) => [k, readInt(env, spec, problems)]),
  ) as Record<keyof typeof INT_SPECS, number>;

  // Unset sub-timeouts default to at most the overall request timeout.
  if (!env.BRIDGE_QUEUE_TIMEOUT_MS?.trim()) ints.queueTimeoutMs = Math.min(ints.queueTimeoutMs, ints.requestTimeoutMs);
  if (!env.BRIDGE_UPSTREAM_TIMEOUT_MS?.trim()) {
    ints.upstreamTimeoutMs = Math.min(ints.upstreamTimeoutMs, ints.requestTimeoutMs);
  }

  const membraneBaseUrl = validateUpstream(env.MEMBRANE_BASE_URL, problems);

  const model = (env.MEMBRANE_MODEL ?? '').trim();
  if (model === '') {
    problems.push('MEMBRANE_MODEL is required: set it to a model name shown by `membrane model list`');
  } else if (model.length > 256 || /[\u0000-\u001f\u007f]/.test(model)) {
    problems.push('MEMBRANE_MODEL contains invalid characters or is too long');
  }

  const apiKey = env.BRIDGE_API_KEY ?? '';
  if (apiKey === '') {
    problems.push('BRIDGE_API_KEY is required: generate one with `membrane-translate-bridge keygen`');
  } else if (apiKey.length < MIN_API_KEY_LENGTH || !/^[\x21-\x7e]+$/.test(apiKey)) {
    problems.push(
      `BRIDGE_API_KEY must be at least ${MIN_API_KEY_LENGTH} printable ASCII characters without spaces`,
    );
  }

  const allowedOrigins: string[] = [];
  const rawOrigins = (env.BRIDGE_ALLOWED_ORIGINS ?? '').trim();
  if (rawOrigins !== '') {
    for (const part of rawOrigins.split(',')) {
      const candidate = part.trim();
      if (candidate === '') continue;
      const origin = validateOrigin(candidate);
      if (origin === undefined) {
        problems.push(
          `BRIDGE_ALLOWED_ORIGINS entry "${candidate.slice(0, 80)}" is not an exact origin like http://127.0.0.1:8080 (no wildcard, no null, no path)`,
        );
      } else if (!allowedOrigins.includes(origin)) {
        allowedOrigins.push(origin);
      }
    }
  }

  const cacheEnabled = readBool(env, 'BRIDGE_CACHE_ENABLED', true, problems);

  const structuredRaw = (env.BRIDGE_STRUCTURED_OUTPUT ?? 'off').trim().toLowerCase();
  if (structuredRaw !== 'auto' && structuredRaw !== 'off') {
    problems.push('BRIDGE_STRUCTURED_OUTPUT must be auto or off');
  }

  const membraneKeyRaw = env.MEMBRANE_API_KEY ?? '';
  let membraneApiKey: string | undefined;
  if (membraneKeyRaw !== '') {
    if (membraneKeyRaw.length < 16 || membraneKeyRaw.length > 512 || !/^[\x21-\x7e]+$/.test(membraneKeyRaw)) {
      problems.push('MEMBRANE_API_KEY must be 16-512 printable ASCII characters without spaces (from `membrane profile add-client`)');
    } else if (membraneKeyRaw === apiKey) {
      problems.push('MEMBRANE_API_KEY must not be the same as BRIDGE_API_KEY: the browser-facing key is not a MEMBRANE credential');
    } else {
      membraneApiKey = membraneKeyRaw;
    }
  }

  const logFormatRaw = (env.BRIDGE_LOG_FORMAT ?? 'text').trim().toLowerCase();
  if (logFormatRaw !== 'text' && logFormatRaw !== 'json') {
    problems.push('BRIDGE_LOG_FORMAT must be text or json');
  }

  if (ints.batchMaxSegments > ints.maxSegments) {
    problems.push('BRIDGE_BATCH_MAX_SEGMENTS must not exceed BRIDGE_MAX_SEGMENTS');
  }
  if (ints.maxSegmentChars > ints.maxRequestChars) {
    problems.push('BRIDGE_MAX_SEGMENT_CHARS must not exceed BRIDGE_MAX_REQUEST_CHARS');
  }
  if (ints.upstreamTimeoutMs > ints.requestTimeoutMs) {
    problems.push('BRIDGE_UPSTREAM_TIMEOUT_MS must not exceed BRIDGE_REQUEST_TIMEOUT_MS');
  }
  if (ints.queueTimeoutMs > ints.requestTimeoutMs) {
    problems.push('BRIDGE_QUEUE_TIMEOUT_MS must not exceed BRIDGE_REQUEST_TIMEOUT_MS');
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    host,
    membraneBaseUrl,
    model,
    apiKey,
    allowedOrigins,
    cacheEnabled,
    logFormat: logFormatRaw as 'text' | 'json',
    structuredOutput: structuredRaw as 'auto' | 'off',
    membraneApiKey,
    ...ints,
  };
}

/** A config summary that is safe to print: never includes the API key. */
export function describeConfig(config: BridgeConfig): Record<string, unknown> {
  const { apiKey: _omitted, membraneApiKey, ...rest } = config;
  return { ...rest, apiKey: '(set, hidden)', membraneApiKey: membraneApiKey ? '(set, hidden)' : '(not set)' };
}
