import { Hono } from "hono";

function mountIfApp(app: Hono, prefix: string, replace: boolean) {
  let sub = new Hono();
  sub.get("/base", (c) => c.json({ from: "base" }));
  if (replace) {
    sub = new Hono();
  }
  sub.get("/after-if", (c) => c.json({ from: "after-if" }));
  app.route(prefix, sub);
}

function mountCollection(app: Hono, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, (c) => c.json({ key }));
}

export function registerPart1Apps(app: Hono) {
  // 1. Sub-app reassigned between two routes; only the second is mounted.
  let dropped = new Hono();
  dropped.get("/dropped", (c) => c.json({ dropped: true }));
  dropped = new Hono();
  dropped.get("/kept", (c) => c.json({ kept: true }));
  app.route("/reassign", dropped);

  // 2. Sub-app reassigned between two routes; both mounted after their own routes.
  let both = new Hono();
  both.get("/a", (c) => c.json({ route: "a" }));
  app.route("/reassign-first", both);
  both = new Hono();
  both.get("/b", (c) => c.json({ route: "b" }));
  app.route("/reassign-second", both);

  // 2b. Hono snapshots routes during app.route(); routes added after mount are not served.
  const lateSub = new Hono();
  lateSub.get("/before-mount", (c) => c.json({ when: "before" }));
  app.route("/late-mount", lateSub);
  lateSub.get("/after-mount", (c) => c.json({ when: "after" }));

  // 3a. Sub-app reassigned only inside an if.
  mountIfApp(app, "/if-kept", false);
  mountIfApp(app, "/if-replaced", true);

  // 4a. Sub-app reassigned in a loop.
  let active = new Hono();
  for (const seg of ["alpha", "beta"]) {
    active = new Hono();
    active.get("/ping", (c) => c.json({ seg }));
    app.route(`/loop/${seg}`, active);
  }
  // Added after app.route() for beta; Hono already snapshotted beta's routes.
  active.get("/tail", (c) => c.json({ tail: true }));

  // 5a. Default assignment on a route key.
  mountCollection(app);
  mountCollection(app, "tickets");

  // 6c. Path key written twice before registering.
  let routeKey = "stale";
  routeKey = "fresh";
  app.get(`/double-key/${routeKey}`, (c) => c.json({ routeKey }));

  // 18a. Closure reassigns the sub-app variable when called.
  let resettable = new Hono();
  const reset = () => {
    resettable = new Hono();
  };
  resettable.get("/a", (c) => c.json({ part: "a" }));
  reset();
  resettable.get("/b", (c) => c.json({ part: "b" }));
  app.route("/reset", resettable);

  // 18b. Closure reassigning the sub-app variable is defined and never called.
  let uncalled = new Hono();
  const neverCalled = () => {
    uncalled = new Hono();
  };
  void neverCalled;
  uncalled.get("/a", (c) => c.json({ part: "a" }));
  uncalled.get("/b", (c) => c.json({ part: "b" }));
  app.route("/uncalled-reset", uncalled);
}
