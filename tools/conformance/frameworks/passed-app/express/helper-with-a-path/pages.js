function add(app, path, h) {
  app.get(path, h);
}
function mountPages(app) {
  add(app, "/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
