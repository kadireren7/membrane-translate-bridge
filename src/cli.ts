#!/usr/bin/env node
/**
 * membrane-translate-bridge CLI.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { ConfigError, type BridgeConfig, loadConfig } from './config.ts';
import { BridgeError } from './errors.ts';
import { createLogger } from './log.ts';
import { MembraneClient } from './membrane-client.ts';
import { BridgeServer } from './server.ts';
import { SERVICE_NAME, VERSION } from './version.ts';

const HELP = `MEMBRANE Translation Bridge ${VERSION}

Local, authenticated translate.js endpoint backed by MEMBRANE.

Usage:
  ${SERVICE_NAME} start  [--env-file <path>]   Start the bridge
  ${SERVICE_NAME} doctor [--env-file <path>] [--json]
                                               Check configuration and MEMBRANE (no inference)
  ${SERVICE_NAME} keygen                       Print a new random API key
  ${SERVICE_NAME} --help | --version

Configuration comes from environment variables (see .env.example).
Required: MEMBRANE_BASE_URL, MEMBRANE_MODEL, BRIDGE_API_KEY.
`;

interface Args {
  command: string | undefined;
  envFile: string | undefined;
  json: boolean;
  help: boolean;
  version: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: undefined, envFile: undefined, json: false, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--version' || a === '-v') args.version = true;
    else if (a === '--json') args.json = true;
    else if (a === '--env-file') {
      const v = argv[++i];
      if (v === undefined) throw new UsageError('--env-file needs a path');
      args.envFile = v;
    } else if (a.startsWith('--env-file=')) args.envFile = a.slice('--env-file='.length);
    else if (a.startsWith('-')) throw new UsageError(`unknown option ${a}`);
    else if (args.command === undefined) args.command = a;
    else throw new UsageError(`unexpected argument ${a}`);
  }
  return args;
}

class UsageError extends Error {}

function loadEnvFile(path: string | undefined): void {
  if (path === undefined) return;
  if (!existsSync(path)) throw new UsageError(`env file not found: ${path}`);
  process.loadEnvFile(path);
}

function out(line = ''): void {
  process.stdout.write(`${line}\n`);
}

function configOrExit(): BridgeConfig {
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configuration error:\n${err.problems.map((p) => `  - ${p}`).join('\n')}\n`);
      process.stderr.write(`See .env.example, or run \`${SERVICE_NAME} doctor\`.\n`);
      process.exit(2);
    }
    throw err;
  }
}

async function start(): Promise<void> {
  const config = configOrExit();
  const bridge = new BridgeServer({ config, logger: createLogger(config.logFormat) });
  try {
    await bridge.listen();
  } catch (err) {
    const code = (err as { code?: string }).code;
    process.stderr.write(`Could not listen on ${config.host}:${config.port}${code ? ` (${code})` : ''}\n`);
    process.exit(1);
  }
  const hostForUrl = config.host.includes(':') ? `[${config.host}]` : config.host;
  out('MEMBRANE Translation Bridge');
  out(`Listening:            http://${hostForUrl}:${config.port}`);
  out('Translation endpoint: /translate.json');
  out('Language endpoint:    /language.json');
  out(`Upstream:             ${config.membraneBaseUrl}`);
  out(`Model:                ${config.model}`);
  out(`Concurrency:          ${config.maxConcurrency} (queue ${config.maxQueue} requests)`);
  out('Authentication:       enabled (Authorization: Bearer)');
  out(`Allowed origins:      ${config.allowedOrigins.length ? config.allowedOrigins.join(', ') : '(none: browser access disabled)'}`);
  out(`Cache:                ${config.cacheEnabled ? `memory only, ${config.cacheMaxEntries} entries, TTL ${Math.round(config.cacheTtlMs / 1000)}s` : 'disabled'}`);

  const r = await bridge.modelGuard.readiness();
  out(r.ready ? 'MEMBRANE:             ready' : `MEMBRANE:             not ready (${String(r.body['reason'])}) - requests will fail until it is`);

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    out(`\nReceived ${signal}, shutting down...`);
    bridge.close(5_000).then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
  warn?: boolean;
}

async function doctor(json: boolean): Promise<number> {
  const checks: Check[] = [];
  let config: BridgeConfig | undefined;
  try {
    config = loadConfig();
    checks.push({ name: 'configuration', ok: true, detail: 'valid' });
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    for (const p of err.problems) checks.push({ name: 'configuration', ok: false, detail: p });
  }
  const info: Record<string, unknown> = { bridgeVersion: VERSION, node: process.version, platform: process.platform };

  if (config) {
    checks.push({ name: 'bind address', ok: true, detail: `${config.host}:${config.port} (loopback only)` });
    checks.push({ name: 'authentication', ok: true, detail: 'BRIDGE_API_KEY set (value hidden)' });
    checks.push({
      name: 'allowed origins',
      ok: true,
      warn: config.allowedOrigins.length === 0,
      detail: config.allowedOrigins.length ? config.allowedOrigins.join(', ') : 'none: only non-browser clients can call the bridge',
    });
    const client = new MembraneClient({ baseUrl: config.membraneBaseUrl, maxResponseBytes: config.maxUpstreamResponseBytes });
    try {
      const health = await fetch(`${config.membraneBaseUrl.replace(/\/v1$/, '')}/health`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(3_000),
      });
      const body = (await health.json().catch(() => ({}))) as { version?: unknown };
      if (typeof body.version === 'string') info['membraneVersion'] = body.version.slice(0, 32);
    } catch {
      // reported by the models check below
    }
    try {
      const ids = await client.listModels(3_000);
      checks.push({ name: 'MEMBRANE reachable', ok: true, detail: `${config.membraneBaseUrl} (${ids.length} model(s) registered)` });
      checks.push({
        name: 'configured model',
        ok: ids.includes(config.model),
        detail: ids.includes(config.model)
          ? `${config.model} is registered`
          : `${config.model} is not registered; available: ${ids.slice(0, 10).join(', ') || '(none)'}`,
      });
    } catch (err) {
      checks.push({
        name: 'MEMBRANE reachable',
        ok: false,
        detail: err instanceof BridgeError ? err.message : 'MEMBRANE is not reachable',
      });
    }
    if (config.structuredOutput === 'off') {
      info['structuredOutput'] = 'prompt-only JSON (BRIDGE_STRUCTURED_OUTPUT=off, the default; set auto to use MEMBRANE grammar enforcement)';
    } else {
      const support = await client.structuredOutputSupport(3_000);
      info['structuredOutput'] =
        support === 'json_schema'
          ? 'grammar-enforced json_schema (MEMBRANE v1.3+)'
          : support === 'none'
            ? 'prompt-only JSON (MEMBRANE does not advertise json_schema)'
            : 'unknown (capabilities could not be read)';
    }
    info['membraneIdentity'] = config.membraneApiKey
      ? 'MEMBRANE_API_KEY set (value hidden): selects its workload profile on MEMBRANE 1.3+ (ignored by older versions)'
      : 'anonymous MEMBRANE client';
    info['translateJs'] = 'audited against xnx3/translate 93d61fe1 (translate.js 4.2.1.20261212)';
  }

  const failed = checks.filter((c) => !c.ok).length;
  if (json) {
    out(JSON.stringify({ ok: failed === 0, info, checks }, null, 2));
  } else {
    out(`MEMBRANE Translation Bridge doctor (${VERSION})`);
    for (const c of checks) out(`  ${c.ok ? (c.warn ? 'WARN' : ' OK ') : 'FAIL'}  ${c.name}: ${c.detail}`);
    if (info['membraneVersion']) out(`  info  MEMBRANE version: ${String(info['membraneVersion'])}`);
    if (info['structuredOutput']) out(`  info  structured output: ${String(info['structuredOutput'])}`);
    if (info['membraneIdentity']) out(`  info  MEMBRANE identity: ${String(info['membraneIdentity'])}`);
    out(failed === 0 ? 'All checks passed.' : `${failed} check(s) failed.`);
  }
  return failed === 0 ? 0 : 1;
}

async function main(): Promise<void> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
    loadEnvFile(args.envFile);
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`${err.message}\n\n${HELP}`);
      process.exit(64);
    }
    throw err;
  }
  if (args.version) return out(VERSION);
  if (args.help || args.command === undefined || args.command === 'help') return out(HELP.trimEnd());
  switch (args.command) {
    case 'start':
      return start();
    case 'doctor':
      process.exitCode = await doctor(args.json);
      return;
    case 'keygen':
      // 32 random bytes from the OS CSPRNG, base64url: 43 characters.
      return out(randomBytes(32).toString('base64url'));
    default:
      process.stderr.write(`unknown command: ${args.command}\n\n${HELP}`);
      process.exit(64);
  }
}

main().catch(() => {
  // Never print error objects: they could carry configuration values.
  process.stderr.write('unexpected error\n');
  process.exit(1);
});
