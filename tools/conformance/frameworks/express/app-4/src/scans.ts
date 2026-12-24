import { Router } from "express";

export const scans = Router();
export const maps = Router();

scans.get("/*", (req, res) => {
  res.json({ page: req.params[0] });
});

maps.get("*", (req, res) => {
  res.json({ sheet: req.params[0] });
});
