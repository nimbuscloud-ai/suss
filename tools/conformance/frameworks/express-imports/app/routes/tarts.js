const { Router } = require("express");

const tarts = Router();

tarts.get("/", (_req, res) => {
  res.json({ tarts: ["treacle"] });
});

module.exports = { tarts };
