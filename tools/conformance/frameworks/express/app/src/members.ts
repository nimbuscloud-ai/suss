import { Router } from "express";

export const members = Router();

members.route("/:memberId").get((req, res) => {
  res.json({ id: req.params.memberId });
});
