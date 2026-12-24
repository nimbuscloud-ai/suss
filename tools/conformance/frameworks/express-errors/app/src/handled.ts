import express from "express";

import { ConflictError, HttpError, SoldOutError } from "./errors.js";
import {
  addErrorHandler,
  conflicts,
  ownStatus,
  raisesAgain,
  soldOut,
  writesStatus,
} from "./handlers.js";

// The handler for the base class comes first, so it gets both errors.
export const baseFirst = express.Router();
baseFirst.get("/sold-out", (req, res) => {
  if (req.query.fail === "1") {
    throw new SoldOutError();
  }
  res.json({ ok: true });
});
baseFirst.use(conflicts);
baseFirst.use(soldOut);

export const subclassFirst = express.Router();
subclassFirst.get("/sold-out", (req, res) => {
  if (req.query.fail === "1") {
    throw new SoldOutError();
  }
  res.json({ ok: true });
});
subclassFirst.get("/conflict", (req, res) => {
  if (req.query.fail === "1") {
    throw new ConflictError();
  }
  res.json({ ok: true });
});
subclassFirst.use(soldOut);
subclassFirst.use(conflicts);

// Neither handler takes this error, so Express sends its own status.
export const passesOn = express.Router();
passesOn.get("/other", (req, res) => {
  if (req.query.fail === "1") {
    throw new HttpError(404, "no such order");
  }
  res.json({ ok: true });
});
passesOn.use(soldOut, conflicts);

export const again = express.Router();
again.get("/order", (req, res) => {
  if (req.query.fail === "1") {
    throw new HttpError(404, "no such order");
  }
  res.json({ ok: true });
});
again.use(raisesAgain);
again.use(ownStatus);

export const reads = express.Router();
reads.get("/http", (req, res) => {
  if (req.query.fail === "1") {
    throw new HttpError(404, "no such order");
  }
  res.json({ ok: true });
});
reads.get("/plain", (req, res) => {
  if (req.query.fail === "1") {
    throw new Error("no database");
  }
  res.json({ ok: true });
});
reads.use(ownStatus);

export const writes = express.Router();
writes.get("/order", (req, res) => {
  if (req.query.fail === "1") {
    throw new HttpError(404, "no such order");
  }
  res.json({ ok: true });
});
writes.use(writesStatus);

// The middleware throws, and the handler after the route gets it.
export const guarded = express.Router();
guarded.use((req, _res, next) => {
  if (req.headers["x-token"] !== "ok") {
    throw new HttpError(401, "token required");
  }
  next();
});
guarded.get("/order", (_req, res) => {
  res.json({ ok: true });
});
guarded.use(ownStatus);

// Two apps side by side. Only the first has a handler.
export const shop = express();
shop.get("/order", (req, res) => {
  if (req.query.fail === "1") {
    throw new Error("no database");
  }
  res.json({ ok: true });
});
addErrorHandler(shop);

export const stock = express();
stock.get("/order", (req, res) => {
  if (req.query.fail === "1") {
    throw new Error("no database");
  }
  res.json({ ok: true });
});
