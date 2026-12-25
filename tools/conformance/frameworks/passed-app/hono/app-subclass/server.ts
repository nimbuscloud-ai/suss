import { Hono } from "hono";

class ShopApp extends Hono {}

export const app = new ShopApp();
app.get("/orders", (c) => c.json([]));
