// biome-ignore-all lint/suspicious/noTemplateCurlyInString: every string with `${...}` here is TypeScript source for the project under test.
import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const COMMON = `
  type Options = { path?: string; version?: unknown; host?: string };
  export declare enum VersioningType { URI = 0, HEADER = 1 }
  export declare const VERSION_NEUTRAL: unique symbol;
  export declare function applyDecorators(...decorators: unknown[]): ClassDecorator & MethodDecorator;
  export declare function UseGuards(...guards: unknown[]): ClassDecorator & MethodDecorator;
  export declare function Controller(options?: string | Options): ClassDecorator;
  export declare function Get(path?: string): MethodDecorator;
`;

const CORE = `
  interface NestApplication { enableVersioning(options?: unknown): this; listen(port: number): Promise<void>; }
  export declare class NestFactory { static create(module: unknown): Promise<NestApplication>; }
`;

const MAIN = `
  import { VersioningType } from "@nestjs/common";
  import { NestFactory } from "@nestjs/core";
  async function bootstrap() {
    const app = await NestFactory.create(class AppModule {});
    app.enableVersioning({ type: VersioningType.URI });
    await app.listen(3000);
  }
  bootstrap();
`;

async function summariesOf(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  project.createSourceFile("/node_modules/@nestjs/common/index.d.ts", COMMON);
  project.createSourceFile("/node_modules/@nestjs/core/index.d.ts", CORE);
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(`/app/${name}.ts`, text);
  }
  return createTypeScriptAdapter({
    project,
    frameworks: [nestjsRestFramework()],
    includeReachable: false,
  }).extractAll();
}

/** Each route's path, with null for a route whose path wasn't read. */
function pathsIn(summaries: readonly BehavioralSummary[]): (string | null)[] {
  return summaries.flatMap(({ identity }) => {
    const route = identity.boundaryBinding?.semantics;
    return route?.name === "rest" ? [route.path || null] : [];
  });
}

/** One controller under `applied`, a decorator that `./own` exports. */
function catsUnder(own: string, applied: string): Record<string, string> {
  return {
    own: `import { applyDecorators, Controller, UseGuards, VERSION_NEUTRAL } from "@nestjs/common";\n${own}`,
    cats: `
      import { Get, VERSION_NEUTRAL } from "@nestjs/common";
      import { Own } from "./own";
      ${applied}
      export class Cats { @Get(":id") find() { return 1; } }`,
  };
}

describe("the path under a project's own controller decorator", () => {
  it.each<[string, string, string, string]>([
    [
      "passes the path on",
      "export const Own = (path: string) => applyDecorators(UseGuards(), Controller(path));",
      '@Own("cats")',
      "/cats/:id",
    ],
    [
      "puts a prefix in a template",
      "export function Own(path: string) { return applyDecorators(Controller(`api/${path}`)); }",
      '@Own("cats")',
      "/api/cats/:id",
    ],
    [
      "adds a prefix",
      'export const Own = (path: string) => Controller("api/" + path);',
      '@Own("cats")',
      "/api/cats/:id",
    ],
    [
      "keeps the path in a variable first",
      "export function Own(path: string) { const full = `api/${path}`; return applyDecorators(Controller(full)); }",
      '@Own("cats")',
      "/api/cats/:id",
    ],
    [
      "writes an options object",
      "export const Own = (path: string) => applyDecorators(Controller({ path: `admin/${path}` }));",
      '@Own("cats")',
      "/admin/cats/:id",
    ],
    [
      "takes an options object",
      "export const Own = (options: { path: string }) => Controller({ ...options, path: `api/${options.path}` });",
      '@Own({ path: "cats" })',
      "/api/cats/:id",
    ],
    [
      "destructures an options object",
      "export const Own = ({ path }: { path: string }) => Controller(`api/${path}`);",
      '@Own({ path: "cats" })',
      "/api/cats/:id",
    ],
    [
      "passes its second argument on",
      "export function Own(tag: string, path: string) { return applyDecorators(UseGuards(tag), Controller(path)); }",
      '@Own("tag", "cats")',
      "/cats/:id",
    ],
    [
      "passes every argument on",
      "export const Own = (...args: Parameters<typeof Controller>) => applyDecorators(Controller(...args));",
      '@Own("cats")',
      "/cats/:id",
    ],
    [
      "has a default",
      'export const Own = (path = "cats") => Controller(path);',
      "@Own()",
      "/cats/:id",
    ],
    [
      "passes on an argument the class leaves out",
      "export const Own = (path?: string) => Controller(path);",
      "@Own()",
      "/:id",
    ],
    [
      "passes on in an object what the class leaves out",
      "export const Own = (path?: string) => Controller({ path });",
      "@Own()",
      "/:id",
    ],
    [
      "states the path itself",
      'export const Own = () => applyDecorators(Controller("cats"));',
      "@Own()",
      "/cats/:id",
    ],
    [
      "states the path itself and takes something else",
      'export const Own = (role: string) => applyDecorators(UseGuards(role), Controller("cats"));',
      '@Own("admin")',
      "/cats/:id",
    ],
    [
      "picks a call by whether there is a path",
      'export const Own = (path?: string) => applyDecorators(path ? Controller(`api/${path}`) : Controller("api"));',
      '@Own("cats")',
      "/api/cats/:id",
    ],
    [
      "picks a call when there is no path",
      'export const Own = (path?: string) => applyDecorators(path ? Controller(`api/${path}`) : Controller("api"));',
      "@Own()",
      "/api/:id",
    ],
    [
      "picks a call in an if",
      'export function Own(path?: string) { if (path) { return applyDecorators(Controller(`api/${path}`)); } return Controller("api"); }',
      '@Own("cats")',
      "/api/cats/:id",
    ],
    [
      "makes the path from a class's name",
      "export const Own = (entity: { name: string }) => applyDecorators(Controller(entity.name.toLowerCase()));",
      "class Cat {}\n@Own(Cat)",
      "/cat/:id",
    ],
    [
      "is a function on an object",
      "export const Own = { admin: (path: string) => Controller(`admin/${path}`) };",
      '@Own.admin("cats")',
      "/admin/cats/:id",
    ],
    [
      "goes through another one",
      "const Api = (path: string) => applyDecorators(Controller(`api/${path}`));\nexport const Own = (path: string) => applyDecorators(Api(`v1/${path}`));",
      '@Own("cats")',
      "/api/v1/cats/:id",
    ],
    [
      "passes the path on through another one",
      "const Api = (path: string) => applyDecorators(Controller(path));\nexport const Own = (tag: string, path: string) => applyDecorators(UseGuards(tag), Api(path));",
      '@Own("tag", "cats")',
      "/cats/:id",
    ],
    [
      "applies the framework's to the class itself",
      "export const Own = (path: string) => (target: Function) => { Controller(path)(target); };",
      '@Own("cats")',
      "/cats/:id",
    ],
    [
      "applies the framework's to the class itself, with a prefix",
      "export const Own = (path: string) => (target: Function) => { Controller(`api/${path}`)(target); };",
      '@Own("cats")',
      "/api/cats/:id",
    ],
    [
      "is a function that takes the class",
      'export function Own(target: Function) { Controller("cats")(target); }',
      "@Own",
      "/cats/:id",
    ],
    [
      "is a decorator already made",
      'export const Own = Controller("cats");',
      "@Own",
      "/cats/:id",
    ],
    [
      "is several decorators already made",
      'export const Own = applyDecorators(UseGuards(), Controller("cats"));',
      "@Own",
      "/cats/:id",
    ],
  ])("%s", async (_title, own, applied, path) => {
    const summaries = await summariesOf(catsUnder(own, applied));

    expect(pathsIn(summaries)).toEqual([path]);
  });

  it.each<[string, string]>([
    [
      "a prefix from the environment",
      "export const Own = (path: string) => Controller(`${process.env.PREFIX}/${path}`);",
    ],
    [
      "a choice the source doesn't settle",
      "export const Own = (path: string) => applyDecorators(process.env.OLD ? Controller(path) : Controller(`v2/${path}`));",
    ],
  ])("has no path for %s", async (_title, own) => {
    const summaries = await summariesOf(catsUnder(own, '@Own("cats")'));

    expect(pathsIn(summaries)).toEqual([null]);
    expect(summaries[0]?.gaps.map(({ description }) => description)).toEqual([
      expect.stringContaining("does not come to one string"),
    ]);
  });

  it("reads one that has the framework's own name", async () => {
    const summaries = await summariesOf({
      own: `
        import { Controller as NestController } from "@nestjs/common";
        export const Controller = (path: string) => NestController(\`api/\${path}\`);`,
      cats: `
        import { Get } from "@nestjs/common";
        import { Controller } from "./own";
        @Controller("cats")
        export class Cats { @Get(":id") find() { return 1; } }`,
    });

    expect(pathsIn(summaries)).toEqual(["/api/cats/:id"]);
  });

  it("has no path for one with the framework's name that never calls the framework's", async () => {
    const summaries = await summariesOf({
      own: `
        export const Controller = (path: string): ClassDecorator => (target) => {
          Reflect.defineMetadata("path", "api/" + path, target);
        };`,
      cats: `
        import { Get } from "@nestjs/common";
        import { Controller } from "./own";
        @Controller("cats")
        export class Cats { @Get(":id") find() { return 1; } }`,
    });

    expect(pathsIn(summaries)).toEqual([null]);
  });

  it("gives each class the path from its own call", async () => {
    const summaries = await summariesOf({
      own: `
        import { Controller } from "@nestjs/common";
        export const Own = (path: string) => Controller(\`api/\${path}\`);`,
      pets: `
        import { Get } from "@nestjs/common";
        import { Own } from "./own";
        @Own("cats")
        export class Cats { @Get() list() { return 1; } }
        @Own("dogs")
        export class Dogs { @Get() list() { return 1; } }`,
    });

    expect(pathsIn(summaries).sort()).toEqual(["/api/cats", "/api/dogs"]);
  });
});

describe("the version under a project's own controller decorator", () => {
  it.each<[string, string, string, (string | null)[]]>([
    [
      "states the version itself",
      'export const Own = (path: string) => Controller({ path, version: "2" });',
      '@Own("cats")',
      ["/v2/cats/:id"],
    ],
    [
      "takes the version",
      "export const Own = (path: string, version: string) => Controller({ path, version });",
      '@Own("cats", "3")',
      ["/v3/cats/:id"],
    ],
    [
      "works the version out",
      "export const Own = (path: string, major: number) => Controller({ path, version: `${major}` });",
      '@Own("cats", 3)',
      ["/v3/cats/:id"],
    ],
    [
      "takes several versions",
      "export const Own = (path: string, version: string[]) => Controller({ path, version });",
      '@Own("cats", ["1", "2"])',
      ["/v1/cats/:id", "/v2/cats/:id"],
    ],
    [
      "takes the version for every version",
      "export const Own = (path: string, version: symbol) => Controller({ path, version });",
      '@Own("cats", VERSION_NEUTRAL)',
      ["/cats/:id"],
    ],
    [
      "passes on options with a version",
      "export const Own = (options: { path: string; version?: string }) => Controller({ ...options, path: `api/${options.path}` });",
      '@Own({ path: "cats", version: "2" })',
      ["/v2/api/cats/:id"],
    ],
    [
      "takes one of its versions",
      "export const Own = (path: string, version: string) => Controller({ path, version: [version, VERSION_NEUTRAL] });",
      '@Own("cats", "3")',
      ["/cats/:id", "/v3/cats/:id"],
    ],
    [
      "takes a version the class leaves out",
      "export const Own = (path: string, version?: string) => Controller({ path, version });",
      '@Own("cats")',
      ["/cats/:id"],
    ],
    [
      "takes options the class gives no version in",
      "export const Own = ({ path, version }: { path: string; version?: string }) => Controller({ path, version });",
      '@Own({ path: "cats" })',
      ["/cats/:id"],
    ],
    [
      "has no version",
      "export const Own = (path: string) => Controller({ path });",
      '@Own("cats")',
      ["/cats/:id"],
    ],
    [
      "takes a version from the environment",
      "export const Own = (path: string) => Controller({ path, version: process.env.VERSION });",
      '@Own("cats")',
      [null],
    ],
  ])("%s", async (_title, own, applied, paths) => {
    const summaries = await summariesOf({
      ...catsUnder(own, applied),
      main: MAIN,
    });

    expect(pathsIn(summaries).sort()).toEqual(paths);
  });
});

describe("routes inherited by an empty controller subclass", () => {
  it("discovers base routes when the subclass only writes its decorator", async () => {
    const summaries = await summariesOf({
      items: `
        import { Get } from "@nestjs/common";
        export class ItemsController {
          @Get()
          index() { return []; }

          @Get(":id")
          show() { return {}; }
        }
      `,
      pens: `
        import { Controller } from "@nestjs/common";
        import { ItemsController } from "./items";

        @Controller("pens")
        export class PensController extends ItemsController {}
      `,
      books: `
        import { Controller, Get } from "@nestjs/common";
        import { ItemsController } from "./items";

        @Controller("books")
        export class BooksController extends ItemsController {
          @Get("one/:id")
          show() { return { book: true }; }
        }
      `,
    });

    expect(pathsIn(summaries).sort()).toEqual([
      "/books",
      "/books/one/:id",
      "/pens",
      "/pens/:id",
    ]);
  });
});
