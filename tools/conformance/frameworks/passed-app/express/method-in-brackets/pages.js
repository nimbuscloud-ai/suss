function mountPages(app) {
  app["get"]("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
