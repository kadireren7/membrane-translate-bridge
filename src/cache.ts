/**
 * Bounded in-memory LRU cache for validated translations. Memory only:
 * nothing is written to disk. Bounded by entry count, approximate bytes and
 * TTL. Keys are SHA-256 digests of every dimension that affects output.
 */
import { createHash } from 'node:crypto';

export interface CacheKeyParts {
  protocolVersion: string;
  upstream: string;
  model: string;
  source: string;
  target: string;
  settings: string;
  text: string;
}

export function cacheKey(parts: CacheKeyParts): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        parts.protocolVersion,
        parts.upstream,
        parts.model,
        parts.source,
        parts.target,
        parts.settings,
        parts.text,
      ]),
    )
    .digest('hex');
}

interface Entry {
  value: string;
  expiresAt: number;
  bytes: number;
}

export interface CacheOptions {
  enabled: boolean;
  maxEntries: number;
  maxBytes: number;
  ttlMs: number;
  now?: () => number;
}

/** Approximate retained size: UTF-16 value + hex key + bookkeeping. */
function entryBytes(key: string, value: string): number {
  return key.length * 2 + value.length * 2 + 96;
}

export class TranslationCache {
  private readonly map = new Map<string, Entry>();
  private bytes = 0;
  private readonly opts: Required<CacheOptions>;

  constructor(opts: CacheOptions) {
    this.opts = { now: Date.now, ...opts };
  }

  get enabled(): boolean {
    return this.opts.enabled;
  }

  get size(): number {
    return this.map.size;
  }

  get approximateBytes(): number {
    return this.bytes;
  }

  get(key: string): string | undefined {
    if (!this.opts.enabled) return undefined;
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expiresAt <= this.opts.now()) {
      this.delete(key);
      return undefined;
    }
    // Refresh recency.
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }

  set(key: string, value: string): void {
    if (!this.opts.enabled) return;
    const bytes = entryBytes(key, value);
    if (bytes > this.opts.maxBytes) return;
    this.delete(key);
    this.map.set(key, { value, bytes, expiresAt: this.opts.now() + this.opts.ttlMs });
    this.bytes += bytes;
    while (this.map.size > this.opts.maxEntries || this.bytes > this.opts.maxBytes) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.delete(oldest.value);
    }
  }

  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }

  private delete(key: string): void {
    const e = this.map.get(key);
    if (!e) return;
    this.map.delete(key);
    this.bytes -= e.bytes;
  }
}
