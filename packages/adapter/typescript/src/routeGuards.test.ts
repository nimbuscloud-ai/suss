/**
 * What a route sends because of the guards in front of it, when what a
 * guard's method returns decides whether the request goes on.
 */

import { describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";

import { ACME_PACK, acmeProject } from "./__fixtures__/acmeWeb.js";
import { createTypeScriptAdapter } from "./adapter.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";

const USER = "context.request.headers.user";

interface App {
  /** The code above the controller, such as the guards. */
  before?: string;
  onClass?: string;
  files?: Record<string, string>;
}

async function summariesOf(
  decorators: string,
  { before = "", onClass = "", files = {} }: App = {},
): Promise<BehavioralSummary[]> {
  const { project } = acmeProject(
    `import { both, Controller, Get, Guards, Limiter, Missing, Unlimited } from "@acme/web";
     import { of } from "@acme/streams";
     import { BaseGuard } from "./base";
     import { SessionGuard } from "some-sessions";
     ${before}
     ${onClass}
     @Controller("cats") export class Cats { @Get() ${decorators} go() { return 1; } }`,
    {
      files: {
        "/app/base.ts": `export abstract class BaseGuard {
          admits(context: any): boolean { return ${USER} === "admin"; }
          abstract label(): string;
        }`,
        "/node_modules/some-sessions/index.d.ts":
          "export declare class SessionGuard { admits(context: any): boolean; }",
        ...files,
      },
    },
  );
  return createTypeScriptAdapter({
    project,
    frameworks: [ACME_PACK],
  }).extractAll();
}

function sentAs({ output, confidence }: Transition): string {
  const maybe = confidence?.level === "low" ? " maybe" : "";
  return output.type === "response" && output.statusCode?.type === "literal"
    ? `${output.statusCode.value}${maybe}`
    : `${output.type}${maybe}`;
}

/** What the one route sends because of what runs in front of it, and the gaps it leaves. */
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

const guard = (admits: string, members = ""): App => ({
  before: `export class CatGuard { ${members} ${admits} }`,
});

describe("what a guard sends by what its method returns", () => {
  it.each<[string, string, string[]]>([
    ["false", "return false;", ["403"]],
    ["true", "return true;", []],
    ["a test on the request", `return ${USER} === "admin";`, ["403"]],
    ["a value a library hands on", "return of(true);", []],
    ["a value it can't read", "return this.open;", ["403 maybe"]],
    ["nothing on one path", `if (${USER}) { return true; }`, ["403"]],
    ["a bare return", `if (!${USER}) { return; } return true;`, ["403"]],
    [
      "an error it throws",
      `if (!${USER}) { throw new Missing(); } return true;`,
      ["404"],
    ],
  ])("%s", async (_, body, sent) => {
    const app = guard(`admits(context: any) { ${body} }`, "open: any;");
    expect(await sentAround("@Guards(CatGuard)", app)).toEqual({
      sent,
      gaps: [],
    });
  });
});

describe("where a project writes a guard", () => {
  it.each<[string, string, string]>([
    ["a class", "class Own { admits() { return false; } }", "Own"],
    ["one it makes", "class Own { admits() { return false; } }", "new Own()"],
    [
      "a class it extends",
      "class Own extends BaseGuard { label() { return 'own'; } }",
      "Own",
    ],
    [
      "a class that runs its base's",
      "class Own extends BaseGuard { admits(context: any) { return super.admits(context); } label() { return 'own'; } }",
      "Own",
    ],
    [
      "an arrow in a field",
      `class Own { admits = (context: any) => ${USER} === "admin"; }`,
      "Own",
    ],
    ["an object", "", "{ admits: () => false }"],
    [
      "an object in a constant",
      "const own = { admits() { return false; } };",
      "own",
    ],
    [
      "a class without a name",
      "const Own = class { admits() { return false; } };",
      "Own",
    ],
    [
      "a class a factory makes",
      `const RoleGuard = (role: string) => { class OfRole { admits(context: any) { return ${USER} === role; } } return OfRole; };`,
      'RoleGuard("admin")',
    ],
  ])("%s", async (_, before, listed) => {
    expect(await sentAround(`@Guards(${listed})`, { before })).toEqual({
      sent: ["403"],
      gaps: [],
    });
  });

  it("gives each guard a summary, and one for a method two of them share", async () => {
    const summaries = await summariesOf("@Guards(First, Second)", {
      before: `
        class First extends BaseGuard { label() { return "first"; } }
        class Second extends BaseGuard { label() { return "second"; } }`,
      onClass: "@Guards({ admits: () => true })",
    });
    expect(
      summaries
        .filter((one) => one.kind === "middleware")
        .map(({ identity, transitions }) => [
          identity.name,
          transitions.map(({ output }) => output.type),
        ]),
    ).toEqual([
      ["BaseGuard.admits", ["delegate", "response"]],
      [expect.stringMatching(/^guard on line \d+$/), ["delegate"]],
    ]);
  });
});

describe("a guard suss reads in part", () => {
  it.each<[string, App, string[], string]>([
    [
      "one that has the response",
      guard(
        `admits(context: any) { if (!${USER}) { context.getResponse().redirect("/login"); return false; } return true; }`,
      ),
      ["403 maybe"],
      "it can send a response of its own through getResponse()",
    ],
    [
      "one that hands the context to a function that has it",
      {
        before: `
          const away = (context: any) => { context.getResponse().redirect("/login"); };
          ${guard("admits(context: any) { away(context); return false; }").before}`,
      },
      ["403 maybe"],
      "it can send a response of its own through getResponse()",
    ],
    [
      "one that runs a package's class too",
      {
        before:
          "class CatGuard extends SessionGuard { admits(context: any) { return super.admits(context); } }",
      },
      ["403 maybe"],
      "it runs the admits of a package's class too",
    ],
  ])("keeps a gap for %s", async (_, app, sent, because) => {
    expect(await sentAround("@Guards(CatGuard)", app)).toEqual({
      sent,
      gaps: [
        `The guard CatGuard runs before this route's handler, and ${because}. Any other response it sends is missing from this summary`,
      ],
    });
  });

  it.each([
    ["whose method is in a package", "class CatGuard extends SessionGuard {}"],
    [
      "whose method is abstract",
      "abstract class CatGuard { abstract admits(context: any): boolean; }",
    ],
    ["without the method", "class CatGuard {}"],
  ])("keeps a gap for one %s", async (_, before) => {
    expect(await sentAround("@Guards(CatGuard)", { before })).toEqual({
      sent: [],
      gaps: [expect.stringContaining("The guard CatGuard runs before")],
    });
  });

  it("doubts one that asks for the route it runs for", async () => {
    const app = guard(
      `admits(context: any) { const role = this.roles.get(context.getHandler()); return role === ${USER}; }`,
      "roles = new Map();",
    );
    expect(await sentAround("@Guards(CatGuard)", app)).toEqual({
      sent: ["403 maybe"],
      gaps: [],
    });
  });
});

describe("a library's guard that a decorator turns off", () => {
  it.each<[string, string, App, string[]]>([
    ["a route without it", "@Guards(Limiter)", {}, ["429"]],
    ["a route with it", "@Guards(Limiter) @Unlimited()", {}, ["429 maybe"]],
    [
      "a class with it",
      "@Guards(Limiter)",
      { onClass: "@Unlimited()" },
      ["429 maybe"],
    ],
    [
      "a project's decorator that applies it",
      "@Guards(Limiter) @Open()",
      { before: "const Open = () => both(Unlimited());" },
      ["429 maybe"],
    ],
  ])("%s", async (_, decorators, app, sent) => {
    expect(await sentAround(decorators, app)).toEqual({ sent, gaps: [] });
  });

  it("reads one the application lists for every route", async () => {
    const files = {
      "/app/main.ts": `
        import { AppFactory, Limiter } from "@acme/web";
        import { Cats } from "./cats";
        export async function boot() { const app = await AppFactory.create({ list: [Cats] }); app.guardAll(new Limiter()); }`,
    };
    expect(await sentAround("", { files })).toEqual({
      sent: ["429"],
      gaps: [],
    });
    expect(await sentAround("@Unlimited()", { files })).toEqual({
      sent: ["429 maybe"],
      gaps: [],
    });
  });
});
