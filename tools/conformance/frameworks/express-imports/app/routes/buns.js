const { Router } = require("express");

const buns = Router();

buns.post("/", (req, res) => {
  if (!req.body.count) {
    return res.status(400).json({ error: "How many buns?" });
  }

  res.status(201).json({ count: req.body.count });
});

exports.buns = buns;
