const { Router } = require("express");

const router = Router();

router.post("/", (req, res) => {
  if (!req.body.item) {
    return res.status(400).json({ error: "Which item?" });
  }

  res.status(201).json({ item: req.body.item });
});

module.exports = router;
