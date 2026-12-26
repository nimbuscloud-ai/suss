import { Router } from "express";

const router = Router();

router.get("/:id", (req, res) => {
  if (req.params.id === "missing") {
    res.status(404).json({ error: "no such tree" });
    return;
  }
  res.json({ id: req.params.id });
});

export default router;
