function addDeliveries(app) {
  app.delete("/deliveries/:id", (_req, res) => {
    res.sendStatus(204);
  });
}

module.exports = { addDeliveries };
