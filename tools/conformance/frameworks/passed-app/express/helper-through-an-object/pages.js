const helpers = require("./helpers");
function mountPages(app) {
  helpers.add(app, "/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
