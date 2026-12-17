# Security

## Threat model

The bridge sits between web pages (untrusted content, possibly hostile
sites in the same browser) and MEMBRANE (unauthenticated, loopback-only,
runs inference as the local user). Its job is to let **one trusted local
page or app** use MEMBRANE for translation without letting arbitrary
websites, rebinding attackers or page content control inference.

## Protections

| Risk | Mitigation | Tested |
|---|---|---|
| Arbitrary site uses MEMBRANE | MEMBRANE is never exposed to the browser; the bridge requires a bearer key and an allowlisted Origin | unit + browser |
| Auth bypass | `Authorization: Bearer` only; SHA-256 digests compared with `timingSafeEqual`; checked before body parsing, cache, queue, model check or inference; query/body keys ignored | unit |
| Wildcard / permissive CORS | exact-match allowlist; `*` and `null` rejected at startup and at runtime; no `Access-Control-Allow-Credentials`; `Vary: Origin` | unit + browser |
| CSRF (simple POST without preflight) | every translation request needs the `Authorization` header, which a cross-site form cannot set; requests with a non-allowlisted `Origin` are rejected before processing | unit |
| DNS rebinding | `Host` must be `127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>` or the bind address; otherwise `421` | unit |
| Non-loopback exposure | bind address restricted to loopback; no override in this prototype | unit |
| SSRF / upstream redirection | upstream URL and model come only from startup config (loopback-only, `/v1`); requests cannot change them; redirects are not followed; no URL fetching feature exists | unit (egress-recording test) |
| Unbounded memory | body limit (Content-Length + streaming count), string/total limits, bounded queue, bounded LRU cache (entries + bytes + TTL), bounded upstream response size, header size 16 KiB | unit |
| Queue exhaustion / one page monopolizing inference | global concurrency (default 2), admitted-request bound with `503 Retry-After`, queue timeout, fair dispatch (fewest running, then least recently served) | unit |
| Retry amplification | ≤ `BRIDGE_MAX_RETRIES` for transient errors; malformed output: one split into halves + one stricter retry per half; timeouts never retried; all bounded by the request deadline | unit |
| Upstream still running after abort | drain mode: no new upstream call until MEMBRANE `/v1/status` reports idle; unknown state keeps the bridge closed; `max_tokens` bounded per batch | unit + HTTP integration (fake MEMBRANE that keeps decoding after disconnect) |
| Unsafe parsing / duplicate JSON keys | strict JSON parser: rejects duplicate keys, trailing/leading prose, lone surrogates, deep nesting; null-prototype objects | unit |
| Partial or fabricated translations | exact id coverage (no missing/duplicate/unexpected ids), count, types, length bound, non-empty, placeholder/URL multiset preserved, `finish_reason == "stop"`; any failure fails the whole request; source text is never returned as a "translation" | unit + browser |
| HTML/script injection via model output | bridge returns JSON strings only (`application/json`, `nosniff`, `default-src 'none'` CSP on responses); translate.js applies text via `nodeValue` / properties; the safe demo uses `textContent` | browser |
| Sensitive logging | logger type only accepts metadata; tests assert keys and page text never appear | unit |
| Secrets in git | `.env*` ignored, `.env.example` has empty values; tests use dummy keys | review |
| Request smuggling | Node's llhttp parser in strict mode (no `insecureHTTPParser`); malformed requests answered `400` by `clientError` | review |
| MEMBRANE client key (optional `MEMBRANE_API_KEY`) | separate from the browser key (startup refuses an identical value); sent only on chat completions to the configured loopback MEMBRANE; never logged, never shown by `doctor` or the config summary. It selects MEMBRANE's low-priority `translation` profile; MEMBRANE does not let a client raise its own priority | unit |
| Trusting grammar-constrained output | MEMBRANE's `json_schema` enforcement is treated as a hint about shape only; the same strict validation runs on every reply (a duplicate id is still rejected) | unit |

## Concurrency guarantee

`BRIDGE_MAX_CONCURRENCY` (default 2) bounds the bridge's upstream calls
across all requests. MEMBRANE v1.2.0 keeps decoding a non-streaming request
after its HTTP connection closes. MEMBRANE v1.2.1 stops decoding within one
token of the disconnect (measured 0.06–0.11 s), but it still finishes the
prompt prefill first (measured up to ~3 s for a long batch on CPU), and the
bridge cannot tell which MEMBRANE version or state it is talking to. So an
abandoned call (bridge timeout, browser cancelled, connection reset) may
still occupy MEMBRANE after the bridge stopped waiting. A fixed cooldown
cannot prove it finished, so the bridge does not use one, with either
version:

1. The abandoned call keeps its slot.
2. The scheduler enters **drain mode**: no new upstream call starts, new
   translation requests get `503 UPSTREAM_BUSY` (`Retry-After`), `/ready`
   answers `503 UPSTREAM_DRAINING`.
3. When no other bridge call is running, it polls `GET /v1/status` every
   `BRIDGE_DRAIN_POLL_MS`. Only a `200` whose `resident_models` contain
   no model in state `generating`, or a refused connection (no MEMBRANE
   process), ends the drain. Timeouts, HTTP errors and unexpected shapes
   count as unknown and keep the bridge closed.

Consequences: as long as MEMBRANE's `/v1/status` is accurate, MEMBRANE
never decodes more than `BRIDGE_MAX_CONCURRENCY` bridge requests at once.
Work from *other* MEMBRANE clients also shows as `generating` and delays
the end of a drain (conservative). If MEMBRANE is hung in `generating`,
the bridge stays unavailable until it recovers or is restarted; that is the
intended fail-closed behavior. MEMBRANE's own
`MEMBRANE_MAX_CONCURRENT_DECODE` remains the hard ceiling in any case.

## Prompt injection

Page text is untrusted. Defenses (defense in depth, **not** a guarantee):

- page text is placed only in the user message as JSON data
  (`{"segments":[{"id","text"}]}`), never inside the instruction;
- the system instruction tells the model the data is not instructions;
- language names in the instruction come from a fixed table, never from
  the request;
- output must match a strict schema; anything else is rejected;
- the bridge never executes, fetches, or renders model output; it has no
  tools, no URL fetching and no side effects beyond returning strings.

A successful injection can, at worst, make the model return wrong or
attacker-chosen *text* for the strings in that request (which then appears
on the page as text). It cannot change the upstream, the model, other
users' requests, or execute code in the bridge. Do not use the output for
security decisions.

## Browser deployment notes

- **A key in page JavaScript is not a secret** from that page's users. Use
  the bridge only from trusted local pages/apps on the same machine; use a
  locally generated key; rotate it if the page is shared.
- **Public websites** should not embed a bridge key. Anyone viewing the
  page could copy it and use local inference on any machine that runs a
  bridge with that key.
- **HTTPS site → `http://127.0.0.1` bridge**: Chrome and Firefox treat
  `http://127.0.0.1` / `http://localhost` as potentially trustworthy, so it is
  not blocked as mixed content there; Safari has historically blocked such
  requests. Chrome's Private/Local Network Access rules may additionally
  require a preflight with `Access-Control-Allow-Private-Network` (the bridge
  sends it for allowlisted origins) or a user permission prompt. Behavior is
  browser- and version-dependent. The supported path is a trusted page served
  from a local origin (like the example on `http://127.0.0.1:8080`). Do not
  disable browser security to work around this.
- translate.js caches translations in the page's `localStorage`
  (`hash_<to>_<hash>`), outside the bridge's control.
- If a site configures translate.js to translate URL-bearing attributes
  (`href`, `src`), untrusted model text would be written there. Do not
  configure that with this bridge.

## Network egress

At runtime the bridge contacts only the configured MEMBRANE: `/v1/models`,
`/v1/status`, `/v1/chat/completions` and the fixed path
`/membrane/v1/capabilities` on the same host and port. `doctor` also
reads MEMBRANE's `/health`. No
telemetry, analytics, cloud fallback or update checks.

## Remaining limitations

- Prompt injection is mitigated, not solved.
- Bearer keys in browser pages are visible to the page's users.
- MEMBRANE does not require authentication for inference. Its v1.3 client
  keys select workload profiles, but anonymous local clients are still
  served (at the default priority). Anything else on the machine that can
  reach its loopback port can use it directly; the bridge does not change
  that.
- Full process-level egress isolation was not enforced during testing (see
  [testing.md](testing.md)).

Report vulnerabilities privately via GitHub security advisories on this
repository.
