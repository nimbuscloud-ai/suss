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

  it.each([
    ["a method of it", "path = path.toLowerCase();"],
    [
      "a method of it, twice",
      "path = path.toLowerCase(); path = path.toLowerCase();",
    ],
    [
      "another name in a loop",
      "let b = path; for (const one of [1, 2]) { b = path.trim(); path = b.trim(); }",
    ],
    [
      "two of its own methods",
      "path = path.replace(path.slice(1), path.trim());",
    ],
    ["+=", `path += "/";`],
    ["||=", `path ||= "/";`],
    ["a template", `path = \`"\${path}"\`;`],
    ["a conditional", `path = path.endsWith("/") ? path.slice(0, -1) : path;`],
    ["a function of the project", "path = tidy(path);"],
    ["a function that isn't followed", "path = decodeURIComponent(path);"],
    ["another name set from it", "let b = path.trim(); path = b; b = path;"],
    ["a swap", `let b = "x"; [path, b] = [b, path];`],
    ["a pattern", "({ pathname: path } = request.nextUrl);"],
    ["a write under a test", "if (signedIn) { path = path.slice(1); }"],
    ["a loop", `while (path.endsWith("/")) { path = path.slice(0, -1); }`],
    [
      "a list it goes through",
      `for (const one of ["a", "b"]) { path = path.replace(one, ""); }`,
    ],
    [
      "a function written beside it",
      "const strip = () => { path = path.slice(1); }; strip();",
    ],
  ])("reads a path that's set from itself through %s", async (_what, step) => {
    const body = `let path = request.nextUrl.pathname; ${step} if (path === "/old") { ${REFUSED} }`;
    expect(await inFront(body, "const tidy = (one) => one.trim();")).toEqual([
      `401 when path === "/old"`,
    ]);
  });

  it.each([
    [
      "the URL",
      "let url = request.nextUrl; url = url.clone();",
      `url.pathname === "/old"`,
    ],
    [
      "a property of what it was",
      "let at = request; at = at.nextUrl;",
      `at.pathname === "/old"`,
    ],
    [
      "a spread of itself",
      "let at = { path: request.url }; at = { ...at };",
      `at.path === "/old"`,
    ],
    [
      "a destructured name",
      "let { pathname } = request.nextUrl; pathname = pathname.trim();",
      `pathname === "/old"`,
    ],
    [
      "a member",
      `const at = { path: "" }; at.path += request.url;`,
      `at.path === "/old"`,
    ],
    [
      "the request",
      "request = signed(request);",
      `request.nextUrl.pathname === "/old"`,
    ],
    ["a request in a helper", "", "isOld(request)"],
  ])(
    "reads the path when the code sets %s again",
    async (_what, before, test) => {
      const around = `
      const signed = (one) => one;
      const isOld = (one) => { one = signed(one); return one.nextUrl.pathname === "/old"; };
    `;
      expect(
        await inFront(`${before} if (${test}) { ${REFUSED} }`, around),
      ).toEqual([`401 when ${test}`]);
    },
  );

  it("reads a path that's set from itself many times", async () => {
    const steps = Array.from(
      { length: 40 },
      (_, at) => `path = path.replace(path[${at}], path.slice(${at}));`,
    );
    const body = `let path = request.nextUrl.pathname; ${steps.join(" ")} if (path === "/old") { ${REFUSED} }`;
    expect(await inFront(body)).toEqual([`401 when path === "/old"`]);
  });

  it("goes through a name that's set to many of its own properties", async () => {
    const steps = Array.from({ length: 60 }, (_, at) => `at = at.next${at};`);
    const walk = (start: string, last: string) =>
      `let at = ${start}; while (signedIn) { ${steps.join(" ")} ${last} } if (at.kind === "x") { ${REFUSED} }`;
    expect(await inFront(walk("request.body", ""))).toEqual(["401"]);
    expect(
      await inFront(walk("request", "at = { kind: at.nextUrl.pathname };")),
    ).toEqual([`401 when at.kind === "x"`]);
  });

  it.each([
    ["an if", `if (request.nextUrl.pathname === "/old") { refuse = true; }`],
    [
      "an else",
      `if (request.nextUrl.pathname === "/") { refuse = false; } else { refuse = !signedIn; }`,
    ],
    [
      "a case",
      `switch (request.nextUrl.pathname) { case "/old": refuse = true; }`,
    ],
    [
      "a continue before it",
      `for (const one of ["/a"]) { if (!request.url.includes(one)) { continue; } refuse = true; }`,
    ],
    [
      "a return in a callback",
      `["/a"].forEach((one) => { if (!request.url.includes(one)) { return; } refuse = true; });`,
    ],
    ["&&", `request.url.includes("/old") && (refuse = true);`],
  ])(
    "covers a flag that's set under a test of the path, with %s",
    async (_what, step) => {
      expect(
        await inFront(`let refuse = false; ${step} if (refuse) { ${REFUSED} }`),
      ).toEqual(["401 when refuse"]);
    },
  );

  it.each([
    ["a comparison", `const old = request.nextUrl.pathname === "/old";`, "old"],
    [
      "a function that's called without the request",
      `const old = () => request.nextUrl.pathname === "/old";`,
      "old()",
    ],
    [
      "a part of the path in a loop's head",
      `let old = false; for (const part of request.url.split("/")) { old = part === "old"; }`,
      "old",
    ],
  ])("follows a name set to %s", async (_what, before, test) => {
    expect(await inFront(`${before} if (${test}) { ${REFUSED} }`)).toEqual([
      `401 when ${test}`,
    ]);
  });

  it.each([
    [
      "a loop that returned",
      `for (const one of ["/a"]) { if (request.url.includes(one)) { return goOn(); } } ${REFUSED}`,
      "request.url.includes(one)",
    ],
    [
      "a throw that's caught",
      `try { if (request.url.includes("a")) { throw new Error("no"); } } catch { ${REFUSED} }`,
      `request.url.includes("a")`,
    ],
    [
      "a call that throws for some paths",
      `try { allowed(request.nextUrl.pathname); } catch { ${REFUSED} }`,
      "allowed(request.nextUrl.pathname)",
    ],
    [
      "a labelled block that was left",
      `out: { if (request.url.includes("a")) { break out; } ${REFUSED} }`,
      `request.url.includes("a")`,
    ],
  ])("covers what comes after %s", async (_what, body, test) => {
    const around = `const allowed = (path) => { if (path === "/old") { throw new Error("no"); } };`;
    const refused = await inFront(body, around);
    expect(new Set(refused)).toEqual(new Set([`401 when ${test}`]));
  });

  it("is sure when nothing a name is set to comes from the path", async () => {
    for (const [before, test] of [
      [
        `let host = request.headers.get("host"); host = host.replace("www.", "");`,
        `host === "a.example"`,
      ],
      ["let method = request.method; method = method.trim();", "method"],
      ["request = { ...request, user: signedIn };", "request.user"],
      ["let at = request; at = at.nextUrl;", `at.searchParams.get("a")`],
      [
        "let at = { path: request.url, on: signedIn }; at = { ...at };",
        "at.on",
      ],
      ["const at = { on: signedIn }; at.path = request.url;", "at.on"],
      [
        `let refuse = false; if (request.method === "PUT") { refuse = true; }`,
        "refuse",
      ],
      [
        `const host = request.headers.get("host"); const starts = (one) => host.startsWith(one);`,
        `starts("a")`,
      ],
      [
        `for (const one of ["PUT"]) { if (request.method === one) { return goOn(); } }`,
        "!signedIn",
      ],
    ]) {
      expect([
        before,
        await inFront(`${before} if (${test}) { ${REFUSED} }`),
      ]).toEqual([before, ["401"]]);
    }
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
