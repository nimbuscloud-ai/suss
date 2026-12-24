/**
 * Middleware that several routes share, however it is written. It is
 * summarized once, and every route it runs on has to end up with what
 * it sends and point at a summary the run wrote.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import {
  type BehavioralSummary,
  readWrapperMetadata,
  wrapperFor,
  wrapperIndex,
} from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { expressFramework } from "./index.js";

/** A middleware that sends one status, or hands the request on. */
function body(status: number): string {
  return `{ if (!req.query.ok) { res.status(${status}).json({}); return; } next(); }`;
}

const GUARDS = `
  export const requires = (role) => (req, res, next) => ${body(403)};
  export function limits(max) {
    return function (req, res, next) ${body(429)};
  }
  export const imported = requires("imported");
  export const table = { admin: (req, res, next) => ${body(401)}, owner: (req, res, next) => ${body(402)} };
  export const list = [(req, res, next) => ${body(400)}, (req, res, next) => ${body(409)}];
  export class First { check(req, res, next) ${body(411)} }
  export class Second {
    check(req, res, next) ${body(412)}
    field = (req, res, next) => ${body(413)};
  }
  export default (req, res, next) => ${body(418)};
`;

async function summariesOf(routes: string): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  project.createSourceFile("/guards.ts", GUARDS);
  project.createSourceFile(
    "/app.ts",
    `
      import express from "express";
      import byDefault, { First, Second, imported, limits, list, requires as needs, table } from "./guards";
      const app = express();
      const guard = needs("local");
      const first = new First();
      const second = new Second();
      function done(req, res) { res.status(200).json({}); }
      ${routes}
    `,
  );
  return createTypeScriptAdapter({
    project,
    frameworks: [expressFramework()],
    cacheDir: null,
  }).extractAll();
}

function pathOf(summary: BehavioralSummary): string | null {
  const semantics = summary.identity.boundaryBinding?.semantics;
  return semantics?.name === "rest" ? semantics.path : null;
}

/** Each route's statuses, by path. */
function statusesByPath(
  summaries: readonly BehavioralSummary[],
): Record<string, number[]> {
  return Object.fromEntries(
    summaries.flatMap((one) => {
      const path = pathOf(one);
      const statuses = one.transitions.flatMap(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? [output.statusCode.value as number]
          : [],
      );
      return path === null ? [] : [[path, statuses]];
    }),
  );
}

/** Every wrapper a route lists that the run wrote no summary for. */
function missingWrappers(summaries: readonly BehavioralSummary[]): string[] {
  const index = wrapperIndex(summaries);
  return summaries.flatMap((one) =>
    (readWrapperMetadata(one)?.applied ?? []).flatMap((reference) =>
      wrapperFor(index, reference) === undefined
        ? [`${pathOf(one)} -> ${reference.name}`]
        : [],
    ),
  );
}

describe("middleware that several routes share", () => {
  it.each([
    [
      "a factory called with different arguments",
      `needs("a")`,
      `needs("b")`,
      403,
    ],
    [
      "a factory that returns a function expression",
      "limits(1)",
      "limits(2)",
      429,
    ],
    ["one guard in a variable", "guard", "guard", 403],
    ["a guard from another file", "imported", "imported", 403],
    ["an object's property", "table.admin", "table.admin", 401],
    ["another property on the same line", "table.owner", "table.owner", 402],
    ["an array's element", "list[0]", "list[0]", 400],
    ["another element on the same line", "list[1]", "list[1]", 409],
    ["a class method", "first.check", "first.check", 411],
    ["the same method of another class", "second.check", "second.check", 412],
    ["a class field", "second.field", "second.field", 413],
    ["a default export with no name", "byDefault", "byDefault", 418],
  ])("reads %s on every route", async (_form, one, other, status) => {
    const summaries = await summariesOf(`
      app.get("/other-class", first.check, done);
      app.get("/one", ${one}, done);
      app.post("/two", ${other}, done);
      app.get("/three", [${one}], done);
      const mounted = express.Router();
      mounted.use(${one});
      mounted.get("/four", done);
      app.use("/mounted", mounted);
    `);

    expect(statusesByPath(summaries)).toEqual({
      "/other-class": [411, 200],
      "/one": [status, 200],
      "/two": [status, 200],
      "/three": [status, 200],
      "/mounted/four": [status, 200],
    });
    expect(missingWrappers(summaries)).toEqual([]);
  });

  it("summarizes a shared middleware once", async () => {
    const summaries = await summariesOf(`
      app.use(needs("everyone"));
      app.get("/one", guard, done);
      app.get("/two", needs("b"), done);
    `);

    expect(summaries.filter((one) => one.kind === "middleware")).toHaveLength(
      1,
    );
  });

  it("keeps the ids of a route's responses when a route is added above it", async () => {
    const idsOf = async (routes: string) =>
      (await summariesOf(routes))
        .find((one) => pathOf(one) === "/one")
        ?.transitions.map((one) => one.id);
    const route = `app.get("/one", guard, done);`;

    const before = await idsOf(route);
    const after = await idsOf(`app.get("/new", guard, done);\n${route}`);

    expect(after).toEqual(before);
    expect(before?.[0]).toMatch(/^requires:response:403:/);
  });

  it("keeps a middleware on its own router when another function's router has the same name", async () => {
    const summaries = await summariesOf(`
      function orders() {
        const router = express.Router();
        router.use(guard);
        router.get("/list", done);
        app.use("/orders", router);
      }
      function health() {
        const router = express.Router();
        router.get("/ping", done);
        app.use("/health", router);
      }
      orders();
      health();
    `);

    expect(statusesByPath(summaries)).toEqual({
      "/orders/list": [403, 200],
      "/health/ping": [200],
    });
  });

  it("reads a one-line factory in app.use", async () => {
    const summaries = await summariesOf(`
      app.use(needs("everyone"));
      app.get("/one", done);
    `);

    expect(statusesByPath(summaries)).toEqual({ "/one": [403, 200] });
    expect(
      summaries
        .find((one) => pathOf(one) === "/one")
        ?.transitions.map((one) => one.output.type),
    ).toEqual(["response", "response"]);
  });

  it("tells two functions written on one line of app.use apart", async () => {
    const summaries = await summariesOf(`
      app.use((req, res, next) => ${body(414)}, (req, res, next) => ${body(415)});
      app.get("/one", done);
    `);

    expect(statusesByPath(summaries)).toEqual({ "/one": [414, 415, 200] });
    expect(missingWrappers(summaries)).toEqual([]);
  });
});
