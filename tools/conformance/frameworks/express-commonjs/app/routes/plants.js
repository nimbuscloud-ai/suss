const express = require("express");

const { requireStaff } = require("../middleware/requireStaff");

const router = express.Router();

const plants = [{ id: "fern", name: "Boston fern" }];

router.get("/", (_req, res) => {
  res.json({ plants });
});

router.get("/:id", (req, res) => {
  const plant = plants.find((one) => one.id === req.params.id);
  if (!plant) {
    return res.status(404).json({ error: "We don't stock that" });
  }

  res.json(plant);
});

router.delete("/:id", requireStaff, (_req, res) => {
  res.sendStatus(204);
});

module.exports = router;
