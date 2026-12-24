import type { NextApiRequest, NextApiResponse } from "next";

export default function handler(_req: NextApiRequest, res: NextApiResponse) {
  let code = 400;
  code = 201;
  res.status(code).json({ code });
}
