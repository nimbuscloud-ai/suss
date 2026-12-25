import type { Response } from "express";

export function reply(res: Response, status: number) {
  res.status(status).json({ ok: false });
}
