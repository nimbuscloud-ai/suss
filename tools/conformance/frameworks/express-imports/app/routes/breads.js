const express = require("express");

const router = express.Router();

const breads = ["rye", "sourdough"];

router.get("/:name", (req, res) => {
  if (!breads.includes(req.params.name)) {
    return res.status(404).json({ error: "Not today" });
  }

  res.json({ name: req.params.name });
});

module.exports = router;
