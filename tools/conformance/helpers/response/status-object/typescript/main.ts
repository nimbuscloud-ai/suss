import express from "express";

import type { Response } from "express";

export const app = express();

function reply(res: Response, opts: { status: number }) {
  res.status(opts.status).json({ ok: false });
}

app.get("/orders", (_req, res) => {
  reply(res, { status: 409 });
});

app.get("/users", (_req, res) => {
  reply(res, { status: 422 });
});
