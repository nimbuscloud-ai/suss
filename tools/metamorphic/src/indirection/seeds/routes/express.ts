import expressFramework from "@suss/packs/express";

import { EXPRESS_FILES } from "../../library.js";
import { typescriptReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";
import { ROUTE_ORDER } from "./order.js";
import { withSecondRoute } from "./second.js";

import type { Import, Language } from "../../language.js";
import type { CallUse, Parts, StatementUse } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";
import type { SendError } from "./second.js";

const EXPRESS: Import = { from: "express", whole: "express" };

function types(...names: readonly string[]): Import[] {
  return [{ from: "express", names, typeOnly: true }];
}

const GUARD: CallUse = {
  kind: "call",
  on: "app",
  method: "use",
  args: (guard) => guard,
  takes: "middleware",
};

const FAILED: CallUse = { ...GUARD, takes: "failed" };

function route(on: "app" | "router"): CallUse {
  return {
    kind: "call",
    on,
    method: "get",
    args: (items) => `"/items", ${items}`,
    takes: "handler",
    isBoundable: true,
  };
}

const MOUNT: StatementUse = {
  kind: "statement",
  text: ({ ref }) => `${ref.app}.use("/shop", ${ref.router});`,
};

const sendError: SendError = (res, status) =>
  `${res}.status(${status}).json({ error: "no id" })`;

function expressParts(language: Language): Parts {
  const list = "(req, res, next)";
  const typedList =
    language.name === "typescript"
      ? "(req: Request, res: Response, next: NextFunction)"
      : list;
  return {
    language,
    library: EXPRESS_FILES,
    main: "index",
    order: ROUTE_ORDER,
    objects: {
      app: {
        kind: "made",
        name: "app",
        value: "express()",
        imports: [EXPRESS],
        type: "Express",
        typeImports: types("Express"),
      },
      router: {
        kind: "made",
        name: "router",
        value: "express.Router()",
        imports: [EXPRESS],
        type: "Router",
        typeImports: types("Router"),
      },
      request: {
        kind: "given",
        ref: "req",
        type: "Request",
        typeImports: types("Request"),
        usage: {
          inside: "handler",
          use: (req) => `${req}.query.id`,
          gives: "a value",
        },
      },
      response: {
        kind: "given",
        ref: "res",
        type: "Response",
        typeImports: types("Response"),
        usage: {
          inside: "handler",
          use: (res) => sendError(res, "400"),
          gives: "nothing",
          method: {
            name: "status",
            use: (status) => `${status}(400).json({ error: "no id" })`,
          },
        },
      },
      next: {
        kind: "given",
        ref: "next",
        type: "NextFunction",
        typeImports: types("NextFunction"),
        usage: {
          inside: "middleware",
          use: (next) => `${next}()`,
          gives: "nothing",
          method: {
            name: "go",
            use: (go) => `${go}()`,
            bound: (next) => `${next}.bind(null)`,
          },
        },
      },
      handler: {
        kind: "function",
        name: "items",
        imports: types("Request", "Response"),
        type: "RequestHandler",
        typeImports: types("RequestHandler"),
        func: {
          parameters: [
            { name: "req", type: "Request" },
            { name: "res", type: "Response" },
          ],
          body: ({ ref, use }) => `if (!${use.request}) {
  ${use.response};
  return;
}
${ref.response}.status(200).json({ id: 1 });`,
        },
        wrapped: `return ${typedList} => other${list};`,
        wrappedImports: types("Request", "Response", "NextFunction"),
      },
      middleware: {
        kind: "function",
        name: "guard",
        imports: types("Request", "Response", "NextFunction"),
        type: "RequestHandler",
        typeImports: types("RequestHandler"),
        func: {
          parameters: [
            { name: "req", type: "Request" },
            { name: "res", type: "Response" },
            { name: "next", type: "NextFunction" },
          ],
          body: ({ use }) => `if (!req.headers.authorization) {
  res.status(401).json({ error: "no session" });
  return;
}
${use.next};`,
        },
        wrapped: `return ${typedList} => other${list};`,
        wrappedImports: types("Request", "Response", "NextFunction"),
      },
    },
    fixed: {
      failed: {
        kind: "function",
        name: "failed",
        imports: types("Request", "Response", "NextFunction"),
        func: {
          parameters: [
            { name: "error", type: "Error" },
            { name: "req", type: "Request" },
            { name: "res", type: "Response" },
            { name: "next", type: "NextFunction" },
          ],
          body: () => `res.status(500).json({ error: "failed" });`,
        },
      },
    },
    uses: [GUARD, route("app"), FAILED],
    usesWith: { router: [GUARD, MOUNT, route("router"), FAILED] },
  };
}

export function expressSeed(language: Language): ProgramSeed {
  return {
    pack: "express",
    parts: withSecondRoute(expressParts(language), sendError),
    read: typescriptReader(() => [expressFramework()]),
    ...comparedAsRoute("200", "400", "401", "an error handler"),
  };
}
