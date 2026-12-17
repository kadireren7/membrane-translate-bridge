# Maintainer handoff (translate.js)

- **Repository:** https://github.com/kadireren7/membrane-translate-bridge
- **Release:** https://github.com/kadireren7/membrane-translate-bridge/releases/tag/v0.1.0 (reference prototype, pre-release)
- **Tested with:** translate.js 4.2.1.20261212 (`93d61fe1`), MEMBRANE v1.2.0 (official Windows build, smoke run with Qwen2.5-1.5B-Instruct Q4_K_M), Node.js 24/26.

## Start

```bash
git clone https://github.com/kadireren7/membrane-translate-bridge
cd membrane-translate-bridge
npm ci && npm run build
cp .env.example .env            # Windows: copy .env.example .env
node dist/cli.js keygen         # paste into BRIDGE_API_KEY
# set MEMBRANE_MODEL (see `membrane model list`) and BRIDGE_ALLOWED_ORIGINS
node dist/cli.js doctor --env-file .env
node dist/cli.js start  --env-file .env
```

Requires a running `membrane serve` (default `http://127.0.0.1:8642/v1`) with
a registered multilingual model.

## Endpoint

`POST http://127.0.0.1:8643/translate.json` — the translate.service protocol:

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

The page origin must be in `BRIDGE_ALLOWED_ORIGINS`.

## curl

```bash
curl -s http://127.0.0.1:8643/translate.json \
  -H "Authorization: Bearer $KEY" \
  --data-urlencode 'from=english' --data-urlencode 'to=deutsch' \
  --data-urlencode 'text=["Hello","Welcome to our site"]'
```

## Model requirements

An instruction-tuned multilingual chat model with a chat template, registered
in MEMBRANE, that can follow a "reply with JSON only" instruction. The bridge
rejects non-JSON output; MEMBRANE decodes greedily and has no JSON mode.
Tiny smoke-test models are likely to fail validation or translate poorly.

## Known limitations

- Real inference was verified only by a small smoke run (one model,
  Windows, CPU); quality was uneven (one Japanese mistranslation, some
  echoed strings). No load testing.
- translate.js sends URL pieces as separate strings; a URL path fragment
  can come back translated (text only).
- MEMBRANE v1.2.0 does not cancel non-streaming generation on disconnect;
  v1.2.1 does, after the prompt prefill. With either, after an abandoned
  call the bridge starts no new work until MEMBRANE's `/v1/status` reports
  idle (it answers `503 UPSTREAM_BUSY` meanwhile). MEMBRANE v1.2.1 is
  recommended.
- Strings longer than `BRIDGE_MAX_SEGMENT_CHARS` (2000) are rejected, not split.
- `connectTest.json`, `init.json` and SSE (`stream=1`) are not implemented.
- A bearer key in page JavaScript is visible to that page's users: use it
  only for trusted local pages.
- HTTPS public sites calling `http://127.0.0.1` depend on browser
  Private/Local Network Access rules.
- Not an official translate.js integration until confirmed upstream.

## What to test next

1. Real webpages with translate.js and the configuration above (several
   languages, long pages, dynamic content with `translate.listener`).
2. Your preferred custom-API configuration: is `setHost` + `appendHeaders`
   the intended path, or should another hook be used?
3. Whether any request the bridge does not implement (connectTest, init,
   SSE) matters for your integration.
4. Failure display: stop MEMBRANE mid-translation and confirm the page keeps
   its original text.
5. Translation quality with your chosen model.

## Real MEMBRANE smoke

```bash
membrane serve                                   # or: membrane service start
membrane model list                              # pick MEMBRANE_MODEL
node dist/cli.js doctor --env-file .env          # all checks OK
curl -s http://127.0.0.1:8643/translate.json -H "Authorization: Bearer $KEY" \
  --data-urlencode 'to=deutsch' --data-urlencode 'text=["Good morning"]'
BRIDGE_API_KEY=$KEY node scripts/real-smoke.mjs   # 4 bounded requests
```
