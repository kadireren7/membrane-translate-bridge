/**
 * Minimal client for exactly three MEMBRANE endpoints:
 *   GET  {base}/models
 *   GET  {base}/status             (idle probe while draining)
 *   POST {base}/chat/completions   (non-streaming)
 *
 * The base URL and model come only from trusted startup configuration.
 * Redirects are never followed; response bodies are size-bounded; upstream
 * error bodies are reduced to their error code and never forwarded.
 */
import { BridgeError, ErrorCodes, isAbortError } from './errors.ts';
import { isPlainObject, parseStrictJson, type JsonValue } from './strict-json.ts';

export interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

export interface ChatResult {
  content: string;
  finishReason: string | null;
}

export interface MembraneClientOptions {
  baseUrl: string;
  maxResponseBytes: number;
  fetchImpl?: typeof fetch;
}

const MAX_RETRY_AFTER_SECONDS = 10;
const RETRYABLE_BUSY_CODES = new Set(['SERVER_BUSY', 'MODEL_SWITCH_BUSY', 'RESIDENCY_EXHAUSTED']);

async function readBounded(res: Response, limit: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel().catch(() => {});
    throw new BridgeError(502, ErrorCodes.upstreamError, 'upstream response too large');
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new BridgeError(502, ErrorCodes.upstreamError, 'upstream response too large');
    }
    chunks.push(value);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new BridgeError(502, ErrorCodes.upstreamError, 'upstream response is not valid UTF-8');
  }
}

function parseJsonBody(text: string): JsonValue {
  try {
    return parseStrictJson(text);
  } catch {
    throw new BridgeError(502, ErrorCodes.upstreamError, 'upstream returned malformed JSON');
  }
}

function upstreamErrorCode(text: string): string | undefined {
  try {
    const v = parseStrictJson(text);
    if (isPlainObject(v) && isPlainObject(v['error'])) {
      const code = v['error']['code'];
      if (typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code)) return code;
    }
  } catch {
    // ignore: the body is not used beyond its error code
  }
  return undefined;
}

function retryAfterSeconds(res: Response): number {
  const raw = res.headers.get('retry-after');
  const n = raw === null ? NaN : Number(raw);
  if (!Number.isFinite(n) || n < 0) return 1;
  return Math.min(Math.ceil(n), MAX_RETRY_AFTER_SECONDS);
}

function connectionError(err: unknown): BridgeError {
  const cause = (err as { cause?: { code?: string } }).cause;
  const code = cause?.code;
  const message =
    code === 'ECONNREFUSED'
      ? 'MEMBRANE is not reachable (connection refused); is `membrane serve` running?'
      : 'MEMBRANE is not reachable';
  return new BridgeError(503, ErrorCodes.upstreamUnavailable, message, { retryable: true, retryAfterSeconds: 2 });
}

export class MembraneClient {
  private readonly base: string;
  private readonly maxBytes: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: MembraneClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.maxBytes = opts.maxResponseBytes;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get baseUrl(): string {
    return this.base;
  }

  /** Registered model IDs from GET /v1/models. Never triggers inference. */
  async listModels(timeoutMs: number, signal?: AbortSignal): Promise<string[]> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}/models`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal: combined,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (isAbortError(err)) {
        throw new BridgeError(504, ErrorCodes.upstreamTimeout, 'MEMBRANE did not answer /v1/models in time');
      }
      throw connectionError(err);
    }
    const text = await readBounded(res, this.maxBytes);
    if (res.status !== 200) {
      throw new BridgeError(502, ErrorCodes.upstreamError, `MEMBRANE /v1/models returned HTTP ${res.status}`);
    }
    const body = parseJsonBody(text);
    if (!isPlainObject(body) || !Array.isArray(body['data'])) {
      throw new BridgeError(502, ErrorCodes.upstreamError, 'MEMBRANE /v1/models returned an unexpected shape');
    }
    const ids: string[] = [];
    for (const m of body['data']) {
      if (isPlainObject(m) && typeof m['id'] === 'string') ids.push(m['id']);
    }
    return ids;
  }

  /**
   * True only when MEMBRANE is known to be generating nothing:
   * GET {base}/status answers 200 with a `resident_models` array in which no
   * model is in state "generating", or the connection is refused (no
   * MEMBRANE process, so no decode). Any other outcome (timeout, HTTP error,
   * unexpected shape) is "unknown" and returns false.
   *
   * `/v1/status` is a MEMBRANE-specific endpoint (docs/server.md, v1.2.0).
   * "generating" means at least one request is decoding on that model.
   */
  async upstreamIdle(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    let text: string;
    try {
      res = await this.fetchImpl(`${this.base}/status`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal: combined,
      });
      text = await readBounded(res, this.maxBytes);
    } catch (err) {
      const code = (err as { cause?: { code?: string } }).cause?.code;
      return !combined.aborted && code === 'ECONNREFUSED';
    }
    if (res.status !== 200) return false;
    let body: JsonValue;
    try {
      body = parseStrictJson(text);
    } catch {
      return false;
    }
    if (!isPlainObject(body) || !Array.isArray(body['resident_models'])) return false;
    for (const m of body['resident_models']) {
      if (!isPlainObject(m) || typeof m['state'] !== 'string') return false;
      if (m['state'] === 'generating') return false;
    }
    return true;
  }

  /**
   * One non-streaming chat completion. `onAbandon` is called whenever the
   * call fails after the request may have reached MEMBRANE without a
   * complete response (timeout, cancellation, connection reset): MEMBRANE
   * may still be generating it.
   */
  async chat(
    request: { model: string; messages: ChatMessage[]; maxTokens: number },
    opts: { signal: AbortSignal; timeoutMs: number; onAbandon: () => void },
  ): Promise<ChatResult> {
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    const combined = AbortSignal.any([opts.signal, timeout]);
    // Only fields MEMBRANE documents as supported; no response_format, no
    // tools, no sampling knobs (MEMBRANE decodes greedily and ignores them).
    const payload = JSON.stringify({
      model: request.model,
      messages: request.messages,
      max_tokens: request.maxTokens,
      stream: false,
    });
    let res: Response;
    let text: string;
    try {
      res = await this.fetchImpl(`${this.base}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: payload,
        redirect: 'manual',
        signal: combined,
      });
      text = await readBounded(res, this.maxBytes);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      if (opts.signal.aborted) {
        opts.onAbandon();
        throw opts.signal.reason ?? err;
      }
      if (isAbortError(err)) {
        opts.onAbandon();
        throw new BridgeError(504, ErrorCodes.upstreamTimeout, 'MEMBRANE did not finish in time');
      }
      // A refused connection never reached MEMBRANE; anything else (reset,
      // socket error mid-response) leaves the upstream state unknown.
      if ((err as { cause?: { code?: string } }).cause?.code !== 'ECONNREFUSED') opts.onAbandon();
      throw connectionError(err);
    }

    if (res.status !== 200) {
      const code = upstreamErrorCode(text);
      if (res.status === 503 && code !== undefined && RETRYABLE_BUSY_CODES.has(code)) {
        throw new BridgeError(503, ErrorCodes.upstreamBusy, 'MEMBRANE is busy', {
          retryable: true,
          retryAfterSeconds: retryAfterSeconds(res),
        });
      }
      if (res.status === 404 && code === 'MODEL_NOT_FOUND') {
        throw new BridgeError(503, ErrorCodes.modelNotAvailable, 'the configured model is not registered in MEMBRANE');
      }
      if (code === 'CTX_TOO_SMALL_FOR_PROMPT') {
        throw new BridgeError(
          502,
          ErrorCodes.upstreamError,
          'batch too large for the model context; lower BRIDGE_BATCH_MAX_INPUT_TOKENS',
        );
      }
      if (res.status >= 500) {
        throw new BridgeError(502, ErrorCodes.upstreamError, `MEMBRANE error (${code ?? `HTTP ${res.status}`})`, {
          retryable: res.status !== 503,
        });
      }
      throw new BridgeError(502, ErrorCodes.upstreamError, `MEMBRANE rejected the request (${code ?? `HTTP ${res.status}`})`);
    }

    const body = parseJsonBody(text);
    if (!isPlainObject(body) || !Array.isArray(body['choices']) || body['choices'].length < 1) {
      throw new BridgeError(502, ErrorCodes.upstreamError, 'MEMBRANE returned no choices', { retryable: true });
    }
    const choice = body['choices'][0];
    if (!isPlainObject(choice) || !isPlainObject(choice['message'])) {
      throw new BridgeError(502, ErrorCodes.upstreamError, 'MEMBRANE returned a malformed choice', { retryable: true });
    }
    const content = choice['message']['content'];
    if (typeof content !== 'string') {
      throw new BridgeError(502, ErrorCodes.upstreamError, 'MEMBRANE returned no message content', { retryable: true });
    }
    const fr = choice['finish_reason'];
    return { content, finishReason: typeof fr === 'string' ? fr : null };
  }
}
