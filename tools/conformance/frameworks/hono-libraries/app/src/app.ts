/**
 * One route behind each of Hono's own middleware, and behind the
 * validators published beside it. `/open` is behind several that hand
 * every request on.
 */

import { sValidator } from "@hono/standard-validator";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { basicAuth } from "hono/basic-auth";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { csrf } from "hono/csrf";
import { etag } from "hono/etag";
import { ipRestriction } from "hono/ip-restriction";
import { jwk } from "hono/jwk";
import { jwt } from "hono/jwt";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { timeout } from "hono/timeout";
import { appendTrailingSlash, trimTrailingSlash } from "hono/trailing-slash";
import { z } from "zod";

export const app = new Hono();

const DESK_KEY = {
  kty: "RSA",
  n: "1MDp7WDcA7oWYEp_6RVj6Lkq3YRUD5Q_DL0Bpq8Y6n6aVrgMAAPX--lNPnJZakK6zh6pEfpLuLgZGhdDB443mp3Jh0owI4AjtbAYM7hsAd2cF5yDOY8DJABRIlqMlvce99X5y728CVLycPVEBPGcOgw2gnAdf7d9XZLBYfmFksnVj2_6OfgEAEmoScbQOeD5qmaQYhiytrYXNQCQOFUpiGKS32owqGFyEfWmfyXGUhLREaxbxJjUfA8y07bHlC1XUOQUR1IxB6n0NxWjt-7sO_snmcd2eSbyJxEHx5ow8uEPO4wL_MxjTEHQjUBNr0ais3WJoPqT5BnRFm1zIdvkXQ",
  e: "AQAB",
  kid: "desk",
  alg: "RS256",
  use: "sig",
};

const Book = z.object({ title: z.string() });

app.get("/basic", basicAuth({ username: "ada", password: "shelf" }), (c) =>
  c.json({ keys: 1 }),
);

app.get("/bearer", bearerAuth({ token: "opens" }), (c) => c.json({ loans: 3 }));

app.get("/jwt", jwt({ secret: "library-card", alg: "HS256" }), (c) =>
  c.json({ card: "ada" }),
);

app.get("/jwk", jwk({ keys: [DESK_KEY], alg: ["RS256"] }), (c) =>
  c.json({ desk: "open" }),
);

app.post("/limited", bodyLimit({ maxSize: 40 }), async (c) => {
  await c.req.text();
  return c.json({ added: true }, 201);
});

app.get(
  "/restricted",
  ipRestriction((c) => c.req.header("x-address") ?? "10.0.0.1", {
    denyList: ["10.0.0.9"],
  }),
  (c) => c.json({ shelf: "A" }),
);

app.post("/holds", csrf(), (c) => c.json({ held: true }, 201));

app.get("/report", timeout(100), async (c) => {
  const wait = Number(c.req.query("wait") ?? 0);
  await new Promise((resolve) => setTimeout(resolve, wait));
  return c.json({ pages: 4 });
});

app.post("/books/zod", zValidator("json", Book), (c) =>
  c.json({ added: true }, 201),
);

app.post("/books/standard", sValidator("json", Book), (c) =>
  c.json({ added: true }, 201),
);

const slashed = new Hono();
slashed.use(appendTrailingSlash());
slashed.get("/shelves/", (c) => c.json({ shelves: 12 }));
app.route("/slashed", slashed);

const trimmed = new Hono();
trimmed.use(trimTrailingSlash());
trimmed.get("/shelves", (c) => c.json({ shelves: 12 }));
app.route("/trimmed", trimmed);

app.get("/open", logger(), cors(), etag(), secureHeaders(), (c) =>
  c.json({ opens: 9 }),
);
