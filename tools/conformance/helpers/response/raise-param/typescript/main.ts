import express from "express";

export const app = express();

class NotFoundError extends Error {
  status = 404;
}

class ConflictError extends Error {
  status = 409;
}

function check(ok: boolean, failure: Error): void {
  if (!ok) {
    throw failure;
  }
}

app.get("/orders", (req, res) => {
  check(req.query.fail !== "1", new NotFoundError("order"));
  res.json({ ok: true });
});

app.get("/users", (req, res) => {
  check(req.query.fail !== "1", new ConflictError("user"));
  res.json({ ok: true });
});
