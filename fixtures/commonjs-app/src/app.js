// An Express app written in CommonJS from end to end: every package and
// every project file is loaded with require.

const express = require("express");
const { SERVICE_PREFIX } = require("./config");

const app = express();

app.use("/orders", require("./orders"));

app.get("/health", (req, res) => {
  res.status(200).json({ ok: true });
});

app.get(SERVICE_PREFIX + "/version", (req, res) => {
  res.json({ version: process.env.RELEASE });
});

module.exports = app;
