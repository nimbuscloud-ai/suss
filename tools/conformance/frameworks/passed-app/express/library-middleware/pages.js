const makeHandler = require("lib-of-handlers");
function mountPages(app) {
  app.use(makeHandler());
}
module.exports = { mountPages };
