/**
 * Test helpers: an instrumented fake MEMBRANE server and a bridge factory.
 */
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type BridgeConfig, loadConfig } from '../src/config.ts';
import { BridgeServer } from '../src/server.ts';

export const TEST_KEY = 'test-key-0123456789-abcdefghijklmnopqrstuvwxyz';
export const TEST_MODEL = 'test-model';
export const TEST_ORIGIN = 'http://127.0.0.1:8080';

export interface ChatCall {
  headers: IncomingMessage['headers'];
  body: {
    model: string;
    messages: { role: string; content: string }[];
    max_tokens: number;
    [k: string]: unknown;
  };
  segments: { id: string; text: string }[];
}

export type ChatResponder = (
  call: ChatCall,
  res: ServerResponse,
  req: IncomingMessage,
) => void | Promise<void>;

/** Upper-cases each segment: a deterministic stand-in for translation. */
export function upperTranslation(call: ChatCall): string {
  return JSON.stringify({
    translations: call.segments.map((s) => ({ id: s.id, text: s.text.toUpperCase() })),
  });
}

export function sendChat(res: ServerResponse, content: string, finishReason = 'stop'): void {
  const body = JSON.stringify({
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 1,
    model: TEST_MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finishReason }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(body);
}

export function sendError(res: ServerResponse, status: number, code: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ error: { code, message: 'fake error' } }));
}

export class FakeMembrane {
  server: Server;
  models: string[] = [TEST_MODEL];
  responder: ChatResponder = (call, res) => sendChat(res, upperTranslation(call));
  calls: ChatCall[] = [];
  modelListCalls = 0;
  inFlight = 0;
  peakInFlight = 0;
  /** Requests still being "generated" (responder not finished), even if the client went away. */
  decoding = 0;
  peakDecoding = 0;
  /** How GET /v1/status behaves. */
  statusMode: 'normal' | 'error' | 'malformed' = 'normal';
  statusCalls = 0;
  /** How GET /membrane/v1/capabilities behaves: 'missing' = a v1.2-style 404. */
  capabilitiesMode: 'v13' | 'missing' | 'error' | 'text-only' = 'missing';
  capabilityCalls = 0;
  url = '';

  constructor() {
    this.server = createServer((req, res) => void this.handle(req, res));
  }

  async start(): Promise<this> {
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    const { port } = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${port}/v1`;
    return this;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET' && req.url === '/v1/models') {
      this.modelListCalls++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: this.models.map((id) => ({ id, object: 'model', created: 1, owned_by: 'membrane' })) }));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/status') {
      this.statusCalls++;
      if (this.statusMode === 'error') return sendError(res, 500, 'INTERNAL');
      res.writeHead(200, { 'content-type': 'application/json' });
      if (this.statusMode === 'malformed') return void res.end('{"running":true}');
      res.end(JSON.stringify({ running: true, version: '1.2.0', resident_models: [{ model: TEST_MODEL, state: this.decoding > 0 ? 'generating' : 'ready' }] }));
      return;
    }
    if (req.method === 'GET' && req.url === '/membrane/v1/capabilities') {
      this.capabilityCalls++;
      if (this.capabilitiesMode === 'missing') return sendError(res, 404, 'NOT_FOUND');
      if (this.capabilitiesMode === 'error') return sendError(res, 500, 'INTERNAL');
      res.writeHead(200, { 'content-type': 'application/json' });
      const formats = this.capabilitiesMode === 'v13' ? ['text', 'json_object', 'json_schema'] : ['text'];
      res.end(JSON.stringify({ streaming: true, response_format: formats, structured_output: { enforcement: 'grammar' } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', version: '1.2.0' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ChatCall['body'];
      const user = body.messages.find((m) => m.role === 'user');
      const segments = user ? (JSON.parse(user.content) as { segments: ChatCall['segments'] }).segments : [];
      const call: ChatCall = { headers: req.headers, body, segments };
      this.calls.push(call);
      this.inFlight++;
      this.peakInFlight = Math.max(this.peakInFlight, this.inFlight);
      res.on('close', () => {
        this.inFlight--;
      });
      this.decoding++;
      this.peakDecoding = Math.max(this.peakDecoding, this.decoding);
      try {
        await this.responder(call, res, req);
      } catch {
        if (!res.headersSent && !res.destroyed) sendError(res, 500, 'GENERATION_FAILED');
      } finally {
        this.decoding--;
      }
      return;
    }
    sendError(res, 404, 'NOT_FOUND');
  }
}

/** A manually released gate, for deterministic concurrency tests. */
export class Gate {
  private waiters: (() => void)[] = [];
  opened = false;
  wait(): Promise<void> {
    if (this.opened) return Promise.resolve();
    return new Promise((r) => this.waiters.push(r));
  }
  open(): void {
    this.opened = true;
    for (const w of this.waiters.splice(0)) w();
  }
  get waiting(): number {
    return this.waiters.length;
  }
}

export function testConfig(upstreamUrl: string, overrides: Record<string, string> = {}): BridgeConfig {
  return loadConfig({
    BRIDGE_HOST: '127.0.0.1',
    BRIDGE_PORT: '8643',
    MEMBRANE_BASE_URL: upstreamUrl,
    MEMBRANE_MODEL: TEST_MODEL,
    BRIDGE_API_KEY: TEST_KEY,
    BRIDGE_ALLOWED_ORIGINS: TEST_ORIGIN,
    BRIDGE_DRAIN_POLL_MS: '100',
    ...overrides,
  });
}

export interface Harness {
  fake: FakeMembrane;
  bridge: BridgeServer;
  base: string;
  port: number;
  logs: string[];
  close(): Promise<void>;
}

export async function startHarness(overrides: Record<string, string> = {}): Promise<Harness> {
  const fake = await new FakeMembrane().start();
  const logs: string[] = [];
  let bridge: BridgeServer;
  let addr: AddressInfo;
  try {
    const config = { ...testConfig(fake.url, overrides), port: 0 };
    bridge = new BridgeServer({
      config,
      logger: (e) => logs.push(JSON.stringify(e)),
    });
    addr = await bridge.listen();
  } catch (err) {
    await fake.stop();
    throw err;
  }
  return {
    fake,
    bridge,
    base: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    logs,
    async close() {
      await bridge.close(100);
      await fake.stop();
    },
  };
}

export function formBody(fields: Record<string, string>): string {
  // translate.js style: `text` is encodeURIComponent(JSON.stringify(array)).
  return Object.entries(fields)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
}

export async function postTranslate(
  h: Harness,
  texts: unknown,
  opts: { from?: string; to?: string; headers?: Record<string, string>; json?: boolean } = {},
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const fields: Record<string, unknown> = { to: opts.to ?? 'english', text: texts };
  if (opts.from !== undefined) fields['from'] = opts.from;
  const body = opts.json
    ? JSON.stringify(fields)
    : formBody({
        ...(opts.from !== undefined ? { from: opts.from } : {}),
        to: String(fields['to']),
        text: JSON.stringify(texts),
      });
  const res = await fetch(`${h.base}/translate.json?v=4.2.1.20261212`, {
    method: 'POST',
    headers: {
      'content-type': opts.json ? 'application/json' : 'application/x-www-form-urlencoded',
      authorization: `Bearer ${TEST_KEY}`,
      ...opts.headers,
    },
    body,
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, headers: res.headers };
}
