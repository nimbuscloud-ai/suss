// biome-ignore-all lint/suspicious/noTemplateCurlyInString: every string with `${...}` here is TypeScript source for the project under test.
import { describe, expect, it } from "vitest";

import { acmeRoutes } from "../__fixtures__/acmeWeb.js";

/** The path of the one route in a controller under `applied`, a decorator that `./own` exports. */
function pathUnder(own: string, applied: string): string | null | undefined {
  const routes = acmeRoutes(
    `import { Get } from "@acme/web";
     import { Own } from "./own";
     import { settings } from "./settings";
     class Cat {}
     ${applied}
     export class Cats { @Get(":id") find() { return 1; } }`,
    {
      files: {
        "/app/own.ts": `import { both, Controller, Gates } from "@acme/web";\n${own}`,
        "/app/settings.ts":
          "export const settings = { loud: Boolean(process.env.LOUD), paths: String(process.env.PATHS).split(' ') };",
      },
    },
  );
  expect(routes).toHaveLength(1);
  return routes[0]?.routeInfo?.path;
}

describe("the path under a project's own class decorator", () => {
  it.each([
    [
      "passes the path on",
      "export const Own = (path: string) => both(Gates(), Controller(path));",
      '@Own("cats")',
      "/cats/:id",
    ],
    [
      "puts a prefix in a template",
      "export function Own(path: string) { return both(Controller(`api/${path}`)); }",
      '@Own("cats")',
      "/api/cats/:id",
    ],
    [
      "writes an options object",
      "export const Own = (path: string) => Controller({ path: `api/${path}` });",
      '@Own("cats")',
      "/api/cats/:id",
    ],
    [
      "destructures what it's given",
      "export const Own = ({ path }: { path: string }) => Controller(`api/${path}`);",
      '@Own({ path: "cats" })',
      "/api/cats/:id",
    ],
    [
      "has a default",
      'export const Own = (path = "cats") => Controller(path);',
      "@Own()",
      "/cats/:id",
    ],
    [
      "passes on what the class leaves out",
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
      "passes every argument on",
      "export const Own = (...args: unknown[]) => Controller(...args);",
      '@Own("cats")',
      "/cats/:id",
    ],
    [
      "passes every argument on when there are none",
      "export const Own = (...args: unknown[]) => Controller(...args);",
      "@Own()",
      "/:id",
    ],
    [
      "goes through another one",
      "const Api = (path: string) => both(Controller(`api/${path}`));\nexport const Own = (path: string) => Api(`v1/${path}`);",
      '@Own("cats")',
      "/api/v1/cats/:id",
    ],
    [
      "makes the path from a class's name",
      "export const Own = (entity: { name: string }) => Controller(entity.name.toLowerCase());",
      "@Own(Cat)",
      "/cat/:id",
    ],
    [
      "applies the framework's to the class",
      "export const Own = (path: string) => (target: Function) => { Controller(path)(target); };",
      '@Own("cats")',
      "/cats/:id",
    ],
    [
      "takes the class itself",
      'export function Own(target: Function) { Controller("cats")(target); }',
      "@Own",
      "/cats/:id",
    ],
    [
      "is a decorator already made",
      'export const Own = both(Gates(), Controller("cats"));',
      "@Own",
      "/cats/:id",
    ],
  ])("%s", (_what, own, applied, path) => {
    expect(pathUnder(own, applied)).toBe(path);
  });
});

describe("a project's own class decorator that picks one of two calls", () => {
  const BY_PATH =
    'export const Own = (path?: string) => both(path ? Controller(`api/${path}`) : Controller("api"));';
  const IN_AN_IF =
    'export function Own(path?: string) { if (path) { return Controller(path); } return Controller("home"); }';
  const BY_TYPE =
    'export const Own = (type?: () => unknown) => (type ? Controller("typed") : Controller("plain"));';
  const LOUD =
    'export const Own = (loud: boolean) => (loud ? Controller("a") : Controller("b"));';

  it.each([
    ["the first, given a path", BY_PATH, '@Own("cats")', "/api/cats/:id"],
    ["the second, given none", BY_PATH, "@Own()", "/api/:id"],
    ["the one in an if", IN_AN_IF, '@Own("cats")', "/cats/:id"],
    ["the one after an if", IN_AN_IF, "@Own()", "/home/:id"],
    ["the first, given a function", BY_TYPE, "@Own(() => Cat)", "/typed/:id"],
    ["neither when nothing settles it", LOUD, "@Own(settings.loud)", null],
  ])("takes %s", (_what, own, applied, path) => {
    expect(pathUnder(own, applied)).toBe(path);
  });
});

describe("a path that a project's own class decorator doesn't settle", () => {
  const SECOND =
    "export const Own = (tag: string, path: string) => both(Gates(tag), Controller(path));";

  it.each([
    [
      "one from the environment",
      "export const Own = (path: string) => Controller(`${process.env.PREFIX}/${path}`);",
      '@Own("cats")',
    ],
    ["one that isn't a constant", SECOND, '@Own("tag", settings.paths[0])'],
    ["a list spread into the arguments", SECOND, "@Own(...settings.paths)"],
  ])("gives no path for %s", (_what, own, applied) => {
    expect(pathUnder(own, applied)).toBeNull();
  });

  it("takes the class's own path under another package's decorator", () => {
    const routes = acmeRoutes(
      `import { Get } from "@acme/web";
       import { Controller } from "acme-kit";
       @Controller("cats")
       export class Cats { @Get(":id") find() { return 1; } }`,
      {
        files: {
          "/node_modules/acme-kit/index.d.ts":
            "export declare function Controller(path: string): ClassDecorator;",
        },
      },
    );
    expect(routes.map((one) => one.routeInfo?.path)).toEqual(["/cats/:id"]);
  });

  it("gives no routes under a decorator that never calls the framework's", () => {
    const routes = acmeRoutes(`
      import { Gates, Get } from "@acme/web";
      const Own = (path: string) => Gates(path);
      @Own("cats")
      export class Cats { @Get(":id") find() { return 1; } }
    `);
    expect(routes).toEqual([]);
  });
});
