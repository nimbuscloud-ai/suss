import express from "express";

export const app = express();
app.use(express.json());

app.get("/orders/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.put("/orders/:id", (req, res) => {
  if (req.params.id.length > 50) {
    return res.status(422).json({ error: "too long" });
  }

  return res.status(200).json({ id: req.params.id });
});

app.get("/orders/:id/lines", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.get("/shipments/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.put("/shipments/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.delete("/shipments/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.get("/carriers/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.get("/invoices/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.get("/payments/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.get("/refunds/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.get("/parcels/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.get("/returns/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});

app.get("/returns/:id/lines", (req, res) => {
  res.status(200).json({ id: req.params.id });
});
