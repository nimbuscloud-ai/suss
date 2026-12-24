import { Hono } from "hono";

import { crossApp } from "./cross-index.js";
import { registerPart1Apps } from "./part1-apps.js";
import { registerPart1Handlers } from "./part1-handlers.js";
import { registerPart2 } from "./part2-registrations.js";

export const app = new Hono();

// Earlier onError is overwritten by the later onError below.
app.onError((_err, c) => c.json({ error: "early handler" }, 502));

app.get("/err/before-handler", (c) => {
  if (c.req.query("fail") === "1") {
    throw new Error("before");
  }
  return c.json({ ok: true });
});

registerPart1Apps(app);
registerPart1Handlers(app);
registerPart2(app);
app.route("/cross-file", crossApp);

app.onError((_err, c) => c.json({ error: "late handler" }, 503));

app.get("/err/after-handler", (c) => {
  if (c.req.query("fail") === "1") {
    throw new Error("after");
  }
  return c.json({ ok: true });
});
