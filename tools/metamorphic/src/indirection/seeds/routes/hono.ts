import honoFramework from "@suss/packs/hono";

import { packageFiles } from "../../library.js";
import { typescriptReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";
import { ROUTE_ORDER } from "./order.js";
import { withSecondRoute } from "./second.js";

import type { Import, Language } from "../../language.js";
import type { CallUse, Parts } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";
import type { SendError } from "./second.js";

const LIBRARY = packageFiles(
  "hono",
  `
export interface HonoRequest {
  query(name: string): string | undefined;
  header(name: string): string | undefined;
  param(name: string): string;
}
export interface Context {
  req: HonoRequest;
  json(body: unknown, status?: number): Response;
}
export type Next = () => Promise<void>;
export type Handler = (c: Context, next: Next) => Response | Promise<Response>;
export type MiddlewareHandler = (c: Context, next: Next) => Promise<Response | void>;
export declare class Hono {
  get(path: string, handler: Handler): Hono;
  use(handler: MiddlewareHandler): Hono;
  route(path: string, app: Hono): Hono;
  onError(handler: (error: Error, c: Context) => Response): Hono;
}
`,
);

const HONO: Import = { from: "hono", names: ["Hono"] };

function types(...names: readonly string[]): Import[] {
  return [{ from: "hono", names, typeOnly: true }];
}

const GUARD: CallUse = {
  kind: "call",
  on: "app",
  method: "use",
  args: (guard) => guard,
  takes: "middleware",
};

const FAILED: CallUse = {
  kind: "call",
  on: "app",
  method: "onError",
  args: (failed) => failed,
  takes: "failed",
};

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

const sendError: SendError = (c, status) =>
  `${c}.json({ error: "no id" }, ${status})`;

function honoParts(language: Language): Parts {
  const forward =
    language.name === "typescript" ? "(c: Context, next: Next)" : "(c, next)";
  return {
    language,
    library: LIBRARY,
    main: "index",
    order: ROUTE_ORDER,
    objects: {
      app: {
        kind: "made",
        name: "app",
        value: "new Hono()",
        imports: [HONO],
        type: "Hono",
        typeImports: types("Hono"),
      },
      router: {
        kind: "made",
        name: "shop",
        value: "new Hono()",
        imports: [HONO],
        type: "Hono",
        typeImports: types("Hono"),
      },
      request: {
        kind: "given",
        ref: "c.req",
        type: "HonoRequest",
        typeImports: types("HonoRequest"),
        usage: {
          inside: "handler",
          use: (request) => `${request}.query("id")`,
          gives: "a value",
          method: { name: "query", use: (query) => `${query}("id")` },
        },
      },
      response: {
        kind: "given",
        ref: "c",
        type: "Context",
        typeImports: types("Context"),
        usage: {
          inside: "handler",
          use: (c) => sendError(c, "400"),
          gives: "a value",
          method: {
            name: "json",
            use: (json) => `${json}({ error: "no id" }, 400)`,
          },
        },
      },
      next: {
        kind: "given",
        ref: "next",
        type: "Next",
        typeImports: types("Next"),
        usage: {
          inside: "middleware",
          use: (next) => `await ${next}()`,
          gives: "nothing",
          isAwaited: true,
          method: {
            name: "go",
            use: (go) => `await ${go}()`,
            bound: (next) => `${next}.bind(null)`,
          },
        },
      },
      handler: {
        kind: "function",
        name: "items",
        imports: types("Context"),
        type: "Handler",
        typeImports: types("Handler"),
        func: {
          parameters: [{ name: "c", type: "Context" }],
          body: ({ ref, use }) => `if (!${use.request}) {
  return ${use.response};
}
return ${ref.response}.json({ id: 1 }, 200);`,
        },
        wrapped: `return ${forward} => other(c, next);`,
        wrappedImports: types("Context", "Next"),
      },
      middleware: {
        kind: "function",
        name: "guard",
        imports: types("Context", "Next"),
        type: "MiddlewareHandler",
        typeImports: types("MiddlewareHandler"),
        func: {
          isAsync: true,
          parameters: [
            { name: "c", type: "Context" },
            { name: "next", type: "Next" },
          ],
          body: ({ use }) => `if (!c.req.header("authorization")) {
  return c.json({ error: "no session" }, 401);
}
${use.next};`,
        },
        wrapped: `return ${forward} => other(c, next);`,
        wrappedImports: types("Context", "Next"),
      },
    },
    fixed: {
      failed: {
        kind: "function",
        name: "failed",
        imports: [],
        func: {
          parameters: [{ name: "error" }, { name: "c" }],
          body: () => `return c.json({ error: "failed" }, 500);`,
        },
      },
    },
    uses: [GUARD, route("app"), FAILED],
    usesWith: {
      router: [
        GUARD,
        route("router"),
        {
          kind: "statement",
          text: ({ ref }) => `${ref.app}.route("/shop", ${ref.router});`,
        },
        FAILED,
      ],
    },
  };
}

export function honoSeed(language: Language): ProgramSeed {
  return {
    pack: "hono",
    parts: withSecondRoute(honoParts(language), sendError),
    read: typescriptReader(() => [honoFramework()]),
    ...comparedAsRoute("200", "400", "401", "an error handler"),
  };
}
