import { Router } from "express";

export const router = Router();

router.get("/gates", (_req, res) => {
  res.json([]);
});
