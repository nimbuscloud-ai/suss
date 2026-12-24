const { add } = require("./helpers");
function mountPages(app) {
  add(app, "/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
