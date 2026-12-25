import {
  ConflictException,
  GoneException,
  HttpException,
  NotFoundException,
} from "@nestjs/common";

export class ConflictError extends Error {}

export class SoldOutError extends ConflictError {}

export class LedgerError extends Error {}

export class OrderError extends Error {
  constructor(public status: number) {
    super("order failed");
  }
}

/** The status comes from the constructor. */
export class TooManyOrders extends HttpException {
  constructor() {
    super("too many orders", 429);
  }
}

export class NoSuchOrder extends NotFoundException {}

export const ERRORS: Record<string, new () => HttpException> = {
  taken: ConflictException,
  gone: GoneException,
};

export function check(ok: boolean, failure: Error) {
  if (!ok) {
    throw failure;
  }
}
