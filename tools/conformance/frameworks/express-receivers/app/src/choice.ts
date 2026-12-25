import type { Request, Response } from "express";

function sendV1(_req: Request, res: Response) {
  res.status(200).json({ version: 1 });
}

function sendV2(req: Request, res: Response) {
  if (req.query.alt === "1") {
    res.status(201).json({ version: 2, created: true });
    return;
  }
  res.status(200).json({ version: 2 });
}

export let chosenHandler = sendV1;
if (process.env.USE_V2 === "1") {
  chosenHandler = sendV2;
}
