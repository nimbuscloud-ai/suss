let app;
function init(a) {
  app = a;
}
function mountPages() {
  app.get("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { init, mountPages };
