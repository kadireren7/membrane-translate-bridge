/**
 * One global scheduler for upstream inference.
 *
 * - At most `maxConcurrency` upstream calls run at once, across ALL requests.
 * - At most `maxJobs` translation requests are admitted at once; further
 *   requests are rejected immediately with 503 + Retry-After (backpressure).
 * - Waiting tasks are dispatched fairly: the waiter whose request currently
 *   has the fewest running tasks goes first, so one large page cannot
 *   monopolize inference while a small request waits.
 * - A waiting task gives up after `queueTimeoutMs`, or as soon as its
 *   request is cancelled.
 * - When an upstream call is abandoned (timeout, client cancellation or a
 *   connection failure after the request was sent), MEMBRANE may still be
 *   decoding it: MEMBRANE v1.2.0 does not stop a non-streaming generation
 *   when the HTTP connection closes. The slot stays occupied and the
 *   scheduler enters DRAIN mode: no new upstream call starts until every
 *   other bridge call has finished AND `probeIdle()` confirms MEMBRANE is
 *   not generating. There is no timed release: while the upstream state is
 *   unknown, the scheduler stays closed (fail closed) and waiting tasks run
 *   into their queue timeout.
 */
import { BridgeError, ErrorCodes } from './errors.ts';

export interface SchedulerOptions {
  maxConcurrency: number;
  maxJobs: number;
  queueTimeoutMs: number;
  /** Interval between upstream idle probes while draining. */
  drainPollMs: number;
  /**
   * Resolve true only when MEMBRANE is known not to be generating anything.
   * Resolve false (or reject) when that is unknown.
   */
  probeIdle: (signal: AbortSignal) => Promise<boolean>;
}

export interface TaskContext {
  signal: AbortSignal;
  /** Mark this call abandoned while MEMBRANE may still be running it. */
  markAbandoned(): void;
}

interface Waiter {
  job: Job;
  seq: number;
  grant: () => void;
  reject: (err: unknown) => void;
}

export interface SchedulerStats {
  running: number;
  held: number;
  draining: boolean;
  waiting: number;
  jobs: number;
  peakRunning: number;
}

export class Scheduler {
  private readonly opts: SchedulerOptions;
  private running = 0;
  private held = 0;
  private peak = 0;
  private jobs = 0;
  private seq = 0;
  private grants = 0;
  private closed = false;
  private readonly waiters: Waiter[] = [];
  private draining = false;
  private readonly drainStop = new AbortController();

  constructor(opts: SchedulerOptions) {
    this.opts = opts;
  }

  stats(): SchedulerStats {
    return {
      running: this.running,
      held: this.held,
      draining: this.draining,
      waiting: this.waiters.length,
      jobs: this.jobs,
      peakRunning: this.peak,
    };
  }

  /** Admit one translation request, or reject with 503 when saturated. */
  admit(signal: AbortSignal): Job {
    if (this.closed) {
      throw new BridgeError(503, ErrorCodes.shuttingDown, 'bridge is shutting down', { retryAfterSeconds: 5 });
    }
    if (this.draining) {
      throw new BridgeError(503, ErrorCodes.upstreamBusy, 'waiting for MEMBRANE to finish abandoned generation', {
        retryAfterSeconds: 5,
      });
    }
    if (this.jobs >= this.opts.maxJobs) {
      throw new BridgeError(503, ErrorCodes.overloaded, 'too many translation requests in progress', {
        retryAfterSeconds: 2,
      });
    }
    this.jobs++;
    return new Job(this, signal);
  }

  /** @internal */
  release(job: Job): void {
    void job;
    this.jobs--;
  }

  /** @internal Acquire a slot for `job`, waiting fairly if necessary. */
  acquire(job: Job): Promise<void> {
    if (this.closed) {
      return Promise.reject(new BridgeError(503, ErrorCodes.shuttingDown, 'bridge is shutting down'));
    }
    if (job.signal.aborted) return Promise.reject(job.signal.reason);
    if (!this.draining && this.running + this.held < this.opts.maxConcurrency && this.waiters.length === 0) {
      this.take(job);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        job,
        seq: this.seq++,
        grant: () => {
          cleanup();
          resolve();
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        this.removeWaiter(waiter);
        waiter.reject(
          new BridgeError(503, ErrorCodes.queueTimeout, 'timed out waiting for an inference slot', {
            retryAfterSeconds: 5,
          }),
        );
      }, this.opts.queueTimeoutMs);
      timer.unref();
      const onAbort = (): void => {
        this.removeWaiter(waiter);
        waiter.reject(job.signal.reason);
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        job.signal.removeEventListener('abort', onAbort);
      };
      job.signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  /** @internal Release a slot; an abandoned call keeps it and starts a drain. */
  free(job: Job, abandoned: boolean): void {
    this.running--;
    job.running--;
    if (abandoned && !this.closed) {
      this.held++;
      if (!this.draining) {
        this.draining = true;
        void this.drain();
      }
      return;
    }
    this.dispatch();
  }

  /**
   * Keep every slot closed until MEMBRANE is observed idle with no bridge
   * call running. Never releases on a timer.
   */
  private async drain(): Promise<void> {
    const stop = this.drainStop.signal;
    while (!this.closed) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(t);
          stop.removeEventListener('abort', done);
          resolve();
        };
        const t = setTimeout(done, this.opts.drainPollMs);
        t.unref();
        stop.addEventListener('abort', done, { once: true });
      });
      if (this.closed) return;
      if (this.running > 0) continue;
      let idle = false;
      try {
        idle = await this.opts.probeIdle(stop);
      } catch {
        idle = false;
      }
      if (idle && this.running === 0 && !this.closed) {
        this.held = 0;
        this.draining = false;
        this.dispatch();
        return;
      }
    }
  }

  /** Stop admitting work/ and reject everything still waiting. */
  shutdown(): void {
    this.closed = true;
    this.drainStop.abort();
    const pending = this.waiters.splice(0);
    for (const w of pending) {
      w.reject(new BridgeError(503, ErrorCodes.shuttingDown, 'bridge is shutting down'));
    }
  }

  private take(job: Job): void {
    this.running++;
    job.running++;
    job.lastGrant = this.grants++;
    if (this.running > this.peak) this.peak = this.running;
  }

  private removeWaiter(w: Waiter): void {
    const i = this.waiters.indexOf(w);
    if (i >= 0) this.waiters.splice(i, 1);
  }

  private dispatch(): void {
    if (this.draining) return;
    while (this.running + this.held < this.opts.maxConcurrency && this.waiters.length > 0) {
      // Fairness: fewest running tasks for the waiter's request, then the
      // request served least recently (round-robin), then FIFO.
      let best = 0;
      for (let i = 1; i < this.waiters.length; i++) {
        const a = this.waiters[i]!;
        const b = this.waiters[best]!;
        if (
          a.job.running < b.job.running ||
          (a.job.running === b.job.running &&
            (a.job.lastGrant < b.job.lastGrant || (a.job.lastGrant === b.job.lastGrant && a.seq < b.seq)))
        ) {
          best = i;
        }
      }
      const w = this.waiters.splice(best, 1)[0]!;
      this.take(w.job);
      w.grant();
    }
  }
}

/** One admitted translation request. Call `finish()` exactly once. */
export class Job {
  readonly signal: AbortSignal;
  /** @internal */
  running = 0;
  /** @internal Sequence number of this request's most recent slot grant. */
  lastGrant = -1;
  private finished = false;
  private readonly scheduler: Scheduler;

  constructor(scheduler: Scheduler, signal: AbortSignal) {
    this.scheduler = scheduler;
    this.signal = signal;
  }

  /** Run `task` in a global inference slot. */
  async run<T>(task: (ctx: TaskContext) => Promise<T>): Promise<T> {
    await this.scheduler.acquire(this);
    let abandoned = false;
    try {
      return await task({
        signal: this.signal,
        markAbandoned: () => {
          abandoned = true;
        },
      });
    } finally {
      this.scheduler.free(this, abandoned);
    }
  }

  finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.scheduler.release(this);
  }
}
