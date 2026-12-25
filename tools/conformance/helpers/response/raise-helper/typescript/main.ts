import express from "express";

export const app = express();

class NotFoundError extends Error {
  status = 404;
}

class ConflictError extends Error {
  status = 409;
}

function raiseFor(kind: string): never {
  if (kind === "order") {
    throw new NotFoundError("order missing");
  }
  throw new ConflictError("user conflict");
}

app.get("/orders", (req, res) => {
  if (req.query.fail === "1") {
    raiseFor("order");
  }
  res.json({ ok: true });
});

app.get("/users", (req, res) => {
  if (req.query.fail === "1") {
    raiseFor("user");
  }
  res.json({ ok: true });
});
