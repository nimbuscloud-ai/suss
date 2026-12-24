export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export class NotFoundError extends Error {
  statusCode = 404;
}

export class GoneError extends Error {
  statusCode = 410;
}

export class ConflictError extends Error {}

export interface Query {
  fail?: string;
}

export function check(ok: boolean, failure: Error) {
  if (!ok) {
    throw failure;
  }
}
