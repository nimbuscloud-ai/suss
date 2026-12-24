function mountPages(app) {
  const x = arguments[0];
  x.get("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
