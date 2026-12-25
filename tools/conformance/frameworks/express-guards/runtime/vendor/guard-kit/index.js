export function protect(app) {
  app.use((req, res, next) => {
    if (req.headers["x-api-key"] !== "ok") {
      res.status(401).json({ error: "api key required" });
      return;
    }
    next();
  });
}
