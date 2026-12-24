const express = require("express");

module.exports = function setup(options) {
  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  const { list } = require("./pages");
  for (const f of list) {
    f(app);
  }
  return app;
};
