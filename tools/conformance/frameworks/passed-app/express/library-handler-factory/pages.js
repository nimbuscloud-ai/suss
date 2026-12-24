const makeHandler = require("lib-of-handlers");
function createPages(options) {
  function mountPages(app) {
    app.get("/notes", makeHandler());
  }
  return { mountPages };
}
module.exports = { createPages };
