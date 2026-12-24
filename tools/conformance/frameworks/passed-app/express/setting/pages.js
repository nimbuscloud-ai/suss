function mountPages(app) {
  if (app.get("env") === "x") {
    app.get("/notes", (req, res) => res.status(200).json({ ok: true }));
  }
}
module.exports = { mountPages };
