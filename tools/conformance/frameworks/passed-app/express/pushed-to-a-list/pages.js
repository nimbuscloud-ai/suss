const apps = [];
function init(a) {
  apps.push(a);
}
function mountPages() {
  apps[0].get("/notes", (req, res) => res.status(200).json({ ok: true }));
}
module.exports = { init, mountPages };
