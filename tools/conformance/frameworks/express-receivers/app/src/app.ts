import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from "express";

import { chosenHandler } from "./choice.js";
import { RouteLoader } from "./classMember.js";
import { helpers } from "./helpers.js";
import { registry } from "./table.js";
import "./tableFill.js";

export const app = express();

function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (req.headers["x-token"] !== "ok") {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  next();
}

// 1. cast-receiver: type cast, non-null assertion, and bracket method lookup on a mounted guarded router.
const castRouter = express.Router();
castRouter.use(requireAuth);
// biome-ignore lint/suspicious/noExplicitAny: testing cast receiver form
(castRouter as any).get("/as-any", (_req: Request, res: Response) => {
  res.status(200).json({ form: "as-any" });
});
const maybeRouter: Router | undefined = castRouter;
// biome-ignore lint/style/noNonNullAssertion: testing non-null assertion receiver form
maybeRouter!.get("/non-null", (_req, res) => {
  res.status(200).json({ form: "non-null" });
});
// biome-ignore lint/complexity/useLiteralKeys: testing bracket lookup receiver form
castRouter["get"]("/bracket", (_req, res) => {
  res.status(200).json({ form: "bracket" });
});
app.use("/cast", castRouter);

// 2. helper-from-object: method on an imported object and destructured from it.
const helperRouter = express.Router();
helpers.setupDot(helperRouter);
const { setupDestructured } = helpers;
setupDestructured(helperRouter);
app.use("/helper", helperRouter);

// 3. member-added-to-class: static property assigned on a class and called from another file.
const classMemberRouter = express.Router();
RouteLoader.load(classMemberRouter);
app.use("/class-member", classMemberRouter);

// 4. function-put-in-table: table filled in another file, read via alias and via a class field.
const handlers = registry;
handlers.orders?.(app);

class TableRunner {
  private readonly table = registry;

  run(target: Express) {
    this.table.users?.(target);
  }
}
new TableRunner().run(app);

// 5. export-one-of-two: exported variable conditionally assigned one of two handlers.
app.get("/choice/item", chosenHandler);
