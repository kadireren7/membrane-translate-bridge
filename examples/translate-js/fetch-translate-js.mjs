#!/usr/bin/env node
/**
 * Local acquisition step for the translate.js reference example.
 *
 * Downloads translate.js from the audited upstream commit and refuses to
 * keep it unless its SHA-256 matches. Run once while online; the example
 * itself then runs without contacting any remote host.
 *
 *   node examples/translate-js/fetch-translate-js.mjs
 *
 * Alternatively copy translate.js/translate.js from a checkout of
 * https://github.com/xnx3/translate at the commit below (with LF line
 * endings) to examples/translate-js/vendor/translate.js.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TRANSLATE_JS = {
  repository: 'https://github.com/xnx3/translate',
  commit: '93d61fe1d0bcf3fad1f213794a39b5c55ddbc422',
  version: '4.2.1.20261212',
  path: 'translate.js/translate.js',
  sha256: '48c530b39d942dc226d2b3bc1051cfc13b0f57a980353de57effe5d3c1df953b',
  license: 'MIT (Copyright (c) 2025 xnx3)',
};

const here = dirname(fileURLToPath(import.meta.url));
const url = `https://raw.githubusercontent.com/xnx3/translate/${TRANSLATE_JS.commit}/${TRANSLATE_JS.path}`;

const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
if (!res.ok) {
  console.error(`download failed: HTTP ${res.status}`);
  process.exit(1);
}
const bytes = Buffer.from(await res.arrayBuffer());
const digest = createHash('sha256').update(bytes).digest('hex');
if (digest !== TRANSLATE_JS.sha256) {
  console.error(`checksum mismatch: expected ${TRANSLATE_JS.sha256}, got ${digest}. Not saved.`);
  process.exit(1);
}
const out = join(here, 'vendor', 'translate.js');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, bytes);
console.log(`saved ${out}`);
console.log(`translate.js ${TRANSLATE_JS.version} @ ${TRANSLATE_JS.commit.slice(0, 8)} sha256 ${digest} (${TRANSLATE_JS.license})`);
