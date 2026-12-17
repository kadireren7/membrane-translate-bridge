/**
 * Errors that cross the HTTP boundary. Every client-visible failure has an HTTP
 * status, a stable machine-readable code and a short message that never
 * contains page text, prompts, secrets or upstream bodies.
 */
export class BridgeError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | undefined;
  /** Whether the translator may retry the failed upstream attempt. */
  readonly retryable: boolean;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { retryAfterSeconds?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'BridgeError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.retryable = options.retryable ?? false;
  }
}

/** Raised when model output fails strict validation. Never shown verbatim. */
export class InvalidModelOutputError extends Error {
  readonly reason: string;
  /** true when the output was cut off by the token limit. */
  readonly truncated: boolean;

  constructor(reason: string, truncated = false) {
    super(`invalid model output: ${reason}`);
    this.name = 'InvalidModelOutputError';
    this.reason = reason;
    this.truncated = truncated;
  }
}

export function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.name === 'TimeoutError')
  );
}

export const ErrorCodes = {
  invalidRequest: 'INVALID_REQUEST',
  unsupportedLanguage: 'UNSUPPORTED_LANGUAGE',
  payloadTooLarge: 'PAYLOAD_TOO_LARGE',
  unsupportedMediaType: 'UNSUPPORTED_MEDIA_TYPE',
  unauthorized: 'UNAUTHORIZED',
  originNotAllowed: 'ORIGIN_NOT_ALLOWED',
  hostNotAllowed: 'HOST_NOT_ALLOWED',
  notFound: 'NOT_FOUND',
  methodNotAllowed: 'METHOD_NOT_ALLOWED',
  overloaded: 'BRIDGE_OVERLOADED',
  queueTimeout: 'QUEUE_TIMEOUT',
  deadlineExceeded: 'DEADLINE_EXCEEDED',
  shuttingDown: 'SHUTTING_DOWN',
  upstreamUnavailable: 'UPSTREAM_UNAVAILABLE',
  upstreamBusy: 'UPSTREAM_BUSY',
  upstreamTimeout: 'UPSTREAM_TIMEOUT',
  upstreamError: 'UPSTREAM_ERROR',
  modelNotAvailable: 'MODEL_NOT_AVAILABLE',
  invalidModelOutput: 'INVALID_MODEL_OUTPUT',
  internal: 'INTERNAL_ERROR',
} as const;
