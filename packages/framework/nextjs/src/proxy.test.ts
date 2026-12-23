import { describe, expect, it } from "vitest";

import { servingMethods } from "@suss/behavioral-ir";

import { extract, outcome, outcomesOf } from "./__fixtures__/outcomes.js";
import { nextjsFramework } from "./index.js";

const ROUTE = `
  import { NextResponse } from "next/server";
  export async function GET() {
    return NextResponse.json({ error: "no such order" }, { status: 404 });
  }
`;

const HEAD = `
  import { NextResponse } from "next/server";
  import type { NextRequest } from "next/server";
`;

/** What the route sends with this file in front of it. */
async function routeBehind(
  text: string,
  file = "proxy.ts",
  route = "app/api/orders/[id]/route.ts",
): Promise<string[]> {
  const units = await extract({ [file]: `${HEAD}${text}`, [route]: ROUTE });
  const handler = units.find(({ kind }) => kind === "handler");
  return (handler?.transitions ?? []).map(outcome);
}

const REFUSES = "return NextResponse.json({}, { status: 401 });";

describe("what proxy.ts sends before a route runs", () => {
  it("comes to each route its matcher covers, with its body", async () => {
    const units = await extract({
      "proxy.ts": `
        ${HEAD}
        export const config = { matcher: "/api/orders/:path*" };
        export function proxy(request: NextRequest) {
          if (!request.headers.get("authorization")) {
            return Response.json({ message: "sign in first" }, { status: 401 });
          }
        }
      `,
      "app/api/orders/route.ts": ROUTE,
      "app/api/orders/[id]/route.ts": ROUTE,
      "app/api/health/route.ts": ROUTE,
    });

    const routes = units.filter(({ kind }) => kind === "handler");
    expect(
      routes.map(({ identity, transitions, gaps }) => [
        identity.boundaryBinding?.semantics,
        transitions.map(outcome),
        gaps,
      ]),
    ).toEqual([
      [expect.objectContaining({ path: "/api/health" }), ["404"], []],
      [
        expect.objectContaining({ path: "/api/orders/{id}" }),
        ["401", "404"],
        [],
      ],
      [expect.objectContaining({ path: "/api/orders" }), ["401", "404"], []],
    ]);
    expect(routes[1]?.transitions[0]?.output).toMatchObject({
      body: {
        type: "record",
        properties: { message: { type: "literal", value: "sign in first" } },
      },
    });
  });

  it.each([
    ["proxy.ts", "app/api/orders/route.ts", "function proxy"],
    ["proxy.ts", "app/api/orders/route.ts", "default function"],
    ["src/proxy.ts", "src/app/api/orders/route.ts", "function proxy"],
    ["proxy.js", "app/api/orders/route.ts", "function proxy"],
    ["middleware.ts", "app/api/orders/route.ts", "function middleware"],
    ["src/middleware.ts", "src/app/orders/route.ts", "default function"],
  ])(
    "is read from %s in front of %s, as a %s",
    async (file, route, written) => {
      expect(
        await routeBehind(`export ${written}() { ${REFUSES} }`, file, route),
      ).toEqual(["401", "404"]);
    },
  );

  it("isn't read from an export Next.js doesn't look for in that file", async () => {
    const units = await extract({
      "proxy.ts": `${HEAD} export function middleware() { ${REFUSES} }`,
      "app/api/orders/route.ts": ROUTE,
    });
    const [handler] = units.filter(({ kind }) => kind === "handler");
    expect(handler?.transitions.map(outcome)).toEqual(["404"]);
    expect(handler?.gaps).toHaveLength(1);
  });

  it("comes to a pages API route too", async () => {
    expect(
      await outcomesOf("handler", {
        "proxy.ts": `${HEAD} export function proxy() { ${REFUSES} }`,
        "pages/api/orders.ts": `
          export default function handler(req: any, res: any) {
            res.status(200).json({ ok: true });
          }
        `,
      }),
    ).toEqual(["401", "200"]);
  });

  it.each([
    ["new NextResponse(null, { status: 403 })", "403"],
    [`new Response("no", { status: 403 })`, "403"],
    [`NextResponse.redirect(new URL("/login", request.url))`, "307"],
    ["NextResponse.json({ ok: true })", "200"],
  ])("reads %s", async (response, status) => {
    expect(
      await routeBehind(`
        export function proxy(request: NextRequest) {
          if (!request.cookies.has("session")) { return ${response}; }
          return NextResponse.next();
        }
      `),
    ).toEqual([status, "404"]);
  });

  it.each([
    "return NextResponse.next();",
    'return NextResponse.next({ headers: { a: "b" } });',
    `return NextResponse.rewrite(new URL("/other", request.url));`,
    'const response = NextResponse.next(); response.cookies.set("a", "b"); return response;',
    "return;",
  ])("adds nothing for `%s`", async (body) => {
    expect(
      await routeBehind(
        `export function proxy(request: NextRequest) { ${body} }`,
      ),
    ).toEqual(["404"]);
  });

  it("is a 500 for a throw of next/navigation, which Next.js doesn't read there", async () => {
    expect(
      await routeBehind(`
        import { redirect } from "next/navigation";
        export function proxy(request: NextRequest) {
          if (!request.cookies.has("session")) { redirect("/login"); }
        }
      `),
    ).toEqual(["500", "404"]);
  });

  it("is in doubt after a test of the path, and sure after any other", async () => {
    const guarded = (test: string) =>
      routeBehind(`
        import { getToken } from "next-auth/jwt";
        export async function proxy(request: NextRequest) {
          const { pathname } = request.nextUrl;
          const token = await getToken({ req: request });
          if (${test}) { ${REFUSES} }
          return NextResponse.next();
        }
      `);

    expect(await guarded(`pathname.startsWith("/api/orders")`)).toEqual([
      "401 in doubt",
      "404",
    ]);
    expect(await guarded("token === null")).toEqual(["401", "404"]);
  });

  it("is left out for a client whose method it lets through", async () => {
    const units = await extract({
      "proxy.ts": `
        ${HEAD}
        export function proxy(request: NextRequest) {
          if (request.method !== "GET") { ${REFUSES} }
        }
      `,
      "pages/api/orders.ts": `
        export default function handler(req, res) { res.status(200).json([]); }
      `,
    });
    const route = units.find(({ kind }) => kind === "handler");
    if (route === undefined) {
      throw new Error("suss read no route");
    }
    const sentFor = (method: string) =>
      servingMethods(route, [method]).transitions.map(outcome);
    expect([sentFor("POST"), sentFor("GET")]).toEqual([
      ["401", "200"],
      ["200"],
    ]);
  });
});

describe("the versions of Next.js a rule is for", () => {
  const pack = nextjsFramework();

  it("are stated for each name of the file in front of the routes", () => {
    expect(
      pack.discovery.flatMap(({ match }) =>
        match.type === "fileConvention" && match.runsInFrontOf !== undefined
          ? [[match.filePattern, match.runsInFrontOf.versions.versions]]
          : [],
      ),
    ).toEqual([
      ["**/proxy.{tsx,ts,jsx,js}", ">=16.0.0 <17.0.0"],
      ["**/middleware.{tsx,ts,jsx,js}", ">=13.1.0 <17.0.0"],
    ]);
  });

  it("are stated for each function whose status changed or that came later", () => {
    expect(
      pack.terminals.flatMap(({ match, versions }) =>
        match.type === "throwingCall" && versions !== undefined
          ? [[match.functionName, versions]]
          : [],
      ),
    ).toEqual([
      ["redirect", { library: "next", versions: ">=13.4.3 <17.0.0" }],
      ["permanentRedirect", { library: "next", versions: ">=13.5.4 <17.0.0" }],
      ["notFound", { library: "next", versions: ">=13.2.0 <17.0.0" }],
      ["forbidden", { library: "next", versions: ">=15.1.0 <17.0.0" }],
      ["unauthorized", { library: "next", versions: ">=15.1.0 <17.0.0" }],
    ]);
  });
});
