const { Router } = require("express");

const router = Router();

exports.listSeeds = (_req, res) => {
  res.json({ seeds: ["poppy"] });
};

router.get("/", exports.listSeeds);

router.post("/", (req, res) => {
  if (!req.body.name) {
    res.status(400).json({ error: "Which seed?" });
    return;
  }

  res.status(201).json({ name: req.body.name });
});

module.exports = router;
