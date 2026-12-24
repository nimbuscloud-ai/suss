const options = { kind: process.env.KIND, method: process.env.METHOD };
function mountPages(app) {
  const target = options.inner ? options.inner : app;
  target.get("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
