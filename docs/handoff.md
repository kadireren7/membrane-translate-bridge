# Maintainer handoff (translate.js)

- **Repository:** https://github.com/kadireren7/membrane-translate-bridge
- **Release:** https://github.com/kadireren7/membrane-translate-bridge/releases/tag/v0.2.0 (experimental pre-release)
- **MEMBRANE:** https://github.com/kadireren7/membrane/releases/tag/v1.3.0 (recommended; 1.2.x also works)
- **Tested with:** translate.js 4.2.1.20261212 (`93d61fe1`), MEMBRANE v1.3.0 (official Windows ZIP) and v1.2.0, Qwen2.5-1.5B-Instruct Q4_K_M on CPU, Node.js 24/26.

## Start

```bash
# 1. MEMBRANE: install from its release, then
membrane model install qwen2.5-1.5b-instruct     # or any multilingual chat model
membrane serve                                    # http://127.0.0.1:8642

# 2. Optional (MEMBRANE 1.3+): give the bridge its own low-priority profile
membrane profile add-client translate-bridge --profile translation   # prints a key once

# 3. Bridge
git clone https://github.com/kadireren7/membrane-translate-bridge
cd membrane-translate-bridge
npm ci && npm run build
cp .env.example .env            # Windows: copy .env.example .env
node dist/cli.js keygen         # paste into BRIDGE_API_KEY
# set MEMBRANE_MODEL, BRIDGE_ALLOWED_ORIGINS, and MEMBRANE_API_KEY (step 2)
node dist/cli.js doctor --env-file .env
node dist/cli.js start  --env-file .env
```

## Endpoint

`POST http://127.0.0.1:8643/translate.json`: the translate.service protocol.

| Request field | |
|---|---|
| `to` | target language id (translate.js ids) |
| `from` | source id as detected by translate.js; `auto`/`romance`/missing = detect |
| `text` | JSON array string of source strings |

| Response field | |
|---|---|
| `result` | `1` success, `0` failure |
| `info` | `success` or a short error message |
| `from`, `to` | echoed from the request |
| `text` | translations, same order and length |
| `code` | (failures only) machine-readable error code |

Failures use non-200 statuses (400/401/403/413/421/502/503/504) and never
contain partial translations. Also: `POST /language.json`, `GET /health`,
`GET /ready`.

**Authentication header:** `Authorization: Bearer <BRIDGE_API_KEY>`

## translate.js configuration

```js
translate.request.api.connectTest = '';
translate.request.api.init = '';
translate.request.setHost('http://127.0.0.1:8643/');
translate.request.appendHeaders = { Authorization: 'Bearer <BRIDGE_API_KEY>' };
translate.language.setLocal('english');
translate.execute();
```

The page origin must be in `BRIDGE_ALLOWED_ORIGINS`. A runnable page is in
`examples/translate-js/`.

## curl

```bash
curl -s http://127.0.0.1:8643/translate.json \
  -H "Authorization: Bearer $KEY" \
  --data-urlencode 'from=english' --data-urlencode 'to=deutsch' \
  --data-urlencode 'text=["Hello","Welcome to our site"]'
```

## Structured output

The bridge always validates the model's JSON strictly: every id present
exactly once, no extra text, placeholders kept. With MEMBRANE 1.3 and
`BRIDGE_STRUCTURED_OUTPUT=auto`, it also asks MEMBRANE for grammar-enforced
JSON in the exact shape of each batch, but only after MEMBRANE advertises
that capability. This mode is off by default. In our CPU run it was about
35% slower and made no structural difference with this model.

## Model requirements

An instruction-tuned multilingual chat model with a chat template,
registered in MEMBRANE. Quality depends entirely on the model: the 1.5B
model we tested is good enough to exercise the integration, not to judge
translation quality.

## Known limitations

- Small runs with one model on one Windows laptop (CPU). No load testing,
  and no real inference on Linux or macOS.
- Fluent mistranslations are not detected. In our run the model left 6 of 23
  German strings in English, rewrote a URL path inside a sentence, and
  mistranslated two short Turkish phrases.
- translate.js sends URL pieces as separate strings, so a URL fragment can
  come back translated.
- After a client gives up, generation stops at the next token (MEMBRANE
  1.2.1+), but the prompt prefill cannot be interrupted. The bridge waits
  until MEMBRANE is idle before new work, answering `503 UPSTREAM_BUSY`
  meanwhile.
- Strings longer than 2000 characters are rejected, not split.
- `connectTest.json`, `init.json` and SSE (`stream=1`) are not implemented.
- A bearer key in page JavaScript is visible to that page's users, so use it
  only for trusted local pages.
- HTTPS public sites calling `http://127.0.0.1` depend on browser
  Private/Local Network Access rules.
- Not an official translate.js integration until confirmed upstream.

## What to test next

1. Real webpages with translate.js and the configuration above: several
   languages, long pages, and dynamic content with `translate.listener`.
2. Your preferred custom-API configuration: is `setHost` + `appendHeaders`
   the intended path, or should another hook be used?
3. Whether any request the bridge does not implement (connectTest, init,
   SSE) matters for your integration.
4. Failure display: stop MEMBRANE mid-translation and confirm the page keeps
   its original text.
5. Translation quality with a model you would actually recommend.
