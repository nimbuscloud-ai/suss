const apps = new Map();
function init(a) {
  apps.set("x", a);
}
function mountPages() {
  apps.get("x").get("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { init, mountPages };
