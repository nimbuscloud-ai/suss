const fs = require("node:fs");
const path = require("node:path");

const express = require("express");

const { requireStaff } = require("./middleware/requireStaff");
const plants = require("./routes/plants");

const app = express();

app.use(express.json());

app.get("/", (_req, res) => {
  res.json({ name: "Fern & Moss" });
});

app.get("/till", requireStaff, (_req, res) => {
  res.json({ total: 120 });
});

app.get("/price-lists/:month", (req, res, next) => {
  const name = path.basename(`${req.params.month}.txt`);
  fs.readFile(path.join(__dirname, "prices", name), "utf8", (err, text) => {
    if (err) {
      next(err);
      return;
    }

    res.json({ text });
  });
});

app.use("/plants", plants);
app.use("/seeds", require("./routes/seeds"));

app.use((_req, res) => {
  res.status(404).json({ error: "Nothing grows here" });
});

app.use((err, _req, res, _next) => {
  console.error(err.message);
  res.status(500).json({ error: "Something wilted" });
});

module.exports = app;
