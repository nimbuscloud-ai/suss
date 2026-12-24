function inner(app) {
  app.get("/notes", (req, res) => res.status(200).json({ ok: true }));
}
function mountPages(app) {
  inner(app);
}
module.exports = { mountPages };
