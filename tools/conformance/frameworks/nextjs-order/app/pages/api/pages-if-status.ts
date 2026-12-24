import type { NextApiRequest, NextApiResponse } from "next";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  let code = 200;
  if (req.query.alt === "1") {
    code = 202;
  }
  res.status(code).json({ code });
}
