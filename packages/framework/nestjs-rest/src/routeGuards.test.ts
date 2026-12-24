/**
 * What a route sends because of the guards in front of it. The statuses
 * come from routes like these in running apps, on NestJS 10.4.22, 11.2.15
 * and 12.7.6, with `@nestjs/passport` 10.0.3, 11.0.5 and 12.0.3 and
 * `@nestjs/throttler` 5.2.0, 6.4.0 and 6.8.0.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readWrapperMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";

const IMPORTS = `
  import {
    applyDecorators, CanActivate, Catch, Controller, createParamDecorator, ExecutionContext, ForbiddenException, Get,
    HttpException, Injectable, mixin, SetMetadata, UnauthorizedException, UseFilters, UseGuards,
  } from "@nestjs/common";
  import { Reflector } from "@nestjs/core";
  import { JwtService } from "@nestjs/jwt";
  import { AuthGuard } from "@nestjs/passport";
  import { SkipThrottle, ThrottlerGuard } from "@nestjs/throttler";
  import { firstValueFrom, from, map, of } from "rxjs";
  import { Sessions } from "./sessions";
`;

const SESSIONS = `
  import { UnauthorizedException } from "@nestjs/common";
  export class Sessions {
    allows(user: string): boolean { return user === "admin"; }
    require(user: string) { if (!user) { throw new UnauthorizedException(); } }
    open(): boolean { return true; }
    refuse(): never { throw new UnauthorizedException("no"); }
  }
`;

/** The library's own types, for a test where it matters which class extends which. */
const EXCEPTIONS = `
  export declare function Catch(...classes: unknown[]): ClassDecorator;
  export declare function Controller(path?: string): ClassDecorator;
  export declare function Get(path?: string): MethodDecorator;
  export declare function Injectable(): ClassDecorator;
  export declare function UseFilters(...filters: unknown[]): MethodDecorator & ClassDecorator;
  export declare function UseGuards(...guards: unknown[]): MethodDecorator & ClassDecorator;
  export declare class HttpException extends Error { constructor(body: unknown, status: number); }
  export declare class ForbiddenException extends HttpException { constructor(message?: string); }
  export declare class UnauthorizedException extends HttpException { constructor(message?: string); }
`;

/** Enough of a request for a guard to look at. */
const USER = "context.switchToHttp().getRequest().headers.user";

interface App {
  /** The code above the controller, such as the guards. */
  before?: string;
  onClass?: string;
  files?: Record<string, string>;
  dependencies?: Record<string, string>;
}

async function summariesOf(
  decorators: string,
  { before = "", onClass = "", files = {}, dependencies = {} }: App = {},
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  const app: Record<string, string> = {
    "sessions.ts": SESSIONS,
    "cats.controller.ts": `${IMPORTS}
      ${before}
      ${onClass}
      @Controller("cats") export class CatsController { @Get() ${decorators} go() { return 1; } }`,
    ...files,
  };
  for (const [name, text] of Object.entries(app)) {
    project.createSourceFile(`/app/${name}`, text);
  }
  project
    .getFileSystem()
    .writeFileSync("/app/package.json", JSON.stringify({ dependencies }));
  return createTypeScriptAdapter({
    project,
    frameworks: [nestjsRestFramework()],
  }).extractAll();
}

function sentAs({ output, confidence }: Transition): string {
  const maybe = confidence?.level === "low" ? " maybe" : "";
  if (output.type === "throw") {
    return `throw ${output.exceptionType}${maybe}`;
  }
  return output.type === "response" && output.statusCode?.type === "literal"
    ? `${output.statusCode.value}${maybe}`
    : output.type;
}

/** What the class's one route sends because of what runs around it, and why it may send more. */
async function sentAround(
  decorators: string,
  app?: App,
): Promise<{ sent: string[]; gaps: string[] }> {
  const summaries = await summariesOf(decorators, app);
  const route = summaries.find((one) => one.kind === "handler");
  return {
    sent: (route?.transitions ?? [])
      .filter((one) => readWrapperMetadata(one)?.from !== undefined)
      .map(sentAs),
    gaps: (route?.gaps ?? []).map((gap) => gap.description),
  };
}

const guard = (canActivate: string, members = ""): App => ({
  before: `@Injectable() export class CatGuard implements CanActivate {
    ${members}
    ${canActivate}
  }`,
});

const returning = (value: string, members?: string): App =>
  guard(`canActivate(context: ExecutionContext) { return ${value}; }`, members);

const SESSIONS_GIVEN = "constructor(private readonly sessions: Sessions) {}";

describe("what a guard of the project's sends by what it returns", () => {
  it.each<[string, string, string[]]>([
    ["false", "false", ["403"]],
    ["true", "true", []],
    ["a test on the request", `${USER} === "admin"`, ["403"]],
    ["a value from the request", USER, ["403"]],
    ["a value from the request as a boolean", `!!${USER}`, ["403"]],
    ["Boolean(value)", `Boolean(${USER})`, ["403"]],
    ["a test method", `["admin"].includes(${USER})`, ["403"]],
    ["a method of the request", `${USER}.startsWith("a")`, ["403"]],
    ["either of two tests", `${USER} === "a" || ${USER} === "b"`, ["403"]],
    ["a test or true", `${USER} === "a" || true`, []],
    ["a test and false", `${USER} === "a" && false`, ["403"]],
    ["one of two values", `${USER} ? true : false`, ["403"]],
    ["one of two that are both true", `${USER} ? true : 1`, []],
    ["a promise of false", "Promise.resolve(false)", ["403"]],
    ["a promise of true", "Promise.resolve(true)", []],
    ["a promise of nothing", "Promise.resolve()", ["403"]],
    ["an observable of false", "of(false)", ["403"]],
    ["an observable of true", "of(true)", []],
    ["an observable whose last value is true", "of(false, true)", []],
    [
      "a value a package gives",
      `from([${USER}]).pipe(map(Boolean))`,
      ["403 maybe"],
    ],
    ["a value the application has", "this.open", ["403 maybe"]],
  ])("%s", async (_, value, sent) => {
    const app = returning(value, "open: any;");
    expect(await sentAround("@UseGuards(CatGuard)", app)).toEqual({
      sent,
      gaps: [],
    });
  });

  it.each<[string, string, string[]]>([
    ["a name that is false", "const ok = false; return ok;", ["403"]],
    [
      "a flag it sets on the way",
      `let ok = false; if (${USER}) { ok = true; } return ok;`,
      ["403"],
    ],
    [
      "true on every path but one",
      `if (${USER}) { return true; } return false;`,
      ["403"],
    ],
    ["nothing on one path", `if (${USER}) { return true; }`, ["403"]],
    ["a bare return", `if (!${USER}) { return; } return true;`, ["403"]],
    [
      "an awaited value",
      "const ok = await Promise.resolve(false); return ok;",
      ["403"],
    ],
    [
      "one case of a switch",
      `switch (${USER}) { case "admin": return true; default: return false; }`,
      ["403"],
    ],
  ])("%s", async (_, body, sent) => {
    const app = guard(
      `async canActivate(context: ExecutionContext) { ${body} }`,
    );
    expect(await sentAround("@UseGuards(CatGuard)", app)).toEqual({
      sent,
      gaps: [],
    });
  });

  it("says why it can't tell what a value comes to", async () => {
    const [summary] = (
      await summariesOf(
        "@UseGuards(CatGuard)",
        returning("this.open", "open: any;"),
      )
    ).filter((one) => one.kind === "handler");
    expect(
      summary?.transitions.flatMap(({ confidence }) => confidence?.reason),
    ).toContain("suss couldn't tell whether `this.open` can be false");
  });

  it.each<[string, string, string]>([
    ["true", "return on;", "FlagGuard(true)"],
    [
      "a value from the environment",
      "return on;",
      'FlagGuard(process.env.CATS === "on")',
    ],
    ["true, read in a helper", "return (() => on)();", "FlagGuard(true)"],
    ["true, handed to a helper", "return same(on);", "FlagGuard(true)"],
    ["true in an object", "return on.cats;", "FlagGuard({ cats: true })"],
  ])("can't tell for a guard made with %s", async (_, canActivate, listed) => {
    const before = `const same = (value: any) => value;
        const FlagGuard = (on: any) => {
          class FlagGuardMixin implements CanActivate { canActivate(context: ExecutionContext) { ${canActivate} } }
          return mixin(FlagGuardMixin);
        };`;
    expect(await sentAround(`@UseGuards(${listed})`, { before })).toEqual({
      sent: ["403 maybe"],
      gaps: [],
    });
  });

  it.each([
    ["a user", "user: any", "user?.admin"],
    ["a user it takes apart", "{ admin }: any", "admin"],
    ["a user without the field", "{ admin = false }: any", "admin"],
  ])("follows the request to a helper given %s", async (_, given, returned) => {
    const app = guard(
      `canActivate(context: ExecutionContext) { return this.may(this.userOf(context)); }
       private userOf(context: ExecutionContext) { return context.switchToHttp().getRequest().user; }
       private may(${given}) { return ${returned}; }`,
    );
    expect(await sentAround("@UseGuards(CatGuard)", app)).toEqual({
      sent: ["403"],
      gaps: [],
    });
  });
});

describe("what a guard of the project's throws", () => {
  it.each<[string, App, string[]]>([
    [
      "an exception of its own",
      guard(
        `canActivate(context: ExecutionContext) { if (!${USER}) { throw new UnauthorizedException(); } return true; }`,
      ),
      ["401"],
    ],
    [
      "an exception and false",
      guard(
        `canActivate(context: ExecutionContext) { if (!${USER}) { throw new UnauthorizedException(); } return ${USER} === "admin"; }`,
      ),
      ["401", "403"],
    ],
    [
      "one with a status it passes",
      guard(
        'canActivate() { throw new HttpException("full", 503); return true; }',
      ),
      ["503"],
    ],
    [
      "one a service throws",
      guard(
        `canActivate(context: ExecutionContext) { this.sessions.require(${USER}); return true; }`,
        SESSIONS_GIVEN,
      ),
      ["401"],
    ],
    [
      "one from a method that always throws",
      guard(
        `canActivate(context: ExecutionContext) { if (${USER}) { return true; } return this.sessions.refuse(); }`,
        SESSIONS_GIVEN,
      ),
      ["401"],
    ],
    [
      "none it catches",
      guard(
        `canActivate(context: ExecutionContext) { try { this.sessions.require(${USER}); return true; } catch { return false; } }`,
        SESSIONS_GIVEN,
      ),
      ["403"],
    ],
    [
      "one for a missing token and one for a token that isn't valid",
      guard(
        `async canActivate(context: ExecutionContext): Promise<boolean> {
          const request = context.switchToHttp().getRequest();
          const token = this.tokenIn(request);
          if (!token) { throw new UnauthorizedException(); }
          try { request["user"] = await this.jwt.verifyAsync(token); } catch { throw new UnauthorizedException(); }
          return true;
        }`,
        `constructor(private readonly jwt: JwtService) {}
         private tokenIn(request: any): string | undefined {
           const [type, token] = request.headers.authorization?.split(" ") ?? [];
           return type === "Bearer" ? token : undefined;
         }`,
      ),
      ["401", "401"],
    ],
    [
      "none for a record it looks up",
      guard(
        `async canActivate(context: ExecutionContext) { const user = await this.users.findOne({ id: ${USER} }); return !!user; }`,
        "constructor(private readonly users: any) {}",
      ),
      ["403"],
    ],
    [
      "none for a service that returns a test",
      returning(`this.sessions.allows(${USER})`, SESSIONS_GIVEN),
      ["403"],
    ],
    [
      "nothing for a service that always returns true",
      returning("this.sessions.open()", SESSIONS_GIVEN),
      [],
    ],
  ])("%s", async (_, app, sent) => {
    expect(await sentAround("@UseGuards(CatGuard)", app)).toEqual({
      sent,
      gaps: [],
    });
  });

  it("gives an exception filter what it throws, a refusal too", async () => {
    const app = guard(
      `canActivate(context: ExecutionContext) { if (!${USER}) { throw new UnauthorizedException(); } return ${USER} === "admin"; }`,
    );
    const filtered = async (caught: string) => {
      const { sent } = await sentAround(
        "@UseGuards(CatGuard) @UseFilters(CatFilter)",
        {
          before: `${app.before} @Catch(${caught}) export class CatFilter { catch(error: unknown) {} }`,
          files: { "node_modules/@nestjs/common/index.d.ts": EXCEPTIONS },
        },
      );
      return sent;
    };
    expect(await filtered("ForbiddenException")).toEqual([
      "401",
      "403 maybe",
      "throw @nestjs/common.ForbiddenException",
    ]);
    expect(await filtered("UnauthorizedException")).toEqual([
      "401 maybe",
      "throw @nestjs/common.UnauthorizedException",
      "403",
    ]);
  });
});

describe("where the project writes a guard", () => {
  const BASE = `export abstract class BaseGuard implements CanActivate {
    canActivate(context: ExecutionContext) { return ${USER} === "admin"; }
  }`;

  it.each<[string, string, string]>([
    ["a class", BASE.replace("abstract ", ""), "BaseGuard"],
    ["one it makes", BASE.replace("abstract ", ""), "new BaseGuard()"],
    [
      "a class it extends",
      `${BASE} export class CatGuard extends BaseGuard {}`,
      "CatGuard",
    ],
    [
      "a class that runs its base's",
      `${BASE} export class CatGuard extends BaseGuard { canActivate(context: ExecutionContext) { return super.canActivate(context); } }`,
      "CatGuard",
    ],
    [
      "an arrow in a field",
      `export class CatGuard { canActivate = (context: ExecutionContext) => ${USER} === "admin"; }`,
      "CatGuard",
    ],
    ["an object", "", "{ canActivate: () => false }"],
    [
      "an object in a constant",
      "const guard = { canActivate() { return false; } };",
      "guard",
    ],
    [
      "a class a factory makes",
      `const RoleGuard = (role: string) => {
        class RoleGuardMixin implements CanActivate { canActivate(context: ExecutionContext) { return ${USER} === role; } }
        return mixin(RoleGuardMixin);
      };`,
      'RoleGuard("admin")',
    ],
  ])("%s", async (_, before, listed) => {
    expect(await sentAround(`@UseGuards(${listed})`, { before })).toEqual({
      sent: ["403"],
      gaps: [],
    });
  });

  it("gives each guard a summary of its own", async () => {
    const summaries = await summariesOf("@UseGuards(CatGuard)", {
      ...returning(`${USER} === "admin"`),
      onClass: "@UseGuards({ canActivate: () => true })",
    });
    expect(
      summaries
        .filter((one) => one.kind === "middleware")
        .map(({ identity, transitions }) => [
          identity.name,
          transitions.map(({ output }) => output.type),
        ]),
    ).toEqual([
      ["CatGuard.canActivate", ["delegate", "response"]],
      [expect.stringMatching(/^guard on line \d+$/), ["delegate"]],
    ]);
  });
});

describe("a guard suss reads in part", () => {
  it("keeps a gap for one that has the response", async () => {
    const app = guard(
      `canActivate(context: ExecutionContext) {
        if (!${USER}) { context.switchToHttp().getResponse().redirect("/login"); return false; }
        return true;
      }`,
    );
    expect(await sentAround("@UseGuards(CatGuard)", app)).toEqual({
      sent: ["403 maybe"],
      gaps: [
        "The guard CatGuard runs before this route's handler, and it can send a response of its own through getResponse(). Any other response it sends is missing from this summary",
      ],
    });
  });

  it("keeps a gap for one that runs a package's class too", async () => {
    const app = {
      before: `import { SessionGuard } from "nest-sessions";
        export class CatGuard extends SessionGuard {
          canActivate(context: ExecutionContext) { if (!${USER}) { throw new UnauthorizedException(); } return super.canActivate(context); }
        }`,
    };
    expect(await sentAround("@UseGuards(CatGuard)", app)).toEqual({
      sent: ["401", "403 maybe"],
      gaps: [
        "The guard CatGuard runs before this route's handler, and it runs the canActivate of a package's class too. Any other response it sends is missing from this summary",
      ],
    });
  });

  it.each([
    [
      "a package suss doesn't know",
      'import { SessionGuard } from "nest-sessions"; export class CatGuard extends SessionGuard {}',
    ],
    [
      "passport",
      'export class CatGuard extends AuthGuard("jwt") { handleRequest(error: any, user: any) { return user ?? null; } }',
    ],
  ])("keeps a gap for one whose method is in %s", async (_, before) => {
    const { sent, gaps } = await sentAround("@UseGuards(CatGuard)", { before });
    expect(sent).toEqual([]);
    expect(gaps).toEqual([
      expect.stringContaining("The guard CatGuard runs before"),
    ]);
  });

  it.each([
    ["itself", "this.reflector.get('roles', context.getHandler())"],
    ["through a method it hands the context to", "this.rolesFor(context)"],
  ])("doubts one that reads the route's decorators %s", async (_, roles) => {
    const app = guard(
      `canActivate(context: ExecutionContext) { const roles = ${roles}; if (!roles) { return true; } return roles.includes(${USER}); }`,
      `constructor(private readonly reflector: Reflector) {}
       rolesFor(context: ExecutionContext) { return this.reflector.get("roles", context.getHandler()); }`,
    );
    expect(await sentAround("@UseGuards(CatGuard)", app)).toEqual({
      sent: ["403 maybe"],
      gaps: [],
    });
  });
});

describe("the guards of NestJS's own packages", () => {
  const VERSIONS = {
    "@nestjs/passport": "^11.0.5",
    "@nestjs/throttler": "^6.8.0",
  };
  const STRATEGY =
    "The library's guard AuthGuard runs before this route's handler, and its passport strategy may redirect the request or throw an error. Any other response it sends is missing from this summary";

  it.each<[string, string, App, string[], string[]]>([
    ["AuthGuard", '@UseGuards(AuthGuard("jwt"))', {}, ["401"], [STRATEGY]],
    [
      "AuthGuard with two strategies",
      '@UseGuards(AuthGuard(["jwt", "key"]))',
      {},
      ["401"],
      [STRATEGY],
    ],
    [
      "AuthGuard in a constant",
      "@UseGuards(JwtGuard)",
      { before: 'const JwtGuard = AuthGuard("jwt");' },
      ["401"],
      [STRATEGY],
    ],
    ["ThrottlerGuard", "@UseGuards(ThrottlerGuard)", {}, ["429"], []],
    [
      "ThrottlerGuard on a route that skips it",
      "@UseGuards(ThrottlerGuard) @SkipThrottle()",
      {},
      ["429 maybe"],
      [],
    ],
    [
      "ThrottlerGuard on a class that skips it",
      "@UseGuards(ThrottlerGuard)",
      { onClass: "@SkipThrottle()" },
      ["429 maybe"],
      [],
    ],
    [
      "ThrottlerGuard with a project's decorator that skips it",
      "@UseGuards(ThrottlerGuard) @Open()",
      { before: "const Open = () => applyDecorators(SkipThrottle());" },
      ["429 maybe"],
      [],
    ],
  ])("%s", async (_, decorators, app, sent, gaps) => {
    expect(
      await sentAround(decorators, { ...app, dependencies: VERSIONS }),
    ).toEqual({ sent, gaps });
  });

  it.each([
    ["a route", "", ["429"]],
    ["a route that skips it", "@SkipThrottle()", ["429 maybe"]],
  ])("reads one a module registers for %s", async (_, decorators, sent) => {
    const files = {
      "app.module.ts": `
        import { Module } from "@nestjs/common";
        import { APP_GUARD } from "@nestjs/core";
        import { ThrottlerGuard } from "@nestjs/throttler";
        import { CatsController } from "./cats.controller";
        @Module({ controllers: [CatsController], providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }] })
        export class AppModule {}`,
    };
    const app = { files, dependencies: VERSIONS };
    expect(await sentAround(decorators, app)).toEqual({ sent, gaps: [] });
  });

  it("leaves a gap for a version the pack doesn't cover", async () => {
    const { sent, gaps } = await sentAround("@UseGuards(ThrottlerGuard)", {
      dependencies: { "@nestjs/throttler": "^1.0.0" },
    });
    expect(sent).toEqual([]);
    expect(gaps).toEqual([
      expect.stringContaining("The guard ThrottlerGuard runs before"),
    ]);
  });
});
