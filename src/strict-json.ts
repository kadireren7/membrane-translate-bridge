/**
 * Strict RFC 8259 JSON parser used for untrusted input (request `text`
 * arrays and model output).
 *
 * Differences from JSON.parse that matter here:
 * - duplicate object keys are rejected instead of silently keeping the last;
 * - lone UTF-16 surrogates (raw or via \u escapes) are rejected;
 * - nesting depth is bounded;
 * - the whole input must be exactly one JSON value (surrounding whitespace
 *   only), so prose before or after the value is rejected.
 */
export class StrictJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StrictJsonError';
  }
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

const MAX_DEPTH = 32;

export function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      return true;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

export function parseStrictJson(input: string): JsonValue {
  let pos = 0;

  const fail = (msg: string): never => {
    throw new StrictJsonError(`${msg} at offset ${pos}`);
  };

  const skipWs = (): void => {
    while (pos < input.length) {
      const c = input.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos++;
      else break;
    }
  };

  const parseString = (): string => {
    // Caller guarantees input[pos] === '"'.
    pos++;
    let out = '';
    let chunkStart = pos;
    while (true) {
      if (pos >= input.length) fail('unterminated string');
      const c = input.charCodeAt(pos);
      if (c === 0x22) {
        out += input.slice(chunkStart, pos);
        pos++;
        break;
      }
      if (c < 0x20) fail('control character in string');
      if (c === 0x5c) {
        out += input.slice(chunkStart, pos);
        pos++;
        const e = input[pos];
        pos++;
        switch (e) {
          case '"': out += '"'; break;
          case '\\': out += '\\'; break;
          case '/': out += '/'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'u': {
            const hex = input.slice(pos, pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('invalid unicode escape');
            out += String.fromCharCode(parseInt(hex, 16));
            pos += 4;
            break;
          }
          default:
            fail('invalid escape');
        }
        chunkStart = pos;
        continue;
      }
      pos++;
    }
    if (hasLoneSurrogate(out)) fail('invalid unicode (lone surrogate)');
    return out;
  };

  const parseNumber = (): number => {
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(input.slice(pos, pos + 64));
    if (!m) fail('invalid number');
    pos += m![0].length;
    const n = Number(m![0]);
    if (!Number.isFinite(n)) fail('number out of range');
    return n;
  };

  const parseValue = (depth: number): JsonValue => {
    if (depth > MAX_DEPTH) fail('nesting too deep');
    skipWs();
    const ch = input[pos];
    if (ch === '{') {
      pos++;
      const obj: { [key: string]: JsonValue } = Object.create(null);
      const seen = new Set<string>();
      skipWs();
      if (input[pos] === '}') {
        pos++;
        return obj;
      }
      while (true) {
        skipWs();
        if (input[pos] !== '"') fail('expected object key');
        const key = parseString();
        if (seen.has(key)) fail('duplicate object key');
        seen.add(key);
        skipWs();
        if (input[pos] !== ':') fail('expected colon');
        pos++;
        obj[key] = parseValue(depth + 1);
        skipWs();
        if (input[pos] === ',') {
          pos++;
          continue;
        }
        if (input[pos] === '}') {
          pos++;
          return obj;
        }
        fail('expected comma or closing brace');
      }
    }
    if (ch === '[') {
      pos++;
      const arr: JsonValue[] = [];
      skipWs();
      if (input[pos] === ']') {
        pos++;
        return arr;
      }
      while (true) {
        arr.push(parseValue(depth + 1));
        skipWs();
        if (input[pos] === ',') {
          pos++;
          continue;
        }
        if (input[pos] === ']') {
          pos++;
          return arr;
        }
        fail('expected comma or closing bracket');
      }
    }
    if (ch === '"') return parseString();
    if (ch === 't' && input.startsWith('true', pos)) {
      pos += 4;
      return true;
    }
    if (ch === 'f' && input.startsWith('false', pos)) {
      pos += 5;
      return false;
    }
    if (ch === 'n' && input.startsWith('null', pos)) {
      pos += 4;
      return null;
    }
    if (ch === '-' || (ch !== undefined && ch >= '0' && ch <= '9')) return parseNumber();
    return fail(ch === undefined ? 'unexpected end of input' : 'unexpected character');
  };

  const value = parseValue(0);
  skipWs();
  if (pos !== input.length) fail('unexpected trailing content');
  return value;
}

export function isPlainObject(v: JsonValue | undefined): v is { [key: string]: JsonValue } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
