const express = require("express");

module.exports = function setup(options) {
  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  const { mountPages } = require("./pages");
  mountPages(app);
  const second = express();
  second.get("/two", (q, r) => r.end());
  mountPages(second);
  return app;
};
