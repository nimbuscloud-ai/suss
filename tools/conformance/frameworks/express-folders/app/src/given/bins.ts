import type { Express } from "express";

export const register = (app: Express): void => {
  app.get("/bins", (_req, res) => {
    res.json([]);
  });
};
