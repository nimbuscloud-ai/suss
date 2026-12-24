const makeHandler = require("lib-of-handlers");
function mountPages(app) {
  app.use("/notes", makeHandler());
}
module.exports = { mountPages };
