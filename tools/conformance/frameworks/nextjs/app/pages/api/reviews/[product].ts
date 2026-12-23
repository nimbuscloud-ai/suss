import type { NextApiRequest, NextApiResponse } from "next";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  const { product } = req.query;
  if (req.method === "POST") {
    res.status(201).json({ product });
  } else if (req.method === "GET") {
    res.json({ product, stars: 4 });
  } else {
    res.status(405).end();
  }
}
