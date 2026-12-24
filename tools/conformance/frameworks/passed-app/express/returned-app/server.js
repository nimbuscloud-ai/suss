const express = require("express");

module.exports = function setup(options) {
  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  const { mountPages } = require("./pages");
  const same = mountPages(app);
  same.get("/notes", (req, res) => res.status(200).json({ ok: true }));
  return app;
};
