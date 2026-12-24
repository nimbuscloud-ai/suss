import express, { type Express } from "express";

function mountByPrefix(app: Express, prefix: string) {
  const router = express.Router();
  router.get("/item", (_req, res) => {
    res.json({ prefix });
  });
  app.use(prefix, router);
}

function mountDefaultCollection(app: Express, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, (_req, res) => {
    res.json({ key });
  });
}

function mountExplicitCollection(app: Express, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, (_req, res) => {
    res.json({ key });
  });
}

export function registerRouterVariables(app: Express) {
  // Router reassigned between two routes; only the second router is mounted.
  let dropped = express.Router();
  dropped.get("/dropped", (_req, res) => {
    res.json({ dropped: true });
  });
  dropped = express.Router();
  dropped.get("/kept", (_req, res) => {
    res.json({ kept: true });
  });
  app.use("/reassign", dropped);

  // Router reassigned between two routes; both routers are mounted.
  let both = express.Router();
  app.use("/reassign-first", both);
  both.get("/a", (_req, res) => {
    res.json({ route: "a" });
  });
  both = express.Router();
  both.get("/b", (_req, res) => {
    res.json({ route: "b" });
  });
  app.use("/reassign-second", both);

  // Router reassigned only inside an if, with literal mount prefixes.
  let keptIf = express.Router();
  keptIf.get("/base", (_req, res) => {
    res.json({ from: "base" });
  });
  if (process.env.FORCE_REPLACE === "1") {
    keptIf = express.Router();
  }
  keptIf.get("/after-if", (_req, res) => {
    res.json({ from: "after-if" });
  });
  app.use("/if-kept", keptIf);

  let replacedIf = express.Router();
  replacedIf.get("/base", (_req, res) => {
    res.json({ from: "base" });
  });
  if (process.env.KEEP_ORIGINAL !== "1") {
    replacedIf = express.Router();
  }
  replacedIf.get("/after-if", (_req, res) => {
    res.json({ from: "after-if" });
  });
  app.use("/if-replaced", replacedIf);

  // Helper mounting a router under a prefix parameter, called twice with different prefixes.
  mountByPrefix(app, "/param-a");
  mountByPrefix(app, "/param-b");

  // Router reassigned in a loop; tail route lands only on the last router.
  let active = express.Router();
  for (const seg of ["alpha", "beta"]) {
    active = express.Router();
    active.get("/ping", (_req, res) => {
      res.json({ seg });
    });
    app.use(`/loop/${seg}`, active);
  }
  active.get("/tail", (_req, res) => {
    res.json({ tail: true });
  });

  // Default assignment on a route key, one helper per call so the fallback runs in isolation.
  mountDefaultCollection(app);
  mountExplicitCollection(app, "tickets");

  // Path key written twice before registering.
  let routeKey = "stale";
  routeKey = "fresh";
  app.get(`/double-key/${routeKey}`, (_req, res) => {
    res.json({ routeKey });
  });

  // Closure reassigns the router variable when called.
  let resettable = express.Router();
  const reset = () => {
    resettable = express.Router();
  };
  resettable.get("/a", (_req, res) => {
    res.json({ part: "a" });
  });
  reset();
  resettable.get("/b", (_req, res) => {
    res.json({ part: "b" });
  });
  app.use("/reset", resettable);

  // Closure reassigning the router variable is defined and never called.
  let uncalled = express.Router();
  const neverCalled = () => {
    uncalled = express.Router();
  };
  void neverCalled;
  uncalled.get("/a", (_req, res) => {
    res.json({ part: "a" });
  });
  uncalled.get("/b", (_req, res) => {
    res.json({ part: "b" });
  });
  app.use("/uncalled-reset", uncalled);
}
