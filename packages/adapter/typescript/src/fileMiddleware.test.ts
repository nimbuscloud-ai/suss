import { describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { fileRoutes, statusesByRoute } from "./__fixtures__/fileMiddleware.js";
import { createTypeScriptAdapter } from "./adapter.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const ROUTE = "export function GET() { return Response.json({}); }";

/** A function that refuses every request it runs for. */
function refuses(name = "proxy"): string {
  return `export function ${name}() { return Response.json({ message: "no" }, { status: 401 }); }`;
}

async function extract(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [file, text] of Object.entries(files)) {
    project.createSourceFile(file, text);
  }
  return createTypeScriptAdapter({
    project,
    frameworks: [fileRoutes],
  }).extractAll();
}

const sent = async (files: Record<string, string>) =>
  statusesByRoute(await extract(files));

function routeAmong(
  summaries: readonly BehavioralSummary[],
): BehavioralSummary | undefined {
  return summaries.find(({ kind }) => kind === "handler");
}

describe("a file whose function runs in front of the routes beside it", () => {
  it("adds what the function sends to every route, with its body, when it states no paths", async () => {
    const summaries = await extract({
      "proxy.ts": refuses(),
      "app/api/orders/route.ts": ROUTE,
      "app/health/route.ts": ROUTE,
      "pages/api/items.ts":
        "export default function handler() { return Response.json({}); }",
    });

    expect(statusesByRoute(summaries)).toEqual({
      "/api/orders": ["401", "200"],
      "/health": ["401", "200"],
      "/api/items": ["401", "200"],
    });
    const route = routeAmong(summaries);
    expect(route?.transitions[0]?.output).toMatchObject({
      body: {
        properties: { message: { type: "literal", value: "no" } },
      },
    });
    expect(route?.gaps).toEqual([]);
    expect(
      readWrapperMetadata(route as BehavioralSummary)?.applied,
    ).toMatchObject([{ name: "proxy", file: "/proxy.ts" }]);
  });

  it.each([
    ["the project's root", "", "proxy", "proxy"],
    ["src", "src/", "proxy", "proxy"],
    ["a package of a workspace", "apps/web/", "proxy", "proxy"],
    ["the project's root, as middleware", "", "middleware", "middleware"],
  ])("finds the file in %s", async (_where, folder, file, name) => {
    expect(
      await sent({
        [`${folder}${file}.ts`]: refuses(name),
        [`${folder}app/orders/route.ts`]: ROUTE,
      }),
    ).toEqual({ "/orders": ["401", "200"] });
  });

  it("reads the first of the pack's files when a project has both", async () => {
    expect(
      await sent({
        "proxy.ts": refuses(),
        "middleware.ts":
          "export function middleware() { return Response.json({}, { status: 403 }); }",
        "app/orders/route.ts": ROUTE,
      }),
    ).toEqual({ "/orders": ["401", "200"] });
  });

  it("leaves an app alone when the file is in another one, or not beside its routes", async () => {
    const summaries = await extract({
      "apps/admin/proxy.ts": refuses(),
      "apps/admin/app/users/route.ts": ROUTE,
      "apps/shop/app/orders/route.ts": ROUTE,
      "apps/shop/lib/proxy.ts": refuses(),
    });

    expect(statusesByRoute(summaries)).toEqual({
      "/users": ["401", "200"],
      "/orders": ["200"],
    });
    expect(
      summaries
        .filter(({ kind }) => kind === "middleware")
        .map(({ location }) => location.file),
    ).toEqual(["/apps/admin/proxy.ts"]);
  });

  it("follows the export to a function in another file", async () => {
    expect(
      await sent({
        "proxy.ts": `export { requireLogin as proxy } from "./lib/login";`,
        "lib/login.ts": refuses("requireLogin"),
        "app/orders/route.ts": ROUTE,
      }),
    ).toEqual({ "/orders": ["401", "200"] });
  });

  it("leaves a gap on each route when a library built the function", async () => {
    const route = routeAmong(
      await extract({
        "proxy.ts": `
          import { loginRequired } from "some-login";
          export default loginRequired();
        `,
        "app/orders/route.ts": ROUTE,
      }),
    );

    expect(route?.gaps.map(({ description }) => description)).toEqual([
      expect.stringContaining(
        "The middleware file proxy.ts runs before this route's handler",
      ),
    ]);
    expect(
      readWrapperMetadata(route as BehavioralSummary)?.applied,
    ).toMatchObject([{ file: "/proxy.ts", unresolved: true }]);
  });
});

const MATCHER = "`config.matcher` in proxy.ts";
const PART = `401: ${MATCHER} covers some of this route's paths and not others`;
const ASKS = `401: ${MATCHER} also tests the request's headers, cookies, query or host on this route`;
const UNREAD = `401: suss couldn't read ${MATCHER}`;

describe("the paths such a file says it runs for", () => {
  const onlyFor = async (config: string, route: string) => {
    const all = await sent({
      "proxy.ts": `${config}\n${refuses()}`,
      [`app${route}/route.ts`]: ROUTE,
    });
    return Object.values(all)[0]?.at(-2) ?? "not there";
  };

  it.each([
    [`"/orders"`, "/orders"],
    [`"/orders/:path*"`, "/orders"],
    [`"/orders/:path*"`, "/orders/[id]"],
    [`["/health", "/orders/:path*"]`, "/orders/[id]/lines"],
    [`[{ source: "/orders" }]`, "/orders"],
    [`"/((?!health).*)"`, "/orders"],
    [`"/docs/:path*"`, "/docs/[...page]"],
  ])("runs for %s on %s", async (matcher, route) => {
    expect(
      await onlyFor(`export const config = { matcher: ${matcher} };`, route),
    ).toBe("401");
  });

  it.each([
    [`"/orders/:path*"`, "/health"],
    [`"/orders"`, "/orders/[id]"],
    [`["/orders", "/health"]`, "/items"],
    [`"/((?!health).*)"`, "/health"],
  ])("doesn't run for %s on %s", async (matcher, route) => {
    expect(
      await onlyFor(`export const config = { matcher: ${matcher} };`, route),
    ).toBe("not there");
  });

  it.each([
    ["one that takes numbers alone", `"/orders/:id(\\\\d+)"`, PART],
    ["one with the paths of two segments", `"/orders/:a/:b"`, PART],
    [
      "one that asks for a header",
      `[{ source: "/orders/:path*", has: [{ type: "header", key: "x" }] }]`,
      ASKS,
    ],
    [
      "one that asks for no cookie",
      `[{ source: "/orders/:path*", missing: [{ type: "cookie", key: "x" }] }]`,
      ASKS,
    ],
    ["one from the environment", "process.env.PATHS", UNREAD],
    ["a list with one from the environment", "[process.env.PATHS]", UNREAD],
    ["syntax suss doesn't read", `"/orders{/:id}?"`, UNREAD],
  ])("is in doubt for %s", async (_case, matcher, reason) => {
    expect(
      await onlyFor(
        `export const config = { matcher: ${matcher} };`,
        "/orders/[...path]",
      ),
    ).toBe(reason);
  });

  it("is sure of a path another entry covers, beside one it can't read", async () => {
    expect(
      await onlyFor(
        `export const config = { matcher: [process.env.PATHS, "/orders"] };`,
        "/orders",
      ),
    ).toBe("401");
  });
});
