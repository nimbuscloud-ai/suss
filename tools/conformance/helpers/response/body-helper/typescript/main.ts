import express from "express";

export const app = express();

function notFound(kind: string) {
  return { error: `${kind}_not_found`, kind };
}

app.get("/orders", (_req, res) => {
  res.status(404).json(notFound("order"));
});

app.get("/users", (_req, res) => {
  res.status(404).json(notFound("user"));
});
