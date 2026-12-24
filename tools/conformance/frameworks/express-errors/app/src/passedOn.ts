import express from "express";

import { NotFoundError } from "./errors.js";
import { findOrder, loadOrder, loadThen } from "./orders.js";

/** Errors a handler passes to `next`, with no error handler in the app. */
export const passedOn = express.Router();

passedOn.get("/error", (req, res, next) => {
  if (req.query.fail === "1") {
    next(new Error("no database"));
    return;
  }
  res.json({ ok: true });
});

passedOn.get("/own-status", (req, res, next) => {
  if (req.query.fail === "1") {
    return next(new NotFoundError());
  }
  res.json({ ok: true });
});

passedOn.get("/caught", (req, res, next) => {
  findOrder(String(req.query.id))
    .then((order) => {
      res.json(order);
    })
    .catch(next);
});

passedOn.get("/helper", (req, res, next) => {
  loadOrder(String(req.query.id), res, next);
});

passedOn.get("/callback", (req, res, next) => {
  loadThen(String(req.query.id), next, (order) => {
    res.json(order);
  });
});

passedOn.get("/after-response", (req, res, next) => {
  if (req.query.fail === "1") {
    res.status(400).json({ error: "bad request" });
    next(new Error("logged"));
    return;
  }
  res.json({ ok: true });
});

passedOn.get(
  "/no-error",
  (_req, _res, next) => {
    next(null);
  },
  (_req, res) => {
    res.json({ ok: true });
  },
);
