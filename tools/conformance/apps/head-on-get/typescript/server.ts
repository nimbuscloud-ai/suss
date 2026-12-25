import express from "express";

export const app = express();

app.get("/head-check", (_req, res) => {
  res.status(200).json({ ok: true });
});
