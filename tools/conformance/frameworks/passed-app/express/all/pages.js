function mountPages(app) {
  app.all("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
