import express, { type Express } from "express";

function mountIfRouter(app: Express, prefix: string, replace: boolean) {
  let r = express.Router();
  r.get("/base", (_req, res) => {
    res.json({ from: "base" });
  });
  if (replace) {
    r = express.Router();
  }
  r.get("/after-if", (_req, res) => {
    res.json({ from: "after-if" });
  });
  app.use(prefix, r);
}

function mountCollection(app: Express, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, (_req, res) => {
    res.json({ key });
  });
}

export function registerPart1Routers(app: Express) {
  // 1. Router reassigned between two routes; only the second router is mounted.
  let dropped = express.Router();
  dropped.get("/dropped", (_req, res) => {
    res.json({ dropped: true });
  });
  dropped = express.Router();
  dropped.get("/kept", (_req, res) => {
    res.json({ kept: true });
  });
  app.use("/reassign", dropped);

  // 2. Router reassigned between two routes; both routers are mounted.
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

  // 3a. Router reassigned only inside an if.
  mountIfRouter(app, "/if-kept", false);
  mountIfRouter(app, "/if-replaced", true);

  // 4a. Router reassigned in a loop; tail route lands only on the last router.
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

  // 5a. Default assignment on a route key.
  mountCollection(app);
  mountCollection(app, "tickets");

  // 6c. Path key written twice before registering.
  let routeKey = "stale";
  routeKey = "fresh";
  app.get(`/double-key/${routeKey}`, (_req, res) => {
    res.json({ routeKey });
  });

  // 18a. Closure reassigns the router variable when called.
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

  // 18b. Closure reassigning the router variable is defined and never called.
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
