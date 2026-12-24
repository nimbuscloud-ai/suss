const express = require("express");

module.exports = function setup(options) {
  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  const { Pages } = require("./pages");
  const p = new Pages();
  p.init(app);
  p.mount();
  return app;
};
