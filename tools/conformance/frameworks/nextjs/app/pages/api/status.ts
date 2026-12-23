import type { NextApiRequest, NextApiResponse } from "next";

interface Status {
  open: boolean;
}

export default function handler(
  _req: NextApiRequest,
  res: NextApiResponse<Status>,
) {
  res.status(200).json({ open: true });
}
