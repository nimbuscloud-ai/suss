import express from "express";

/** Statuses that are set before the line that sends the response. */
export const statuses = express.Router();

const accepted: express.RequestHandler = (_req, res, next) => {
  res.status(202);
  next();
};

statuses.get("/before-next", accepted, (_req, res) => {
  res.json({ ok: true });
});

statuses.get("/replaced", accepted, (_req, res) => {
  res.status(201).json({ ok: true });
});

// Express writes 302 over the status that was set.
statuses.get("/redirect", (_req, res) => {
  res.status(301);
  res.redirect("/statuses/replaced");
});

statuses.get("/redirect-code", (_req, res) => {
  res.redirect(303, "/statuses/replaced");
});
