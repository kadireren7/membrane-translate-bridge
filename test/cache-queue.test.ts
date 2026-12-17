import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { TranslationCache, cacheKey } from '../src/cache.ts';
import { BridgeError } from '../src/errors.ts';
import { Scheduler } from '../src/queue.ts';
import { Gate } from './helpers.ts';

const parts = { protocolVersion: 'p', upstream: 'u', model: 'm', source: 'auto', target: 'english', settings: 's', text: 'hello' };

describe('cache', () => {
  it('hits and misses', () => {
    const c = new TranslationCache({ enabled: true, maxEntries: 10, maxBytes: 1e6, ttlMs: 1000 });
    const k = cacheKey(parts);
    assert.equal(c.get(k), undefined);
    c.set(k, 'HELLO');
    assert.equal(c.get(k), 'HELLO');
  });
  it('isolates languages, models, upstreams and prompt versions', () => {
    const k = cacheKey(parts);
    for (const change of [{ target: 'french' }, { source: 'english' }, { model: 'other' }, { upstream: 'u2' }, { protocolVersion: 'p2' }, { settings: 's2' }]) {
      assert.notEqual(cacheKey({ ...parts, ...change }), k, JSON.stringify(change));
    }
  });
  it('evicts least recently used entries by count', () => {
    const c = new TranslationCache({ enabled: true, maxEntries: 2, maxBytes: 1e6, ttlMs: 1000 });
    c.set('a', '1');
    c.set('b', '2');
    c.get('a');
    c.set('c', '3');
    assert.equal(c.get('b'), undefined);
    assert.equal(c.get('a'), '1');
    assert.equal(c.get('c'), '3');
  });
  it('evicts by approximate memory budget', () => {
    const c = new TranslationCache({ enabled: true, maxEntries: 1000, maxBytes: 2000, ttlMs: 1000 });
    for (let i = 0; i < 50; i++) c.set(`k${i}`, 'x'.repeat(100));
    assert.ok(c.approximateBytes <= 2000);
    assert.ok(c.size < 50);
  });
  it('expires entries after the TTL (deterministic clock)', () => {
    let now = 0;
    const c = new TranslationCache({ enabled: true, maxEntries: 10, maxBytes: 1e6, ttlMs: 1000, now: () => now });
    c.set('a', '1');
    now = 999;
    assert.equal(c.get('a'), '1');
    now = 2000;
    assert.equal(c.get('a'), undefined);
    assert.equal(c.size, 0);
  });
  it('stores nothing when disabled', () => {
    const c = new TranslationCache({ enabled: false, maxEntries: 10, maxBytes: 1e6, ttlMs: 1000 });
    c.set('a', '1');
    assert.equal(c.get('a'), undefined);
    assert.equal(c.size, 0);
  });
});

function sched(over: Partial<ConstructorParameters<typeof Scheduler>[0]> = {}): Scheduler {
  return new Scheduler({ maxConcurrency: 2, maxJobs: 4, queueTimeoutMs: 10_000, drainPollMs: 5, probeIdle: async () => true, ...over });
}

describe('scheduler', () => {
  it('never runs more than maxConcurrency tasks globally', async () => {
    const s = sched();
    const gate = new Gate();
    let running = 0;
    let peak = 0;
    const jobs = [s.admit(new AbortController().signal), s.admit(new AbortController().signal), s.admit(new AbortController().signal)];
    const tasks = jobs.flatMap((job) =>
      [1, 2, 3].map(() =>
        job.run(async () => {
          running++;
          peak = Math.max(peak, running);
          await gate.wait();
          running--;
        }),
      ),
    );
    await new Promise((r) => setImmediate(r));
    assert.equal(running, 2);
    assert.equal(s.stats().waiting, 7);
    gate.open();
    await Promise.all(tasks);
    assert.equal(peak, 2);
    assert.equal(s.stats().peakRunning, 2);
    for (const j of jobs) j.finish();
    assert.equal(s.stats().jobs, 0);
  });

  it('supports concurrency 1', async () => {
    const s = sched({ maxConcurrency: 1 });
    const job = s.admit(new AbortController().signal);
    let running = 0;
    let peak = 0;
    await Promise.all(
      [1, 2, 3].map(() =>
        job.run(async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((r) => setImmediate(r));
          running--;
        }),
      ),
    );
    assert.equal(peak, 1);
  });

  it('bounds admitted requests and rejects overload with Retry-After', () => {
    const s = sched({ maxJobs: 2 });
    s.admit(new AbortController().signal);
    s.admit(new AbortController().signal);
    assert.throws(
      () => s.admit(new AbortController().signal),
      (e: unknown) => e instanceof BridgeError && e.status === 503 && e.code === 'BRIDGE_OVERLOADED' && e.retryAfterSeconds !== undefined,
    );
  });

  it('dispatches fairly so a large request cannot monopolize slots', async () => {
    const s = sched({ maxConcurrency: 1 });
    const order: string[] = [];
    const gate = new Gate();
    const big = s.admit(new AbortController().signal);
    const small = s.admit(new AbortController().signal);
    const bigTasks = [0, 1, 2, 3].map((i) =>
      big.run(async () => {
        order.push(`big${i}`);
        if (i === 0) await gate.wait();
      }),
    );
    await new Promise((r) => setImmediate(r));
    const smallTask = small.run(async () => {
      order.push('small');
    });
    gate.open();
    await Promise.all([...bigTasks, smallTask]);
    assert.equal(order[1], 'small');
  });

  it('removes a cancelled waiter from the queue', async () => {
    const s = sched({ maxConcurrency: 1 });
    const gate = new Gate();
    const a = s.admit(new AbortController().signal);
    const ctrl = new AbortController();
    const b = s.admit(ctrl.signal);
    const first = a.run(() => gate.wait());
    let ran = false;
    const second = b.run(async () => {
      ran = true;
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(s.stats().waiting, 1);
    ctrl.abort(new Error('cancelled'));
    await assert.rejects(second, /cancelled/);
    assert.equal(s.stats().waiting, 0);
    gate.open();
    await first;
    assert.equal(ran, false);
  });

  it('times out a task waiting too long for a slot', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const s = sched({ maxConcurrency: 1, queueTimeoutMs: 1000 });
      const gate = new Gate();
      const a = s.admit(new AbortController().signal);
      const first = a.run(() => gate.wait());
      const second = a.run(async () => {});
      mock.timers.tick(1001);
      await assert.rejects(second, (e: unknown) => e instanceof BridgeError && e.code === 'QUEUE_TIMEOUT');
      gate.open();
      await first;
    } finally {
      mock.timers.reset();
    }
  });

  it('after an abandoned call, starts nothing until MEMBRANE is observed idle (no timed release)', async () => {
    let idle = false;
    let probes = 0;
    const s = sched({ maxConcurrency: 2, probeIdle: async () => { probes++; return idle; } });
    const job = s.admit(new AbortController().signal);
    await job.run(async (ctx) => ctx.markAbandoned());
    assert.equal(s.stats().held, 1);
    assert.equal(s.stats().draining, true);
    let started = false;
    const next = job.run(async () => {
      started = true;
    });
    // A free slot exists (1 of 2 held) but nothing may start while draining.
    while (probes < 5) await new Promise((r) => setTimeout(r, 2));
    assert.equal(started, false);
    // New admissions fail fast while the upstream state is unknown.
    assert.throws(() => s.admit(new AbortController().signal), (e: unknown) => (e as { code?: string }).code === 'UPSTREAM_BUSY');
    idle = true;
    await next;
    assert.equal(started, true);
    assert.equal(s.stats().held, 0);
    assert.equal(s.stats().draining, false);
    job.finish();
  });

  it('does not probe while another bridge call is still running, and treats probe errors as unknown', async () => {
    let probes = 0;
    let fail = true;
    const s = sched({ maxConcurrency: 2, probeIdle: async () => { probes++; if (fail) throw new Error('x'); return true; } });
    const job = s.admit(new AbortController().signal);
    let release!: () => void;
    const live = job.run(() => new Promise<void>((r) => { release = r; }));
    await job.run(async (ctx) => ctx.markAbandoned());
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(probes, 0, 'no idle probe while a live call runs (it would report generating)');
    release();
    await live;
    while (probes < 3) await new Promise((r) => setTimeout(r, 2));
    assert.equal(s.stats().draining, true, 'probe failure must not release the slot');
    fail = false;
    while (s.stats().draining) await new Promise((r) => setTimeout(r, 2));
    assert.equal(s.stats().held, 0);
    job.finish();
  });

  it('rejects queued work and new admissions on shutdown', async () => {
    const s = sched({ maxConcurrency: 1 });
    const gate = new Gate();
    const job = s.admit(new AbortController().signal);
    const first = job.run(() => gate.wait());
    const queued = job.run(async () => {});
    await new Promise((r) => setImmediate(r));
    s.shutdown();
    await assert.rejects(queued, (e: unknown) => e instanceof BridgeError && e.code === 'SHUTTING_DOWN');
    assert.throws(() => s.admit(new AbortController().signal), (e: unknown) => e instanceof BridgeError && e.code === 'SHUTTING_DOWN');
    gate.open();
    await first;
  });
});
