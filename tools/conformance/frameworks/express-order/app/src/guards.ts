import type { NextFunction, Request, Response } from "express";

export function requireToken(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-token"] !== "ok") {
    res.status(401).json({ error: "token required" });
    return;
  }
  next();
}

export function requireRole(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-role"] !== "admin") {
    res.status(403).json({ error: "admin role required" });
    return;
  }
  next();
}

export function lateGuard(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-teapot"] === "1") {
    res.status(418).json({ error: "teapot" });
    return;
  }
  next();
}

export function attachMember(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-member"] === "ada") {
    res.locals.member = "ada";
  }
  next();
}
