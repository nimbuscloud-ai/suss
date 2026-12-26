import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readWrapperMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const COMMON = `
  export declare enum RequestMethod { GET = 0, POST = 1, ALL = 5 }
  export declare function applyDecorators(...decorators: unknown[]): ClassDecorator & MethodDecorator;
  export declare function Module(options: object): ClassDecorator;
  export declare function Controller(path?: string | object): ClassDecorator;
  export declare function Get(path?: string): MethodDecorator;
  export declare function Post(path?: string): MethodDecorator;
  export declare function Head(path?: string): MethodDecorator;
  export declare function Version(version: string): MethodDecorator;
  export declare function UseGuards(...guards: unknown[]): MethodDecorator & ClassDecorator;
  export declare function UseInterceptors(...interceptors: unknown[]): MethodDecorator & ClassDecorator;
  export declare function UsePipes(...pipes: unknown[]): MethodDecorator & ClassDecorator;
  export declare function UseFilters(...filters: unknown[]): MethodDecorator & ClassDecorator;
  export declare function Catch(...classes: unknown[]): ClassDecorator;
  export declare function Param(name?: unknown, ...pipes: unknown[]): ParameterDecorator;
  export declare function Body(name?: unknown, ...pipes: unknown[]): ParameterDecorator;
  export declare function Req(): ParameterDecorator;
  export declare function createParamDecorator(factory: unknown): (...args: unknown[]) => ParameterDecorator;
  export declare class ParseIntPipe { constructor(options?: object); }
  export interface INestApplication { use(...args: unknown[]): this; }
  export declare class HttpException extends Error { constructor(body: unknown, status: number); }
  export declare class NotFoundException extends HttpException { constructor(message?: string); }
`;

const CORE = `
  export declare const APP_GUARD: string;
  export declare const APP_FILTER: string;
  export declare const APP_PIPE: string;
  export declare const APP_INTERCEPTOR: string;
  export declare class NestFactory {
    static create(module: unknown): Promise<any>;
    static createMicroservice(module: unknown): Promise<any>;
  }
`;

const AROUND = `
  import { applyDecorators, Catch, createParamDecorator, HttpException, Param, ParseIntPipe, UseGuards } from "@nestjs/common";
  export class RolesGuard { constructor(role?: string) {} canActivate() { return false; } }
  export class TokenGuard { canActivate() { return true; } }
  export class SlowInterceptor { intercept(context: unknown, next: any) { return next.handle(); } }
  export class TrimPipe { transform(value: string) { return value.trim(); } }
  @Catch(HttpException)
  export class HttpFilter { catch(error: unknown) {} }
  @Catch()
  export class AnyFilter { catch(error: unknown) {} }
  export class Maintenance { use(req: unknown, res: unknown, next: () => void) { next(); } }
  export function audit(req: unknown, res: unknown, next: () => void) { next(); }
  export const Admin = () => applyDecorators(UseGuards(new RolesGuard("admin")));
  export const User = createParamDecorator(() => ({}));
  export const Id = () => Param("id", TrimPipe);
  export class IdPipe extends ParseIntPipe {}
  @UseGuards(TokenGuard)
  export abstract class SignedIn {}
`;

const IMPORTS = `
  import {
    Body, Controller, Get, Head, NotFoundException, Param, ParseIntPipe, Post, Req,
    RequestMethod, UseFilters, UseGuards, UseInterceptors, UsePipes, Version,
  } from "@nestjs/common";
  import { SessionGuard } from "nest-sessions";
  import {
    Admin, AnyFilter, HttpFilter, Id, IdPipe, RolesGuard, SignedIn, SlowInterceptor, TokenGuard, TrimPipe, User,
  } from "./around";
`;

const MAIN = `
  import { NestFactory } from "@nestjs/core";
  import { AppModule } from "./app.module";
  async function bootstrap() {
    const app = await NestFactory.create(AppModule);
    BODY
    await app.listen(3000);
  }
  bootstrap();
`;

interface App {
  /** Files beside the ones every app here has, by name. */
  files?: Record<string, string>;
  installed?: boolean;
}

async function summariesOf(controller: string, app: App = {}) {
  const project = createTestProject();
  if (app.installed !== false) {
    project.createSourceFile("/node_modules/@nestjs/common/index.d.ts", COMMON);
    project.createSourceFile("/node_modules/@nestjs/core/index.d.ts", CORE);
  }
  const files = {
    "around.ts": AROUND,
    "cats.controller.ts": `${IMPORTS}\n${controller}`,
    ...app.files,
  };
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(`/app/${name}`, text);
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [nestjsRestFramework()],
    includeReachable: false,
  }).extractAll();
  return summaries.filter((one) => one.kind === "handler");
}

const KINDS =
  /^The (guard|interceptor|pipe|exception filter|middleware) (.+?) runs /;

/** What the gaps on a route say runs around it, in order. */
function gapsOn(route: BehavioralSummary): string[] {
  return route.gaps.flatMap(({ description }) => {
    const said = KINDS.exec(description);
    return said === null ? [] : [`${said[1]} ${said[2]}`];
  });
}

/** What runs around each route, in order: a guard by the method suss reads, and any other by its gap. */
async function aroundEach(controller: string, app: App = {}) {
  const routes = await summariesOf(controller, app);
  return Object.fromEntries(
    routes.map((route) => {
      const gaps = gapsOn(route);
      const applied = readWrapperMetadata(route)?.applied ?? [];
      return [
        route.identity.name.replace("CatsController.", ""),
        applied
          .filter(({ library }) => library === undefined)
          .map(({ name }) => {
            const [read, guard] = /^(\w+)\.canActivate$/.exec(name) ?? [];
            return read === undefined
              ? (gaps.find((gap) => gap.endsWith(` ${name}`)) ?? name)
              : `guard ${guard}`;
          }),
      ];
    }),
  );
}

/** The same for a class with one route, whose members these are. */
async function around(members: string, app: App = {}): Promise<string[]> {
  const byRoute = await aroundEach(
    `@Controller("cats") export class CatsController { ${members} }`,
    app,
  );
  return byRoute.go ?? [];
}

describe("what runs around a NestJS route, listed by a decorator", () => {
  it.each([
    [
      "a guard's class",
      "@Get() @UseGuards(RolesGuard) go() {}",
      ["guard RolesGuard"],
    ],
    [
      "one the code makes",
      '@Get() @UseGuards(new RolesGuard("admin")) go() {}',
      ["guard RolesGuard"],
    ],
    [
      "several, in order",
      "@Get() @UseGuards(TokenGuard, RolesGuard) go() {}",
      ["guard TokenGuard", "guard RolesGuard"],
    ],
    [
      "a list spread into the call",
      "@Get() @UseGuards(...[TokenGuard, RolesGuard]) go() {}",
      ["guard TokenGuard", "guard RolesGuard"],
    ],
    [
      "one written in place",
      "@Get() @UseGuards({ canActivate: () => false }) go() {}",
      [expect.stringMatching(/^guard on line \d+$/)],
    ],
    [
      "a library's",
      '@Get() @UseGuards(SessionGuard("web")) go() {}',
      ["guard SessionGuard"],
    ],
    [
      "one a project decorator lists",
      "@Get() @Admin() go() {}",
      ["guard RolesGuard"],
    ],
    [
      "an interceptor",
      "@Get() @UseInterceptors(SlowInterceptor) go() {}",
      ["interceptor SlowInterceptor"],
    ],
    [
      "a filter",
      "@Get() @UseFilters(HttpFilter) go() {}",
      ["exception filter HttpFilter"],
    ],
    [
      "the filter nearest the handler first",
      "@Get() @UseFilters(AnyFilter, HttpFilter) go() {}",
      ["exception filter HttpFilter", "exception filter AnyFilter"],
    ],
    [
      "each kind in the order it runs",
      "@Post() @UseFilters(HttpFilter) @UsePipes(TrimPipe) @UseInterceptors(SlowInterceptor) @UseGuards(RolesGuard) go(@Body() cat: string) {}",
      [
        "guard RolesGuard",
        "interceptor SlowInterceptor",
        "pipe TrimPipe",
        "exception filter HttpFilter",
      ],
    ],
    ["nothing for a route without any", "@Get() go() {}", []],
  ])("lists %s", async (_, members, expected) => {
    expect(await around(members)).toEqual(expected);
  });

  it("lists the class's before the method's, and those of the class it extends before both", async () => {
    const found = await aroundEach(`
      @Controller("cats")
      @UseGuards(RolesGuard)
      export class CatsController extends SignedIn {
        @Get() list() {}
        @Get(":id") @UseGuards(SessionGuard("web")) one() {}
      }`);
    expect(found).toEqual({
      list: ["guard TokenGuard", "guard RolesGuard"],
      one: ["guard TokenGuard", "guard RolesGuard", "guard SessionGuard"],
    });
  });

  it("lists them on a route whose path it can't read", async () => {
    const [route] = await summariesOf(
      '@Controller(process.env.PREFIX) export class CatsController { @Get() @UseGuards(SessionGuard("web")) go() {} }',
    );
    expect(route?.gaps.map((gap) => gap.description).join("\n")).toContain(
      "The guard SessionGuard runs before this route's handler and may respond first",
    );
  });

  it("reads them when the library isn't installed", async () => {
    expect(
      await around(
        "@Get() @UseGuards(RolesGuard) go(@Param('id', TrimPipe) id: string) {}",
        {
          installed: false,
        },
      ),
    ).toEqual(["guard RolesGuard", "pipe TrimPipe"]);
  });
});

describe("the pipes of a NestJS route", () => {
  it.each([
    [
      "one on a parameter",
      '@Get(":id") go(@Param("id", TrimPipe) id: string) {}',
      ["pipe TrimPipe"],
    ],
    [
      "one the code makes",
      '@Get(":id") go(@Param("id", new TrimPipe()) id: string) {}',
      ["pipe TrimPipe"],
    ],
    [
      "a class that extends one of the library's",
      '@Get(":id") go(@Param("id", IdPipe) id: number) {}',
      ["pipe IdPipe"],
    ],
    [
      "none for the library's own",
      '@Get(":id") go(@Param("id", ParseIntPipe) id: number) {}',
      [],
    ],
    [
      "one in place of the parameter's name",
      "@Post() go(@Body(TrimPipe) cat: string) {}",
      ["pipe TrimPipe"],
    ],
    [
      "one a project's parameter decorator lists",
      '@Get(":id") go(@Id() id: string) {}',
      ["pipe TrimPipe"],
    ],
    [
      "none for the parameter's name",
      '@Get(":id") go(@Param("id") id: string) {}',
      [],
    ],
    [
      "the method's when a parameter takes one",
      "@Post() @UsePipes(TrimPipe) go(@Body() cat: string) {}",
      ["pipe TrimPipe"],
    ],
    [
      "the method's for a project's own parameter decorator",
      "@Get() @UsePipes(TrimPipe) go(@User() user: object) {}",
      ["pipe TrimPipe"],
    ],
    [
      "none on a handler with no parameter",
      "@Get() @UsePipes(TrimPipe) go() {}",
      [],
    ],
    [
      "none on a handler that takes only the request",
      "@Get() @UsePipes(TrimPipe) go(@Req() req: object) {}",
      [],
    ],
  ])("lists %s", async (_, members, expected) => {
    expect(await around(members)).toEqual(expected);
  });
});

describe("what a NestJS application puts around every route", () => {
  const GO = "@Get() @UseGuards(RolesGuard) go() { return 1; }";
  const inMain = (body: string): App => ({
    files: {
      "main.ts": `import { TokenGuard, AnyFilter, SlowInterceptor, TrimPipe } from "./around";\n${MAIN.replace("BODY", body)}`,
      "app.module.ts": `import { CatsController } from "./cats.controller"; export class AppModule {}`,
    },
  });
  const inModule = (providers: string): App => ({
    files: {
      "main.ts": MAIN.replace("BODY", ""),
      "app.module.ts": `
        import { Module } from "@nestjs/common";
        import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
        import { SessionGuard } from "nest-sessions";
        import { AnyFilter, SlowInterceptor, TokenGuard } from "./around";
        import { CatsController } from "./cats.controller";
        @Module({ controllers: [CatsController], providers: [${providers}] })
        export class AppModule {}`,
    },
  });

  it.each([
    [
      "useGlobalGuards",
      inMain("app.useGlobalGuards(new TokenGuard());"),
      ["guard TokenGuard", "guard RolesGuard"],
    ],
    [
      "one the application built",
      inMain("app.useGlobalGuards(app.get(TokenGuard));"),
      ["guard TokenGuard", "guard RolesGuard"],
    ],
    [
      "useGlobalInterceptors",
      inMain("app.useGlobalInterceptors(new SlowInterceptor());"),
      ["guard RolesGuard", "interceptor SlowInterceptor"],
    ],
    [
      "useGlobalFilters",
      inMain("app.useGlobalFilters(new AnyFilter());"),
      ["guard RolesGuard", "exception filter AnyFilter"],
    ],
    [
      "nothing for useGlobalPipes on a route with no parameter",
      inMain("app.useGlobalPipes(new TrimPipe());"),
      ["guard RolesGuard"],
    ],
    [
      "nothing a microservice is given",
      inMain(
        "const other = await NestFactory.createMicroservice(AppModule); other.useGlobalGuards(new TokenGuard()); app.connectMicroservice({}).useGlobalGuards(new TokenGuard());",
      ),
      ["guard RolesGuard"],
    ],
    [
      "APP_GUARD with a class",
      inModule("{ provide: APP_GUARD, useClass: TokenGuard }"),
      ["guard TokenGuard", "guard RolesGuard"],
    ],
    [
      "APP_GUARD with a library's class",
      inModule("{ provide: APP_GUARD, useClass: SessionGuard }"),
      ["guard SessionGuard", "guard RolesGuard"],
    ],
    [
      "APP_GUARD with a factory",
      inModule("{ provide: APP_GUARD, useFactory: () => new TokenGuard() }"),
      ["guard TokenGuard", "guard RolesGuard"],
    ],
    [
      "APP_FILTER and APP_INTERCEPTOR",
      inModule(
        "{ provide: APP_FILTER, useClass: AnyFilter }, { provide: APP_INTERCEPTOR, useExisting: SlowInterceptor }",
      ),
      [
        "guard RolesGuard",
        "interceptor SlowInterceptor",
        "exception filter AnyFilter",
      ],
    ],
    [
      "nothing for another provider",
      inModule('{ provide: "GUARD", useClass: TokenGuard }'),
      ["guard RolesGuard"],
    ],
  ])("lists %s", async (_, app, expected) => {
    expect(await around(GO, app)).toEqual(expected);
  });

  it("leaves out what a test registers", async () => {
    expect(
      await around(GO, {
        files: {
          "cats.test.ts": `import { NestFactory } from "@nestjs/core"; import { TokenGuard } from "./around";
            const app = await NestFactory.create({}); app.useGlobalGuards(new TokenGuard());`,
        },
      }),
    ).toEqual(["guard RolesGuard"]);
  });

  it("keeps each application's own to the controllers it imports", async () => {
    const bootstrap = (module: string, guard: string) => `
      import { NestFactory } from "@nestjs/core";
      import { ${guard} } from "./around";
      import { ${module} } from "./${module}";
      async function start() { const app = await NestFactory.create(${module}); app.useGlobalGuards(new ${guard}()); }
      start();`;
    expect(
      await around("@Get() go() {}", {
        files: {
          "web.ts": bootstrap("Web", "TokenGuard"),
          "admin.ts": bootstrap("Back", "RolesGuard"),
          "Web.ts": `import { CatsController } from "./cats.controller"; export class Web { c = CatsController; }`,
          "Back.ts": "export class Back {}",
        },
      }),
    ).toEqual(["guard TokenGuard"]);
  });
});

describe("the middleware in front of a NestJS route", () => {
  const module = (chain: string): App => ({
    files: {
      "app.module.ts": `
        import { MiddlewareConsumer, Module, RequestMethod } from "@nestjs/common";
        import helmet from "helmet";
        import { audit, Maintenance } from "./around";
        import { CatsController } from "./cats.controller";
        import { DogsController } from "./dogs.controller";
        @Module({ controllers: [CatsController, DogsController] })
        export class AppModule {
          configure(consumer: MiddlewareConsumer) { ${chain} }
        }`,
      "dogs.controller.ts": `
        import { Controller, Get } from "@nestjs/common";
        @Controller("dogs") export class DogsController { @Get() dogs() {} }`,
    },
  });
  const ROUTES = `
    @Controller("cats")
    export class CatsController {
      @Get() list() {}
      @Post() add() {}
      @Get(":id") one() {}
      @Get(":id/toys") toys() {}
    }`;
  const everyRoute = (listed: string[]) => ({
    list: listed,
    add: listed,
    one: listed,
    toys: listed,
  });
  const M = ["middleware Maintenance"];

  it.each([
    [
      "a controller",
      "consumer.apply(Maintenance).forRoutes(CatsController);",
      { ...everyRoute(M), "DogsController.dogs": [] },
    ],
    [
      "another controller",
      "consumer.apply(Maintenance).forRoutes(DogsController);",
      { ...everyRoute([]), "DogsController.dogs": M },
    ],
    [
      "a path and what is under it",
      'consumer.apply(Maintenance).forRoutes("cats");',
      { ...everyRoute(M), "DogsController.dogs": [] },
    ],
    [
      "a path with a parameter",
      'consumer.apply(Maintenance).forRoutes("cats/:name");',
      { ...everyRoute(M), list: [], add: [], "DogsController.dogs": [] },
    ],
    [
      "every path",
      'consumer.apply(Maintenance).forRoutes("*");',
      { ...everyRoute(M), "DogsController.dogs": M },
    ],
    [
      "every path as version 11 writes it",
      'consumer.apply(Maintenance).forRoutes("{*splat}");',
      { ...everyRoute(M), "DogsController.dogs": M },
    ],
    [
      "one path and method",
      'consumer.apply(Maintenance).forRoutes({ path: "cats", method: RequestMethod.GET });',
      { ...everyRoute([]), list: M, "DogsController.dogs": [] },
    ],
    [
      "one path with every method",
      'consumer.apply(Maintenance).forRoutes({ path: "cats", method: RequestMethod.ALL });',
      { ...everyRoute([]), list: M, add: M, "DogsController.dogs": [] },
    ],
    [
      "a path it can't read",
      "consumer.apply(Maintenance).forRoutes(process.env.GUARDED);",
      { ...everyRoute(M), "DogsController.dogs": M },
    ],
    [
      "all but a path left out",
      'consumer.apply(Maintenance).exclude("cats/:id").forRoutes(CatsController);',
      { ...everyRoute(M), one: [], "DogsController.dogs": [] },
    ],
    [
      "all but one method left out",
      'consumer.apply(Maintenance).exclude({ path: "cats", method: RequestMethod.POST }).forRoutes(CatsController);',
      { ...everyRoute(M), add: [], "DogsController.dogs": [] },
    ],
    [
      "everything when what is left out covers part of a route",
      'consumer.apply(Maintenance).exclude("cats/7").forRoutes(CatsController);',
      { ...everyRoute(M), "DogsController.dogs": [] },
    ],
    [
      "everything when what is left out doesn't read",
      "consumer.apply(Maintenance).exclude(process.env.OPEN).forRoutes(CatsController);",
      { ...everyRoute(M), "DogsController.dogs": [] },
    ],
    [
      "several, in order",
      "consumer.apply(audit, Maintenance).forRoutes(CatsController);",
      { ...everyRoute(["middleware audit", ...M]), "DogsController.dogs": [] },
    ],
    [
      "each of two chains",
      'consumer.apply(audit).forRoutes("dogs").apply(Maintenance).forRoutes(CatsController);',
      { ...everyRoute(M), "DogsController.dogs": ["middleware audit"] },
    ],
    [
      "a route both chains cover, in order",
      "consumer.apply(audit).forRoutes(DogsController).apply(Maintenance).forRoutes(DogsController);",
      { ...everyRoute([]), "DogsController.dogs": ["middleware audit", ...M] },
    ],
    [
      "a chain kept in a variable",
      'const chain = consumer.apply(Maintenance); chain.forRoutes("dogs");',
      { ...everyRoute([]), "DogsController.dogs": M },
    ],
    [
      "a package's as nothing",
      "consumer.apply(helmet()).forRoutes(CatsController);",
      { ...everyRoute([]), "DogsController.dogs": [] },
    ],
  ])("covers %s", async (_, chain, expected) => {
    expect(await aroundEach(ROUTES, module(chain))).toEqual(expected);
  });

  it.each([
    ["a path at the default version", "cats", M, []],
    ["a path with the version in it", "v2/cats", [], M],
    ["every path", "*", M, M],
  ])("covers %s", async (_, covered, first, second) => {
    const app = module(`consumer.apply(Maintenance).forRoutes("${covered}");`);
    const main = MAIN.replace(
      "BODY",
      'app.enableVersioning({ type: 0, defaultVersion: "1" });',
    );
    const byRoute = await aroundEach(
      `@Controller("cats") export class CatsController {
        @Get("a") first() {}
        @Get("b") @Version("2") second() {}
      }`,
      { files: { ...app.files, "main.ts": main } },
    );
    expect([byRoute.first, byRoute.second]).toEqual([first, second]);
  });

  it("covers the version an object gives", async () => {
    const app = module(
      'consumer.apply(Maintenance).forRoutes({ path: "cats/b", method: RequestMethod.GET, version: "2" });',
    );
    const byRoute = await aroundEach(
      `@Controller("cats") export class CatsController { @Get("b") @Version("2") go() {} }`,
      {
        files: {
          ...app.files,
          "main.ts": MAIN.replace("BODY", "app.enableVersioning();"),
        },
      },
    );
    expect(byRoute.go).toEqual(M);
  });
});

describe("the middleware a NestJS application takes itself", () => {
  const started = (body: string, files: Record<string, string> = {}): App => ({
    files: {
      "main.ts": `
        import helmet from "helmet";
        import { json } from "express";
        import rateLimit from "express-rate-limit";
        import guard from "a-guard";
        import { requireLogin, requireRole, onError, limiter } from "./login";
        import { audit } from "./around";
        ${MAIN.replace("BODY", body)}`,
      "login.ts": `
        import rateLimit from "express-rate-limit";
        export function requireLogin(req: any, res: any, next: () => void) {
          if (!req.headers.authorization) { return res.status(401).end(); }
          next();
        }
        export const requireRole = (role: string) => (req: any, res: any, next: () => void) => next();
        export function onError(err: unknown, req: any, res: any, next: () => void) { res.status(500).end(); }
        export const limiter = rateLimit({ max: 10 });`,
      "app.module.ts": `
        import { MiddlewareConsumer, Module } from "@nestjs/common";
        import { Maintenance } from "./around";
        import { CatsController } from "./cats.controller";
        @Module({ controllers: [CatsController] })
        export class AppModule {
          configure(consumer: MiddlewareConsumer) { consumer.apply(Maintenance).forRoutes("*"); }
        }`,
      ...files,
    },
  });
  /** The same, with the application passed to what a second file declares. */
  const calling = (body: string, setup: string): App =>
    started(body, {
      "setup.ts": `
        import type { INestApplication } from "@nestjs/common";
        import type { NestExpressApplication } from "@nestjs/platform-express";
        import { requireLogin } from "./login";
        ${setup}`,
    });
  const LOGIN = "middleware requireLogin";

  it.each([
    ["a function", "app.use(requireLogin);", [LOGIN]],
    [
      "a function written in the call",
      "app.use((req: any, res: any, next: () => void) => next());",
      [expect.stringMatching(/^middleware on line \d+$/)],
    ],
    [
      "one a function of the project makes",
      'app.use(requireRole("admin"));',
      ["middleware requireRole"],
    ],
    [
      "several, in order",
      "app.use(requireLogin, audit);",
      [LOGIN, "middleware audit"],
    ],
    ["a list", "app.use([requireLogin, audit]);", [LOGIN, "middleware audit"]],
    [
      "each call of a chain",
      "app.use(requireLogin).use(audit);",
      [LOGIN, "middleware audit"],
    ],
    [
      "what the server under the application takes",
      "const server = app.getHttpAdapter().getInstance(); server.use(requireLogin);",
      [LOGIN],
    ],
    [
      "one for the route's path below the prefix",
      'app.setGlobalPrefix("api"); app.use("/api/cats", requireLogin);',
      [LOGIN],
    ],
    [
      "nothing for the path without the prefix",
      'app.setGlobalPrefix("api"); app.use("/cats", requireLogin);',
      [],
    ],
    [
      "one for several paths",
      'app.use(["/dogs", "/cats"], requireLogin);',
      [LOGIN],
    ],
    ["nothing for another path", 'app.use("/dogs", requireLogin);', []],
    [
      "one for a path it can't read",
      "app.use(process.env.GUARDED, requireLogin);",
      [LOGIN],
    ],
    ["one for a pattern", "app.use(/^\\/cats/, requireLogin);", [LOGIN]],
    ["nothing for a package's", "app.use(helmet());", []],
    [
      "nothing for a package's kept in a constant",
      "app.use(limiter); const own = rateLimit({}); app.use(own);",
      [],
    ],
    [
      "the project's own beside a package's",
      'app.use(helmet(), requireLogin); app.use("/cats", json(), audit);',
      [LOGIN, "middleware audit"],
    ],
    ["nothing for an error handler", "app.use(onError);", []],
    [
      "nothing for what something else takes",
      "const other: any = {}; other.use(requireLogin);",
      [],
    ],
  ])("lists %s", async (_, body, expected) => {
    expect(await around("@Get() go() {}", started(body))).toEqual([
      ...expected,
      "middleware Maintenance",
    ]);
  });

  it.each([
    [
      "a function the application is passed to",
      "configure(app);",
      "export function configure(app: INestApplication) { app.use(requireLogin); }",
    ],
    [
      "a function a test passes its own application to",
      "configure(app);",
      `export function configure(app: NestExpressApplication) { app.use(requireLogin); }
       export function forTests(module: any) { configure(module.createNestApplication()); }`,
    ],
    [
      "a class that keeps the application",
      "new Setup(app).run();",
      `export class Setup {
         constructor(private readonly app: INestApplication) {}
         run() { this.app.use(requireLogin); }
       }`,
    ],
    [
      "an application that may be missing",
      "configure(app);",
      "export function configure(app?: INestApplication | null) { app?.use(requireLogin); }",
    ],
    [
      "a type of the project's own for it",
      "configure(app);",
      `interface Api extends INestApplication { started: boolean }
       type Server = Api;
       export function configure(app: Server) { app.use(requireLogin); }`,
    ],
    [
      "a type parameter",
      "configure(app);",
      "export function configure<T extends INestApplication>(app: T): T { app.use(requireLogin); return app; }",
    ],
  ])("follows %s", async (_, body, setup) => {
    expect(await around("@Get() go() {}", calling(body, setup))).toEqual([
      LOGIN,
      "middleware Maintenance",
    ]);
  });

  it("follows one when the library isn't installed", async () => {
    const app = calling(
      "configure(app);",
      "export function configure(app: INestApplication | undefined) { app?.use(requireLogin); }",
    );
    expect(
      await around("@Get() go() {}", { ...app, installed: false }),
    ).toEqual([LOGIN, "middleware Maintenance"]);
  });

  /** What the route sends and what it says it's missing, with this in front of it. */
  const behind = async (body: string) => {
    const [route] = await summariesOf(
      '@Controller("cats") export class CatsController { @Get() go() { return []; } }',
      started(body, {
        "app.module.ts": `
          import { Module } from "@nestjs/common";
          import { CatsController } from "./cats.controller";
          @Module({ controllers: [CatsController] })
          export class AppModule {}`,
      }),
    );
    return {
      statuses: route?.transitions.map(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? output.statusCode.value
          : null,
      ),
      gaps: route === undefined ? [] : gapsOn(route),
    };
  };

  it("has what a package's middleware sends, and nothing for one that lets every request through", async () => {
    expect(
      await behind("app.use(helmet(), limiter); app.use(json());"),
    ).toEqual({ statuses: [429, 200], gaps: [] });
  });

  it("says that a package's middleware may respond when no list has it", async () => {
    expect(await behind("app.use(guard());")).toEqual({
      statuses: [200],
      gaps: ["middleware guard"],
    });
  });
});

describe("the references a NestJS route has to what runs around it", () => {
  it("says which file each is in, and what a filter catches", async () => {
    const [route] = await summariesOf(`
      @Controller("cats")
      export class CatsController {
        @Get()
        @UseGuards(RolesGuard, SessionGuard("web"))
        @UseFilters(HttpFilter)
        go() { throw new NotFoundException(); }
      }`);
    expect(route?.metadata?.wrappers).toMatchObject({
      applied: [
        {
          file: expect.stringContaining("around.ts"),
          name: "RolesGuard.canActivate",
        },
        { file: "nest-sessions", name: "guard SessionGuard" },
        {
          file: expect.stringContaining("around.ts"),
          name: "HttpFilter",
          onThrow: true,
          catches: ["@nestjs/common.HttpException"],
        },
      ],
    });
  });

  it("lowers the confidence in a status a filter suss didn't read may replace", async () => {
    const thrown = async (decorators: string) => {
      const [route] = await summariesOf(
        `@Controller("cats") export class CatsController { @Get() ${decorators} go() { throw new NotFoundException(); } }`,
      );
      return route?.transitions[0];
    };
    const kept = await thrown("");
    const doubted = await thrown("@UseFilters(HttpFilter)");
    expect(kept?.confidence?.level ?? "high").not.toBe("low");
    expect(doubted?.confidence?.level).toBe("low");
    expect(doubted?.output).toEqual(kept?.output);
  });
});
