export function register(app) {
  app.get("/kiosks", (_req, res) => {
    res.json([]);
  });
}
