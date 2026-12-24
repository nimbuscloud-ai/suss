function mountPages(app) {
  for (const m of ["get", "post"]) {
    app[m]("/notes", (req, res) => res.status(200).json({ ok: true }));
  }
}
module.exports = { mountPages };
