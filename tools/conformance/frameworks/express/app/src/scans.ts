import { Router } from "express";

export const scans = Router();
export const maps = Router();

scans.get("/*page", (req, res) => {
  res.json({ page: req.params.page });
});

// Without the slash it's served at /maps itself too.
maps.get("*sheet", (req, res) => {
  res.json({ sheet: req.params.sheet });
});
