# Testing and validation status

## Commands

```bash
npm ci
npm run typecheck        # strict TypeScript, src + tests
npm run build
npm test                 # deterministic unit + HTTP integration tests
npm run smoke:package    # npm pack -> clean install -> CLI -> live HTTP translate
# with a real MEMBRANE + running bridge:
BRIDGE_API_KEY=... node scripts/real-smoke.mjs
```

Tests use Node's built-in test runner and an instrumented **fake MEMBRANE**
HTTP server (`test/helpers.ts`). No model is downloaded or needed.
Concurrency tests use manual gates; time-based scheduler tests use Node's
mock timers. A few HTTP timeout tests use the 1 s configuration minimum.

## Automated tests (127)

| File | Tests | Covers |
|---|---|---|
| `test/config.test.ts` | 12 | valid config and defaults, missing key, short key, missing model, wildcard/null/malformed origins, non-loopback bind, unsafe upstream URLs, invalid limits, timeout scaling, no key in summaries/errors, version sync |
| `test/validation.test.ts` | 25 | strict JSON (duplicate keys, prose, surrogates, depth, prototype safety); language ids/aliases/`romance`; translate.js form and JSON requests, empty strings, malformed input, limits; model output: valid, reordered, missing/duplicate/unexpected ids, duplicate JSON keys, wrong types, extra fields, malformed/incomplete/prose, truncation, placeholders/URLs, runaway length, HTML-like text, single-fence normalization |
| `test/cache-queue.test.ts` | 15 | cache hit/miss, language/model/upstream/version isolation, LRU and byte eviction, TTL, disabled; scheduler global bound, concurrency 1, admission bound, fairness, cancellation while queued, queue timeout, drain after an abandoned call (no timed release, no probe while a live call runs, probe errors keep it closed), shutdown |
| `test/translator.test.ts` | 9 | deterministic order-preserving batching, token-estimate budgets, oversized string rejection, `max_tokens` bound, prompt keeps page text out of the instruction, auto-detect wording, strict retry wording, whitespace restore |
| `test/structured.test.ts` | 21 | MEMBRANE v1.3: `response_format` sent only when capabilities advertise grammar-enforced `json_schema` (none for a 404, a text-only list or an unreadable answer; answer cached; `off` switch); per-batch schema shape and the 256-segment `json_object` fallback; strict validation still rejects duplicate and unexpected ids under the grammar; `STRUCTURED_OUTPUT_INVALID` handled as invalid output with bounded retries; MEMBRANE client key sent upstream, never the bridge key, never logged; bounded deadline header; key validation; `WORKLOAD_QUEUE_FULL` retried; budget, identity, max-tokens and schema errors not retried; `DEADLINE_EXCEEDED` as timeout |
| `test/server.test.ts` | 45 | real HTTP server: byte-exact translate.js request fixture and response shape, JSON parity, Unicode/empty/duplicates/order, multi-batch order, unsupported language, oversized and malformed bodies, language.json, 404/405; auth missing/wrong/Basic/query-string/correct, secrets and text absent from logs; CORS allow/deny/null/lookalike origins, preflight (headers, methods, PNA), Host/DNS-rebinding, security headers; health/ready (no inference, missing model, upstream down); unregistered model, MODEL_NOT_FOUND, unavailable upstream, malformed reply with bounded split/strict retries, recovery via smaller batch, wrong-shape response, busy retry and retry limit, no retry on 4xx, truncation, timeout without retry, deadline during retries, client cancellation stopping upstream and queued batches; abandoned upstream work: fake MEMBRANE keeps decoding after the bridge times out, bridge answers 503 `UPSTREAM_BUSY` and `/ready` `UPSTREAM_DRAINING`, actual peak upstream decodes stay at the limit, recovery once `/v1/status` is idle, unknown/malformed `/v1/status` keeps it closed, refused connection releases; global peak concurrency = 2 across 6 parallel requests, queue overload 503 + Retry-After; cache through API, invalid output not cached, source-identical reply returned but not cached, cache disabled; HTML/script/Markdown/injection strings returned as plain strings; dropped placeholder rejected; egress only to configured upstream; shutdown |

## Validation matrix (v0.1.0)

| Area | Implemented | Unit tested | HTTP integration tested | Real MEMBRANE | Real browser | Maintainer confirmed |
|---|---|---|---|---|---|---|
| `/translate.json` contract | yes | yes | yes (fixture of translate.js 4.2.1 request) | yes (MEMBRANE 1.2.0, Qwen2.5-1.5B) | yes (translate.js 4.2.1, fake and real upstream) | no |
| Bearer auth via `appendHeaders` | yes | yes | yes | n/a | yes | no |
| Origin allowlist / preflight | yes | yes | yes | n/a | yes (allowed + denied origin) | no |
| Host check (rebinding) | yes | yes | yes | n/a | no | no |
| Strict output validation | yes | yes | yes | yes (all replies valid; no invalid output occurred) | yes (malformed → page unchanged) | no |
| HTML/script output safety | n/a (strings only) | yes | yes | n/a | yes (translate.js + textContent demo; no execution) | no |
| Global concurrency / queue | yes | yes | yes (peak 2 observed) | partial (drain verified; no load test) | no | no |
| Retries / timeouts / cancellation | yes | yes | yes | timeout + drain + upstream down | no | no |
| Cache | yes | yes | yes | yes (hit, 5 ms) | no | no |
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

## Real MEMBRANE smoke (performed)

Environment: Windows 11 x64, CPU inference, Node 26.15.0, bridge 0.1.0
(commit with `scripts/real-smoke.mjs`). MEMBRANE **1.2.0** from the official
release asset `membrane_1.2.0_windows_x86_64.zip` (SHA-256
`0af9323aa901e1629d243b6bdc5203c4560a9e4f3cce917f4dcf837f95f793ef`, matches
the release `SHA256SUMS`; build commit `5989121b`), run portable with
`membrane serve`. Model: `qwen2.5-1.5b-instruct` (Qwen2.5-1.5B-Instruct
GGUF Q4_K_M, 1.07 GiB) installed with `membrane model install` from
MEMBRANE's catalog. MEMBRANE configuration and adaptive settings untouched.

| Check | Result |
|---|---|
| `doctor` | all checks OK (MEMBRANE 1.2.0, model registered) |
| `/ready` with no model registered (before install) | `503 MODEL_NOT_AVAILABLE`; translate request refused with no chat call |
| short: english → deutsch, 1 string | 200, validated, 5.5 s (first request, includes model load): "Good morning" → "Guten Morgen" |
| multi-segment: english → french, 3 strings incl. a URL | 200, validated, 5.1 s; URL preserved; translations correct |
| non-English script: english → japanese | 200, validated, 2.5 s; **mistranslated** ("Thank you very much." → a phrase meaning roughly "thanks, it's tough") — model quality, not detectable by validation |
| repeat of the first request | 200 from cache, 5 ms, no MEMBRANE call |
| drain after an abandoned call (bridge with `BRIDGE_UPSTREAM_TIMEOUT_MS=1000`, 2 long strings) | bridge `504 UPSTREAM_TIMEOUT`; MEMBRANE `/v1/status` still `generating`; bridge answered `503 UPSTREAM_BUSY` and `/ready` `503 UPSTREAM_DRAINING`; resumed after 7.2 s when `/v1/status` reported `ready`. This confirms MEMBRANE keeps decoding after the client disconnects. |
| MEMBRANE stopped | `/ready` `503 UPSTREAM_UNAVAILABLE`; translate `503 UPSTREAM_UNAVAILABLE` |
| bridge log | metadata only; API key and page text absent |

Latencies are single observations on one machine, not benchmarks.

### Real browser + real model

The translate.js reference page (unmodified translate.js 4.2.1) against the
bridge and the real model, in the desktop app's Chromium pane: switching to
Deutsch sent one preflight and one `POST` with 23 strings (one batch,
25.6 s, validated). Most text, the input placeholder and a label were
rendered in German; "Restore original" restored English; no element was
created from translated text; the page contacted only `127.0.0.1:8080` and
`127.0.0.1:8643`.

Observed model/integration behavior worth knowing:

- The model returned 4 of 23 strings unchanged (e.g. list items and the
  prompt-injection sample, which it did **not** obey). translate.js discards
  results containing the original, so those stayed English. Since then the
  bridge no longer caches replies identical to the source.
- translate.js sends URL pieces as separate strings (`https:`,
  `example.test`, `garden-guide`), so the bridge's per-string URL check
  cannot protect a URL split that way: `garden-guide` came back as a German
  word and the rendered link text changed. Text-only (no `href` was
  affected), but a reason not to translate URL-bearing attributes.
- Translation quality was uneven (some awkward German wording).

## MEMBRANE v1.3 run: grammar-enforced vs prompt-only JSON (performed)

Windows 11 laptop, CPU only. MEMBRANE built from the v1.3 development
branch, Qwen2.5-1.5B-Instruct Q4_K_M. The bridge used a MEMBRANE client key
on the `translation` profile, cache on. The same 8 fixed requests were run
once with `BRIDGE_STRUCTURED_OUTPUT=auto` (MEMBRANE reported
`json_schema`) and once with `off`:

| Request | auto (grammar) | off (prompt) | Notes on the output (same text in both modes) |
|---|---|---|---|
| EN→TR navigation (4 strings) | 5.5 s | 4.0 s | Ana Sayfa / Ürünler / İletişim / Giriş: correct |
| TR→EN (2 sentences) | 3.9 s | 2.6 s | correct |
| EN→DE product line | 3.2 s | 2.2 s | **wrong**: "jacket" became "Schuh" (shoe), and "Wasserresistendes" is not a German word |
| EN→FR paragraph | 4.8 s | 3.0 s | correct, slightly literal |
| EN→JA (2 strings) | 3.8 s | 2.6 s | understandable, slightly unnatural |
| placeholders EN→TR | 10.5 s, 3 attempts | 7.3 s, 3 attempts | `{name}`, `%d`, `${user}` kept; "Welcome back" became "Üye döndü" ("member returned"): **wrong** |
| URL EN→DE | 3.5 s | 2.5 s | URL kept; article error ("den Anleitung") |
| repeat of request 1 | 2 ms, cache | 5 ms, cache | |

- **Structure.** All 8 were valid in both modes. In both modes the
  placeholder request's first 2-string reply was rejected by the bridge's
  validation and recovered by splitting. On this sample, grammar
  enforcement did not change validity or wording: greedy decoding produced
  the same text. It made each call about 35% slower on this CPU.
- **Decision: opt-in, default `off`.** The grammar rules out malformed or
  incomplete JSON, a failure that costs retries with weaker models and
  larger batches. That failure did not occur in this run, so the benefit is
  unmeasured while the cost is measured. `BRIDGE_STRUCTURED_OUTPUT=auto`
  enables it.
- **MEMBRANE side.** All 9 upstream calls were admitted under the
  `translation` profile. The bridge logged `output=json_schema` or
  `output=prompt` and no text.

## Release run: MEMBRANE v1.3.0 (official Windows ZIP) + bridge 0.2.0 (performed)

2026-12-17, Windows 11 laptop, CPU only, Qwen2.5-1.5B-Instruct Q4_K_M,
`membrane_1.3.0_windows_x86_64.zip` built by CI from the release commit,
the bridge using a MEMBRANE client key mapped to the `translation` profile.
Single bounded runs, not a benchmark.

| Check | Result |
|---|---|
| Low memory | With ~1 GB RAM free (a game was running), MEMBRANE refused to load the model (`NO_FEASIBLE_CONTEXT`); the bridge returned 502 and the translate.js page **kept its original text**. After the game was closed (4.4 GB free) the same click worked. |
| Real browser, Deutsch (prompt-only, default) | translate.js page → 1 batch of 23 strings, valid, 25.4 s. Rendered as text: the `<script>` sample stayed text, no alert, no `<script>`/`<img>` elements created. |
| Restore original | returned the exact English page; a second click on Deutsch was served from translate.js's own browser cache (no request). |
| Auth / origin | no key → 401, wrong key → 401, foreign `Origin` → 403. |
| Bridge cache | repeat request: 1 of 2 strings from the cache. |
| MEMBRANE workload view | requests admitted under profile `translation` (no wait); model reserved once (1.11 GB estimate) plus 36.7 MB KV per request; scheduler `running_by_profile: {translation: 1}`. |
| Grammar mode (`auto`) | Turkish, 4 strings, `output=json_schema`, valid, 8.9 s. |
| Cancellation | client gave up at 4.0 s; MEMBRANE went from `generating` to ready within 0.74 s; the next request succeeded in 2.6 s. The bridge log recorded the abandoned request as status 200 → fixed (now 499). |
| Backward compatibility | same bridge in `auto` mode against MEMBRANE **1.2.0**: no capabilities endpoint detected, prompt-only JSON, 2 strings translated (6.3 s). |
| Logs | no page text, translations or keys in the bridge or MEMBRANE logs. |

Translation quality in this run (model limitation, not a bridge defect):
- German page: 6 of 23 strings came back unchanged (the three list items,
  "Contact", two section headings); "Questions?" → "Frage?"; the model
  rewrote the URL path `garden-guide` → `Garten-Konstrukt`, so a URL can be
  corrupted when it sits inside a sentence.
- Turkish: "Welcome back" → "Üye döndün" (wrong), "Your cart is empty." →
  "Kereste boşdur." ("the lumber is empty"); `{name}` and the URL preserved.
- French ("Bonjour", "Votre commande a été expédiée.", "Paramètres") and
  short German labels were correct; "Ihr Bestell wurde verschickt" is
  ungrammatical.

## Model quality

MEMBRANE provides inference; translation quality depends entirely on the
registered model. With Qwen2.5-1.5B-Instruct, every reply in this run was
valid JSON with the required ids, European-language output was mostly
usable, and a Japanese sentence was fluently wrong. Small models may echo
the source, mistranslate, or produce invalid JSON; the bridge rejects
invalid output and translate.js discards echoes, but neither can detect a
fluent wrong translation. These observations are not a quality ranking.
