import { Hono } from "hono";

import { crossApp } from "./crossIndex.js";
import { registerHandlerValues } from "./handlerValues.js";
import { registerOrderCases } from "./registrationOrder.js";
import { registerSubAppVariables } from "./subAppVariables.js";

export const app = new Hono();

// Earlier onError is overwritten by the later onError below.
app.onError((_err, c) => c.json({ error: "early handler" }, 502));

app.get("/err/before-handler", (c) => {
  if (c.req.query("fail") === "1") {
    throw new Error("before");
  }
  return c.json({ ok: true });
});

registerSubAppVariables(app);
registerHandlerValues(app);
registerOrderCases(app);
app.route("/cross-file", crossApp);

app.onError((_err, c) => c.json({ error: "late handler" }, 503));

app.get("/err/after-handler", (c) => {
  if (c.req.query("fail") === "1") {
    throw new Error("after");
  }
  return c.json({ ok: true });
});
