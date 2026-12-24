function mountPages(app) {
  const add = app.get.bind(app);
  add("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
