import type { NextFunction, Request, Response } from "express";

export function requireCard(req: Request, res: Response, next: NextFunction) {
  if (!req.headers.authorization) {
    res.status(401).json({ error: "show your library card" });
    return;
  }

  next();
}
