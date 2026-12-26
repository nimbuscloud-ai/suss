import type { Express } from "express";

export function register(app: Express): void {
  app.post("/benches", (_req, res) => {
    res.status(201).json({ id: "oak" });
  });
}
