const options = { kind: process.env.KIND, method: process.env.METHOD };
function mountPages(app) {
  const target = app || options.app;
  target.get("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
