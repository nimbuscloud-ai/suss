import { Hono } from "hono";

import {
  attachMember,
  lateGuard,
  requireRole,
  requireToken,
} from "./guards.js";

export function registerOrderCases(app: Hono) {
  // Guards registered before, between, and after routes on a mounted sub-app.
  const orderApp = new Hono();
  orderApp.get("/before-guard", (c) => c.json({ step: "before-guard" }));
  orderApp.use(requireToken);
  orderApp.get("/after-guard", (c) => c.json({ step: "after-guard" }));
  orderApp.use(requireRole);
  orderApp.get("/after-both", (c) => c.json({ step: "after-both" }));
  orderApp.use(lateGuard);
  app.route("/order", orderApp);

  // app.all before and after routes, exact vs wildcard.
  app.all("/all-guarded", requireToken);
  app.get("/all-guarded", (c) => c.json({ kind: "all-guarded" }));
  app.get("/all-guarded/child", (c) => c.json({ kind: "all-guarded-child" }));
  app.get("/all-after", (c) => c.json({ kind: "all-after" }));
  app.all("/all-after", requireToken);
  app.use("/use-prefix/*", requireToken);
  app.get("/use-prefix/child", (c) => c.json({ kind: "use-prefix-child" }));

  // Mounted sub-app guards and parent guards before/after mount.
  const mounted = new Hono();
  mounted.get("/open", (c) => c.json({ mounted: "open" }));
  mounted.use(requireToken);
  mounted.get("/protected", (c) => c.json({ mounted: "protected" }));
  app.route("/mounted", mounted);

  const earlyMounted = new Hono();
  earlyMounted.get("/item", (c) => c.json({ mounted: "early" }));
  app.route("/mounted-early", earlyMounted);
  app.use("/mounted-early/*", requireRole);

  const lateMounted = new Hono();
  lateMounted.get("/item", (c) => c.json({ mounted: "late" }));
  app.use("/mounted-late/*", requireRole);
  app.route("/mounted-late", lateMounted);

  // Conditional guards under literal mount prefixes.
  const condOn = new Hono();
  if (process.env.SKIP_COND_ON !== "1") {
    condOn.use(requireToken);
  }
  condOn.get("/secret", (c) => c.json({ cond: "on" }));
  app.route("/cond-on", condOn);

  const condOff = new Hono();
  if (process.env.ENABLE_COND_OFF === "1") {
    condOff.use(requireToken);
  }
  condOff.get("/secret", (c) => c.json({ cond: "off" }));
  app.route("/cond-off", condOff);

  const condEnv = new Hono();
  if (process.env.DISABLE_GUARD !== "1") {
    condEnv.use(requireToken);
  }
  condEnv.get("/secret", (c) => c.json({ env: true }));
  app.route("/cond-env", condEnv);

  // Context writer middleware before vs after routes.
  const ctxApp = new Hono<{ Variables: { member?: string } }>();
  ctxApp.get("/before-writer", (c) => {
    const member = c.get("member");
    if (!member) {
      return c.json({ error: "no member" }, 401);
    }
    return c.json({ member });
  });
  ctxApp.use(attachMember);
  ctxApp.get("/after-writer", (c) => {
    const member = c.get("member");
    if (!member) {
      return c.json({ error: "no member" }, 401);
    }
    return c.json({ member });
  });
  app.route("/ctx", ctxApp);

  // Same path registered twice: first returns response vs first calls next().
  app.get("/twice", (c) => c.json({ handler: "first" }, 200));
  app.get("/twice", (c) => c.json({ handler: "second" }, 201));

  app.get("/twice-next", async (c, next) => {
    if (c.req.query("fallthrough") === "1") {
      await next();
      return;
    }
    return c.json({ handler: "first" }, 200);
  });
  app.get("/twice-next", (c) => c.json({ handler: "second" }, 202));

  // Code after await next() runs after the route handler.
  const wrapApp = new Hono();
  wrapApp.use(async (c, next) => {
    await next();
    if (c.req.header("x-wrap") === "1") {
      c.res = c.json({ wrapped: true }, 202);
    }
  });
  wrapApp.get("/item", (c) => c.json({ wrapped: false }, 200));
  app.route("/wrap", wrapApp);
}
