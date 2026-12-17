/**
 * Privacy-preserving request log. Only metadata is accepted by the type:
 * never page text, translations, prompts, keys or headers.
 */
export interface RequestLogEntry {
  requestId: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  segments?: number;
  cacheHits?: number;
  cacheMisses?: number;
  batches?: number;
  attempts?: number;
  outputFormat?: string;
  error?: string;
}

export type Logger = (entry: RequestLogEntry) => void;

export function createLogger(format: 'text' | 'json', write: (line: string) => void = (l) => process.stderr.write(l)): Logger {
  return (e) => {
    if (format === 'json') {
      write(`${JSON.stringify({ ts: new Date().toISOString(), ...e })}\n`);
      return;
    }
    const parts = [new Date().toISOString(), e.requestId, e.method, e.path, String(e.status), `${e.ms}ms`];
    if (e.segments !== undefined) parts.push(`segments=${e.segments}`);
    if (e.cacheHits !== undefined) parts.push(`cache_hits=${e.cacheHits}`);
    if (e.cacheMisses !== undefined) parts.push(`cache_misses=${e.cacheMisses}`);
    if (e.batches !== undefined) parts.push(`batches=${e.batches}`);
    if (e.attempts !== undefined) parts.push(`attempts=${e.attempts}`);
    if (e.outputFormat !== undefined) parts.push(`output=${e.outputFormat}`);
    if (e.error !== undefined) parts.push(`error=${e.error}`);
    write(`${parts.join(' ')}\n`);
  };
}

export const silentLogger: Logger = () => {};
