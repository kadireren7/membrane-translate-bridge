/**
 * HTTP surface:
 *   POST /translate.json   translate.js-compatible translation (auth)
 *   POST /language.json    translate.js language list (auth)
 *   GET  /health           process liveness
 *   GET  /ready            MEMBRANE reachability + configured model check
 *   OPTIONS                CORS preflight for allowlisted origins only
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ALLOWED_METHODS,
  ALLOWED_REQUEST_HEADERS,
  ApiKeyVerifier,
  type OriginDecision,
  allowedHosts,
  checkHost,
  checkOrigin,
} from './auth.ts';
import { TranslationCache } from './cache.ts';
import type { BridgeConfig } from './config.ts';
import { BridgeError, ErrorCodes, isAbortError } from './errors.ts';
import { languageList } from './languages.ts';
import { type Logger, type RequestLogEntry, silentLogger } from './log.ts';
import { MembraneClient } from './membrane-client.ts';
import { Scheduler } from './queue.ts';
import { Translator } from './translator.ts';
import { parseTranslateRequest } from './validation.ts';
import { SERVICE_NAME, VERSION } from './version.ts';

const ROUTE_METHODS: Record<string, readonly string[]> = {
  '/translate.json': ['POST'],
  '/language.json': ['POST'],
  '/health': ['GET'],
  '/ready': ['GET'],
};

const MODEL_CHECK_TTL_MS = 30_000;
const READY_TIMEOUT_MS = 3_000;

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

export interface BridgeServerDeps {
  config: BridgeConfig;
  logger?: Logger;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface ReadinessResult {
  ready: boolean;
  status: number;
  body: Record<string, unknown>;
}

/** Checks that MEMBRANE answers /v1/models and lists the configured model. */
export class ModelGuard {
  private okUntil = 0;
  private readonly client: MembraneClient;
  private readonly model: string;
  private readonly now: () => number;

  constructor(client: MembraneClient, model: string, now: () => number) {
    this.client = client;
    this.model = model;
    this.now = now;
  }

  async readiness(signal?: AbortSignal): Promise<ReadinessResult> {
    try {
      const ids = await this.client.listModels(READY_TIMEOUT_MS, signal);
      if (!ids.includes(this.model)) {
        this.okUntil = 0;
        return {
          ready: false,
          status: 503,
          body: {
            status: 'not_ready',
            reason: ErrorCodes.modelNotAvailable,
            message: 'MEMBRANE is reachable but the configured model is not registered (see `membrane model list`)',
            model: this.model,
          },
        };
      }
      this.okUntil = this.now() + MODEL_CHECK_TTL_MS;
      return { ready: true, status: 200, body: { status: 'ready', model: this.model, upstream: 'reachable' } };
    } catch (err) {
      this.okUntil = 0;
      if (signal?.aborted) throw err;
      const e = err instanceof BridgeError ? err : new BridgeError(503, ErrorCodes.upstreamUnavailable, 'MEMBRANE is not reachable');
      return { ready: false, status: 503, body: { status: 'not_ready', reason: e.code, message: e.message } };
    }
  }

  /** Throws unless the configured model is known to be registered. */
  async ensure(signal: AbortSignal): Promise<void> {
    if (this.now() < this.okUntil) return;
    const r = await this.readiness(signal);
    if (!r.ready) {
      const reason = String(r.body['reason']);
      if (reason === ErrorCodes.modelNotAvailable) {
        throw new BridgeError(503, ErrorCodes.modelNotAvailable, 'the configured model is not registered in MEMBRANE');
      }
      throw new BridgeError(503, reason === ErrorCodes.upstreamTimeout ? ErrorCodes.upstreamTimeout : ErrorCodes.upstreamUnavailable,
        String(r.body['message']), { retryAfterSeconds: 5 });
    }
  }
}

export class BridgeServer {
  readonly config: BridgeConfig;
  readonly server: Server;
  readonly scheduler: Scheduler;
  readonly cache: TranslationCache;
  readonly client: MembraneClient;
  readonly modelGuard: ModelGuard;
  private readonly translator: Translator;
  private readonly verifier: ApiKeyVerifier;
  private readonly logger: Logger;
  private readonly now: () => number;
  private hosts: Set<string>;
  private readonly active = new Set<AbortController>();
  private shuttingDown = false;

  constructor(deps: BridgeServerDeps) {
    const { config } = deps;
    this.config = config;
    this.logger = deps.logger ?? silentLogger;
    this.now = deps.now ?? Date.now;
    this.verifier = new ApiKeyVerifier(config.apiKey);
    this.hosts = allowedHosts(config.host, config.port);
    this.client = new MembraneClient({
      baseUrl: config.membraneBaseUrl,
      maxResponseBytes: config.maxUpstreamResponseBytes,
      apiKey: config.membraneApiKey,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    this.cache = new TranslationCache({
      enabled: config.cacheEnabled,
      maxEntries: config.cacheMaxEntries,
      maxBytes: config.cacheMaxBytes,
      ttlMs: config.cacheTtlMs,
      now: this.now,
    });
    this.scheduler = new Scheduler({
      maxConcurrency: config.maxConcurrency,
      maxJobs: config.maxQueue,
      queueTimeoutMs: config.queueTimeoutMs,
      drainPollMs: config.drainPollMs,
      probeIdle: (signal) => this.client.upstreamIdle(3_000, signal),
    });
    this.modelGuard = new ModelGuard(this.client, config.model, this.now);
    this.translator = new Translator({
      config,
      client: this.client,
      cache: this.cache,
      scheduler: this.scheduler,
      now: this.now,
    });
    this.server = createServer(
      {
        maxHeaderSize: 16 * 1024,
        requestTimeout: config.requestTimeoutMs + 10_000,
        // Node requires headersTimeout <= requestTimeout.
        headersTimeout: Math.min(15_000, config.requestTimeoutMs + 10_000),
        keepAliveTimeout: 5_000,
      },
      (req, res) => {
        void this.handle(req, res);
      },
    );
    this.server.maxConnections = 128;
    this.server.on('clientError', (_err, socket) => {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      else socket.destroy();
    });
  }

  async listen(): Promise<AddressInfo> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.config.port, this.config.host, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
    const addr = this.server.address() as AddressInfo;
    // Port 0 (tests) resolves to a real port: accept Host for that port.
    this.hosts = allowedHosts(this.config.host, addr.port);
    return addr;
  }

  /** Stop accepting work, cancel queued work, give in-flight work `graceMs`. */
  async close(graceMs = 5_000): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.scheduler.shutdown();
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.server.closeIdleConnections();
    const timer = setTimeout(() => {
      for (const c of this.active) c.abort(new BridgeError(503, ErrorCodes.shuttingDown, 'bridge is shutting down'));
      this.server.closeAllConnections();
    }, graceMs);
    timer.unref();
    await closed;
    clearTimeout(timer);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = this.now();
    const requestId = randomUUID().slice(0, 8);
    const url = req.url ?? '/';
    const path = url.split('?')[0] ?? '/';
    const log: RequestLogEntry = { requestId, method: req.method ?? '?', path: ROUTE_METHODS[path] ? path : '(other)', status: 0, ms: 0 };
    let origin: OriginDecision = { kind: 'none' };
    res.setHeader('x-request-id', requestId);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);

    try {
      checkHost(req, this.hosts);
      origin = checkOrigin(req, this.config.allowedOrigins);
      if (origin.kind === 'allowed') {
        res.setHeader('access-control-allow-origin', origin.origin);
      }
      res.setHeader('vary', 'Origin');

      const methods = ROUTE_METHODS[path];
      if (!methods) throw new BridgeError(404, ErrorCodes.notFound, 'not found');

      if (req.method === 'OPTIONS') {
        this.preflight(req, res, origin, methods);
        log.status = res.statusCode;
        return;
      }
      if (!methods.includes(req.method ?? '')) {
        res.setHeader('allow', [...methods, 'OPTIONS'].join(', '));
        throw new BridgeError(405, ErrorCodes.methodNotAllowed, 'method not allowed');
      }

      if (path === '/health') {
        this.sendJson(res, 200, { status: 'ok', service: SERVICE_NAME, version: VERSION });
      } else if (path === '/ready') {
        if (this.scheduler.stats().draining) {
          this.sendJson(res, 503, {
            status: 'not_ready',
            reason: 'UPSTREAM_DRAINING',
            message: 'waiting for MEMBRANE to finish abandoned generation before starting new work',
          });
        } else {
          const r = await this.modelGuard.readiness();
          this.sendJson(res, r.status, r.body);
        }
      } else if (path === '/language.json') {
        this.verifier.verify(req);
        await this.readBody(req);
        this.sendJson(res, 200, { result: 1, info: 'success', list: languageList() });
      } else {
        await this.translate(req, res, log, started);
      }
      log.status = res.statusCode;
    } catch (err) {
      this.sendError(res, err, origin);
      // A client that disconnected gets no response at all; log the status
      // the error stands for (499 for a cancellation), not Node's default 200.
      const intended = err instanceof BridgeError ? err.status : isAbortError(err) ? 499 : 500;
      log.status = res.headersSent ? res.statusCode : intended;
      log.error = err instanceof BridgeError ? err.code : isAbortError(err) ? 'CANCELLED' : ErrorCodes.internal;
    } finally {
      log.ms = this.now() - started;
      this.logger(log);
    }
  }

  private preflight(req: IncomingMessage, res: ServerResponse, origin: OriginDecision, methods: readonly string[]): void {
    if (origin.kind !== 'allowed') {
      // Not a CORS preflight from an allowlisted origin: no CORS grant.
      throw new BridgeError(403, ErrorCodes.originNotAllowed, 'Origin is not in BRIDGE_ALLOWED_ORIGINS');
    }
    const method = String(req.headers['access-control-request-method'] ?? '');
    if (!methods.includes(method)) {
      throw new BridgeError(403, ErrorCodes.methodNotAllowed, 'requested method is not allowed');
    }
    const requested = String(req.headers['access-control-request-headers'] ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h !== '');
    for (const h of requested) {
      if (!(ALLOWED_REQUEST_HEADERS as readonly string[]).includes(h)) {
        throw new BridgeError(403, ErrorCodes.invalidRequest, 'requested header is not allowed');
      }
    }
    res.setHeader('access-control-allow-methods', ALLOWED_METHODS.join(', '));
    res.setHeader('access-control-allow-headers', ALLOWED_REQUEST_HEADERS.join(', '));
    res.setHeader('access-control-max-age', '600');
    // Chrome Private Network Access preflight (public site -> loopback).
    if (String(req.headers['access-control-request-private-network'] ?? '').toLowerCase() === 'true') {
      res.setHeader('access-control-allow-private-network', 'true');
    }
    res.statusCode = 204;
    res.end();
  }

  private async translate(req: IncomingMessage, res: ServerResponse, log: RequestLogEntry, started: number): Promise<void> {
    // Order matters: authenticate before reading the body, touching the
    // cache, admitting to the queue or contacting MEMBRANE.
    this.verifier.verify(req);
    const body = await this.readBody(req);
    const parsed = parseTranslateRequest(req.headers['content-type'], body, this.config);
    log.segments = parsed.texts.length;

    const controller = new AbortController();
    const onClose = (): void => {
      if (!res.writableFinished) controller.abort(new DOMException('client disconnected', 'AbortError'));
    };
    res.on('close', onClose);
    this.active.add(controller);
    try {
      if (this.shuttingDown) throw new BridgeError(503, ErrorCodes.shuttingDown, 'bridge is shutting down');
      const deadline = started + this.config.requestTimeoutMs;
      const result = await this.translator.translate(parsed, controller.signal, deadline, () =>
        this.modelGuard.ensure(controller.signal),
      );
      log.cacheHits = result.stats.cacheHits;
      log.cacheMisses = result.stats.uniqueMisses;
      log.batches = result.stats.batches;
      log.attempts = result.stats.attempts;
      log.outputFormat = result.stats.outputFormat;
      this.sendJson(res, 200, {
        result: 1,
        info: 'success',
        from: parsed.fromRaw,
        to: parsed.toRaw,
        text: result.texts,
      });
    } finally {
      res.off('close', onClose);
      this.active.delete(controller);
    }
  }

  private readBody(req: IncomingMessage): Promise<Buffer> {
    const limit = this.config.maxBodyBytes;
    const declared = req.headers['content-length'];
    if (declared !== undefined && Number(declared) > limit) {
      req.resume();
      return Promise.reject(new BridgeError(413, ErrorCodes.payloadTooLarge, `request body exceeds ${limit} bytes`));
    }
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      req.on('data', (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > limit) {
          done = true;
          chunks.length = 0;
          req.resume();
          reject(new BridgeError(413, ErrorCodes.payloadTooLarge, `request body exceeds ${limit} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        resolve(Buffer.concat(chunks));
      });
      req.on('error', (err) => {
        if (done) return;
        done = true;
        reject(err);
      });
    });
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent || res.destroyed) return;
    const payload = JSON.stringify(body);
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-length', Buffer.byteLength(payload));
    res.end(payload);
  }

  private sendError(res: ServerResponse, err: unknown, origin: OriginDecision): void {
    let e: BridgeError;
    if (err instanceof BridgeError) e = err;
    else if (isAbortError(err)) e = new BridgeError(499, 'CANCELLED', 'request cancelled');
    else e = new BridgeError(500, ErrorCodes.internal, 'internal error');
    if (e.code === ErrorCodes.originNotAllowed || e.code === ErrorCodes.hostNotAllowed) {
      res.removeHeader('access-control-allow-origin');
    } else if (origin.kind !== 'allowed') {
      res.removeHeader('access-control-allow-origin');
    }
    if (e.retryAfterSeconds !== undefined) res.setHeader('retry-after', String(e.retryAfterSeconds));
    // translate.js treats any `result` other than 1 (or any non-200 status)
    // as a failed request and leaves the page text unchanged.
    this.sendJson(res, e.status, { result: 0, info: e.message, code: e.code });
  }
}
