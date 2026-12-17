/**
 * MEMBRANE v1.3 integration: grammar-enforced JSON output (detected, never
 * assumed), the optional MEMBRANE client identity, the deadline header and
 * the v1.3 error codes. Older MEMBRANE (no capabilities endpoint) must keep
 * working exactly as before.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { MAX_SCHEMA_SEGMENTS, responseFormatFor } from '../src/translator.ts';
import {
  type Harness,
  TEST_KEY,
  TEST_MODEL,
  postTranslate,
  sendChat,
  sendError,
  startHarness,
  upperTranslation,
} from './helpers.ts';

const MEMBRANE_KEY = 'mk-test-0123456789abcdefghij';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('structured output detection', () => {
  it('sends a json_schema response_format when MEMBRANE advertises grammar enforcement', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'auto' });
    h.fake.capabilitiesMode = 'v13';
    const res = await postTranslate(h, ['hello', 'world'], { from: 'english', to: 'french' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body['text'], ['HELLO', 'WORLD']);
    const rf = h.fake.calls[0]!.body['response_format'] as { type: string; json_schema: { schema: unknown } };
    assert.equal(rf.type, 'json_schema');
    const items = (rf.json_schema.schema as { properties: { translations: Record<string, unknown> } }).properties
      .translations;
    assert.equal(items['minItems'], 2);
    assert.equal(items['maxItems'], 2);
    assert.deepEqual(
      ((items['items'] as { properties: { id: { enum: string[] } } }).properties.id.enum),
      ['s0', 's1'],
    );
    // The bridge's own prompt and validation are unchanged.
    assert.equal(h.fake.calls[0]!.body.messages[0]!.role, 'system');
    assert.ok(h.logs.some((l) => l.includes('"outputFormat":"json_schema"')));
  });

  it('sends no response_format to an older MEMBRANE without the capabilities endpoint', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'auto' });
    h.fake.capabilitiesMode = 'missing';
    const res = await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    assert.equal(res.status, 200);
    assert.equal(h.fake.calls[0]!.body['response_format'], undefined);
    assert.ok(h.logs.some((l) => l.includes('"outputFormat":"prompt"')));
  });

  it('sends no response_format when MEMBRANE does not list json_schema', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'auto' });
    h.fake.capabilitiesMode = 'text-only';
    await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    assert.equal(h.fake.calls[0]!.body['response_format'], undefined);
  });

  it('falls back to the prompt-only path when capabilities cannot be read, and asks again later', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'auto' });
    h.fake.capabilitiesMode = 'error';
    const res = await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    assert.equal(res.status, 200);
    assert.equal(h.fake.calls[0]!.body['response_format'], undefined);
    assert.equal(h.fake.capabilityCalls, 1);
  });

  it('caches the capability answer instead of asking on every request', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'auto' });
    h.fake.capabilitiesMode = 'v13';
    await postTranslate(h, ['one'], { from: 'english', to: 'french' });
    await postTranslate(h, ['two'], { from: 'english', to: 'french' });
    assert.equal(h.fake.capabilityCalls, 1);
  });

  it('is off by default: no capability probe, no response_format', async () => {
    h = await startHarness();
    h.fake.capabilitiesMode = 'v13';
    const res = await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    assert.equal(res.status, 200);
    assert.equal(h.fake.calls[0]!.body['response_format'], undefined);
    assert.equal(h.fake.capabilityCalls, 0);
    assert.ok(h.logs.some((l) => l.includes('"outputFormat":"prompt"')));
  });

  it('can be switched off explicitly', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'off' });
    h.fake.capabilitiesMode = 'v13';
    await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    assert.equal(h.fake.calls[0]!.body['response_format'], undefined);
    assert.equal(h.fake.capabilityCalls, 0);
  });

  it('still validates grammar-constrained replies strictly (a duplicate id is rejected)', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'auto' });
    h.fake.capabilitiesMode = 'v13';
    // Every reply repeats the first id: wrong for 2 segments, correct for 1.
    h.fake.responder = (call, res) =>
      sendChat(res, JSON.stringify({ translations: call.segments.map((s) => ({ id: call.segments[0]!.id, text: s.text.toUpperCase() })) }));
    const res = await postTranslate(h, ['a', 'b'], { from: 'english', to: 'french' });
    // The 2-segment reply was rejected; the two 1-segment halves succeeded.
    assert.equal(res.status, 200);
    assert.deepEqual(res.body['text'], ['A', 'B']);
    assert.equal(h.fake.calls.length, 3);
  });

  it('rejects a grammar-constrained reply with an unexpected id and returns no fake success', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'auto' });
    h.fake.capabilitiesMode = 'v13';
    h.fake.responder = (call, res) =>
      sendChat(res, JSON.stringify({ translations: call.segments.map((s) => ({ id: 'zz', text: s.text })) }));
    const res = await postTranslate(h, ['a'], { from: 'english', to: 'french' });
    assert.equal(res.status, 502);
    assert.equal(res.body['result'], 0);
  });

  it('treats STRUCTURED_OUTPUT_INVALID like invalid output: split, then fail without a fake success', async () => {
    h = await startHarness({ BRIDGE_STRUCTURED_OUTPUT: 'auto' });
    h.fake.capabilitiesMode = 'v13';
    h.fake.responder = (_call, res) => sendError(res, 500, 'STRUCTURED_OUTPUT_INVALID');
    const res = await postTranslate(h, ['a', 'b'], { from: 'english', to: 'french' });
    assert.equal(res.status, 502);
    assert.match(String(res.body['info']), /validation/);
    // 1 full batch + 2 halves (+ at most one stricter retry each), never more.
    assert.ok(h.fake.calls.length >= 3 && h.fake.calls.length <= 5, `calls: ${h.fake.calls.length}`);
  });

  it('builds a json_object format for batches above the schema enum limit', () => {
    const big = Array.from({ length: MAX_SCHEMA_SEGMENTS + 1 }, (_, i) => ({ id: `s${i}`, text: 'x' }));
    assert.deepEqual(responseFormatFor(big), { type: 'json_object' });
    const ok = responseFormatFor(big.slice(0, MAX_SCHEMA_SEGMENTS)) as { type: string };
    assert.equal(ok.type, 'json_schema');
  });
});

describe('MEMBRANE workload identity and deadline', () => {
  it('sends the MEMBRANE client key, never the browser-facing bridge key', async () => {
    h = await startHarness({ MEMBRANE_API_KEY: MEMBRANE_KEY });
    await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    const headers = h.fake.calls[0]!.headers;
    assert.equal(headers['authorization'], `Bearer ${MEMBRANE_KEY}`);
    assert.ok(!JSON.stringify(headers).includes(TEST_KEY));
    assert.ok(!h.logs.join('\n').includes(MEMBRANE_KEY), 'key must not be logged');
  });

  it('sends no Authorization upstream when no MEMBRANE key is configured', async () => {
    h = await startHarness();
    await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    assert.equal(h.fake.calls[0]!.headers['authorization'], undefined);
  });

  it('sends a bounded X-Membrane-Deadline-Ms', async () => {
    h = await startHarness({ BRIDGE_REQUEST_TIMEOUT_MS: '20000' });
    await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    const v = Number(h.fake.calls[0]!.headers['x-membrane-deadline-ms']);
    assert.ok(v >= 1 && v <= 20_000, `deadline header ${v}`);
  });

  it('rejects a MEMBRANE key equal to the bridge key, and malformed keys', () => {
    const base = {
      MEMBRANE_BASE_URL: 'http://127.0.0.1:8642/v1',
      MEMBRANE_MODEL: TEST_MODEL,
      BRIDGE_API_KEY: TEST_KEY,
    };
    assert.throws(() => loadConfig({ ...base, MEMBRANE_API_KEY: TEST_KEY }), /must not be the same/);
    assert.throws(() => loadConfig({ ...base, MEMBRANE_API_KEY: 'short' }), /MEMBRANE_API_KEY/);
    assert.throws(() => loadConfig({ ...base, BRIDGE_STRUCTURED_OUTPUT: 'maybe' }), /BRIDGE_STRUCTURED_OUTPUT/);
  });
});

describe('MEMBRANE v1.3 error codes', () => {
  it('retries WORKLOAD_QUEUE_FULL (429) and then succeeds', async () => {
    h = await startHarness();
    let n = 0;
    h.fake.responder = (call, res) => {
      if (n++ === 0) return sendError(res, 429, 'WORKLOAD_QUEUE_FULL', { 'retry-after': '0' });
      return sendChat(res, upperTranslation(call));
    };
    const res = await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    assert.equal(res.status, 200);
    assert.equal(h.fake.calls.length, 2);
  });

  for (const [code, status, pattern] of [
    ['PROFILE_NOT_ALLOWED', 403, /identity/],
    ['RESOURCE_BUDGET_EXCEEDED', 503, /budget/],
    ['MAX_TOKENS_EXCEEDS_PROFILE', 400, /BRIDGE_MAX_OUTPUT_TOKENS/],
    ['UNSUPPORTED_SCHEMA', 400, /output format/],
  ] as const) {
    it(`does not retry ${code} and explains it`, async () => {
      h = await startHarness();
      h.fake.responder = (_call, res) => sendError(res, status, code);
      const res = await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
      assert.equal(res.status, 502);
      assert.match(String(res.body['info']), pattern);
      assert.equal(h.fake.calls.length, 1);
    });
  }

  it('maps DEADLINE_EXCEEDED to a timeout without retrying', async () => {
    h = await startHarness();
    h.fake.responder = (_call, res) => sendError(res, 503, 'DEADLINE_EXCEEDED');
    const res = await postTranslate(h, ['hello'], { from: 'english', to: 'french' });
    assert.equal(res.status, 504);
    assert.equal(h.fake.calls.length, 1);
  });
});
