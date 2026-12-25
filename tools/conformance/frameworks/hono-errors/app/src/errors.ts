import { HTTPException } from "hono/http-exception";

export class ConflictError extends Error {}

export class OrderError extends Error {
  constructor(public status: 404 | 409 | 422) {
    super("order failed");
  }
}

export class GoneError extends HTTPException {
  constructor() {
    super(410, { message: "gone" });
  }
}

export class TakenError extends HTTPException {
  constructor() {
    super(409, { message: "taken" });
  }
}

export const ERRORS: Record<string, new () => Error> = {
  gone: GoneError,
  taken: TakenError,
};

export function check(ok: boolean, failure: Error) {
  if (!ok) {
    throw failure;
  }
}

const orders = new Map([["1", { id: "1" }]]);

export async function findOrder(id: string) {
  const order = orders.get(id);
  if (order === undefined) {
    throw new HTTPException(404, { message: "no such order" });
  }

  return order;
}
