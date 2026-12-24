const options = { kind: process.env.KIND, method: process.env.METHOD };
function mountPages(app) {
  const m = options.method;
  app[m]("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
