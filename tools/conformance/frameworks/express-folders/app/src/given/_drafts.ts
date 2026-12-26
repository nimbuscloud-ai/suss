import type { Express } from "express";

// The app passes this file over, so nothing serves the route.
export function register(app: Express): void {
  app.get("/benches/drafts", (_req, res) => {
    res.json([]);
  });
}
