function mountPages(app) {
  ["get", "post"].forEach((m) =>
    app[m]("/notes", (req, res) => res.status(200).json({ ok: true })),
  );
}
module.exports = { mountPages };
