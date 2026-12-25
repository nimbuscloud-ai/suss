export class OrderConflictError extends Error {
  constructor() {
    super("order conflict");
    this.name = "OrderConflictError";
  }
}

export class UserMissingError extends Error {
  constructor() {
    super("user missing");
    this.name = "UserMissingError";
  }
}

export function raiseFor(kind: string): never {
  if (kind === "order") {
    throw new OrderConflictError();
  }
  throw new UserMissingError();
}
