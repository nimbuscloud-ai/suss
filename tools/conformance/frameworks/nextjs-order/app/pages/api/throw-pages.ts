import type { NextApiRequest, NextApiResponse } from "next";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.query.fail === "1") {
    throw new Error("pages boom");
  }
  res.status(200).json({ ok: true });
}
