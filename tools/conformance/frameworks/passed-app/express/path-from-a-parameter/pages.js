function mountPages(app, where) {
  app.get(where, (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
