import { Hono } from "hono";

class ShopApp extends Hono {}

const notes = new ShopApp();
notes.get("/notes", (c) => c.json([]));

export const app = new Hono();
app.get("/orders", (c) => c.json([]));
app.route("/", notes);
