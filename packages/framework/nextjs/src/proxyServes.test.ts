/**
 * Whether a call to a route the app doesn't have may be served by the
 * function in `proxy.ts`. A function that refuses requests and hands the
 * rest on never serves one, so it isn't listed beside the routes.
 */

import { describe, expect, it } from "vitest";

import { servedBeside } from "./__fixtures__/servedBeside.js";

const HEAD = `
  import { NextResponse } from "next/server";
  import type { NextRequest } from "next/server";
  export const config = { matcher: "/api/:path*" };
`;

const SIGNED_IN = `request.cookies.has("session")`;
const REFUSED = "NextResponse.json({}, { status: 401 })";

/** What is listed for the proxy: its path, and why it may not serve a call there. */
async function listedFor(proxy: string, files: Record<string, string> = {}) {
  const entries = await servedBeside({
    ...files,
    "proxy.ts": `${HEAD}${proxy}`,
  });
  return entries.map(({ by, path, mayNotServe }) => [by, path, mayNotServe]);
}

const inProxy = (body: string): string =>
  `export function proxy(request: NextRequest) { ${body} }`;

describe("a proxy.ts in front of a route the app doesn't have", () => {
  it.each([
    [
      "refuses requests",
      inProxy(
        `if (!${SIGNED_IN}) { return ${REFUSED}; } return NextResponse.next();`,
      ),
    ],
    [
      "ends without returning anything",
      inProxy(`if (!${SIGNED_IN}) { return ${REFUSED}; }`),
    ],
    [
      "throws",
      inProxy(`if (!${SIGNED_IN}) { throw new Error("signed out"); }`),
    ],
    [
      "sets a header on what it hands on",
      inProxy(
        `const next = NextResponse.next(); next.headers.set("x-id", "1"); return next;`,
      ),
    ],
    [
      "refuses in a function it calls",
      `function guard(request: NextRequest) { return ${SIGNED_IN} ? NextResponse.next() : ${REFUSED}; }
       ${inProxy("return guard(request);")}`,
    ],
    [
      "is given to a function of the app that calls it",
      `function logged(next: (request: NextRequest) => Response) {
         return (request: NextRequest) => { console.log(request.url); return next(request); };
       }
       export const proxy = logged((request: NextRequest) => ${REFUSED});`,
    ],
  ])("isn't listed when it %s", async (_what, proxy) => {
    expect(await listedFor(proxy)).toEqual([]);
  });

  it.each([
    [
      "rewrites",
      inProxy(`return NextResponse.rewrite(new URL("/x", request.url));`),
    ],
    [
      "rewrites in a function it calls",
      `function moved(request: NextRequest) { return NextResponse.rewrite(new URL("/x", request.url)); }
       ${inProxy("return moved(request);")}`,
    ],
    [
      "sends a success",
      inProxy(
        `if (request.nextUrl.pathname === "/api/ping") { return new Response("pong"); }`,
      ),
    ],
    [
      "is given to a function of the app that sends one",
      `function pinged(next: (request: NextRequest) => Response) {
         return (request: NextRequest) =>
           request.nextUrl.pathname === "/api/ping" ? new Response("pong") : next(request);
       }
       export const proxy = pinged((request: NextRequest) => ${REFUSED});`,
    ],
  ])("may serve the call when it %s", async (_what, proxy) => {
    expect(await listedFor(proxy)).toEqual([
      ["middleware", "/api/:path*", undefined],
    ]);
  });

  it("is in doubt when it redirects some requests", async () => {
    expect(
      await listedFor(
        inProxy(
          `return ${SIGNED_IN} ? NextResponse.next() : NextResponse.redirect(new URL("/login", request.url));`,
        ),
      ),
    ).toEqual([["middleware", "/api/:path*", "it redirects some requests"]]);
  });

  it.each([
    [
      "a status it works out",
      inProxy(
        `return new Response("x", { status: Number(request.headers.get("s")) });`,
      ),
    ],
    [
      "what another package's function returns",
      `import createMiddleware from "next-intl/middleware";
       const handle = createMiddleware({ locales: ["en"] });
       ${inProxy("return handle(request);")}`,
    ],
    [
      "a function another package makes",
      `import { clerkMiddleware } from "@clerk/nextjs/server";
       export default clerkMiddleware();`,
    ],
    [
      "a function it gives to another package",
      `import { withAuth } from "next-auth/middleware";
       export default withAuth(function middleware(request: NextRequest) { return NextResponse.next(); });`,
    ],
    [
      "a function from another package",
      `export { default } from "next-auth/middleware";`,
    ],
    [
      "a name Next.js doesn't look for",
      "export function middleware() { return NextResponse.next(); }",
    ],
  ])("is in doubt when it exports or sends %s", async (_what, proxy) => {
    expect(await listedFor(proxy)).toEqual([
      ["middleware", "/api/:path*", "suss couldn't read everything it does"],
    ]);
  });
});
