const makeHandler = require("lib-of-handlers");
function mountPages(app) {
  app.get("/notes", makeHandler());
}
module.exports = { mountPages };
