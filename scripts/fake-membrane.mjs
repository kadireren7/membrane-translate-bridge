#!/usr/bin/env node
/**
 * FAKE MEMBRANE for demos and protocol testing. It does NOT translate.
 *
 * It implements just enough of MEMBRANE's API (GET /health, GET /v1/models,
 * GET /v1/status, POST /v1/chat/completions) for the bridge, and returns a deterministic
 * marker instead of a translation, e.g. "Hello" -> "[german] Hélló".
 *
 * Usage:
 *   node scripts/fake-membrane.mjs [--port 8642] [--model fake-model] [--mode tag|malformed|html|busy]
 *
 * Modes:
 *   tag        valid JSON: "[<target>] " + text with vowels accented,
 *              placeholders/URLs untouched ("Hello" -> "[german] Hélló") (default)
 *   malformed  replies with prose instead of JSON (bridge must reject it)
 *   html       valid JSON whose texts contain HTML/script payloads
 *   busy       always 503 SERVER_BUSY with Retry-After
 *
 * Binds 127.0.0.1 only.
 */
import { createServer } from 'node:http';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const port = Number(opt('port', '8642'));
const model = opt('model', 'fake-model');
let mode = opt('mode', 'tag');

const json = (res, status, body, headers = {}) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...headers });
  res.end(payload);
};

// Same protected-token pattern the bridge validates (placeholders, URLs).
const PROTECTED =
  /(\$\{[^{}\s]{1,64}\}|\{\{[^{}\s]{1,64}\}\}|\{[A-Za-z0-9_.-]{1,64}\}|%(?:\d+\$)?[sdif]|https?:\/\/[^\s"'<>]+[^\s"'<>.,;:!?)\]}])/;
const ACCENT = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú' };

/**
 * Marks text so it visibly differs from the source (translate.js ignores a
 * "translation" that still contains the original text), keeping placeholders
 * and URLs intact. This is NOT a translation.
 */
function fakeTranslate(text, target) {
  const marked = text
    .split(PROTECTED)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/[aeiouAEIOU]/g, (c) => ACCENT[c])))
    .join('');
  return marked === text ? text : `[${target}] ${marked}`;
}

function targetOf(system) {
  const m = /into ([A-Za-z ]+?)(?: \(|\.)/.exec(system);
  return m ? m[1].toLowerCase() : 'target';
}

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') return json(res, 200, { status: 'ok', version: 'fake' });
  if (req.method === 'GET' && req.url === '/v1/status') {
    return json(res, 200, { running: true, version: 'fake', resident_models: [{ model, state: 'ready' }] });
  }
  if (req.method === 'GET' && req.url === '/v1/models') {
    return json(res, 200, { object: 'list', data: [{ id: model, object: 'model', created: 0, owned_by: 'fake' }] });
  }
  // Test hook (loopback only): switch mode at runtime.
  if (req.method === 'POST' && req.url?.startsWith('/fake/mode/')) {
    mode = req.url.slice('/fake/mode/'.length);
    return json(res, 200, { mode });
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body.model !== model) return json(res, 404, { error: { code: 'MODEL_NOT_FOUND', message: 'unknown model' } });
    if (mode === 'busy') return json(res, 503, { error: { code: 'SERVER_BUSY', message: 'busy' } }, { 'retry-after': '1' });
    const system = body.messages.find((m) => m.role === 'system')?.content ?? '';
    const user = JSON.parse(body.messages.find((m) => m.role === 'user')?.content ?? '{"segments":[]}');
    const target = targetOf(system);
    let content;
    if (mode === 'malformed') content = 'Sure! Here is your translation: Hallo Welt';
    else if (mode === 'html') {
      content = JSON.stringify({
        translations: user.segments.map((s) => ({ id: s.id, text: `<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>${fakeTranslate(s.text, target)}` })),
      });
    } else {
      content = JSON.stringify({ translations: user.segments.map((s) => ({ id: s.id, text: fakeTranslate(s.text, target) })) });
    }
    return json(res, 200, {
      id: 'chatcmpl-fake',
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
  }
  json(res, 404, { error: { code: 'NOT_FOUND', message: 'not found' } });
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`FAKE MEMBRANE (does not translate) on http://127.0.0.1:${port}/v1 model=${model} mode=${mode}\n`);
});
