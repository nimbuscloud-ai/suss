const { Router } = require("express");

const cakes = Router();

cakes.get("/", (_req, res) => {
  res.json({ cakes: ["lemon"] });
});

module.exports = { cakes };
