import { Hono } from "hono";

export const shows = new Hono();

shows.use(async (c, next) => {
  if (c.req.header("x-region") === "blocked") {
    return c.json({ error: "not in your region" }, 403);
  }

  await next();
});

shows.get("/", (c) => c.json({ shows: ["morning", "jazz"] }));

shows.get("/:id", (c) => {
  const id = c.req.param("id");
  if (id !== "jazz") {
    return c.notFound();
  }

  return c.json({ id, title: "Late jazz" });
});

shows.post("/", async (c) => {
  const body = await c.req.json();
  return c.json({ title: body.title }, 201);
});
