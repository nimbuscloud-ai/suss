function mountPages(app) {
  app.get(process.env.NOTES, (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { mountPages };
