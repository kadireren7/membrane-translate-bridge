#!/usr/bin/env node
/**
 * Bounded real-inference smoke test against a RUNNING bridge that is
 * connected to a real MEMBRANE server. Sends four small requests and prints
 * status, latency and the returned strings. No benchmark, no retries.
 *
 *   BRIDGE_API_KEY=... node scripts/real-smoke.mjs [--url http://127.0.0.1:8643]
 *
 * The output contains the sample sentences below and their translations
 * only; nothing else is read or sent.
 */
const args = process.argv.slice(2);
const urlIdx = args.indexOf('--url');
const base = (urlIdx >= 0 ? args[urlIdx + 1] : 'http://127.0.0.1:8643').replace(/\/+$/, '');
const key = process.env.BRIDGE_API_KEY;
if (!key) {
  console.error('BRIDGE_API_KEY is required');
  process.exit(2);
}

const cases = [
  { name: 'short, english -> deutsch', from: 'english', to: 'deutsch', text: ['Good morning'] },
  {
    name: 'multi-segment, english -> french',
    from: 'english',
    to: 'french',
    text: ['Welcome to our website.', 'Your order has shipped.', 'Contact us at https://example.com for help.'],
  },
  { name: 'non-English target, english -> japanese', from: 'english', to: 'japanese', text: ['Thank you very much.'] },
  { name: 'repeat of case 1 (expect cache hit)', from: 'english', to: 'deutsch', text: ['Good morning'] },
];

let failures = 0;
for (const c of cases) {
  const body = new URLSearchParams({ from: c.from, to: c.to, text: JSON.stringify(c.text) });
  const started = performance.now();
  let status = 0;
  let json;
  try {
    const res = await fetch(`${base}/translate.json`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(180_000),
    });
    status = res.status;
    json = await res.json();
  } catch (err) {
    json = { error: String(err && err.name) };
  }
  const ms = Math.round(performance.now() - started);
  const ok = status === 200 && json && json.result === 1 && Array.isArray(json.text) && json.text.length === c.text.length;
  if (!ok) failures++;
  console.log(`\n# ${c.name}\nHTTP ${status}  ${ms} ms  ${ok ? 'VALID' : 'FAILED'}`);
  if (ok) c.text.forEach((src, i) => console.log(`  ${JSON.stringify(src)} -> ${JSON.stringify(json.text[i])}`));
  else console.log(`  ${JSON.stringify(json)}`);
}
console.log(`\n${cases.length - failures}/${cases.length} requests returned a validated translation.`);
process.exit(failures === 0 ? 0 : 1);
