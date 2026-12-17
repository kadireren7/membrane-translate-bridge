# API

Base URL: `http://127.0.0.1:8643` (loopback only).

All error responses use the translate.js failure shape plus a machine code:

```json
{ "result": 0, "info": "<short human message>", "code": "<MACHINE_CODE>" }
```

translate.js treats `result != 1` and any non-200 status as a failed request
and leaves the page text unchanged. A successful response is never returned
unless every string was translated and validated.

## `POST /translate.json` — translate

**Auth:** `Authorization: Bearer <BRIDGE_API_KEY>` (required; never accepted
in the query string or body).

**Content types:** `application/x-www-form-urlencoded` (what translate.js
sends) or `application/json`. Both are parsed into the same fields.

| Field | Required | Meaning |
|---|---|---|
| `to` | yes | Target language id (`english`, `chinese_simplified`, `deutsch`, …) or alias (`en`, `zh-CN`, `de`, …). See `POST /language.json`. |
| `from` | no | Source language id. Missing, `auto`, or translate.js's detector label `romance` = detect automatically. |
| `text` | yes | Ordered list of strings. Form: a JSON array string (translate.js sends `encodeURIComponent(JSON.stringify([...]))`). JSON: an array, or the same JSON array string. |

Other fields translate.js adds (`browserDefaultLanguage`, `stream`, the `v`
query parameter, `appendParams`) are ignored and never influence the
upstream URL, model or prompt.

**Success (200):**

```json
{ "result": 1, "info": "success", "from": "english", "to": "deutsch", "text": ["Hallo", "Welt"] }
```

- `text[i]` is the translation of request `text[i]`; order and length always
  match the request.
- `from` and `to` echo the request values exactly (translate.js uses them as
  lookup keys).
- Empty and whitespace-only strings are returned unchanged without inference.
- Duplicate strings are translated once and returned at every position.
- Leading/trailing whitespace of each source string is re-applied to its
  translation.

**Errors:**

| Status | `code` | When |
|---|---|---|
| 400 | `INVALID_REQUEST` | malformed body, missing `to`/`text`, `text` not an array of strings, invalid UTF-8/Unicode, `from` = `to`, a field repeated |
| 400 | `UNSUPPORTED_LANGUAGE` | unknown `to` or `from` |
| 401 | `UNAUTHORIZED` | missing/incorrect bearer token |
| 403 | `ORIGIN_NOT_ALLOWED` | `Origin` header present and not exactly in `BRIDGE_ALLOWED_ORIGINS` (includes `null`) |
| 413 | `PAYLOAD_TOO_LARGE` | body, string count, string length, total characters, or a string too long for the output token budget |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | other content type |
| 421 | `HOST_NOT_ALLOWED` | `Host` header is not a local address of the bridge (DNS-rebinding defense) |
| 502 | `INVALID_MODEL_OUTPUT` | the model's reply failed strict validation after bounded retries |
| 502 | `UPSTREAM_ERROR` | MEMBRANE returned an error or a malformed response |
| 503 | `BRIDGE_OVERLOADED` | too many requests already admitted (`Retry-After`) |
| 503 | `QUEUE_TIMEOUT` | waited too long for an inference slot (`Retry-After`) |
| 503 | `UPSTREAM_UNAVAILABLE` | MEMBRANE not reachable |
| 503 | `UPSTREAM_BUSY` | MEMBRANE kept answering `SERVER_BUSY` after retries, or the bridge is draining: an abandoned call may still be decoding in MEMBRANE (`Retry-After`) |
| 503 | `MODEL_NOT_AVAILABLE` | the configured model is not registered in MEMBRANE |
| 503 | `SHUTTING_DOWN` | bridge is stopping |
| 504 | `UPSTREAM_TIMEOUT` | one MEMBRANE call exceeded `BRIDGE_UPSTREAM_TIMEOUT_MS` |
| 504 | `DEADLINE_EXCEEDED` | the request deadline (`BRIDGE_REQUEST_TIMEOUT_MS`) passed |

## `POST /language.json` — language list

Auth required. Returns the languages the bridge accepts, in the shape
translate.js's built-in language `<select>` expects:

```json
{ "result": 1, "info": "success", "list": [ { "id": "english", "name": "English" }, { "id": "chinese_simplified", "name": "简体中文" } ] }
```

## `GET /health`

No auth. Process liveness only; never contacts MEMBRANE.

```json
{ "status": "ok", "service": "membrane-translate-bridge", "version": "0.1.0" }
```

## `GET /ready`

No auth. Calls MEMBRANE `GET /v1/models` (never inference) and checks that
`MEMBRANE_MODEL` is registered.

- `200 {"status":"ready","model":"…","upstream":"reachable"}`
- `503 {"status":"not_ready","reason":"MODEL_NOT_AVAILABLE"|"UPSTREAM_UNAVAILABLE"|"UPSTREAM_TIMEOUT"|"UPSTREAM_ERROR"|"UPSTREAM_DRAINING","message":"…"}`

## `OPTIONS` (CORS preflight)

Answered with `204` only for an allowlisted `Origin`, methods `GET`/`POST`,
and request headers within `authorization, content-type, currentpage`.
Adds `Access-Control-Allow-Private-Network: true` when the browser asks
(Chrome Private Network Access). Everything else: `403`, no CORS headers.

## Examples

Linux / macOS (bash/zsh):

```bash
KEY=your-bridge-api-key
B=http://127.0.0.1:8643

curl -s $B/health
curl -s $B/ready

# One string (translate.js form encoding)
curl -s $B/translate.json \
  -H "Authorization: Bearer $KEY" \
  --data-urlencode 'to=deutsch' \
  --data-urlencode 'text=["Hello, world"]'

# Several strings, explicit source, JSON body
curl -s $B/translate.json \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"from":"english","to":"japanese","text":["Good morning","Welcome back","Good morning"]}'

# Unsupported language -> 400 UNSUPPORTED_LANGUAGE
curl -s $B/translate.json -H "Authorization: Bearer $KEY" \
  --data-urlencode 'to=klingon' --data-urlencode 'text=["Hello"]'

# Unauthorized -> 401 UNAUTHORIZED
curl -s $B/translate.json --data-urlencode 'to=deutsch' --data-urlencode 'text=["Hello"]'
```

Windows PowerShell:

```powershell
$Key = 'your-bridge-api-key'
$B = 'http://127.0.0.1:8643'
Invoke-RestMethod "$B/health"
Invoke-RestMethod "$B/ready"
$body = @{ from = 'english'; to = 'japanese'; text = @('Good morning', 'Welcome back') } | ConvertTo-Json
Invoke-RestMethod "$B/translate.json" -Method Post -ContentType 'application/json; charset=utf-8' `
  -Headers @{ Authorization = "Bearer $Key" } -Body ([Text.Encoding]::UTF8.GetBytes($body))
```

Example response (shape; actual wording depends on the model):

```json
{"result":1,"info":"success","from":"english","to":"japanese","text":["おはようございます","おかえりなさい","おはようございます"]}
```
