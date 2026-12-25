import { serve } from "@hono/node-server";
import { Hono } from "hono";

import {
  again,
  guarded,
  lastSet,
  passesOn,
  reads,
  shop,
  stock,
  writes,
} from "./handled.js";
import { raised } from "./raised.js";
import { statuses } from "./statuses.js";

const app = new Hono();

app.route("/statuses", statuses);
app.route("/raised", raised);
app.route("/last-set", lastSet);
app.route("/passes-on", passesOn);
app.route("/again", again);
app.route("/reads", reads);
app.route("/writes", writes);
app.route("/guarded", guarded);
app.route("/shop", shop);
app.route("/stock", stock);

serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) });
