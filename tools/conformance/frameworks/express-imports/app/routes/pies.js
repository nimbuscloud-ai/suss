const { Router } = require("express");

const pies = Router();

pies.get("/", (_req, res) => {
  res.json({ pies: ["apple"] });
});

exports.pies = pies;
