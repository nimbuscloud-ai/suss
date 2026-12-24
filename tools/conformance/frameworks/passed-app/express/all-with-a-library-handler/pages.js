const makeHandler = require("lib-of-handlers");
function mountPages(app) {
  app.all("/notes", makeHandler());
}
module.exports = { mountPages };
