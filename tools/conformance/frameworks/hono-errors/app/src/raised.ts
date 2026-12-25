import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

import { check, ERRORS, findOrder, GoneError, OrderError } from "./errors.js";

/** Errors a handler throws, with no onError in the app. */
export const raised = new Hono();

raised.get("/http", (c) => {
  if (c.req.query("fail") === "1") {
    throw new HTTPException(404);
  }

  return c.json({ ok: true });
});

raised.get("/subclass", (c) => {
  if (c.req.query("fail") === "1") {
    throw new GoneError();
  }

  return c.json({ ok: true });
});

// Hono sends 500, because it only reads the status of an HTTPException.
raised.get("/own-status", (c) => {
  if (c.req.query("fail") === "1") {
    throw new OrderError(409);
  }

  return c.json({ ok: true });
});

raised.get("/not-raised", (c) => {
  const error = new GoneError();
  return c.json({ message: error.message });
});

raised.get("/table", (c) => {
  const Failure = ERRORS[c.req.query("kind") ?? ""];
  if (Failure !== undefined) {
    throw new Failure();
  }

  return c.json({ ok: true });
});

raised.get("/argument", (c) => {
  check(c.req.query("fail") !== "1", new GoneError());
  return c.json({ ok: true });
});

raised.get("/rejected", async (c) =>
  c.json(await findOrder(c.req.query("id") ?? "")),
);
