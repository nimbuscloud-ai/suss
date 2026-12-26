import express from "express";

export const app = express();

const rows: string[] = [];

app.get("/events", (_req, res) => {
  if (rows.length === 0) {
    return res.status(503).json({ error: "not ready" });
  }

  return res.status(200).json({ items: rows, next: rows[0] });
});

app.get("/messages", (_req, res) => {
  if (rows.length === 0) {
    return res.status(503).json({ error: "not ready" });
  }

  if (rows.length < 50) {
    return res.status(200).json({ items: rows, page: null });
  }

  return res.status(200).json({ items: rows, page: { next: rows[0] } });
});

app.get("/reports", (_req, res) => {
  if (rows.length === 0) {
    return res.status(503).json({ error: "not ready" });
  }

  return res.status(200).json({ archive: rows[0] });
});

app.get("/archives", (_req, res) => {
  if (rows.length === 0) {
    return res.status(503).json({ reason: "not ready" });
  }

  return res.status(200).json({ total: rows.length });
});

app.get("/accounts", (_req, res) => {
  res.status(200).json({ region: "eu" });
});

app.get("/limits", (_req, res) => {
  res.status(200).json({ limit: 50 });
});
