import { Router } from "express";

export const scans = Router();

scans.get("/*page", (req, res) => {
  res.json({ page: req.params.page });
});
