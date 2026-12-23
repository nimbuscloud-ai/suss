import type { NextFunction, Request, Response } from "express";

export function maintenance(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-maintenance"]) {
    res.status(503).json({ message: "Back soon" });
    return;
  }

  next();
}
