import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import { protect } from "guard-kit";

export const app = express();

function requireRole(
  role: string,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (req.headers["x-role"] !== role) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  next();
}

function sendBoundError(
  statusCode: number,
  _err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  res.status(statusCode).json({ error: "bound" });
}

function requireToken(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-token"] !== "ok") {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  next();
}

function allowAll(_req: Request, _res: Response, next: NextFunction) {
  next();
}

function requireUser(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-user"] !== "ada") {
    res.status(401).json({ error: "user required" });
    return;
  }
  next();
}

// 1. guard-with-bound-arguments: middleware created with .bind(null, "admin").
const boundRouter = express.Router();
boundRouter.use(requireRole.bind(null, "admin"));
boundRouter.get("/secret", (_req, res) => {
  res.status(200).json({ secret: true });
});
app.use("/bound", boundRouter);

// 2. error-handler-with-bound-arguments: binding one argument leaves four parameters.
const boundErrorRouter = express.Router();
boundErrorRouter.get("/fail", (req, res) => {
  if (req.query.fail === "1") {
    throw new Error("boom");
  }
  res.status(200).json({ ok: true });
});
boundErrorRouter.use(sendBoundError.bind(null, 503));
app.use("/bound-err", boundErrorRouter);

// 3. guard-suss-cannot-read: guard chosen from a table by an environment value.
const guards: Record<string, RequestHandler> = {
  strict: requireToken,
  open: allowAll,
};
const mode = process.env.GUARD_MODE ?? "strict";
const tableRouter = express.Router();
tableRouter.use(guards[mode] as RequestHandler);
tableRouter.get("/data", (_req, res) => {
  res.status(200).json({ ok: true });
});
app.use("/table-guard", tableRouter);

// 4. guard-at-unread-path: middleware mounted at an environment-configured path.
const settings = { base: process.env.GUARD_BASE as string };
const unreadPathRouter = express.Router();
unreadPathRouter.use(settings.base, requireUser);
unreadPathRouter.get("/guarded-area/profile", (_req, res) => {
  res.status(200).json({ profile: true });
});
app.use("/unread-path", unreadPathRouter);

// 5. app-handed-to-unread-code: protect(app) from an unread package before the route.
protect(app);
app.get("/pkg-guard/protected", (_req, res) => {
  res.status(200).json({ ok: true });
});
