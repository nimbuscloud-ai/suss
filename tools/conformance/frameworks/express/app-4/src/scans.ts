import { Router } from "express";

export const scans = Router();

scans.get("/*", (req, res) => {
  res.json({ page: req.params[0] });
});
