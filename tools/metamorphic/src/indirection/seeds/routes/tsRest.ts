import tsRestFramework from "@suss/packs/ts-rest";

import { typescript } from "../../language.js";
import { packageFiles } from "../../library.js";
import { typescriptReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";

import type { Import } from "../../language.js";
import type { Parts, StatementUse } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";

const LIBRARY = {
  ...packageFiles(
    "@ts-rest/core",
    `
export interface Contract { router<T>(routes: T): T; type<T>(): T; }
export declare function initContract(): Contract;
`,
  ),
  ...packageFiles(
    "@ts-rest/express",
    `
export interface Server { router<T>(contract: T, handlers: Record<string, unknown>): unknown; }
export declare function initServer(): Server;
export declare function createExpressEndpoints(contract: unknown, router: unknown, app: unknown): void;
`,
  ),
  ...packageFiles(
    "express",
    `
declare namespace express {
  export interface Request { headers: Record<string, string | undefined>; query: Record<string, string | undefined>; }
  export interface Response { status(code: number): Response; json(body: unknown): Response; }
  export interface NextFunction { (): void; }
  export interface RequestHandler { (req: Request, res: Response, next: NextFunction): void; }
  export interface Express { listen(port: number): void; }
}
declare function express(): express.Express;
export = express;
`,
  ),
  "/app/contract.ts": `import { initContract } from "@ts-rest/core";

const c = initContract();

export const contract = c.router({
  items: {
    method: "GET",
    path: "/items",
    responses: {
      200: c.type<{ id: number }>(),
      400: c.type<{ error: string }>(),
    },
  },
});
`,
};

const CONTRACT: Import = { from: "/contract", names: ["contract"] };

function types(...names: readonly string[]): Import[] {
  return [{ from: "express", names, typeOnly: true }];
}

const ENDPOINTS: StatementUse = {
  kind: "statement",
  text: ({ ref }) =>
    `createExpressEndpoints(contract, ${ref.router}, ${ref.app});`,
  imports: [
    CONTRACT,
    { from: "@ts-rest/express", names: ["createExpressEndpoints"] },
  ],
};

const TS_REST: Parts = {
  language: typescript,
  library: LIBRARY,
  main: "index",
  order: ["server", "middleware", "handler", "app", "router"],
  fixed: {
    server: {
      kind: "custom",
      name: "s",
      imports: [{ from: "@ts-rest/express", names: ["initServer"] }],
      text: () => "const s = initServer();",
    },
  },
  objects: {
    app: {
      kind: "made",
      name: "app",
      value: "express()",
      imports: [{ from: "express", whole: "express" }],
    },
    router: {
      kind: "custom",
      name: "router",
      imports: [CONTRACT],
      needs: ["server", "middleware", "handler"],
      text: ({ ref }, name) => `const ${name} = s.router(contract, {
  items: { middleware: [${ref.middleware}], handler: ${ref.handler} },
});`,
    },
    request: {
      kind: "given",
      ref: "req",
      type: "Request",
      typeImports: types("Request"),
      usage: {
        inside: "handler",
        use: (request) => `${request}.query.id`,
        gives: "a value",
      },
    },
    response: {
      kind: "made",
      madeIn: "handler",
      name: "noId",
      value: `{ status: 400 as const, body: { error: "no id" } }`,
      imports: [],
      type: "{ status: 400; body: { error: string } }",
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
      imports: types("Request"),
      type: "(args: { req: Request }) => Promise<unknown>",
      typeImports: types("Request"),
      func: {
        isAsync: true,
        parameters: [{ name: "{ req }", type: "{ req: Request }" }],
        body: ({ use }) => `if (!${use.request}) {
  return ${use.response};
}
return { status: 200 as const, body: { id: 1 } };`,
      },
      wrapped: "return (args: { req: Request }) => other(args);",
      wrappedImports: types("Request"),
    },
    middleware: {
      kind: "function",
      name: "guard",
      imports: types("NextFunction", "Request", "Response"),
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
      wrapped:
        "return (req: Request, res: Response, next: NextFunction) => other(req, res, next);",
      wrappedImports: types("NextFunction", "Request", "Response"),
    },
  },
  uses: [ENDPOINTS],
};

export function tsRestSeed(): ProgramSeed {
  return {
    pack: "ts-rest",
    parts: TS_REST,
    read: typescriptReader(() => [tsRestFramework()]),
    ...comparedAsRoute("200", "400", "401"),
  };
}
