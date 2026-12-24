function add(app, path, h) {
  app.get(path, h);
}
module.exports = { add };
