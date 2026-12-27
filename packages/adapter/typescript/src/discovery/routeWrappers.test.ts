import { describe, expect, it } from "vitest";

import { type AcmeApp, acmeRoutes } from "../__fixtures__/acmeWeb.js";

import type { WrapperReference } from "@suss/behavioral-ir";
import type { DiscoveredUnit } from "./shared.js";

const AROUND = `
  import { both, Gates, Param, parameterDecorator, Takes, WholeNumber } from "@acme/web";
  export class RoleGate { constructor(role?: string) {} }
  export class TokenGate {}
  export class Timer {}
  export class Trim {}
  export class Refused extends Error {}
  @Takes(Refused)
  export class RefusedRescue {}
  @Takes()
  export class AnyRescue {}
  export class Maintenance {}
  export function audit(req: unknown, res: unknown, next: () => void) { next(); }
  export function trace(req: unknown, res: unknown, next: () => void) { next(); }
  export function onError(err: unknown, req: unknown, res: unknown, next: () => void) {}
  export const gates = [TokenGate, new RoleGate("admin")];
  export const Admin = () => both(Gates(new RoleGate("admin")));
  export const User = parameterDecorator(() => ({}));
  export const Id = () => Param("id", Trim);
  export const IdWith = (status: number) => Param("id", new WholeNumber({ status }));
  @Gates(TokenGate)
  export abstract class SignedIn {}
`;

const IMPORTS = `
  import {
    Body, Checks, Controller, Fallback, Gates, Get, Head, KeyGate, Param, Post, Recorders, Req, Rescues,
    ShapeCheck, Version, WholeNumber,
  } from "@acme/web";
  import {
    Admin, AnyRescue, gates, Id, IdWith, RefusedRescue, RoleGate, SignedIn, Timer, TokenGate, Trim, User,
  } from "./around";
  import { Text } from "@acme/rules";
  import { limiter } from "some-limits";
  export class Named { @Text() name!: string; }
  export class Plain { name!: string; }
`;

const BOOT = (body: string, imports = "") => `
  import { AppFactory } from "@acme/web";
  import { audit, AnyRescue, Maintenance, onError, RoleGate, Timer, TokenGate, trace, Trim } from "./around";
  import helmet from "helmet";
  ${imports}
  export async function boot() {
    const app = await AppFactory.create({});
    ${body}
  }
`;

/** Each wrapper by the name its reference has, and for one the pack lists what it sends. */
function saidOf({ name, library, catches }: WrapperReference): string[] {
  if (library === undefined) {
    return [catches === undefined ? name : `${name} for ${catches.join(", ")}`];
  }
  return library.refuses.map(({ status, doubt }) =>
    [
      name,
      typeof status === "number" ? status : status.unread,
      ...(doubt === undefined ? [] : ["maybe"]),
    ].join(" "),
  );
}

function wrappersByRoute(controller: string, app: AcmeApp = {}) {
  const routes = acmeRoutes(`${IMPORTS}\n${controller}`, {
    ...app,
    files: { "/app/around.ts": AROUND, ...app.files },
  });
  return Object.fromEntries(
    routes.map(({ name, routeWrappers = [] }) => [
      name,
      routeWrappers.flatMap(saidOf),
    ]),
  );
}

function routeWith(
  members: string,
  app: AcmeApp = {},
): DiscoveredUnit | undefined {
  const [route] = acmeRoutes(
    `${IMPORTS}\n@Controller("cats") export class Cats { ${members} }`,
    { ...app, files: { "/app/around.ts": AROUND, ...app.files } },
  );
  return route;
}

const around = (members: string, app?: AcmeApp): string[] =>
  routeWith(members, app)?.routeWrappers?.flatMap(saidOf) ?? [];

describe("what runs around a decorated route, listed by a decorator", () => {
  it.each([
    ["a class", "@Get() @Gates(RoleGate) go() {}", ["RoleGate"]],
    [
      "one the code makes",
      '@Get() @Gates(new RoleGate("admin")) go() {}',
      ["RoleGate"],
    ],
    [
      "a list in another file, spread",
      "@Get() @Gates(...gates) go() {}",
      ["TokenGate", "RoleGate"],
    ],
    [
      "one written in place",
      "@Get() @Gates({ allows: () => false }) go() {}",
      ["gate on line 14"],
    ],
    [
      "a package's the pack doesn't list",
      "@Get() @Gates(limiter({ max: 5 })) go() {}",
      ["gate limiter"],
    ],
    [
      "one a project's decorator lists",
      "@Get() @Admin() go() {}",
      ["RoleGate"],
    ],
    [
      "each kind in the order it runs",
      "@Post() @Rescues(RefusedRescue) @Checks(Trim) @Recorders(Timer) @Gates(RoleGate) go(@Body() cat: string) {}",
      ["RoleGate", "Timer", "Trim", "RefusedRescue for Refused"],
    ],
    [
      "the rescue nearest the handler first",
      "@Get() @Rescues(AnyRescue, RefusedRescue) go() {}",
      ["RefusedRescue for Refused", "AnyRescue"],
    ],
    ["nothing for a route without any", "@Get() go() {}", []],
  ])("lists %s", (_, members, expected) => {
    expect(around(members)).toEqual(expected);
  });

  it("lists the ones of the class it extends, then the class's, then the method's", () => {
    expect(
      wrappersByRoute(`
        @Controller("cats")
        @Gates(RoleGate)
        export class Cats extends SignedIn {
          @Get() list() {}
          @Get(":id") @Gates(limiter()) one() {}
        }`),
    ).toEqual({
      "Cats.list": ["TokenGate", "RoleGate"],
      "Cats.one": ["TokenGate", "RoleGate", "gate limiter"],
    });
  });

  it("marks each one it doesn't read, and lists it once", () => {
    const route = routeWith(
      "@Get() @Gates(RoleGate, RoleGate) @Recorders(Timer) @Rescues(AnyRescue) go() {}",
    );
    expect(route?.routeWrappers?.map(({ unread }) => unread)).toEqual([
      { callee: "RoleGate", kind: "gate", runs: "before" },
      { callee: "Timer", kind: "recorder", runs: "around" },
      { callee: "AnyRescue", kind: "rescue", runs: "onThrow" },
    ]);
  });
});

describe("what runs on a route's parameters", () => {
  it.each([
    [
      "one on a parameter",
      '@Get(":id") go(@Param("id", Trim) id: string) {}',
      ["Trim"],
    ],
    [
      "one in place of the parameter's name",
      "@Post() go(@Body(Trim) cat: string) {}",
      ["Trim"],
    ],
    [
      "one a project's parameter decorator lists",
      '@Get(":id") go(@Id() id: string) {}',
      ["Trim"],
    ],
    [
      "one given to a project's own parameter decorator",
      "@Get() go(@User(new Trim()) user: object) {}",
      ["Trim"],
    ],
    [
      "the method's, for any parameter it runs on",
      "@Post() @Checks(Trim) go(@User() user: object) {}",
      ["Trim"],
    ],
    [
      "nothing for a handler without such a parameter",
      "@Get() @Checks(Trim) go(@Req() req: object, next: unknown) {}",
      [],
    ],
    [
      "a status the pack lists",
      '@Get(":id") go(@Param("id", WholeNumber) id: number) {}',
      ["check WholeNumber 400"],
    ],
    [
      "a status the code passes to a project's decorator",
      "@Get() go(@IdWith(404) id: number) {}",
      ["check WholeNumber 404"],
    ],
    [
      "a status each for two that differ, and once for two that don't",
      '@Get() go(@Param("a", WholeNumber) a: number, @Param("b", WholeNumber) b: number, @Param("c", new WholeNumber({ status: 409 })) c: number) {}',
      ["check WholeNumber 400", "check WholeNumber 409"],
    ],
    [
      "nothing for one that never responds",
      '@Get() go(@Param("page", new Fallback(1)) page: number) {}',
      [],
    ],
  ])("lists %s", (_, members, expected) => {
    expect(around(members)).toEqual(expected);
  });

  it("counts as unread at a version the pack doesn't cover", () => {
    const route = routeWith(
      '@Get() go(@Param("id", WholeNumber) id: number) {}',
      { version: "^5.0.0" },
    );
    expect(route?.routeWrappers).toEqual([
      {
        file: "@acme/web",
        name: "check WholeNumber",
        unread: { callee: "WholeNumber", kind: "check", runs: "before" },
      },
    ]);
  });
});

describe("a library's check of a class", () => {
  const body = (type: string, options = "") =>
    `@Post() go(@Body(new ShapeCheck(${options})) cat: ${type}) {}`;
  const SENDS = ["check ShapeCheck 422"];
  const MAYBE = ["check ShapeCheck 422 maybe"];

  it.each([
    ["refuses for a class with a rule", body("Named"), SENDS],
    [
      "sends the status its options give",
      body("Named", "{ status: 400 }"),
      ["check ShapeCheck 400"],
    ],
    ["lets a class without rules through", body("Plain"), []],
    ["lets a value without a class through", body("string"), []],
    [
      "refuses for any class with an option that says so",
      body("Plain", "{ refuseAll: true }"),
      SENDS,
    ],
    [
      "refuses for any class with two options together",
      body("Plain", "{ known: true, refuseUnknown: true }"),
      SENDS,
    ],
    [
      "needs both of them",
      body("Plain", "{ known: false, refuseUnknown: true }"),
      [],
    ],
    ["may refuse for a class suss has no source for", body("Missing"), []],
    [
      "may refuse any value with an option suss doesn't read",
      body("string", "{ shape: Named }"),
      MAYBE,
    ],
    [
      "doesn't take that option for set when it's off",
      body("string", "{ shape: null }"),
      [],
    ],
    [
      "may refuse one that is a class only without null checks",
      body("Named | null"),
      MAYBE,
    ],
    [
      "runs from the method on the parameters it checks",
      "@Post() @Checks(ShapeCheck) go(@Param('id') id: Named, @Body() cat: Plain) {}",
      [],
    ],
  ])("%s", (_, members, expected) => {
    expect(around(members)).toEqual(expected);
  });

  it("says why it may refuse", () => {
    const doubtOf = (type: string, options?: string) =>
      routeWith(body(type, options))?.routeWrappers?.[0]?.library?.refuses[0]
        ?.doubt;
    expect(doubtOf("Named | null")).toContain("strictNullChecks");
    expect(doubtOf("string", "{ shape: Named }")).toBe(
      "`shape` makes it check values suss doesn't follow",
    );
  });

  it("stays unread for a version the pack doesn't cover", () => {
    expect(around(body("Named"), { version: "^5.0.0" })).toEqual([
      "check ShapeCheck",
    ]);
    expect(
      around(body("string", "{ shape: Named }"), { version: "^5.0.0" }),
    ).toEqual(["check ShapeCheck"]);
  });
});

describe("the parts of the request a library's check is for", () => {
  it.each([
    ["one part", '@Param("id", WholeNumber) id: number', ["pathParams"]],
    [
      "two for one check on both",
      '@Param("id", WholeNumber) id: number, @Body(WholeNumber) cat: number',
      ["pathParams", "requestBody"],
    ],
    [
      "unread for a project's own parameter decorator",
      "@User(WholeNumber) user: number",
      ["unread"],
    ],
    [
      "that of a class with a rule",
      "@Body(ShapeCheck) cat: Named",
      ["requestBody"],
    ],
    [
      "unread for a class that may not be checked",
      "@Body(ShapeCheck) cat: Named | null",
      ["unread"],
    ],
    [
      "unread too with an option suss doesn't read",
      "@Body(new ShapeCheck({ shape: Named })) cat: Named",
      ["requestBody", "unread"],
    ],
    [
      "none for a check of the project's own",
      '@Param("id", Trim) id: string',
      undefined,
    ],
  ])("are %s", (_, parameters, expected) => {
    const route = routeWith(`@Post() go(${parameters}) {}`);
    expect(
      route?.routeWrappers?.map(({ checkedInputs }) => checkedInputs),
    ).toEqual([expected]);
  });
});

describe("what an application puts around every route", () => {
  const GO = "@Get() @Gates(RoleGate) go(@Param() id: string) {}";

  it.each([
    [
      "one its method registers",
      BOOT("app.gateAll(new TokenGate());"),
      ["TokenGate", "RoleGate"],
    ],
    [
      "one the application built",
      BOOT("app.gateAll(app.get(TokenGate));"),
      ["TokenGate", "RoleGate"],
    ],
    [
      "one for the handler's parameters",
      BOOT("app.checkAll(new Trim());"),
      ["RoleGate", "Trim"],
    ],
    [
      "a rescue after everything else",
      BOOT("app.rescueAll(new AnyRescue()); app.recordAll(new Timer());"),
      ["RoleGate", "Timer", "AnyRescue"],
    ],
    [
      "one a provider gives",
      `import { GATE } from "@acme/web"; import { TokenGate } from "./around";
       export const providers = [{ provide: GATE, useClass: TokenGate }, { provide: "GATE", useClass: TokenGate }];`,
      ["TokenGate", "RoleGate"],
    ],
    [
      "one a provider's factory makes",
      `import { GATE } from "@acme/web"; import { TokenGate } from "./around";
       export const providers = [{ provide: GATE, useFactory: () => new TokenGate() }];`,
      ["TokenGate", "RoleGate"],
    ],
    [
      "one a provider gives in a way suss doesn't read",
      `import { GATE } from "@acme/web";
       export const providers = [{ provide: GATE, useToken: "gate" }];`,
      ["gate GATE", "RoleGate"],
    ],
    [
      "nothing that a worker takes",
      BOOT(
        "const worker = await AppFactory.createWorker({}); worker.gateAll(new TokenGate()); app.connectWorker({}).gateAll(new TokenGate());",
      ),
      ["RoleGate"],
    ],
  ])("lists %s", (_, main, expected) => {
    expect(around(GO, { files: { "/app/main.ts": main } })).toEqual(expected);
  });
});

describe("the middleware in front of a route", () => {
  const CATS = `
    @Controller("cats") export class Cats {
      @Get() list() {}
      @Post() add() {}
      @Get(":id") one() {}
      @Head("size") size() {}
    }
    @Controller("dogs") export class Dogs { @Get() dogs() {} }`;
  const wired = (chain: string): AcmeApp => ({
    files: {
      "/app/module.ts": `
        import { Verb } from "@acme/web";
        import helmet from "helmet";
        import { audit, Maintenance } from "./around";
        import { Cats, Dogs } from "./cats";
        export function wire(table: any) { ${chain} }`,
    },
  });
  /** The routes with a middleware in front of them, and which. */
  const inFrontOf = (chain: string) => {
    const byRoute = Object.entries(wrappersByRoute(CATS, wired(chain)));
    return byRoute.flatMap(([route, listed]) =>
      listed.length === 0 ? [] : [`${route}: ${listed.join(", ")}`],
    );
  };
  const on = (...routes: string[]) =>
    routes.map((route) => `${route}: Maintenance`);
  const EVERY_CAT = ["Cats.list", "Cats.add", "Cats.one", "Cats.size"];

  it.each([
    [
      "a controller",
      "table.apply(Maintenance).forRoutes(Dogs);",
      on("Dogs.dogs"),
    ],
    [
      "a path and what is under it",
      'table.apply(Maintenance).forRoutes("cats");',
      on(...EVERY_CAT),
    ],
    [
      "a path with a parameter",
      'table.apply(Maintenance).forRoutes("cats/:name");',
      on("Cats.one", "Cats.size"),
    ],
    [
      "a pattern, which may be any path",
      'table.apply(Maintenance).forRoutes("c*s");',
      on(...EVERY_CAT, "Dogs.dogs"),
    ],
    [
      "one path and verb",
      'table.apply(Maintenance).forRoutes({ path: "cats", method: Verb.GET });',
      on("Cats.list"),
    ],
    [
      "a HEAD route with what GET has",
      'table.apply(Maintenance).forRoutes({ path: "cats/size", method: Verb.GET });',
      on("Cats.one", "Cats.size"),
    ],
    [
      "one path with every verb",
      'table.apply(Maintenance).forRoutes({ path: "cats", method: Verb.ALL });',
      on("Cats.list", "Cats.add"),
    ],
    [
      "a path it can't read, which may be any",
      "table.apply(Maintenance).forRoutes(process.env.PATHS);",
      on(...EVERY_CAT, "Dogs.dogs"),
    ],
    [
      "all but the path left out",
      'table.apply(Maintenance).exclude("cats/:id").forRoutes(Cats);',
      on("Cats.list", "Cats.add"),
    ],
    [
      "all but the verb left out",
      'table.apply(Maintenance).exclude({ path: "cats", method: Verb.POST }).forRoutes(Cats);',
      on("Cats.list", "Cats.one", "Cats.size"),
    ],
    [
      "all but what is under a path",
      'table.apply(Maintenance).exclude("cats/*").forRoutes(Cats, Dogs);',
      on("Dogs.dogs"),
    ],
    [
      "every route when it can't read what is left out",
      "table.apply(Maintenance).exclude(process.env.OPEN).forRoutes(Dogs);",
      on("Dogs.dogs"),
    ],
    [
      "several, in order, with a package's the pack doesn't list",
      "table.apply(audit, helmet(), Maintenance).forRoutes(Dogs);",
      ["Dogs.dogs: middleware audit, middleware helmet, Maintenance"],
    ],
    [
      "a chain kept in a constant",
      "const chain = table.apply(Maintenance); chain.forRoutes(Dogs);",
      on("Dogs.dogs"),
    ],
  ])("covers %s", (_, chain, expected) => {
    expect(inFrontOf(chain)).toEqual(expected);
  });

  it.each([
    ["a path at the default version", "cats", ["Maintenance"], []],
    ["a path with its version", "v2/cats", [], ["Maintenance"]],
  ])("covers %s", (_, path, first, second) => {
    const app = wired(`table.apply(Maintenance).forRoutes("${path}");`);
    expect(
      wrappersByRoute(
        `@Controller("cats") export class Cats {
          @Get("a") first() {}
          @Get("b") @Version("2") second() {}
        }
        export class Dogs {}`,
        {
          files: {
            ...app.files,
            "/app/main.ts": BOOT(
              'app.useVersions({ type: 0, defaultVersion: "1" });',
            ),
          },
        },
      ),
    ).toEqual({ "Cats.first": first, "Cats.second": second });
  });

  it("may run on a route whose path it can't read", () => {
    expect(
      wrappersByRoute(
        "@Controller(process.env.PREFIX) export class Cats { @Get() go() {} } export class Dogs {}",
        wired('table.apply(Maintenance).exclude("cats").forRoutes("dogs");'),
      ),
    ).toEqual({ "Cats.go": ["Maintenance"] });
  });

  it.each([
    ["a function", "app.use(audit);", ["middleware audit"]],
    [
      "each call of a chain, on the server too",
      "app.server().use(audit).use(trace);",
      ["middleware audit", "middleware trace"],
    ],
    [
      "one for the whole path of the route",
      'app.setGlobalPrefix("api"); app.use("/api/cats", audit); app.use("/cats", trace);',
      ["middleware audit"],
    ],
    [
      "one for a path it can't read",
      "app.use(process.env.PATHS, audit);",
      ["middleware audit"],
    ],
    [
      "a package's, and nothing for an error handler",
      "app.use(onError, helmet());",
      ["middleware helmet"],
    ],
    [
      "nothing for a value that can't be a function",
      'app.use("/docs", 1); app.use(new Maintenance());',
      [],
    ],
  ])("lists %s that the application takes itself", (_, body, expected) => {
    expect(
      around("@Get() go() {}", { files: { "/app/main.ts": BOOT(body) } }),
    ).toEqual(expected);
  });

  it("runs what the application takes before what a module registers", () => {
    const app = wired("table.apply(audit).forRoutes(Dogs);");
    expect(
      wrappersByRoute(CATS, {
        files: {
          ...app.files,
          "/app/main.ts": BOOT("app.use(trace);"),
        },
      })["Dogs.dogs"],
    ).toEqual(["middleware trace", "middleware audit"]);
  });
});
