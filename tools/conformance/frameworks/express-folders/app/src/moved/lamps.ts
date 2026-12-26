import { Router } from "express";

export const base = "/lights";

export const router = Router();

router.get("/lamps", (_req, res) => {
  res.json([]);
});
