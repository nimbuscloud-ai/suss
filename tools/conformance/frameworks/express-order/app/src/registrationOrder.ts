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

export function registerOrderCases(app: Express) {
  // Guards registered before, between, and after routes.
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

  // app.all before and after routes, exact match vs app.use prefix match.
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

  // Chained app.route() registration order.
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

  // Guards on a mounted router, plus parent guards before and after mount.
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

  // Conditional guards under literal mount prefixes.
  const condOn = express.Router();
  if (process.env.SKIP_COND_ON !== "1") {
    condOn.use(requireToken);
  }
  condOn.get("/secret", (_req, res) => {
    res.json({ cond: "on" });
  });
  app.use("/cond-on", condOn);

  const condOff = express.Router();
  if (process.env.ENABLE_COND_OFF === "1") {
    condOff.use(requireToken);
  }
  condOff.get("/secret", (_req, res) => {
    res.json({ cond: "off" });
  });
  app.use("/cond-off", condOff);

  const condEnv = express.Router();
  if (process.env.DISABLE_GUARD !== "1") {
    condEnv.use(requireToken);
  }
  condEnv.get("/secret", (_req, res) => {
    res.json({ env: true });
  });
  app.use("/cond-env", condEnv);

  // Error handlers registered before and after routes that throw.
  const errRouter = express.Router();
  errRouter.use(
    (_err: Error, _req: Request, res: Response, _next: NextFunction) => {
      res.status(502).json({ error: "early handler" });
    },
  );
  errRouter.get("/after-early", (req, res) => {
    if (req.query.fail === "1") {
      throw new Error("early");
    }
    res.json({ ok: true });
  });
  errRouter.get("/with-late", (req, res) => {
    if (req.query.fail === "1") {
      throw new Error("late");
    }
    res.json({ ok: true });
  });
  errRouter.use(
    (_err: Error, _req: Request, res: Response, _next: NextFunction) => {
      res.status(503).json({ error: "late handler" });
    },
  );
  errRouter.get("/after-late", (req, res) => {
    if (req.query.fail === "1") {
      throw new Error("after");
    }
    res.json({ ok: true });
  });
  app.use("/err", errRouter);

  // router.param registered after the route still runs before it.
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

  // Middleware writing res.locals before vs after routes that read it.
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

  // Same path registered twice: first sends vs first calls next().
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
