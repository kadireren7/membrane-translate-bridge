# Upstream contracts (audited)

Everything the bridge relies on was read from upstream source at the commits
below. Anything that could not be verified is listed under "Open questions".

## translate.js

| | |
|---|---|
| Repository | https://github.com/xnx3/translate |
| Audited commit | `93d61fe1d0bcf3fad1f213794a39b5c55ddbc422` (2026-12-14) |
| Version string | `translate.version = '4.2.1.20261212'` |
| File | `translate.js/translate.js` (693,418 bytes, SHA-256 `48c530b39d942dc226d2b3bc1051cfc13b0f57a980353de57effe5d3c1df953b`) |
| License | MIT |

Line numbers below refer to that file at that commit.

### Configuration API (verified)

| API | Source | Behavior |
|---|---|---|
| `translate.request.setHost(hosts)` | ~L11660 | Calls `translate.service.use('translate.service')`, sets `translate.request.api.host`, clears the host queue cached in `localStorage`, immediately runs the multi-host speed test, and schedules `initRequest()` 3 s later. |
| `translate.request.api.host` | L11105 | Default `['https://api-translate.zvo.cn/','https://america.api.translate.zvo.cn/']` (the cloud service). |
| `translate.request.api.translate` | L11116 | `'translate.json'` |
| `translate.request.api.language` | L11115 | `'language.json'` (only used by the built-in language `<select>`; may also be set to an inline array, no request then). |
| `translate.request.api.connectTest` | L11118 | `'connectTest.json'`; empty string disables the speed test (`checkResponseSpeed` returns early). |
| `translate.request.api.init` | L11119 | `'init.json'` (version check); empty string disables it. |
| `translate.request.api.ip` | L11117 | `''` in v4 (disabled by default). |
| `translate.request.appendHeaders` | L11747 | Object merged into the headers of **every** request (`buildHeaders`, L12117). This is how `Authorization: Bearer …` is sent. |
| `translate.request.appendParams` | L11733 | Extra form fields on every request (not used by the bridge; never put secrets here, they would be sent as form data). |
| `translate.service.use(name)` | L10929 | `'translate.service'` = self-hosted API protocol (the one the bridge implements). Other names switch to Edge/cloud channels. |
| `translate.language.setLocal(id)` | L8401 | Declares the page's original language. |
| `translate.changeLanguage(id)` / `translate.reset()` | L1225 / L13053 | Switch target / restore original text. |
| `translate.selectLanguageTag.show` | L471 | `false` hides the built-in `<select>`. |

### Request: `POST {host}translate.json?v={version}`

Built by `translate.request.post` → `send` → `buildPostParams` (L12054–12110)
and `buildHeaders` (L12117–12145), called from `translate.execute` (L5417):

- Method `POST`, `XMLHttpRequest` (SSE/fetch path only if
  `translate.request.sse.use === true`; off by default).
- Headers: `content-type: application/x-www-form-urlencoded`,
  `currentpage: <window.location.href>` (always, for the
  `translate.service` channel), plus every `appendHeaders` entry.
  Because of `authorization` and `currentpage`, browsers send a CORS preflight.
- Body: `key=value` pairs joined with `&` **without** encoding by
  `buildPostParams`; the caller pre-encodes `text`:
  - `from` — the source language id translate.js detected locally for this
    group of strings (e.g. `english`, `chinese_simplified`, or the detector
    label `romance` for non-English Latin-script text);
  - `to` — target language id;
  - `text` — `encodeURIComponent(JSON.stringify([...strings]))`;
  - `browserDefaultLanguage` — always added;
  - `appendParams` entries, `key` (enterprise mode only), `stream=1` (SSE only).
- One request per detected source language per `execute()`; it can contain
  hundreds of strings. translate.js itself splits text nodes into fragments
  around URLs, `{…}` and markup-like text before sending (observed in the
  browser test: `"Hello {name}, …"` was sent as `"Hello "`, `"name"`,
  `"you have 3 new messages."`).

### Response (verified in the `translate.request.post` callback, L5721–5787)

```json
{ "result": 1, "info": "success", "from": "<as sent>", "to": "<as sent>", "text": ["…", "…"] }
```

- `result` must be `1`; anything else is a failure: translate.js logs
  `info`, marks the request failed and renders nothing.
- `text[i]` is matched to request index `i` (`renderTranslateResultItems`).
  A `null` entry is skipped.
- `from`/`to` from the response override the request values and are used as
  lookup keys, so the bridge echoes the exact request values.
- **Non-200** status → `abnormalFunc` → request marked failed, nothing
  rendered. The bridge's error statuses therefore also leave the page unchanged.
- **Containment rule (L5664):** if a returned string contains the original
  string (case-insensitive), translate.js discards it and shows the original.
  An "echo" from a weak model is therefore never rendered as a translation.
- Successful results are cached by translate.js in `localStorage` as
  `hash_<to>_<hash>` (L5690). This is browser-side retention outside the bridge.

### How results reach the DOM (verified)

- Text nodes: `node.nodeValue = …` (L2244, L6510).
- Attributes / properties: `node[attribute] = …` / `input.value = …`
  (L6318–L6321); default translated attributes are text-like (`title`,
  `alt`, `placeholder`, input `value`).
- No `innerHTML` is used for translated text. In the browser test, model
  output containing `<img onerror>` / `<script>` rendered as literal text and
  did not execute.
- Caveat: a site can configure extra translated attributes
  (`translate.element.tagAttribute`). Translating URL-bearing attributes
  (`href`, `src`) with untrusted model output would be unsafe; the bridge
  cannot prevent a site from configuring that.

### Other network behavior

- `connectTest.json` and `init.json` go to the configured host. The bridge
  does not implement them; the example disables both (they must be set to
  `''` **before** `setHost()`).
- `resourcesUrl: '//res.zvo.cn/translate'` and `msg.js` loading exist for
  optional UI features not used by the example. The example page's CSP
  (`connect-src`/`script-src`/`img-src` limited to the page and the bridge)
  blocks them in any case; none were attempted during the browser test.

## MEMBRANE

| | |
|---|---|
| Repository | https://github.com/kadireren7/membrane |
| Audited release | `v1.2.0` (tag commit `5989121b192875818f7250dee10485650113a7f2`) |
| Audited source/docs | `main` at `61880cd56a4b96f388540937ff1bf951080ed9ac` (docs-only changes after v1.2.0) |
| Sources | `docs/server.md`, `docs/api-contract.md`, `tools/membrane/server.cpp`, `tools/membrane-run/product_cli.h` (`MEMBRANE_VERSION "1.2.0"`) |

### Endpoints used

- `GET /v1/models` → OpenAI list shape `{"object":"list","data":[{"id":…}]}`;
  `id` is the name given to `membrane model add`. Never triggers inference.
- `POST /v1/chat/completions`, non-streaming:
  - accepted: `model`, `messages` (`{role, content}`), `max_tokens`
    (default 512), `stop`, `stream`.
  - `temperature`/`top_p`/`seed`/… are accepted and **ignored**: decoding is
    greedy only. The bridge does not send them.
  - `response_format` (non-text) → `400 UNSUPPORTED_RESPONSE_FORMAT`;
    `tools` → `400 UNSUPPORTED_TOOL_CALLING`. The bridge sends neither.
  - response: OpenAI shape, `choices[0].message.content`,
    `finish_reason` = `"stop"` (EOG token or stop sequence) or `"length"`.
  - `model` omitted → server `default_model`; the bridge always sends the
    explicit configured model.
- `GET /v1/status` (MEMBRANE-specific, `docs/server.md`; `handle_status` in
  `server.cpp`): `resident_models[].state` is one of `loading`, `ready`,
  `generating`, `unloading`, `error`; `generating` means at least one request
  is decoding on that model (`decode_inflight > 0`). Used only as the idle
  probe while draining.
- `GET /health` (`{"status":"ok","version":…}`) is used only by `doctor`.

### Errors (frozen contract `{"error":{"code","message"}}`)

| Status | Code | Bridge handling |
|---|---|---|
| 503 | `SERVER_BUSY` (with `Retry-After`), `MODEL_SWITCH_BUSY`, `RESIDENCY_EXHAUSTED` | retried with bounded backoff |
| 404 | `MODEL_NOT_FOUND` | `503 MODEL_NOT_AVAILABLE`, no retry |
| 400 | `CTX_TOO_SMALL_FOR_PROMPT` | `502`, advises lowering the batch budget |
| 503 | `NO_FEASIBLE_CONTEXT` | `502`, no retry |
| 500 | `GENERATION_FAILED` / planner codes | retried once (bounded) |
| other 4xx | — | `502`, no retry |

### Concurrency and cancellation

- `MEMBRANE_MAX_CONCURRENT_DECODE` default **2**; admission of at most **8**
  in-flight chat requests, beyond that `503 SERVER_BUSY`.
- v1.2.0: client disconnect stops generation **only for streaming
  requests**. A non-streaming request whose client disconnects keeps
  decoding until EOG or `max_tokens` (`server.cpp`: the non-streaming path
  has no disconnect polling; `docs/server.md` "Not implemented").
- v1.2.1 (released 2026-12-17): a non-streaming request stops decoding when
  its client disconnects (checked per token; `docs/server.md`
  "Non-streaming cancellation"). Prompt prefill is not interruptible, so
  MEMBRANE can stay busy for the length of the prefill after a disconnect.
- Either way the bridge enters a drain mode after any abandoned call and
  starts no new work until `/v1/status` shows no model generating (see
  security.md), and bounds `max_tokens` per batch. With v1.2.1 the drain
  is shorter; it is not removed.
- No authentication; loopback bind by default. The bridge must never expose
  it to browsers directly.

### MEMBRANE v1.3 additions (optional, detected)

Audited on the v1.3 development branch (milestones N–R) and run against a
local build. The bridge uses only these:

- `GET /membrane/v1/capabilities`: `response_format` lists `json_schema`
  and `structured_output.enforcement` is `"grammar"`. MEMBRANE 1.2.x
  answers 404, and then the bridge sends no `response_format` (1.2.x would
  reject it with `400 UNSUPPORTED_RESPONSE_FORMAT`).
- `response_format: {"type":"json_schema", …}`: enforced token by token by
  a llama.cpp grammar and re-validated by MEMBRANE. The subset the bridge
  uses is `type`, `properties`, `required`, `additionalProperties: false`,
  `items`, `minItems`/`maxItems` and `enum` (≤ 256 values). That guarantees
  the shape, not the translation.
- `Authorization: Bearer <client key>`: selects the client's workload
  profile. `X-Membrane-Deadline-Ms`: the deadline for one call.
- New error codes and how the bridge handles them:

| Status | Code | Bridge handling |
|---|---|---|
| 429 | `WORKLOAD_QUEUE_FULL` (with `Retry-After`) | retried with bounded backoff |
| 500 | `STRUCTURED_OUTPUT_INVALID` | treated as invalid model output: smaller batches, one stricter retry, then `502 INVALID_MODEL_OUTPUT` |
| 503 | `DEADLINE_EXCEEDED` | `504 UPSTREAM_TIMEOUT`, no retry |
| 503 | `RESOURCE_BUDGET_EXCEEDED` | `502`, no retry, points to `membrane budget status` |
| 403/400 | `PROFILE_NOT_ALLOWED`, `UNKNOWN_PROFILE` | `502`, no retry, points to `MEMBRANE_API_KEY` |
| 400 | `MAX_TOKENS_EXCEEDS_PROFILE` | `502`, no retry, points to `BRIDGE_MAX_OUTPUT_TOKENS` |
| 400 | `UNSUPPORTED_SCHEMA`, `SCHEMA_TOO_COMPLEX`, `UNSUPPORTED_RESPONSE_FORMAT`, `GRAMMAR_COMPILE_FAILED` | `502`, no retry |

## Open questions

1. **Official custom-API path.** The audited source has no separate
   "custom API" adapter; `setHost()` + `appendHeaders` with the
   `translate.service` protocol is the supported way to point translate.js at
   a private service. Confirmation from the maintainer that this is the
   intended integration path is pending.
2. **Header-based auth on every request.** `appendHeaders` applies to all
   requests, including `language.json`; this is what the bridge expects.
   Not confirmed whether future versions plan a narrower per-endpoint option.
3. **SSE (`stream=1`).** Not implemented by the bridge. translate.js
   consumes a plain JSON 200 response on its SSE path (L11436 comment and
   code), so it should degrade correctly; not exercised in the browser test.
4. **`from` values.** The bridge accepts the language ids it lists plus
   `auto`/`romance`. If translate.js's detector emits another label (e.g.
   for an unsupported script) the bridge returns `400 UNSUPPORTED_LANGUAGE`
   for that group and translate.js keeps the original text.
5. **MEMBRANE behavior under real load** was not measured. A smoke run with
   MEMBRANE 1.2.0 confirmed that a non-streaming request keeps decoding
   after the client disconnects (`/v1/status` stayed `generating` ~7 s).
6. **URL fragmentation.** translate.js sends `https:`, the host and the path
   of a URL in text as separate strings, so a model can translate a path
   fragment. Whether translate.js intends URLs in text to be translatable
   is open.
