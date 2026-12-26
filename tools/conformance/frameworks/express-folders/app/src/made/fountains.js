export default class Fountains {
  mount(app) {
    app.get("/fountains", (_req, res) => {
      res.json([]);
    });
  }
}
