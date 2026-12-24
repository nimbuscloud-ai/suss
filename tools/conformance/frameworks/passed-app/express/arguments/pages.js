function mountPages() {
  arguments[0].get("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
