const { Router } = require("express");
const items = Router();
items.get("/items", (req, res) => res.json([]));
function createPages(options) {
  if (options.off) {
    return { mountPages: () => {} };
  }
  return {
    mountPages(app) {
      app.get("/notes", (req, res) => res.status(200).json({ ok: true }));
      app.use("/api", items);
      app.use(function guard(req, res, next) {
        if (!req.user) {
          return res.status(401).end();
        }
        next();
      });
    },
  };
}
module.exports = { createPages };
