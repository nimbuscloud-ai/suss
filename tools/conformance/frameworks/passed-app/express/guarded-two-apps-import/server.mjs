import express from "express";

import { mountPages } from "./pages.mjs";

export default function setup() {
  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  mountPages(app);
  const second = express();
  second.get("/two", (q, r) => r.end());
  mountPages(second);
  return app;
}
