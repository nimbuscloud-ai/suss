const express = require("express");

module.exports = function setup(options) {
  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  require("./pages").createPages(options).mountPages(app);
  return app;
};
