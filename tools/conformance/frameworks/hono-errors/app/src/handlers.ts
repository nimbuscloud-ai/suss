import { HTTPException } from "hono/http-exception";

import { ConflictError, OrderError } from "./errors.js";

import type { ErrorHandler, Hono } from "hono";

export const ownStatus: ErrorHandler = (error, c) => {
  const status = error instanceof HTTPException ? error.status : 502;
  return c.json({ error: error.message }, status);
};

export const writesStatus: ErrorHandler = (error, c) => {
  if (error instanceof OrderError) {
    error.status = 422;
    return c.json({ error: error.message }, error.status);
  }

  throw error;
};

/** Sends for one class, and throws every other error again. */
export const conflicts: ErrorHandler = (error, c) => {
  if (error instanceof ConflictError) {
    return c.json({ error: "conflict" }, 409);
  }

  throw error;
};

export const raisesAgain: ErrorHandler = () => {
  throw new HTTPException(503, { message: "the error log is down" });
};

/** Called with an app from another file. */
export function addErrorHandler(app: Hono) {
  app.onError((_error, c) => c.json({ error: "bad gateway" }, 502));
}
