/**
 * Request gatekeeping: Host header (DNS-rebinding defense), Origin allowlist
 * (exact match, no wildcard, no "null") and bearer-token authentication.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { BridgeError, ErrorCodes } from './errors.ts';

/** Request headers translate.js sends (it adds `currentpage` to every request). */
export const ALLOWED_REQUEST_HEADERS = ['authorization', 'content-type', 'currentpage'] as const;
export const ALLOWED_METHODS = ['GET', 'POST', 'OPTIONS'] as const;

/**
 * Host values accepted for a bridge bound to a loopback address on `port`.
 * Anything else (for example a rebinding attacker's domain) is rejected.
 */
export function allowedHosts(bindHost: string, port: number): Set<string> {
  const set = new Set<string>([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const h = bindHost.includes(':') && !bindHost.startsWith('[') ? `[${bindHost}]` : bindHost;
  set.add(`${h.toLowerCase()}:${port}`);
  return set;
}

export function checkHost(req: IncomingMessage, hosts: Set<string>): void {
  const host = req.headers.host;
  if (typeof host !== 'string' || !hosts.has(host.toLowerCase())) {
    throw new BridgeError(421, ErrorCodes.hostNotAllowed, 'Host header is not an allowed local address');
  }
}

export type OriginDecision = { kind: 'none' } | { kind: 'allowed'; origin: string };

/**
 * No Origin header: a non-browser client (curl, a server-side app). Allowed,
 * but still subject to authentication. An Origin header must exactly match
 * the allowlist; "null" and everything else is rejected.
 */
export function checkOrigin(req: IncomingMessage, allowed: readonly string[]): OriginDecision {
  const origin = req.headers.origin;
  if (origin === undefined) return { kind: 'none' };
  if (typeof origin === 'string' && origin !== 'null' && allowed.includes(origin)) {
    return { kind: 'allowed', origin };
  }
  throw new BridgeError(403, ErrorCodes.originNotAllowed, 'Origin is not in BRIDGE_ALLOWED_ORIGINS');
}

export class ApiKeyVerifier {
  private readonly digest: Buffer;

  constructor(apiKey: string) {
    this.digest = createHash('sha256').update(apiKey, 'utf8').digest();
  }

  /** Accepts only `Authorization: Bearer <key>`. Constant-time comparison. */
  verify(req: IncomingMessage): void {
    const header = req.headers.authorization;
    const m = typeof header === 'string' ? /^Bearer ([\x21-\x7e]{1,512})$/.exec(header) : null;
    const presented = createHash('sha256').update(m ? m[1]! : '', 'utf8').digest();
    const ok = timingSafeEqual(presented, this.digest) && m !== null;
    if (!ok) {
      throw new BridgeError(401, ErrorCodes.unauthorized, 'missing or invalid Authorization bearer token');
    }
  }
}
