import express, {
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";

import { tryRoute } from "./wrappers.js";

export const app = express();

function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-token"] !== "ok") {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  next();
}

function listItems(_req: Request, res: Response) {
  res.status(200).json({ items: [] });
}

function createItem(_req: Request, res: Response) {
  res.status(201).json({ created: true });
}

function listNotes(_req: Request, res: Response) {
  res.status(200).json({ notes: [] });
}

function createNote(_req: Request, res: Response) {
  res.status(201).json({ created: true });
}

function showFirst(_req: Request, res: Response) {
  res.status(200).json({ entry: "first" });
}

function showExtra(_req: Request, res: Response) {
  res.status(200).json({ entry: "extra" });
}

function showWrappedItem(req: Request, res: Response) {
  if (req.query.fail === "1") {
    throw new Error("boom");
  }
  if (req.query.id === "missing") {
    res.status(404).json({ error: "not found" });
    return;
  }
  res.status(200).json({ id: String(req.query.id ?? "1") });
}

function handlePing(_req: Request, res: Response) {
  res.status(200).json({ pong: true });
}

// 1. loop-routes: method, path, guard and handler from a list on a mounted router.
const routeSpecs = [
  { method: "get", path: "/items", guard: requireAuth, handler: listItems },
  { method: "post", path: "/items", guard: requireAuth, handler: createItem },
] as const;
const loopRouter = express.Router();
for (const spec of routeSpecs) {
  loopRouter[spec.method](spec.path, spec.guard, spec.handler);
}
app.use("/loop", loopRouter);

// 2. loop-callback: forEach over Object.entries with destructured spec on a mounted router.
const callbackSpecs: Record<
  string,
  {
    method: "get" | "post";
    guard: RequestHandler;
    handler: RequestHandler;
  }
> = {
  "/notes": { method: "get", guard: requireAuth, handler: listNotes },
  "/notes-create": { method: "post", guard: requireAuth, handler: createNote },
};
const callbackRouter = express.Router();
Object.entries(callbackSpecs).forEach(
  ([routePath, { method, guard, handler }]) => {
    callbackRouter[method](routePath, guard, handler);
  },
);
app.use("/cb", callbackRouter);

// 3. loop-list-changed: list may be changed before the loop.
const dynamicRoutes: Array<{ path: string; handler: RequestHandler }> = [
  { path: "/changed/first", handler: showFirst },
];
if (process.env.EXTRA_ROUTE === "1") {
  dynamicRoutes.push({ path: "/changed/extra", handler: showExtra });
}
for (const entry of dynamicRoutes) {
  app.get(entry.path, entry.handler);
}

// 4. wrapped-handler: handler wrapped by a helper imported from another file.
const wrappedRouter = express.Router();
wrappedRouter.get("/item", tryRoute(showWrappedItem));
app.use("/wrapped", wrappedRouter);

// 5. method-by-name: HTTP verb chosen from a list via bracket lookup in forEach.
const byNameRouter = express.Router();
const methodNames = ["get", "post"] as const;
methodNames.forEach((name) => {
  byNameRouter[name]("/ping", handlePing);
});
app.use("/by-name", byNameRouter);

// 6. app-in-rest-parameter: app and prefix passed through a rest parameter.
function registerRest(...args: [Express, string]) {
  const [target, prefix] = args;
  target.get(`${prefix}/info`, (_req, res) => {
    res.status(200).json({ ok: true });
  });
}
registerRest(app, "/rest");
