class Pages {
  #app;
  constructor(app) {
    this.#app = app;
  }
  mount() {
    this.#app.get("/notes", (req, res) => res.status(200).json({ ok: true }));
  }
}
module.exports = { Pages };
