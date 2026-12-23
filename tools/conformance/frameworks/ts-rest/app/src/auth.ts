import type { NextFunction, Request, Response } from "express";

export function requireSender(req: Request, res: Response, next: NextFunction) {
  if (!req.headers.authorization) {
    res.status(401).json({ message: "Who is sending this?" });
    return;
  }

  next();
}
