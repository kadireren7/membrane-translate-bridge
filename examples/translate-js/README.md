# translate.js reference example

A small page that uses **unmodified translate.js 4.2.1.20261212** with the
bridge, plus a minimal text-only adapter page.

| File | Purpose |
|---|---|
| `index.html`, `app.js` | translate.js page: language buttons, restore original |
| `safe-demo.html`, `safe-demo.js` | direct `/translate.json` call, results applied with `textContent` only |
| `serve.mjs` | serves the pages on `http://127.0.0.1:8080` with a strict CSP; passes bridge URL + key to the page |
| `fetch-translate-js.mjs` | one-time download of translate.js at the pinned commit, SHA-256 verified |

translate.js itself is **not committed**. `npm run example:fetch` saves it to
`vendor/translate.js` (MIT License, Copyright (c) 2025 xnx3) only if its
SHA-256 is `48c530b39d942dc226d2b3bc1051cfc13b0f57a980353de57effe5d3c1df953b`
(commit `93d61fe1d0bcf3fad1f213794a39b5c55ddbc422`, `translate.js/translate.js`).
After that, the example runs without contacting any remote host.

## Run it

From the repository root, in three terminals:

```bash
npm ci && npm run build
npm run example:fetch          # once, while online

# .env needs: MEMBRANE_BASE_URL, MEMBRANE_MODEL, BRIDGE_API_KEY,
#             BRIDGE_ALLOWED_ORIGINS=http://127.0.0.1:8080
node dist/cli.js start --env-file .env                  # terminal 1
node examples/translate-js/serve.mjs --env-file .env    # terminal 2
```

Open http://127.0.0.1:8080/ and click a language; "Restore original"
returns to English.

### Without a model (protocol check only)

`scripts/fake-membrane.mjs` imitates MEMBRANE's API and returns marked text
(`"Hello"` → `"[german] Hélló"`). It does **not** translate. Use
`MEMBRANE_MODEL=fake-model`:

```bash
node scripts/fake-membrane.mjs --port 8642 --model fake-model   # replaces MEMBRANE
```

Modes: `--mode tag` (default), `malformed` (bridge must reject; page stays
unchanged), `html` (HTML/script payloads in output; must render as text),
`busy` (503 SERVER_BUSY).

## Security notes

- `serve.mjs` hands the API key to the page (`/demo-config.js`). That is
  fine for a local demo with a local key and unacceptable on a public site.
- The CSP (`connect-src 'self' http://127.0.0.1:8643`, `script-src 'self'`)
  makes the browser block any attempt to reach other hosts, including
  translate.js's default cloud service.
- The safe demo collects only elements marked `data-translate`; it never
  reads form fields or passwords.
