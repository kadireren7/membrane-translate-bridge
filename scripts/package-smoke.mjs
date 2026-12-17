#!/usr/bin/env node
/**
 * Package smoke test (cross-platform):
 *   1. npm pack the built package
 *   2. install the tarball into a clean temporary project
 *   3. run --help / --version / keygen / doctor from the installed bin
 *   4. start the installed service against the fake MEMBRANE and translate
 *      over HTTP, then stop it
 *
 * Requires `npm run build` first. Uses only loopback ports.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts });
}

// Run npm through node + npm's own CLI script (set by `npm run`), which
// avoids spawning npm.cmd through a shell on Windows.
const npmCli = process.env.npm_execpath;
if (!npmCli) {
  console.error('run this via `npm run smoke:package`');
  process.exit(2);
}
const npmRun = (args, opts) => run(process.execPath, [npmCli, ...args], opts);

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function waitFor(url, ms = 15_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout waiting for ${url}`);
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`ok - ${msg}`);
}

const work = mkdtempSync(join(tmpdir(), 'mtb-smoke-'));
const children = [];
try {
  const packOut = npmRun(['pack', '--json', '--pack-destination', work], { cwd: root });
  const tarball = join(work, JSON.parse(packOut)[0].filename);
  const files = JSON.parse(packOut)[0].files.map((f) => f.path);
  assert(files.includes('dist/cli.js'), 'tarball contains dist/cli.js');
  assert(!files.some((f) => f.startsWith('src/') || f.startsWith('test/') || f === '.env'), 'tarball excludes src, test and .env');

  const app = join(work, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'package.json'), '{"name":"smoke","private":true}');
  npmRun(['install', '--no-audit', '--no-fund', tarball], { cwd: app });
  const bin = join(app, 'node_modules', 'membrane-translate-bridge', 'dist', 'cli.js');

  assert(run(process.execPath, [bin, '--version']).trim() === pkg.version, `--version prints ${pkg.version}`);
  assert(run(process.execPath, [bin, '--help']).includes('membrane-translate-bridge start'), '--help prints usage');
  const key = run(process.execPath, [bin, 'keygen']).trim();
  assert(/^[A-Za-z0-9_-]{43}$/.test(key), 'keygen prints a 43-char base64url key');

  const fakePort = await freePort();
  const bridgePort = await freePort();
  const fake = spawn(process.execPath, [join(root, 'scripts', 'fake-membrane.mjs'), '--port', String(fakePort), '--model', 'smoke-model'], { stdio: 'ignore' });
  children.push(fake);
  await waitFor(`http://127.0.0.1:${fakePort}/health`);

  const env = {
    ...process.env,
    MEMBRANE_BASE_URL: `http://127.0.0.1:${fakePort}/v1`,
    MEMBRANE_MODEL: 'smoke-model',
    BRIDGE_API_KEY: key,
    BRIDGE_PORT: String(bridgePort),
    BRIDGE_ALLOWED_ORIGINS: 'http://127.0.0.1:8080',
  };
  const doctor = run(process.execPath, [bin, 'doctor', '--json'], { env });
  const doc = JSON.parse(doctor);
  assert(doc.ok === true, 'doctor passes against the fake MEMBRANE');
  assert(!doctor.includes(key), 'doctor output does not contain the API key');

  const svc = spawn(process.execPath, [bin, 'start'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(svc);
  let output = '';
  svc.stdout.on('data', (d) => (output += d));
  svc.stderr.on('data', (d) => (output += d));
  await waitFor(`http://127.0.0.1:${bridgePort}/health`);
  const ready = await fetch(`http://127.0.0.1:${bridgePort}/ready`);
  assert(ready.status === 200, '/ready is 200');

  const res = await fetch(`http://127.0.0.1:${bridgePort}/translate.json`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Bearer ${key}` },
    body: `from=english&to=deutsch&text=${encodeURIComponent(JSON.stringify(['Hello', 'World']))}`,
  });
  const body = await res.json();
  assert(res.status === 200 && body.result === 1 && body.text.length === 2, 'translate.json returns result=1 with 2 texts');
  assert(body.text[0] === '[german] Hélló', 'translation comes from the (fake) upstream');

  const unauth = await fetch(`http://127.0.0.1:${bridgePort}/translate.json`, { method: 'POST', body: 'to=deutsch&text=%5B%22a%22%5D' });
  assert(unauth.status === 401, 'unauthenticated request is rejected');
  assert(output.includes('Authentication:       enabled'), 'startup banner shows authentication enabled');
  assert(!output.includes(key), 'service output does not contain the API key');
  console.log('package smoke: PASS');
} finally {
  for (const c of children) c.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
