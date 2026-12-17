# Testing and validation status

## Commands

```bash
npm ci
npm run typecheck        # strict TypeScript, src + tests
npm run build
npm test                 # deterministic unit + HTTP integration tests
npm run smoke:package    # npm pack -> clean install -> CLI -> live HTTP translate
```

Tests use Node's built-in test runner and an instrumented **fake MEMBRANE**
HTTP server (`test/helpers.ts`). No model is downloaded or needed.
Concurrency tests use manual gates; time-based scheduler tests use Node's
mock timers. A few HTTP timeout tests use the 1 s configuration minimum.

## Automated tests (105)

| File | Tests | Covers |
|---|---|---|
| `test/config.test.ts` | 12 | valid config and defaults, missing key, short key, missing model, wildcard/null/malformed origins, non-loopback bind, unsafe upstream URLs, invalid limits, timeout scaling, no key in summaries/errors, version sync |
| `test/validation.test.ts` | 25 | strict JSON (duplicate keys, prose, surrogates, depth, prototype safety); language ids/aliases/`romance`; translate.js form and JSON requests, empty strings, malformed input, limits; model output: valid, reordered, missing/duplicate/unexpected ids, duplicate JSON keys, wrong types, extra fields, malformed/incomplete/prose, truncation, placeholders/URLs, runaway length, HTML-like text, single-fence normalization |
| `test/cache-queue.test.ts` | 15 | cache hit/miss, language/model/upstream/version isolation, LRU and byte eviction, TTL, disabled; scheduler global bound, concurrency 1, admission bound, fairness, cancellation while queued, queue timeout, drain after an abandoned call (no timed release, no probe while a live call runs, probe errors keep it closed), shutdown |
| `test/translator.test.ts` | 9 | deterministic order-preserving batching, token-estimate budgets, oversized string rejection, `max_tokens` bound, prompt keeps page text out of the instruction, auto-detect wording, strict retry wording, whitespace restore |
| `test/server.test.ts` | 44 | real HTTP server: byte-exact translate.js request fixture and response shape, JSON parity, Unicode/empty/duplicates/order, multi-batch order, unsupported language, oversized and malformed bodies, language.json, 404/405; auth missing/wrong/Basic/query-string/correct, secrets and text absent from logs; CORS allow/deny/null/lookalike origins, preflight (headers, methods, PNA), Host/DNS-rebinding, security headers; health/ready (no inference, missing model, upstream down); unregistered model, MODEL_NOT_FOUND, unavailable upstream, malformed reply with bounded split/strict retries, recovery via smaller batch, wrong-shape response, busy retry and retry limit, no retry on 4xx, truncation, timeout without retry, deadline during retries, client cancellation stopping upstream and queued batches; abandoned upstream work: fake MEMBRANE keeps decoding after the bridge times out, bridge answers 503 `UPSTREAM_BUSY` and `/ready` `UPSTREAM_DRAINING`, actual peak upstream decodes stay at the limit, recovery once `/v1/status` is idle, unknown/malformed `/v1/status` keeps it closed, refused connection releases; global peak concurrency = 2 across 6 parallel requests, queue overload 503 + Retry-After; cache through API, invalid output not cached, cache disabled; HTML/script/Markdown/injection strings returned as plain strings; dropped placeholder rejected; egress only to configured upstream; shutdown |

## Validation matrix (v0.1.0)

| Area | Implemented | Unit tested | HTTP integration tested | Real MEMBRANE | Real browser | Maintainer confirmed |
|---|---|---|---|---|---|---|
| `/translate.json` contract | yes | yes | yes (fixture of translate.js 4.2.1 request) | **blocked** | yes (translate.js 4.2.1, fake upstream) | no |
| Bearer auth via `appendHeaders` | yes | yes | yes | n/a | yes | no |
| Origin allowlist / preflight | yes | yes | yes | n/a | yes (allowed + denied origin) | no |
| Host check (rebinding) | yes | yes | yes | n/a | no | no |
| Strict output validation | yes | yes | yes | **blocked** | yes (malformed → page unchanged) | no |
| HTML/script output safety | n/a (strings only) | yes | yes | n/a | yes (translate.js + textContent demo; no execution) | no |
| Global concurrency / queue | yes | yes | yes (peak 2 observed) | **blocked** | no | no |
| Retries / timeouts / cancellation | yes | yes | yes | **blocked** | no | no |
| Cache | yes | yes | yes | **blocked** | no | no |
| `/language.json` | yes | — | yes | n/a | not exercised (example hides the select) | no |
| Package / CLI | yes | — | smoke (pack, install, start, translate) | — | — | — |
| Cross-platform | yes | CI matrix: Ubuntu, Windows, macOS × Node 24, 26 | CI | no | — | — |

## Real browser test (performed)

Environment: Windows 11, the Claude desktop app's built-in Chromium browser
pane, Node 26.15.0. Fake MEMBRANE on `127.0.0.1:8642`, the built bridge
(`node dist/cli.js start`) on `127.0.0.1:8643`, `serve.mjs` on
`127.0.0.1:8080`.

Observed:

1. Initial load and language switch to Deutsch: one `OPTIONS` (204) and one
   `POST /translate.json?v=4.2.1.20261212` (200) to the bridge; text nodes,
   `placeholder` and `<title>` were rendered with the bridge's output.
2. First attempt used fake output that contained the source text; translate.js
   discarded every string (its containment rule) — documented in
   upstream-contracts.md. The fake now marks text without containing it.
3. Restore original: all text back to English.
4. Fake in `malformed` mode, switch to 日本語: bridge `502
   INVALID_MODEL_OUTPUT`; page text unchanged.
5. Fake in `html` mode (`<img onerror>`/`<script>` in every string), switch to
   简体中文: payload rendered as literal text; no `<img>`/`<script>` elements
   created; the test flag set by the payload stayed 0.
6. Same page served from `http://localhost:8080` (not allowlisted): preflight
   `403`, browser blocked the POST, page unchanged.
7. Safe demo: results applied via `textContent`, HTML payload inert;
   `klingon` → `UNSUPPORTED_LANGUAGE`, original kept.
8. Bridge log for the session: metadata only; neither the API key nor page
   text appeared.

## Offline / egress validation (performed, browser-level only)

- **Browser-level, enforced:** the example page's CSP restricts
  `connect-src`, `script-src` and `img-src` to the page origin and the
  bridge; the browser itself would block any other destination. The browser
  network log for the whole session contained only `127.0.0.1:8080`,
  `localhost:8080` and `127.0.0.1:8643`; no CSP violations were reported;
  no request to translate.js's cloud hosts, `connectTest.json`, `init.json`
  or `ip.json` occurred.
- **Bridge process:** an automated test wraps the bridge's `fetch` and
  asserts every outbound URL starts with the configured MEMBRANE base URL,
  including when the request body/headers try to name another upstream.
- **Not done:** full process-level isolation (OS firewall blocking all
  non-loopback egress for the Node process). Node 26's permission model only
  offers all-or-nothing `--allow-net`, and an OS firewall rule needs
  administrator changes that were not made. **No "fully offline" claim is
  made.**

## Real MEMBRANE smoke: BLOCKED

No MEMBRANE executable, no running `membrane serve` on `127.0.0.1:8642` and no
GGUF model were present on the build machine, and no compiler toolchain to
build MEMBRANE. Per policy, nothing was downloaded. Mock-based tests do not
substitute for this gate. To run it, see [handoff.md](handoff.md#real-membrane-smoke).

## Model quality

Not evaluated. MEMBRANE provides inference; translation quality depends
entirely on the registered model. Small models may echo the source, mistranslate,
or produce invalid JSON; the bridge rejects invalid output, and translate.js
discards echoed text, but neither can detect a fluent wrong translation.
