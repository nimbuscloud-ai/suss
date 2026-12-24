function createPages(options) {
  function mountPages(app) {
    app.get("/notes", (req, res) => res.status(200).json({ ok: true }));
  }
  return { mountPages };
}
module.exports = { createPages };
