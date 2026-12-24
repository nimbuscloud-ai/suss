function mountPages(app) {
  ["/notes"].forEach((p) =>
    app.get(p, (req, res) => res.status(200).json({ ok: true })),
  );
}
module.exports = { mountPages };
