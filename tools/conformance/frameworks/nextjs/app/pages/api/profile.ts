import type { NextApiRequest, NextApiResponse } from "next";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === "POST") {
    res.status(201).json({ created: true });
  } else {
    res.status(200).json({ name: "Ada" });
  }
}
