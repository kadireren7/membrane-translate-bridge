# Configuration

All settings are environment variables, optionally loaded with
`--env-file <path>` (see `.env.example`). Startup validation fails closed:
any problem stops the bridge with a list of what to fix. The API key is
never printed.

## Required

| Variable | Notes |
|---|---|
| `MEMBRANE_BASE_URL` | e.g. `http://127.0.0.1:8642/v1`. Must be http(s), loopback host, path ending `/v1`, no credentials/query. |
| `MEMBRANE_MODEL` | Exact name from `membrane model list`. No default is ever assumed. |
| `BRIDGE_API_KEY` | ≥ 32 printable ASCII characters. Generate: `membrane-translate-bridge keygen` (32 bytes from the OS CSPRNG, base64url). Equivalent without the CLI: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |

## Network

| Variable | Default | Notes |
|---|---|---|
| `BRIDGE_HOST` | `127.0.0.1` | Loopback only (`127.0.0.0/8`, `::1`, `localhost`). Anything else is rejected; remote mode is out of scope for this prototype. |
| `BRIDGE_PORT` | `8643` | |
| `BRIDGE_ALLOWED_ORIGINS` | empty | Comma-separated exact origins (`http://127.0.0.1:8080`). Must be the browser serialization: scheme + host + non-default port, no trailing slash, no path. `*` and `null` are rejected. Empty = browser access disabled. |

## Scheduling and timeouts

| Variable | Default | Rationale |
|---|---|---|
| `BRIDGE_MAX_CONCURRENCY` | `2` | Global upstream calls at once, across all requests. Matches MEMBRANE's default `MEMBRANE_MAX_CONCURRENT_DECODE=2`. Use `1` on slow machines. Range 1–8. |
| `BRIDGE_MAX_QUEUE` | `16` | Translation requests admitted at once (waiting or running). Beyond this: immediate `503` + `Retry-After`. |
| `BRIDGE_REQUEST_TIMEOUT_MS` | `60000` | Whole-request deadline including queueing and retries. |
| `BRIDGE_QUEUE_TIMEOUT_MS` | `30000` (≤ request timeout) | Max wait for an inference slot. |
| `BRIDGE_UPSTREAM_TIMEOUT_MS` | `45000` (≤ request timeout) | One MEMBRANE call. Timeouts are not retried. |
| `BRIDGE_DRAIN_POLL_MS` | `1000` | Poll interval of MEMBRANE `GET /v1/status` while draining. After an upstream call is abandoned (timeout, client gone, connection reset) MEMBRANE may still be decoding it, so the bridge starts **no** new upstream call until all its other calls finished and `/v1/status` shows no model `generating` (or MEMBRANE refuses connections). There is no timed release; see [security.md](security.md#concurrency-guarantee). Range 100–60000. |
| `BRIDGE_MAX_RETRIES` | `2` | Extra attempts for transient failures (busy, connection, 5xx). |

## Input limits

| Variable | Default | Notes |
|---|---|---|
| `BRIDGE_MAX_BODY_BYTES` | `1048576` | Checked against `Content-Length` and while streaming the body. |
| `BRIDGE_MAX_SEGMENTS` | `500` | Strings per request (a page section can be several hundred). |
| `BRIDGE_MAX_SEGMENT_CHARS` | `2000` | Per string. Longer strings are rejected, never silently split. |
| `BRIDGE_MAX_REQUEST_CHARS` | `50000` | Total characters per request. |

## Batching (token values are estimates)

No tokenizer is consulted. Tokens are estimated as `ceil(UTF-8 bytes / 3)`
(conservative for Latin text, about one token per CJK character), plus 8
tokens overhead per string.

| Variable | Default | Notes |
|---|---|---|
| `BRIDGE_BATCH_MAX_SEGMENTS` | `24` | Strings per upstream call. |
| `BRIDGE_BATCH_MAX_INPUT_TOKENS` | `1200` | Estimated input tokens per call (prompt overhead excluded); keeps small models' context use modest. |
| `BRIDGE_MAX_OUTPUT_TOKENS` | `2048` | Ceiling for `max_tokens`. Each batch requests `min(ceiling, 32 + Σ(2 × est + 16))`. A string whose reserve alone exceeds the ceiling is rejected with 413. |
| `BRIDGE_MAX_UPSTREAM_RESPONSE_BYTES` | `1048576` | Larger MEMBRANE responses are rejected. |

Batch size is **not** derived from the hardware. MEMBRANE plans each
request's context from its own prompt and `max_tokens` (the response's
`membrane.context`), and refuses one that cannot fit (`NO_FEASIBLE_CONTEXT`,
`CTX_TOO_SMALL_FOR_PROMPT`). The limits above therefore bound latency, the
amount of work lost when one batch fails, and how much a small model is asked
to keep consistent. They are not a capacity estimate. A GPU does not make
large batches more reliable, so hardware-aware batch sizing was not added.

## MEMBRANE v1.3 integration (optional)

| Variable | Default | Notes |
|---|---|---|
| `BRIDGE_STRUCTURED_OUTPUT` | `off` | Default `off`: prompt-only JSON, checked by the bridge's strict validation. It is opt-in because in the one measurement (Qwen2.5-1.5B, CPU) grammar enforcement made each call ~35% slower and changed no structural outcome ([testing.md](testing.md)). `auto`: if `GET /membrane/v1/capabilities` lists `json_schema` with `"enforcement": "grammar"`, each batch is sent with a `response_format` that pins the exact output shape: a `translations` array with exactly one entry per segment, `id` limited to that batch's ids, and `text` a string. Batches over 256 strings use `json_object`. The answer is cached for 60 s; if MEMBRANE cannot be asked, the bridge uses the prompt-only path and asks again after 5 s. Older MEMBRANE has no such endpoint (404), so nothing changes for it. The bridge's strict validation runs either way. `off`: never send `response_format` and never probe. |
| `MEMBRANE_API_KEY` | not set | A MEMBRANE client key, created with `membrane profile add-client translate-bridge --profile translation`. It is sent as `Authorization: Bearer` on chat completions only, so MEMBRANE schedules the bridge's work under its low-priority `translation` profile (priority 30, one at a time, bounded queue). It must differ from `BRIDGE_API_KEY`, and it is never logged or shown by `doctor`. Without it, MEMBRANE treats the bridge as an anonymous client. |

The bridge also sends `X-Membrane-Deadline-Ms` (the time left for that call)
on every chat completion. MEMBRANE v1.3 stops queued or running work at that
deadline; older versions ignore the header.

## Cache (memory only)

| Variable | Default | Notes |
|---|---|---|
| `BRIDGE_CACHE_ENABLED` | `true` | `false` disables storing and lookup. |
| `BRIDGE_CACHE_MAX_ENTRIES` | `5000` | LRU. |
| `BRIDGE_CACHE_MAX_BYTES` | `16777216` | Approximate retained size. |
| `BRIDGE_CACHE_TTL_MS` | `3600000` | |

Keys are SHA-256 over: prompt/protocol version, upstream URL, model, source
language (or `auto`), target language, generation settings, exact source
text. Only validated translations are stored. Nothing is written to disk;
cached text lives in process memory until evicted, expired or the process
exits.

## Logging

`BRIDGE_LOG_FORMAT=text|json` (default `text`), to stderr. One line per
request: request id, method, path, status, elapsed ms, segment count, cache
hits/misses, batches, attempts, error code. Never page text, translations,
prompts, keys or headers.

These defaults are starting points, not measured throughput claims.
