import express from "express";

export const books = express.Router();

books.use((req, res, next) => {
  if (req.get("x-suspended")) {
    return res.sendStatus(403);
  }

  next();
});

books.get("/", (_req, res) => {
  res.json({ books: [{ id: "1", title: "Middlemarch" }] });
});

books.get("/new", (_req, res) => {
  res.json({ books: [] });
});

books.get("/:bookId", (req, res) => {
  if (req.params.bookId !== "1") {
    res.status(404).json({ error: "no such book" });
    return;
  }

  res.json({ id: "1", title: "Middlemarch" });
});

books.delete("/:bookId", (_req, res) => {
  res.sendStatus(204);
});
