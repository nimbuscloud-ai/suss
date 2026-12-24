export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export class NotFoundError extends Error {
  status = 404;
}

export class GoneError extends Error {
  status = 410;
}

export class ConflictError extends Error {}

export class SoldOutError extends ConflictError {}

export const ERRORS: Record<string, new () => Error> = {
  missing: NotFoundError,
  gone: GoneError,
};
