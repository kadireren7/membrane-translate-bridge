# MEMBRANE Translation Bridge

**Translate web pages with translate.js using a model running on your own machine.**

A small, authenticated, loopback-only service that speaks translate.js's
`translate.json` protocol and gets its translations from
[MEMBRANE](https://github.com/kadireren7/membrane)'s OpenAI-compatible API.

> This is an independent reference bridge for MEMBRANE and translate.js.
> It is not an official translate.js integration until confirmed upstream.
> Status: **v0.1.0 reference prototype** (pre-release).

```
translate.js  ──POST /translate.json──▶  bridge (127.0.0.1:8643)  ──/v1/chat/completions──▶  MEMBRANE  ──▶  local model
   (browser)      Bearer key + Origin      validate · batch · queue · cache        (127.0.0.1:8642)
```

## What it does

- Accepts translate.js's own request format (`from`, `to`, `text`) and returns its response format.
- Sends page text to MEMBRANE as structured data with a translation-only instruction.
- With MEMBRANE v1.3 and `BRIDGE_STRUCTURED_OUTPUT=auto`, asks for grammar-enforced JSON in the exact output shape (detected, never assumed; off by default).
- Strictly validates every model reply; on any failure returns an error, so translate.js keeps the original text.
- Batches and de-duplicates strings, runs at most 2 inference calls at once across all requests, and caches results in memory.
- Binds to loopback, requires a bearer key, and only answers allowlisted browser origins.

Zero runtime dependencies. Node.js ≥ 22.18 (tested on 24 and 26), Linux, Windows, macOS.

## Install and start

```bash
git clone https://github.com/kadireren7/membrane-translate-bridge
cd membrane-translate-bridge
npm ci
npm run build

cp .env.example .env                 # Windows: copy .env.example .env
node dist/cli.js keygen              # put the output in BRIDGE_API_KEY
# edit .env: MEMBRANE_MODEL (from `membrane model list`), BRIDGE_ALLOWED_ORIGINS

node dist/cli.js doctor --env-file .env
node dist/cli.js start  --env-file .env
```

Or install the release tarball: `npm install -g ./membrane-translate-bridge-0.1.0.tgz`, then
`membrane-translate-bridge start --env-file .env`.

```
MEMBRANE Translation Bridge
Listening:            http://127.0.0.1:8643
Translation endpoint: /translate.json
Upstream:             http://127.0.0.1:8642/v1
Model:                <your model>
Concurrency:          2 (queue 16 requests)
Authentication:       enabled (Authorization: Bearer)
```

## MEMBRANE prerequisites

- MEMBRANE v1.2.0 or later running locally: `membrane serve` (or `membrane service start`).
  v1.3.0 is recommended: grammar-enforced JSON, cancellation of abandoned
  requests, and workload profiles.
- A registered multilingual, instruction-tuned chat model: `membrane model add <name> <file.gguf>`.
- Set `MEMBRANE_MODEL` to that exact name. The bridge never guesses a model.
- Optional with v1.3: run the bridge as MEMBRANE's low-priority `translation`
  workload, so it waits behind your interactive use:
  `membrane profile add-client translate-bridge --profile translation`, then
  put the printed key in `MEMBRANE_API_KEY`. That key is not the browser key.

Translation quality is entirely the model's. MEMBRANE runs inference; it does
not make a model good at translation. Tiny smoke-test models often echo the
input or produce invalid JSON, which the bridge rejects.

## translate.js configuration

```js
translate.request.api.connectTest = '';   // before setHost()
translate.request.api.init = '';
translate.request.setHost('http://127.0.0.1:8643/');
translate.request.appendHeaders = { Authorization: 'Bearer <BRIDGE_API_KEY>' };
translate.language.setLocal('english');
translate.execute();
```

Add the page's origin to `BRIDGE_ALLOWED_ORIGINS`. Full walkthrough:
[docs/translate-js-setup.md](docs/translate-js-setup.md). Runnable page:
[examples/translate-js/](examples/translate-js/README.md).

## API example

```bash
curl -s http://127.0.0.1:8643/translate.json \
  -H "Authorization: Bearer $KEY" \
  --data-urlencode 'from=english' --data-urlencode 'to=deutsch' \
  --data-urlencode 'text=["Hello","Welcome back"]'
```

```json
{"result":1,"info":"success","from":"english","to":"deutsch","text":["Hallo","Willkommen zurück"]}
```

(Illustrative: the wording comes from your model.)

Errors: `{"result":0,"info":"…","code":"UNSUPPORTED_LANGUAGE"}` with an HTTP
error status. Reference: [docs/api.md](docs/api.md) (includes PowerShell).

## Architecture

| Module | Role |
|---|---|
| `src/server.ts` | HTTP routes, body limits, CORS, readiness, shutdown |
| `src/auth.ts` | Host check, Origin allowlist, constant-time bearer auth |
| `src/validation.ts`, `src/strict-json.ts` | request parsing; strict model-output validation |
| `src/translator.ts` | cache → dedupe → batching → retries → reassembly |
| `src/queue.ts` | one global fair scheduler (concurrency, admission, timeouts) |
| `src/membrane-client.ts` | `GET /v1/models`, `GET /v1/status`, `POST /v1/chat/completions` only |
| `src/cache.ts` | bounded in-memory LRU |
| `src/languages.ts` | explicit translate.js language table |

Upstream behavior this relies on is recorded with commits and line numbers in
[docs/upstream-contracts.md](docs/upstream-contracts.md).

## Security

Loopback bind only · bearer key required · exact-origin CORS (no `*`, no
`null`) · Host header check against DNS rebinding · fixed upstream and model ·
no redirects · bounded bodies, queue, cache, retries and responses · page text
sent as data, never as instructions · strict output schema · metadata-only
logs · no telemetry. A key embedded in page JavaScript is visible to that
page's users: use the bridge from trusted local pages only. Details and
remaining risks: [docs/security.md](docs/security.md).

## Validation status

| | |
|---|---|
| Unit + HTTP integration tests | 127 passing (fake MEMBRANE) |
| Package smoke | pack → clean install → start → translate: passing |
| CI | Ubuntu, Windows, macOS × Node 24, 26 |
| Real browser | translate.js 4.2.1 page against the bridge (fake and real model): rendering, restore, malformed-output preservation, HTML inertness, denied origin |
| Offline | browser-level egress blocked by CSP and observed; no process-level isolation |
| MEMBRANE v1.3.0 release | official Windows ZIP + real translate.js page: translation, restore, auth, `translation` profile, grammar mode, cancellation, low-memory refusal with the page unchanged, and backward compatibility with 1.2.0 (see testing.md). Several fluent mistranslations, one corrupted URL |
| Real MEMBRANE inference | Windows, CPU, Qwen2.5-1.5B-Instruct Q4_K_M: MEMBRANE 1.2.0 smoke (translations, cache, drain after timeout, upstream down; translate.js page rendered real output), and the v1.3 build with grammar-enforced vs prompt-only JSON on 8 fixed requests (8/8 valid both ways; two clear mistranslations; see testing.md). Not a benchmark |
| translate.js maintainer | **not yet confirmed** |

See [docs/testing.md](docs/testing.md).

## Known limitations

- Validated only by small runs with one model on one Windows machine; no load testing, no Linux/macOS real inference.
- Valid JSON is not a correct translation: the 1.5B model produced fluent mistranslations that no validation can catch.
- translate.js splits URLs into separate strings, so URL fragments can be translated as words; the 1.5B model also rewrote a URL path inside a sentence.
- MEMBRANE 1.2.0 keeps decoding a non-streaming request after the client disconnects; 1.2.1+ stops at the next token but cannot interrupt the prompt prefill. After a timeout or cancellation the bridge therefore pauses (503 `UPSTREAM_BUSY`) until MEMBRANE's `/v1/status` shows it idle.
- Grammar-enforced JSON is opt-in (`BRIDGE_STRUCTURED_OUTPUT=auto`): in our run it made each call about 35% slower on CPU and changed no structural outcome.
- Strings over 2000 characters are rejected, not split.
- `connectTest.json`, `init.json` and SSE streaming are not implemented.
- Public HTTPS sites calling a loopback bridge depend on browser Private/Local Network Access rules.
- Prompt injection is mitigated, not solved.

## Documentation

[API](docs/api.md) · [Configuration](docs/configuration.md) · [Security](docs/security.md) ·
[translate.js setup](docs/translate-js-setup.md) · [Upstream contracts](docs/upstream-contracts.md) ·
[Testing](docs/testing.md) · [Maintainer handoff](docs/handoff.md)

## License

Apache-2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). translate.js (MIT) is
downloaded separately by the example and not redistributed here.
