import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { fileRoutes, statusesByRoute } from "./__fixtures__/fileMiddleware.js";
import { createTypeScriptAdapter } from "./adapter.js";

const LIBRARIES = {
  "node_modules/some-login/index.d.ts": `
    export declare function readSession(input: { req: Request } | Request): Promise<string | null>;
    export declare function pathsMatcher(paths: string[]): (request: Request) => boolean;
  `,
  "node_modules/some-login/package.json": `{ "name": "some-login", "types": "index.d.ts" }`,
};

/** What a route sends for a function in front of it with this body, and the test the doubt is about. */
async function inFront(
  body: string,
  around = "",
  parameter = "request",
): Promise<string[]> {
  const project = createTestProject();
  const files = {
    ...LIBRARIES,
    "proxy.ts": `
      import { pathsMatcher, readSession } from "some-login";
      declare const signedIn: boolean;
      ${around}
      export async function proxy(${parameter}) { ${body} }
    `,
    "app/orders/route.ts":
      "export function GET() { return Response.json({}); }",
  };
  for (const [file, text] of Object.entries(files)) {
    project.createSourceFile(file, text);
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [fileRoutes],
  }).extractAll();
  return (statusesByRoute(summaries)["/orders"] ?? [])
    .slice(0, -1)
    .map(briefly);
}

/** `401 when <test>` for a status in doubt because of a test, and the status alone for one that's sure. */
function briefly(status: string): string {
  const test = /tests the request's path first, in `(.*)`, and/.exec(status);
  return test === null ? status : `${status.slice(0, 3)} when ${test[1]}`;
}

const REFUSED = "return Response.json({}, { status: 401 });";

describe("an outcome that depends on the path a request is for", () => {
  it.each([
    ["a property", `request.nextUrl.pathname === "/admin"`],
    ["a method of it", `request.nextUrl.pathname.startsWith("/admin")`],
    ["a regular expression", "/^.admin/.test(request.nextUrl.pathname)"],
    ["a list", `["/admin"].includes(request.nextUrl.pathname)`],
    ["the whole URL", `request.url.includes("/admin")`],
    ["one side of a condition", "request.url.length > 9 && !signedIn"],
    ["a URL built from it", `new URL(request.url).pathname === "/admin"`],
    ["a copy of the URL", `request.nextUrl.clone().pathname === "/admin"`],
  ])("is in doubt for a test of %s", async (_what, test) => {
    expect(await inFront(`if (${test}) { ${REFUSED} }`)).toEqual([
      `401 when ${test}`,
    ]);
  });

  it.each([
    [
      "a local",
      "const isAdmin = request.nextUrl.pathname.startsWith('/admin');",
      "isAdmin && !signedIn",
    ],
    [
      "a destructured property",
      "const { pathname } = request.nextUrl;",
      `pathname === "/admin"`,
    ],
    [
      "a URL in a local",
      "const url = new URL(request.url);",
      `url.pathname === "/admin"`,
    ],
  ])("follows %s back to the path", async (_what, before, test) => {
    expect(await inFront(`${before} if (${test}) { ${REFUSED} }`)).toEqual([
      `401 when ${test}`,
    ]);
  });

  it("reads the path off a destructured parameter", async () => {
    expect(
      await inFront(
        `if (nextUrl.pathname === "/admin") { ${REFUSED} }`,
        "",
        "{ nextUrl }",
      ),
    ).toEqual([`401 when nextUrl.pathname === "/admin"`]);
  });

  it("covers what comes after a test that ended the function for some paths", async () => {
    expect(
      await inFront(`
        if (request.nextUrl.pathname === "/health") { return goOn(); }
        ${REFUSED}
      `),
    ).toEqual([`401 when request.nextUrl.pathname === "/health"`]);
  });

  it("covers a case of a switch over the path", async () => {
    expect(
      await inFront(
        `switch (request.nextUrl.pathname) { case "/admin": ${REFUSED} }`,
      ),
    ).toEqual([`401 when "/admin"`]);
  });

  it("follows a function of the project that's given the request or the path", async () => {
    const around = `
      const isAdmin = (one) => one.nextUrl.pathname.startsWith("/admin");
      const isInternal = (path) => path.endsWith("/internal");
      const isGet = (one) => one.method === "GET";
    `;
    expect(
      await inFront(`if (isAdmin(request)) { ${REFUSED} }`, around),
    ).toEqual(["401 when isAdmin(request)"]);
    expect(
      await inFront(
        `if (isInternal(request.nextUrl.pathname)) { ${REFUSED} }`,
        around,
      ),
    ).toEqual(["401 when isInternal(request.nextUrl.pathname)"]);
    expect(await inFront(`if (isGet(request)) { ${REFUSED} }`, around)).toEqual(
      ["401"],
    );
  });

  it("is in doubt for a response returned by a function that tests the path", async () => {
    const around = `
      function guarded(one) {
        if (one.nextUrl.pathname === "/admin") { ${REFUSED} }
        return goOn();
      }
    `;
    expect(await inFront("return guarded(request);", around)).toEqual([
      "401 when guarded(request)",
    ]);
  });

  it("is in doubt for a test that a library's factory built", async () => {
    expect(
      await inFront(
        `if (isPrivate(request)) { ${REFUSED} }`,
        `const isPrivate = pathsMatcher(["/admin"]);`,
      ),
    ).toEqual(["401 when isPrivate(request)"]);
  });

  it("is sure of a test of anything else the request has", async () => {
    for (const test of [
      `request.headers.get("authorization") === null`,
      `request.nextUrl.searchParams.get("draft") === "1"`,
      `new URL(request.url).searchParams.has("draft")`,
      `request.method === "PUT"`,
      `new URL("/login", request.url).host === "shop.example"`,
      "!(await readSession({ req: request }))",
      "!(await readSession(request))",
      "!signedIn",
    ]) {
      expect([test, await inFront(`if (${test}) { ${REFUSED} }`)]).toEqual([
        test,
        ["401"],
      ]);
    }
  });

  it("shortens a long test", async () => {
    const paths = Array.from({ length: 20 }, (_, at) => `"/admin/${at}"`);
    const [status] = await inFront(
      `if ([${paths.join(", ")}].includes(request.nextUrl.pathname)) { ${REFUSED} }`,
    );
    expect(status).toMatch(/^401 when \[.{99}\.\.\.$/);
  });
});
