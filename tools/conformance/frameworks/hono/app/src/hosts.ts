import { Hono } from "hono";

const app = new Hono()
  .get("/", (c) => c.json({ hosts: ["ada"] }))
  .post("/", (c) => c.json({ added: true }, 201))
  .get("/:id", (c) => c.json({ id: c.req.param("id") }));

export default app;
