import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { buildMountPrefixIndex } from "./mountPrefix.js";
import {
  registeredAround,
  wrapperRegistrationsKey,
} from "./registeredWrappers.js";

import type { PatternPack, RouteWrapperForms } from "@suss/extractor";

const FORMS: RouteWrapperForms = {
  forms: [
    {
      what: "gate",
      runs: "before",
      decorator: "Gates",
      applicationMethod: "gateAll",
      token: "GATE",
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
    methods: { 0: "GET", 5: "*" },
    onApplication: {
      method: "use",
      passedOnBy: ["use"],
      types: { importedFrom: ["@acme/web"], named: ["App"] },
      errorHandlerParameters: 4,
    },
  },
};

const PACK = {
  name: "acme",
  discovery: [
    {
      kind: "handler",
      match: {
        type: "decoratedRoute",
        importModule: "@acme/web",
        classDecorators: ["Controller"],
        methodDecoratorRouteMap: { Get: "GET" },
        wrappers: FORMS,
      },
    },
  ],
} as unknown as PatternPack;

const LIBRARY = `
  export declare const GATE: string;
  export interface App { gateAll(...gates: unknown[]): void; get<T>(token: T): T }
  export declare class AppFactory { static create(module: unknown): Promise<App>; }
`;

const GATES = `
  export class Open {}
  export class Shut {}
  export class Log {}
`;

const CONTROLLER = "/cats.controller.ts";

function indexFor(files: Record<string, string>) {
  const project = createTestProject();
  project.createSourceFile("/node_modules/@acme/web/index.d.ts", LIBRARY);
  const sourceFiles = Object.entries({
    "/gates.ts": GATES,
    [CONTROLLER]: "export class CatsController {}",
    ...files,
  }).map(([path, text]) => project.createSourceFile(path, text));
  const index = buildMountPrefixIndex(
    new Map(sourceFiles.map((file) => [file, [PACK]])),
    new ResolutionStore(),
  );
  return { index, controller: project.getSourceFileOrThrow(CONTROLLER) };
}

const boot = (body: string, imports = "") => `
  import { AppFactory } from "@acme/web";
  import { Open, Shut } from "./gates";
  ${imports}
  export async function boot() {
    const app = await AppFactory.create({});
    ${body}
  }
`;

const RECORDED = `${wrapperRegistrationsKey(FORMS)}|${CONTROLLER}`;

function registeredBy(files: Record<string, string>): string[] {
  const { index, controller } = indexFor(files);
  return registeredAround(index, FORMS, controller).map(
    ({ reference }) => reference.name,
  );
}

describe("what the files of a run register around routes", () => {
  it("records what applies to a file as one string, which changes with it", () => {
    const recorded = (body: string) =>
      indexFor({ "/main.ts": boot(body) }).index.prefixForId?.(RECORDED);
    const open = recorded("app.gateAll(new Open());");
    expect(open).toContain("Open");
    expect(recorded("app.gateAll(new Open());")).toBe(open);
    expect(recorded("app.gateAll(new Shut());")).not.toBe(open);
    expect(recorded("")).toBe("");
  });

  it("gives nothing without an index", () => {
    const { controller } = indexFor({});
    expect(registeredAround(undefined, FORMS, controller)).toEqual([]);
  });

  it("reads the files in order of their paths, whatever order they come in", () => {
    const files = {
      "/z.ts": boot("app.gateAll(new Shut());"),
      "/a.ts": `
        import { GATE } from "@acme/web";
        import { Open } from "./gates";
        export const providers = [{ provide: GATE, useClass: Open }];`,
    };
    expect(registeredBy(files)).toEqual(["Open", "Shut"]);
  });

  it("counts a registration for a file no application imports", () => {
    expect(
      registeredBy({
        "/one.ts": boot("app.gateAll(new Open());"),
        "/two.ts": boot("app.gateAll(new Shut());"),
      }),
    ).toEqual(["Open", "Shut"]);
  });

  it("counts one in a file both applications import for each of them", () => {
    expect(
      registeredBy({
        "/one.ts": boot(
          "app.gateAll(new Open());",
          `import "./cats.controller"; import "./shared";`,
        ),
        "/two.ts": boot("app.gateAll(new Shut());", `import "./shared";`),
        "/shared.ts": `
          import { GATE } from "@acme/web";
          import { Log } from "./gates";
          export const providers = [{ provide: GATE, useClass: Log }];`,
      }),
    ).toEqual(["Open", "Log"]);
  });

  it("stops at a chain of calls that never lists a middleware", () => {
    expect(
      registeredBy({
        "/module.ts": `
          import { CatsController } from "./cats.controller";
          import { Log } from "./gates";
          export function wire(table: any) {
            table.pick(Log).forRoutes(CatsController);
            table.apply(Log).sort().forRoutes(CatsController);
            var chain = chain.exclude("a");
            chain.forRoutes(CatsController);
          }`,
      }),
    ).toEqual([]);
  });

  it("leaves out what is put on something other than the application", () => {
    expect(
      registeredBy({
        "/main.ts": boot(
          "app.build().use(own); app.get(Open).use(own); app.use(); router.use(own);",
          `declare const router: any;
           const own = (req: any, res: any, next: any) => next();`,
        ),
        "/loop.ts": `
          export function wire() { var chain = chain.use(1); chain.use(2); }`,
      }),
    ).toEqual([]);
  });
});
