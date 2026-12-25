import express from "express";

import type { Response } from "express";

export const app = express();

function replyError(res: Response, status: number, kind: string) {
  res.status(status).json({ error: kind, ok: false });
}

app.get("/orders", (_req, res) => {
  replyError(res, 409, "order");
});

app.get("/users", (_req, res) => {
  replyError(res, 422, "user");
});
