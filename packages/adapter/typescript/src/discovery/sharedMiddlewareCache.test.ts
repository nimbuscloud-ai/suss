/**
 * Routes in two files that share a middleware or a guard from a third,
 * over the extraction cache. The shared one is summarized for whichever
 * route the run reaches first, so an edit to any of the three files has
 * to leave both routes with what a run without the cache gives them. A
 * run from source declines to cache, so `../version.js` is mocked here.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "../adapter.js";

const PACK: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [".get"],
      },
      bindingExtraction: {
        method: { type: "fromRegistration", position: "methodName" },
        path: { type: "fromArgument", position: 0 },
      },
      requiresImport: ["express"],
    },
    {
      kind: "middleware",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [],
      },
      wraps: {
        method: "use",
        targetPosition: 0,
        continuationParam: 2,
        runs: "whereverWritten",
      },
      requiresImport: ["express"],
    },
    {
      kind: "handler",
      match: {
        type: "decoratedRoute",
        importModule: "@acme/web",
        classDecorators: ["Controller"],
        methodDecoratorRouteMap: { Get: "GET" },
        wrappers: {
          forms: [
            {
              what: "gate",
              runs: "before",
              decorator: "Gates",
              applicationMethod: "gateAll",
              token: "GATE",
              method: {
                name: "lets",
                returnDecides: { refusal: { status: 403 }, valueGivenBy: [] },
                responseFrom: "getResponse",
                routeFrom: ["getHandler"],
              },
            },
          ],
          application: {
            importModule: "@acme/web",
            importName: "AppFactory",
            factory: "create",
            lookup: "get",
          },
          provider: {
            importModule: "@acme/web",
            tokenKey: "provide",
            valueKeys: ["useClass"],
          },
          middleware: {
            what: "middleware",
            registers: "apply",
            covers: "forRoutes",
            leavesOut: "exclude",
            pathKey: "path",
            methodKey: "method",
            versionKey: "version",
            methods: {},
            onApplication: {
              method: "use",
              passedOnBy: [],
              types: { importedFrom: ["@acme/web"], named: ["App"] },
              errorHandlerParameters: 4,
            },
          },
        },
      },
      requiresImport: ["@acme/web"],
    },
  ],
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["status", "json"],
      },
      extraction: { statusCode: { from: "argument", position: 0 } },
    },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

let dir: string;
let createTypeScriptAdapter: typeof createAdapter;

function write(name: string, text: string): void {
  fs.writeFileSync(path.join(dir, "src", name), text);
}

function guards(status: number): string {
  return `
    export const requires = (role: string) => (req: any, res: any, next: any) => {
      if (req.role !== role) { res.status(${status}).json({}); return; }
      next();
    };
    export const guard = requires("admin");
  `;
}

function routeFile(name: string, middleware: string): string {
  return `
    import express from "express";
    import { guard, requires } from "./guards";
    const app = express();
    app.get("/${name}", ${middleware}(req: any, res: any) => { res.status(200).json({}); });
  `;
}

async function run(
  cached: boolean,
  pack: PatternPack = PACK,
): Promise<{
  summaries: BehavioralSummary[];
  kind: CacheDiagnostic["kind"] | undefined;
}> {
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: [pack],
      cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }).extractAll();
    return { summaries, kind: diagnostics.at(-1)?.kind };
  } finally {
    noise.mockRestore();
  }
}

function statusesByPath(
  summaries: readonly BehavioralSummary[],
): Record<string, unknown[]> {
  return Object.fromEntries(
    summaries.flatMap((one) => {
      const semantics = one.identity.boundaryBinding?.semantics;
      const statuses = one.transitions.flatMap(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? [output.statusCode.value]
          : [],
      );
      return semantics?.name === "rest" ? [[semantics.path, statuses]] : [];
    }),
  );
}

const ROUTABLE = {
  type: "registrationCall" as const,
  importModule: "express",
  importName: "express",
};

/** The same pack, reading `app.use(path, ...guards, router)` the way Express runs it. */
const MOUNTING_PACK: PatternPack = {
  ...PACK,
  discovery: PACK.discovery.map((pattern) =>
    pattern.kind === "handler"
      ? {
          ...pattern,
          mount: { method: "use", prefixPosition: 0, targetPosition: 1 },
        }
      : {
          ...pattern,
          match: { ...ROUTABLE, registrationChain: [] },
          wraps: {
            method: "use",
            targetPosition: 0,
            continuationParam: 2,
            variadic: { pathCovers: "everythingBelow" },
            runs: "inOrder",
          },
        },
  ),
};

/** What a run that reuses some files says, checked against a run that reads them all. */
async function statusesAfterEdit(
  pack: PatternPack = PACK,
): Promise<Record<string, unknown[]>> {
  const partial = await run(true, pack);
  const full = await run(false, pack);
  expect(partial.kind).toBe("partial");
  expect(partial.summaries).toEqual(full.summaries);
  return statusesByPath(partial.summaries);
}

beforeAll(async () => {
  vi.resetModules();
  ({ createTypeScriptAdapter } = await import("../adapter.js"));
});

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-shared-mw-")),
  );
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noLib: true }, include: ["src"] }),
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("two route files on one router, mounted behind a list of guards", () => {
  const list = (guard: string) => `
    import { ${guard} } from "./guards";
    export const guarded = [${guard}];
  `;
  const guard = (name: string, status: number) => `
    export const ${name} = (req: any, res: any, next: any) => {
      if (!req.user) { res.status(${status}).json({}); return; }
      next();
    };
  `;
  const routes = (name: string) => `
    import express from "express";
    import { router } from "./router";
    router.get("/${name}", (req: any, res: any) => { res.status(200).json({}); });
  `;

  it.each([
    ["the list names another guard", "list.ts", list("paying"), 402],
    [
      "the guard sends another status",
      "guards.ts",
      guard("signedIn", 403),
      403,
    ],
    [
      "the guard's file takes it from a third file",
      "guards.ts",
      `export { member as signedIn } from "./members";`,
      404,
    ],
  ])("gives both the new status when %s", async (_edit, file, text, status) => {
    write("members.ts", guard("member", 404));
    write("guards.ts", guard("signedIn", 401) + guard("paying", 402));
    write("list.ts", list("signedIn"));
    write(
      "router.ts",
      `import express from "express";\nexport const router = express();\n`,
    );
    write("orders.ts", routes("orders"));
    write("users.ts", routes("users"));
    write(
      "app.ts",
      `
        import express from "express";
        import { guarded } from "./list";
        import { router } from "./router";
        const app = express();
        app.use("/api", guarded, router);
      `,
    );
    write("other.ts", "export const other = 1;\n");
    const first = await run(true, MOUNTING_PACK);
    expect(statusesByPath(first.summaries)).toEqual({
      "/api/orders": [401, 200],
      "/api/users": [401, 200],
    });

    write(file, text);

    expect(await statusesAfterEdit(MOUNTING_PACK)).toEqual({
      "/api/orders": [status, 200],
      "/api/users": [status, 200],
    });
  });
});

describe.each([
  ["a guard in a variable", "guard, "],
  ["a factory called in each route", `requires("admin"), `],
])("two route files that share %s", (_form, middleware) => {
  beforeEach(async () => {
    write("guards.ts", guards(403));
    write("orders.ts", routeFile("orders", middleware));
    write("users.ts", routeFile("users", middleware));
    write("other.ts", "export const other = 1;\n");
    const first = await run(true);
    expect(statusesByPath(first.summaries)).toEqual({
      "/orders": [403, 200],
      "/users": [403, 200],
    });
  });

  it("gives both the new status after an edit to the middleware's file", async () => {
    write("guards.ts", guards(401));

    expect(await statusesAfterEdit()).toEqual({
      "/orders": [401, 200],
      "/users": [401, 200],
    });
  });

  it.each([
    ["orders", "users"],
    ["users", "orders"],
  ])(
    "keeps it on the other route when %s stops listing it",
    async (edited, other) => {
      write(`${edited}.ts`, routeFile(edited, ""));

      expect(await statusesAfterEdit()).toEqual({
        [`/${edited}`]: [200],
        [`/${other}`]: [403, 200],
      });
    },
  );
});

describe.each([
  ["a class their decorators list", "@Gates(Gate)", ""],
  ["one the application has for every route", "", "app.gateAll(new Gate());"],
])("two controllers behind %s", (_form, decorator, registered) => {
  const controller = (name: string, listed: string): string => `
    import { Controller, Gates, Get } from "@acme/web";
    import { Gate } from "./gate";
    @Controller("${name}")
    export class Controller_${name} {
      @Get() ${listed}
      go(req: any, res: any) { res.status(200).json({}); }
    }
  `;
  const policy = (returned: string): string =>
    `export const allows = (context: any) => ${returned};\n`;
  const base = (returned: string): string => `
    import { allows } from "./policy";
    export class BaseGate { lets(context: any) { return ${returned}; } }
  `;
  const gate = (members: string): string => `
    import { BaseGate } from "./baseGate";
    export class Gate extends BaseGate { ${members} }
  `;
  const BOTH = { "/orders": [403, 200], "/users": [403, 200] };
  const NEITHER = { "/orders": [200], "/users": [200] };

  beforeEach(async () => {
    write("policy.ts", policy('context.role === "admin"'));
    write("baseGate.ts", base("allows(context)"));
    write("gate.ts", gate(""));
    write("orders.ts", controller("orders", decorator));
    write("users.ts", controller("users", decorator));
    write(
      "main.ts",
      `import { AppFactory } from "@acme/web";
       import { Gate } from "./gate";
       async function start() { const app = await AppFactory.create({}); ${registered} }
      `,
    );
    const first = await run(true);
    expect(statusesByPath(first.summaries)).toEqual(BOTH);
  });

  it.each([
    ["what it asks", "policy.ts", policy("true")],
    ["the class it extends", "baseGate.ts", base("true")],
    ["the class itself", "gate.ts", gate("lets() { return true; }")],
  ])("follows an edit to %s", async (_edited, file, text) => {
    write(file, text);

    expect(await statusesAfterEdit()).toEqual(NEITHER);
  });

  it.each([
    ["orders", "users"],
    ["users", "orders"],
  ])("keeps it on the other when %s changes", async (edited, other) => {
    write(`${edited}.ts`, `${controller(edited, "")}\n`);

    expect(await statusesAfterEdit()).toEqual({
      ...(registered === "" ? { [`/${edited}`]: [200] } : BOTH),
      [`/${other}`]: [403, 200],
    });
  });
});
