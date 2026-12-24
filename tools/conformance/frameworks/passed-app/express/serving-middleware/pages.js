function mountPages(app) {
  app.use("/notes", (req, res) => res.status(200).end());
}
module.exports = { mountPages };
