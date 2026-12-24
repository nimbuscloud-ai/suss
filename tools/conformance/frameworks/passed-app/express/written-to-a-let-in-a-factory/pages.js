function createPages() {
  let app;
  return {
    init(a) {
      app = a;
    },
    mountPages() {
      app.get("/notes", (req, res) => res.status(200).json({ ok: true }));
    },
  };
}
module.exports = { createPages };
