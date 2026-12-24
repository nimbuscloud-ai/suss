import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";

import {
  attachMember,
  lateGuard,
  requireRole,
  requireToken,
} from "./guards.js";

function mountOptionalGuard(app: Express, prefix: string, enforce: boolean) {
  const router = express.Router();
  if (enforce) {
    router.use(requireToken);
  }
  router.get("/secret", (_req, res) => {
    res.json({ prefix });
  });
  app.use(prefix, router);
}

export function registerPart2(app: Express) {
  // 7. Guards registered before, between, and after routes.
  const orderRouter = express.Router();
  orderRouter.get("/before-guard", (_req, res) => {
    res.json({ step: "before-guard" });
  });
  orderRouter.use(requireToken);
  orderRouter.get("/after-guard", (_req, res) => {
    res.json({ step: "after-guard" });
  });
  orderRouter.use(requireRole);
  orderRouter.get("/after-both", (_req, res) => {
    res.json({ step: "after-both" });
  });
  orderRouter.use(lateGuard);
  app.use("/order", orderRouter);

  // 8. app.all before and after routes, exact match vs app.use prefix match.
  app.all("/all-guarded", requireToken);
  app.get("/all-guarded", (_req, res) => {
    res.json({ kind: "all-guarded" });
  });
  app.get("/all-guarded/child", (_req, res) => {
    res.json({ kind: "all-guarded-child" });
  });
  app.get("/all-after", (_req, res) => {
    res.json({ kind: "all-after" });
  });
  app.all("/all-after", requireToken);
  app.use("/use-prefix", requireToken);
  app.get("/use-prefix/child", (_req, res) => {
    res.json({ kind: "use-prefix-child" });
  });

  // 9. Chained app.route() registration order.
  app
    .route("/chain-guarded")
    .all(requireToken)
    .get((_req, res) => {
      res.json({ chain: "guarded" });
    });
  app
    .route("/chain-open")
    .get((_req, res) => {
      res.json({ chain: "open" });
    })
    .all(requireToken);

  // 10. Guards on a mounted router, plus parent guards before and after mount.
  const mounted = express.Router();
  mounted.get("/open", (_req, res) => {
    res.json({ mounted: "open" });
  });
  mounted.use(requireToken);
  mounted.get("/protected", (_req, res) => {
    res.json({ mounted: "protected" });
  });
  app.use("/mounted", mounted);

  const earlyMounted = express.Router();
  earlyMounted.get("/item", (_req, res) => {
    res.json({ mounted: "early" });
  });
  app.use("/mounted-early", earlyMounted);
  app.use("/mounted-early", requireRole);

  const lateMounted = express.Router();
  lateMounted.get("/item", (_req, res) => {
    res.json({ mounted: "late" });
  });
  app.use("/mounted-late", requireRole);
  app.use("/mounted-late", lateMounted);

  // 12. Guard registered under a condition (helper parameter and env check).
  mountOptionalGuard(app, "/cond-on", true);
  mountOptionalGuard(app, "/cond-off", false);

  const condEnv = express.Router();
  if (process.env.DISABLE_GUARD !== "1") {
    condEnv.use(requireToken);
  }
  condEnv.get("/secret", (_req, res) => {
    res.json({ env: true });
  });
  app.use("/cond-env", condEnv);

  // 13. Error handlers registered before and after routes.
  const errRouter = express.Router();
  errRouter.use(
    (_err: Error, _req: Request, res: Response, _next: NextFunction) => {
      res.status(502).json({ error: "early handler" });
    },
  );
  errRouter.get("/after-early", (req, res, next) => {
    if (req.query.fail === "1") {
      next(new Error("early"));
      return;
    }
    res.json({ ok: true });
  });
  errRouter.get("/with-late", (req, res, next) => {
    if (req.query.fail === "1") {
      next(new Error("late"));
      return;
    }
    res.json({ ok: true });
  });
  errRouter.use(
    (_err: Error, _req: Request, res: Response, _next: NextFunction) => {
      res.status(503).json({ error: "late handler" });
    },
  );
  errRouter.get("/after-late", (req, res, next) => {
    if (req.query.fail === "1") {
      next(new Error("after"));
      return;
    }
    res.json({ ok: true });
  });
  app.use("/err", errRouter);

  // 14. router.param registered after the route still runs before it.
  const paramRouter = express.Router();
  paramRouter.get("/items/:id", (req, res) => {
    res.json({ id: req.params.id });
  });
  paramRouter.param("id", (_req, res, next, id) => {
    if (id === "blocked") {
      res.status(403).json({ error: "blocked item" });
      return;
    }
    next();
  });
  app.use("/param", paramRouter);

  // 15. Middleware writing res.locals before vs after routes that read it.
  const localsRouter = express.Router();
  localsRouter.get("/before-writer", (_req, res) => {
    if (!res.locals.member) {
      res.status(401).json({ error: "no member" });
      return;
    }
    res.json({ member: res.locals.member });
  });
  localsRouter.use(attachMember);
  localsRouter.get("/after-writer", (_req, res) => {
    if (!res.locals.member) {
      res.status(401).json({ error: "no member" });
      return;
    }
    res.json({ member: res.locals.member });
  });
  app.use("/locals", localsRouter);

  // 20. Same path registered twice: first sends vs first calls next().
  app.get("/twice", (_req, res) => {
    res.status(200).json({ handler: "first" });
  });
  app.get("/twice", (_req, res) => {
    res.status(201).json({ handler: "second" });
  });

  app.get("/twice-next", (req, res, next) => {
    if (req.query.fallthrough === "1") {
      next();
      return;
    }
    res.status(200).json({ handler: "first" });
  });
  app.get("/twice-next", (_req, res) => {
    res.status(202).json({ handler: "second" });
  });
}
