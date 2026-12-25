import type { RequestHandler } from "express";

export function tryRoute(handler: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch {
      res.status(503).json({ error: "unavailable" });
    }
  };
}
