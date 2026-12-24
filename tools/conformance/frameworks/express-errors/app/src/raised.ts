import express from "express";
import createError from "http-errors";

import { ERRORS, GoneError, NotFoundError } from "./errors.js";
import { check, findOrder } from "./orders.js";

/** Errors a handler throws, with no error handler in the app. */
export const raised = express.Router();

raised.get("/package", (req, res) => {
  if (req.query.fail === "1") {
    throw createError(404);
  }
  res.json({ ok: true });
});

raised.get("/changed", (req, res) => {
  if (req.query.fail === "1") {
    const error = new NotFoundError();
    error.status = 409;
    throw error;
  }
  res.json({ ok: true });
});

raised.get("/not-raised", (_req, res) => {
  const error = new NotFoundError();
  res.json({ message: error.message });
});

raised.get("/table", (req, res) => {
  const kind = ERRORS[String(req.query.kind)];
  if (kind !== undefined) {
    throw new kind();
  }
  res.json({ ok: true });
});

raised.get("/argument", (req, res) => {
  check(req.query.fail !== "1", new GoneError());
  res.json({ ok: true });
});

raised.use((_req, res, next) => {
  res.locals.failure = new GoneError();
  next();
});

raised.get("/unknown", (req, res) => {
  check(req.query.fail !== "1", res.locals.failure);
  res.json({ ok: true });
});

// Express 4 never responds when this rejects, and Express 5 passes the
// error on.
raised.get("/rejected", async (req, res) => {
  res.json(await findOrder(String(req.query.id)));
});
