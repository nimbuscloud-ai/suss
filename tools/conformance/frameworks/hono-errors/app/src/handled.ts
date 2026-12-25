import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

import { ConflictError, OrderError } from "./errors.js";
import {
  addErrorHandler,
  conflicts,
  ownStatus,
  raisesAgain,
  writesStatus,
} from "./handlers.js";

// The second onError takes the place of the first one.
export const lastSet = new Hono();
lastSet.get("/conflict", (c) => {
  if (c.req.query("fail") === "1") {
    throw new ConflictError();
  }

  return c.json({ ok: true });
});
lastSet.onError(conflicts);
lastSet.onError(ownStatus);

// Hono sends for the error that conflicts throws again.
export const passesOn = new Hono();
passesOn.onError(conflicts);
passesOn.get("/conflict", (c) => {
  if (c.req.query("fail") === "1") {
    throw new ConflictError();
  }

  return c.json({ ok: true });
});
passesOn.get("/other", (c) => {
  if (c.req.query("fail") === "1") {
    throw new HTTPException(404);
  }

  return c.json({ ok: true });
});

export const again = new Hono();
again.onError(raisesAgain);
again.get("/order", (c) => {
  if (c.req.query("fail") === "1") {
    throw new HTTPException(404);
  }

  return c.json({ ok: true });
});

export const reads = new Hono();
reads.onError(ownStatus);
reads.get("/http", (c) => {
  if (c.req.query("fail") === "1") {
    throw new HTTPException(404);
  }

  return c.json({ ok: true });
});
reads.get("/plain", (c) => {
  if (c.req.query("fail") === "1") {
    throw new Error("no database");
  }

  return c.json({ ok: true });
});

export const writes = new Hono();
writes.onError(writesStatus);
writes.get("/order", (c) => {
  if (c.req.query("fail") === "1") {
    throw new OrderError(404);
  }

  return c.json({ ok: true });
});

export const guarded = new Hono();
guarded.onError(ownStatus);
guarded.use(async (c, next) => {
  if (c.req.header("x-token") !== "ok") {
    throw new HTTPException(401);
  }

  await next();
});
guarded.get("/order", (c) => c.json({ ok: true }));

// Two apps side by side. Only the first has a handler.
export const shop = new Hono();
addErrorHandler(shop);
shop.get("/order", (c) => {
  if (c.req.query("fail") === "1") {
    throw new Error("no database");
  }

  return c.json({ ok: true });
});

export const stock = new Hono();
stock.get("/order", (c) => {
  if (c.req.query("fail") === "1") {
    throw new Error("no database");
  }

  return c.json({ ok: true });
});
