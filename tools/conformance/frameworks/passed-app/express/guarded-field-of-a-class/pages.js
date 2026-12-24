const { Router } = require("express");
const items = Router();
items.get("/items", (req, res) => res.json([]));
class Pages {
  constructor(app) {
    this.app = app;
  }
  mount() {
    this.app.get("/notes", (req, res) => res.status(200).json({ ok: true }));
    this.app.use("/api", items);
    this.app.use(function guard(req, res, next) {
      if (!req.user) {
        return res.status(401).end();
      }
      next();
    });
  }
}
module.exports = { Pages };
