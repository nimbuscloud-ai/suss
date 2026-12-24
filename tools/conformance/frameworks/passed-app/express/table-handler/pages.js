const options = { kind: process.env.KIND, method: process.env.METHOD };
function mountPages(app) {
  const table = { a: (req, res) => res.status(200).json({ ok: true }) };
  app.get("/notes", table[options.kind]);
}
module.exports = { mountPages };
