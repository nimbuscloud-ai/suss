function mountPages(app) {
  function add(path) {
    app.get(path, (req, res) => res.status(200).json({ ok: true }));
  }
  add("/notes");
}
module.exports = { mountPages };
