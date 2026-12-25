import express from "express";

import type { Response } from "express";

export const app = express();

function sendStatus(res: Response, code: number) {
  res.status(code).json({ ok: false });
}

function failWith(res: Response, status: number) {
  sendStatus(res, status);
}

app.get("/orders", (_req, res) => {
  failWith(res, 409);
});

app.get("/users", (_req, res) => {
  failWith(res, 422);
});
