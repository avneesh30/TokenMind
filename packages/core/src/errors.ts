/** Error with a stable machine-readable code. */
export class TokenMindError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: unknown;

  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'TokenMindError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export class NotFoundError extends TokenMindError {
  constructor(what: string, id: string) {
    super('not_found', `${what} not found: ${id}`, 404);
  }
}
