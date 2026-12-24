const express = require("express");

module.exports = function setup(options) {
  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  const pages = require("./pages").createPages({ app });
  pages.mountPages();
  return app;
};
