#!/usr/bin/env node
/**
 * Serves the translate.js reference example on http://127.0.0.1:8080 (a
 * trusted local demo origin; add it to BRIDGE_ALLOWED_ORIGINS).
 *
 *   node examples/translate-js/serve.mjs [--env-file .env]
 *
 * Reads BRIDGE_API_KEY (and optionally BRIDGE_URL, default
 * http://127.0.0.1:8643, and EXAMPLE_PORT, default 8080) from the
 * environment and hands them to the page via /demo-config.js. That makes the
 * key visible to anyone using this page: acceptable only for a local,
 * trusted demo with a local test key. Never do this on a public website.
 *
 * Every response carries a Content-Security-Policy whose connect-src allows
 * only this origin and the bridge, so the browser itself blocks any attempt
 * by the page to reach translate.js's default cloud service or other hosts.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const envIdx = args.indexOf('--env-file');
if (envIdx >= 0 && args[envIdx + 1]) process.loadEnvFile(args[envIdx + 1]);

const SHA256 = '48c530b39d942dc226d2b3bc1051cfc13b0f57a980353de57effe5d3c1df953b';
const port = Number(process.env.EXAMPLE_PORT ?? '8080');
const bridgeUrl = new URL(process.env.BRIDGE_URL ?? 'http://127.0.0.1:8643').origin;
const apiKey = process.env.BRIDGE_API_KEY ?? '';
if (!apiKey) {
  console.error('BRIDGE_API_KEY is not set (use --env-file .env)');
  process.exit(2);
}
const vendor = join(here, 'vendor', 'translate.js');
if (!existsSync(vendor)) {
  console.error('vendor/translate.js is missing: run `npm run example:fetch` once while online');
  process.exit(2);
}
const digest = createHash('sha256').update(readFileSync(vendor)).digest('hex');
if (digest !== SHA256) {
  console.error(`vendor/translate.js checksum mismatch (got ${digest}); re-run npm run example:fetch`);
  process.exit(2);
}

const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/safe-demo.html': ['safe-demo.html', 'text/html; charset=utf-8'],
  '/safe-demo.js': ['safe-demo.js', 'text/javascript; charset=utf-8'],
  '/vendor/translate.js': ['vendor/translate.js', 'text/javascript; charset=utf-8'],
};

const csp = [
  "default-src 'none'",
  "script-src 'self'",
  // translate.js injects small <style> elements for its progress UI.
  "style-src 'self' 'unsafe-inline'",
  `connect-src 'self' ${bridgeUrl}`,
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (!allowedHosts.has(String(req.headers.host).toLowerCase()) || req.method !== 'GET') {
    res.writeHead(400).end();
    return;
  }
  const headers = {
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  };
  if (path === '/demo-config.js') {
    res.writeHead(200, { ...headers, 'content-type': 'text/javascript; charset=utf-8' });
    res.end(`window.BRIDGE_DEMO = ${JSON.stringify({ url: `${bridgeUrl}/`, apiKey })};\n`);
    return;
  }
  const entry = files[path];
  if (!entry) {
    res.writeHead(404, headers).end('not found');
    return;
  }
  res.writeHead(200, { ...headers, 'content-type': entry[1] });
  res.end(readFileSync(join(here, entry[0])));
}).listen(port, '127.0.0.1', () => {
  console.log(`translate.js reference example: http://127.0.0.1:${port}/`);
  console.log(`safe text-only demo:            http://127.0.0.1:${port}/safe-demo.html`);
  console.log(`bridge:                         ${bridgeUrl}`);
});
