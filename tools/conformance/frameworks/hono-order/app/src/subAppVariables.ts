import { Hono } from "hono";

function mountByPrefix(app: Hono, prefix: string) {
  const sub = new Hono();
  sub.get("/item", (c) => c.json({ prefix }));
  app.route(prefix, sub);
}

function mountDefaultCollection(app: Hono, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, (c) => c.json({ key }));
}

function mountExplicitCollection(app: Hono, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, (c) => c.json({ key }));
}

export function registerSubAppVariables(app: Hono) {
  // Sub-app reassigned between two routes; only the second is mounted.
  let dropped = new Hono();
  dropped.get("/dropped", (c) => c.json({ dropped: true }));
  dropped = new Hono();
  dropped.get("/kept", (c) => c.json({ kept: true }));
  app.route("/reassign", dropped);

  // Sub-app reassigned between two routes; both mounted after their own routes.
  let both = new Hono();
  both.get("/a", (c) => c.json({ route: "a" }));
  app.route("/reassign-first", both);
  both = new Hono();
  both.get("/b", (c) => c.json({ route: "b" }));
  app.route("/reassign-second", both);

  // Hono snapshots routes during app.route(); routes added after mount are not served.
  const lateSub = new Hono();
  lateSub.get("/before-mount", (c) => c.json({ when: "before" }));
  app.route("/late-mount", lateSub);
  lateSub.get("/after-mount", (c) => c.json({ when: "after" }));

  // Sub-app reassigned only inside an if, with literal mount prefixes.
  let keptIf = new Hono();
  keptIf.get("/base", (c) => c.json({ from: "base" }));
  if (process.env.FORCE_REPLACE === "1") {
    keptIf = new Hono();
  }
  keptIf.get("/after-if", (c) => c.json({ from: "after-if" }));
  app.route("/if-kept", keptIf);

  let replacedIf = new Hono();
  replacedIf.get("/base", (c) => c.json({ from: "base" }));
  if (process.env.KEEP_ORIGINAL !== "1") {
    replacedIf = new Hono();
  }
  replacedIf.get("/after-if", (c) => c.json({ from: "after-if" }));
  app.route("/if-replaced", replacedIf);

  // Helper mounting a sub-app under a prefix parameter, called twice with different prefixes.
  mountByPrefix(app, "/param-a");
  mountByPrefix(app, "/param-b");

  // Sub-app reassigned in a loop.
  let active = new Hono();
  for (const seg of ["alpha", "beta"]) {
    active = new Hono();
    active.get("/ping", (c) => c.json({ seg }));
    app.route(`/loop/${seg}`, active);
  }
  // Added after app.route() for beta; Hono already snapshotted beta's routes.
  active.get("/tail", (c) => c.json({ tail: true }));

  // Default assignment on a route key, one helper per call so the fallback runs in isolation.
  mountDefaultCollection(app);
  mountExplicitCollection(app, "tickets");

  // Path key written twice before registering.
  let routeKey = "stale";
  routeKey = "fresh";
  app.get(`/double-key/${routeKey}`, (c) => c.json({ routeKey }));

  // Closure reassigns the sub-app variable when called.
  let resettable = new Hono();
  const reset = () => {
    resettable = new Hono();
  };
  resettable.get("/a", (c) => c.json({ part: "a" }));
  reset();
  resettable.get("/b", (c) => c.json({ part: "b" }));
  app.route("/reset", resettable);

  // Closure reassigning the sub-app variable is defined and never called.
  let uncalled = new Hono();
  const neverCalled = () => {
    uncalled = new Hono();
  };
  void neverCalled;
  uncalled.get("/a", (c) => c.json({ part: "a" }));
  uncalled.get("/b", (c) => c.json({ part: "b" }));
  app.route("/uncalled-reset", uncalled);
}
