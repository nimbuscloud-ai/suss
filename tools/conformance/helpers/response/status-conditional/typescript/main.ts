import express from "express";

import type { Response } from "express";

export const app = express();

function reply(res: Response, status: number) {
  res.status(status).json({ ok: status < 400 });
}

app.get("/orders", (req, res) => {
  const code = req.query.active === "1" ? 200 : 409;
  reply(res, code);
});

app.get("/users", (req, res) => {
  const code = req.query.active === "1" ? 200 : 422;
  reply(res, code);
});
