const express = require("express");

module.exports = function setup(options) {
  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  (async () => {
    const pages = await require("./pages").createPages(options);
    pages.mountPages(app);
  })();
  return app;
};
