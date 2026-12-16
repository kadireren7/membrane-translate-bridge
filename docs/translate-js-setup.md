# translate.js setup

Verified against translate.js `4.2.1.20261212`
(xnx3/translate `93d61fe1d0bcf3fad1f213794a39b5c55ddbc422`). No translate.js
core changes are needed.

## Configuration snippet

Load translate.js first, then:

```js
// 1. Disable auxiliary requests the bridge does not implement.
//    Must come BEFORE setHost(): setHost() immediately runs the
//    connectTest.json speed test and schedules init.json.
translate.request.api.connectTest = '';
translate.request.api.init = '';

// 2. Use the bridge as the only host (selects the 'translate.service'
//    protocol and clears cached cloud hosts). Note the trailing slash.
translate.request.setHost('http://127.0.0.1:8643/');

// 3. Authenticate every request.
translate.request.appendHeaders = { Authorization: 'Bearer <BRIDGE_API_KEY>' };

// 4. Your page's original language (translate.js still detects per text).
translate.language.setLocal('english');

translate.execute();

// Switch / restore:
//   translate.changeLanguage('deutsch');
//   translate.reset();
```

The page's origin (scheme + host + port, e.g. `http://127.0.0.1:8080`) must
be listed in `BRIDGE_ALLOWED_ORIGINS`.

If you keep translate.js's built-in language `<select>`, it loads its list
from the bridge's `POST /language.json` (same auth header). Language ids are
translate.js ids: `english`, `chinese_simplified`, `chinese_traditional`,
`japanese`, `korean`, `french`, `deutsch`, `spanish`, `russian`, … (full list:
`POST /language.json`).

## What translate.js sends and expects

- `POST http://127.0.0.1:8643/translate.json?v=4.2.1.20261212`
- headers: `content-type: application/x-www-form-urlencoded`,
  `currentpage: <page URL>`, `Authorization: Bearer …` (→ CORS preflight)
- body: `from=<detected id>&to=<target id>&text=<encodeURIComponent(JSON array)>&browserDefaultLanguage=<id>`
- success: `{"result":1,"info":"success","from":…,"to":…,"text":[…]}`

## Failure behavior (verified in a real browser)

- Bridge error (any non-200, or `result: 0`): translate.js renders nothing;
  the original page text stays.
- A returned string that still contains the original text is discarded by
  translate.js itself (it keeps the original).
- Denied origin: preflight `403`, the browser blocks the request, page
  unchanged.

## Network behavior of this configuration

With the snippet above, the only requests translate.js made in the browser
test were preflight + `POST translate.json` to the bridge. No request went
to translate.js's default cloud hosts, and no `connectTest.json`,
`init.json` or `ip.json` requests were made.

## Runnable example

See [`examples/translate-js/`](../examples/translate-js/README.md).
