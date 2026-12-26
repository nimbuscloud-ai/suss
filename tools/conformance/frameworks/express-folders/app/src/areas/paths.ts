import { Router } from "express";

export const router = Router();

router.get("/paths", (_req, res) => {
  res.json([]);
});
