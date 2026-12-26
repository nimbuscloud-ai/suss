/**
 * What a route gets from middleware suss has no function for: Hono's
 * own, a validator published beside it, any other package's, and what a
 * function of the project's hands its request to. The statuses are the
 * ones each package's published source sends.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { honoFramework } from "./index.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";

interface App {
  imports?: string;
  /** What comes before the route. */
  before?: string;
  /** The middleware listed on the route itself. */
  onRoute?: string;
}

/** The route `/items` of one app. */
async function routeOf({
  imports = "",
  before = "",
  onRoute = "",
}: App): Promise<BehavioralSummary> {
  const project = createTestProject();
  project.createSourceFile(
    "/app.ts",
    `
      import { Hono } from "hono";
      ${imports}
      const app = new Hono();
      ${before}
      app.get("/items", ${onRoute === "" ? "" : `${onRoute}, `}(c) => c.json([]));
    `,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [honoFramework()],
    cacheDir: null,
  }).extractAll();
  const route = summaries.find(
    ({ identity }) => identity.boundaryBinding?.semantics.name === "rest",
  );
  expect(route, "no route").toBeDefined();
  return route as BehavioralSummary;
}

/** Each status in turn, with a question mark behind one that may not be sent. */
function statusesOf({ transitions }: BehavioralSummary): string[] {
  return transitions.map(statusOf);
}

function statusOf({ output, confidence }: Transition): string {
  const status =
    output.type === "response" && output.statusCode?.type === "literal"
      ? String(output.statusCode.value)
      : "unread";
  return confidence?.level === "low" ? `${status}?` : status;
}

function gapsOf({ gaps }: BehavioralSummary): string[] {
  return gaps.map(({ description }) => description);
}

const JWT = 'import { jwt } from "hono/jwt";';
const VALIDATOR = 'import { zValidator } from "@hono/zod-validator";';

describe("Hono's own middleware", () => {
  it.each([
    ['import { cors } from "hono/cors";', "cors()"],
    ['import { logger } from "hono/logger";', "logger()"],
    ['import { secureHeaders } from "hono/secure-headers";', "secureHeaders()"],
    [
      'import { serveStatic } from "@hono/node-server/serve-static";',
      'serveStatic({ root: "./public" })',
    ],
    ['import { csrf } from "hono/csrf";', "csrf()"],
    ['import { timeout } from "hono/timeout";', "timeout(5000)"],
  ])("leaves no gap, after %s, for %s", async (imports, written) => {
    for (const app of [
      { imports, before: `app.use(${written});` },
      { imports, before: `app.use("*", ${written});` },
      { imports, onRoute: written },
    ]) {
      const route = await routeOf(app);
      expect(statusesOf(route)).toEqual(["200"]);
      expect(gapsOf(route)).toEqual([]);
    }
  });

  it.each([
    [
      'import { basicAuth } from "hono/basic-auth";',
      'basicAuth({ username: "ada", password })',
      ["401", "200"],
    ],
    [
      'import { bearerAuth } from "hono/bearer-auth";',
      "bearerAuth({ token })",
      ["401", "400", "200"],
    ],
    [JWT, "jwt({ secret })", ["401", "200"]],
    [
      'import { bodyLimit } from "hono/body-limit";',
      "bodyLimit({ maxSize: 1024 })",
      ["413", "200"],
    ],
    [
      'import { bodyLimit } from "hono/body-limit";',
      'bodyLimit({ maxSize: 1024, onError: (c) => c.text("too big", 400) })',
      ["unread", "200"],
    ],
    [VALIDATOR, 'zValidator("query", schema)', ["400", "200"]],
    [
      VALIDATOR,
      'zValidator("query", schema, (result, c) => c.json({}, 422))',
      ["unread", "200"],
    ],
  ])(
    "gives the route what it sends, after %s, for %s",
    async (imports, written, sent) => {
      for (const app of [
        { imports, before: `app.use(${written});` },
        { imports, onRoute: written },
      ]) {
        expect(statusesOf(await routeOf(app))).toEqual(sent);
      }
    },
  );

  it("gives the route what a function hands its request to", async () => {
    const guard = `(c, next) => {
      const check = jwt({ secret: c.env.SECRET });
      return check(c, next);
    }`;
    for (const app of [
      { imports: JWT, before: `app.use("*", ${guard});` },
      { imports: JWT, onRoute: guard },
    ]) {
      const route = await routeOf(app);
      expect(statusesOf(route)).toEqual(["401", "200"]);
      expect(gapsOf(route)).toEqual([]);
    }
  });
});

describe("middleware suss can't read", () => {
  it.each([
    ['import { guard } from "a-guard";', "guard()", "guard"],
    ['import { some } from "hono/combine";', "some(first, second)", "some"],
    ["declare function requireKey(): any;", "requireKey()", "requireKey"],
  ])("leaves a gap, after %s, for %s", async (imports, written, callee) => {
    const route = await routeOf({ imports, onRoute: written });

    expect(statusesOf(route)).toEqual(["200"]);
    expect(gapsOf(route)).toEqual([
      `The middleware ${callee} runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary`,
    ]);
  });

  it("still reads the function `createMiddleware` is given", async () => {
    const route = await routeOf({
      imports: `
        import { createMiddleware } from "hono/factory";
        const requireUser = createMiddleware(async (c, next) => {
          if (!c.req.header("authorization")) {
            return c.json({}, 401);
          }
          await next();
        });
      `,
      before: "app.use(requireUser);",
    });
    expect(statusesOf(route)).toEqual(["401", "200"]);
    expect(gapsOf(route)).toEqual([]);
  });
});
