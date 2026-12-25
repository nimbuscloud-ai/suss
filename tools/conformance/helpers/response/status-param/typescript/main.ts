import express from "express";

import type { Response } from "express";

export const app = express();

function reply(res: Response, status: number) {
  res.status(status).json({ ok: false });
}

app.get("/orders", (_req, res) => {
  reply(res, 409);
});

app.get("/users", (_req, res) => {
  reply(res, 422);
});
