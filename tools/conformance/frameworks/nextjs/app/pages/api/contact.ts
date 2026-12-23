import type { NextApiRequest, NextApiResponse } from "next";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (!req.body.message) {
      throw new Error("message is required");
    }

    res.redirect(307, "/api/status");
  } catch {
    res.status(500).json({ error: "the message was not sent" });
  }
}
