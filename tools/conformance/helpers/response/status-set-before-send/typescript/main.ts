import express from "express";

import type { Response } from "express";

export const app = express();

function markStatus(res: Response, status: number) {
  res.status(status);
}

app.get("/orders", (_req, res) => {
  markStatus(res, 201);
  res.json({ ok: true });
});

app.get("/users", (_req, res) => {
  markStatus(res, 202);
  res.json({ ok: true });
});
