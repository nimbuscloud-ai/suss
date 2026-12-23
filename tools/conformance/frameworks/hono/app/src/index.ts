import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { basicAuth } from "hono/basic-auth";
import { HTTPException } from "hono/http-exception";
import { logger } from "hono/logger";

import { requireToken } from "./auth.js";
import hosts from "./hosts.js";
import { shows } from "./shows.js";

const app = new Hono();

app.use(logger());
app.use("/studio/*", basicAuth({ username: "ada", password: "on-air" }));
app.use("/members/*", requireToken);

app.get("/", (c) => c.text("On air"));

app
  .get("/requests", (c) => c.json({ waiting: 3 }))
  .post((c) => c.json({ added: true }, 201))
  .delete((c) => c.body(null, 204));

app.on(["PUT", "PATCH"], "/volume", (c) => c.json({ level: 5 }));

app.all("/ping", (c) => c.json({ method: c.req.method }));

app.get("/listen", (c) => c.redirect("/", 301));

app.get("/account", requireToken, (c) => c.json({ user: "ada" }));

app.get("/studio/guests", (c) => c.json({ guests: 2 }));

app.get("/members/notes", (c) => c.json({ notes: [] }));

app.get("/schedule", (c) => {
  const day = c.req.query("day");
  if (!day) {
    c.status(400);
    return c.json({ error: "day is required" });
  }

  return c.json({ day });
});

app.get("/archive", () => {
  throw new HTTPException(410, { message: "The archive has closed" });
});

app.get("/forecast", () => {
  throw new Error("The forecast is not ready");
});

app.route("/shows", shows);
app.route("/hosts", hosts);

const api = new Hono().basePath("/api");
api.get("/version", (c) => c.json({ version: 2 }));
app.route("/", api);

app.notFound((c) => c.json({ error: "no such page" }, 404));

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }

  return c.json({ error: "something went wrong" }, 500);
});

serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) });
