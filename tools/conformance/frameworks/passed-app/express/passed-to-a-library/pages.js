const makeHandler = require("lib-of-handlers");
function mountPages(app) {
  makeHandler(app);
}
module.exports = { mountPages };
