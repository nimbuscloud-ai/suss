function mountPages(app) {
  app.route("/notes").get((req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
