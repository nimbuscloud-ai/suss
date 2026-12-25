import { Hono } from "hono";

class NotesApp extends Hono {
  constructor() {
    super();
    this.get("/notes", (c) => c.json([]));
  }
}

export const app = new Hono();
app.get("/orders", (c) => c.json([]));
app.route("/", new NotesApp());
