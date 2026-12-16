import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ConfigError, describeConfig, loadConfig, validateOrigin } from '../src/config.ts';
import { VERSION } from '../src/version.ts';
import { TEST_KEY } from './helpers.ts';

const base = {
  MEMBRANE_BASE_URL: 'http://127.0.0.1:8642/v1',
  MEMBRANE_MODEL: 'qwen',
  BRIDGE_API_KEY: TEST_KEY,
  BRIDGE_ALLOWED_ORIGINS: 'http://127.0.0.1:8080, http://localhost:8080',
};

function problems(env: Record<string, string>): string[] {
  try {
    loadConfig(env);
  } catch (err) {
    assert.ok(err instanceof ConfigError);
    return [...err.problems];
  }
  return [];
}

describe('configuration', () => {
  it('accepts a valid configuration with documented defaults', () => {
    const c = loadConfig(base);
    assert.equal(c.host, '127.0.0.1');
    assert.equal(c.port, 8643);
    assert.equal(c.maxConcurrency, 2);
    assert.equal(c.maxQueue, 16);
    assert.equal(c.requestTimeoutMs, 60_000);
    assert.equal(c.membraneBaseUrl, 'http://127.0.0.1:8642/v1');
    assert.deepEqual(c.allowedOrigins, ['http://127.0.0.1:8080', 'http://localhost:8080']);
    assert.equal(c.cacheEnabled, true);
  });

  it('normalizes a trailing slash on the upstream URL', () => {
    assert.equal(loadConfig({ ...base, MEMBRANE_BASE_URL: 'http://localhost:8642/v1/' }).membraneBaseUrl, 'http://localhost:8642/v1');
  });

  it('fails closed on a missing API key', () => {
    const { BRIDGE_API_KEY: _k, ...env } = base;
    assert.ok(problems(env).some((p) => p.includes('BRIDGE_API_KEY is required')));
  });

  it('rejects a short API key', () => {
    assert.ok(problems({ ...base, BRIDGE_API_KEY: 'short' }).some((p) => p.includes('at least 32')));
  });

  it('fails closed on a missing model and never invents one', () => {
    const { MEMBRANE_MODEL: _m, ...env } = base;
    assert.ok(problems(env).some((p) => p.includes('MEMBRANE_MODEL is required')));
  });

  it('rejects wildcard, null and malformed origins', () => {
    for (const o of ['*', 'null', 'http://a.test/path', 'ftp://x.test', 'http://x.test?q=1', 'not a url', 'http://user:pw@x.test']) {
      assert.ok(problems({ ...base, BRIDGE_ALLOWED_ORIGINS: o }).length > 0, o);
    }
    assert.equal(validateOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
    assert.equal(validateOrigin('https://example.test'), 'https://example.test');
    // Not the browser serialization: trailing slash / default port / case.
    assert.equal(validateOrigin('http://127.0.0.1:8080/'), undefined);
    assert.equal(validateOrigin('http://example.test:80'), undefined);
    assert.equal(validateOrigin('http://EXAMPLE.test'), undefined);
  });

  it('rejects non-loopback binding', () => {
    for (const h of ['0.0.0.0', '::', '192.168.1.10', 'example.test']) {
      assert.ok(problems({ ...base, BRIDGE_HOST: h }).some((p) => p.includes('BRIDGE_HOST')), h);
    }
    assert.deepEqual(problems({ ...base, BRIDGE_HOST: '::1' }), []);
    assert.deepEqual(problems({ ...base, BRIDGE_HOST: 'localhost' }), []);
  });

  it('rejects unsafe upstream URLs', () => {
    for (const u of [
      'http://10.0.0.5:8642/v1',
      'http://example.test/v1',
      'file:///etc/passwd',
      'http://127.0.0.1:8642/v2',
      'http://user:pw@127.0.0.1:8642/v1',
      'http://127.0.0.1:8642/v1?x=1',
    ]) {
      assert.ok(problems({ ...base, MEMBRANE_BASE_URL: u }).length > 0, u);
    }
  });

  it('rejects invalid limits', () => {
    assert.ok(problems({ ...base, BRIDGE_MAX_CONCURRENCY: '0' }).length > 0);
    assert.ok(problems({ ...base, BRIDGE_MAX_CONCURRENCY: '99' }).length > 0);
    assert.ok(problems({ ...base, BRIDGE_PORT: '70000' }).length > 0);
    assert.ok(problems({ ...base, BRIDGE_MAX_QUEUE: '-1' }).length > 0);
    assert.ok(problems({ ...base, BRIDGE_REQUEST_TIMEOUT_MS: '1.5' }).length > 0);
    assert.ok(problems({ ...base, BRIDGE_CACHE_ENABLED: 'maybe' }).length > 0);
    assert.ok(problems({ ...base, BRIDGE_UPSTREAM_TIMEOUT_MS: '90000' }).length > 0);
    assert.equal(loadConfig({ ...base, BRIDGE_MAX_CONCURRENCY: '1' }).maxConcurrency, 1);
  });

  it('scales unset queue/upstream timeouts down to a short request timeout', () => {
    const c = loadConfig({ ...base, BRIDGE_REQUEST_TIMEOUT_MS: '5000' });
    assert.equal(c.queueTimeoutMs, 5000);
    assert.equal(c.upstreamTimeoutMs, 5000);
  });

  it('never exposes the API key in a config summary or error', () => {
    const summary = JSON.stringify(describeConfig(loadConfig(base)));
    assert.ok(!summary.includes(TEST_KEY));
    const msg = (() => {
      try {
        loadConfig({ ...base, BRIDGE_API_KEY: 'has space in the key value 0123456789' });
      } catch (err) {
        return (err as Error).message;
      }
      return '';
    })();
    assert.ok(!msg.includes('has space in the key'));
  });

  it('keeps src/version.ts in sync with package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    assert.equal(VERSION, pkg.version);
  });
});
