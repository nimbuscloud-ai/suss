import { describe, expect, it } from "vitest";

import {
  fieldsWithDefault,
  isOptionalShape,
  neededKeys,
  shapeWhereSent,
} from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { fetchRequests } from "../__fixtures__/fetchRequests.js";
import { createTypeScriptAdapter } from "../adapter.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const fetchPack: PatternPack = {
  name: "web",
  languages: ["typescript"],
  protocol: "http",
  discovery: [],
  requestRecognizers: fetchRequests(),
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
  responseSemantics: [
    { name: "status", access: "property", semantics: { type: "statusCode" } },
    { name: "json", access: "method", semantics: { type: "body" } },
  ],
};

/** The body's fields as `a b? (a|b)`: a `?` for one the code copes without, then each set it takes one of. */
function written(shape: TypeShape | undefined): string {
  if (shape?.type !== "record") {
    return "";
  }
  const fields = Object.entries(shape.properties).map(([name, field]) => {
    const inner = written(shapeWhereSent(field));
    const optional = isOptionalShape(field) ? "?" : "";
    return `${name}${optional}${inner === "" ? "" : `{${inner}}`}`;
  });
  const oneOf = (shape.requiredAnyOf ?? []).map(
    ({ keys }) => `(${keys.join("|")})`,
  );
  return [...fields, ...oneOf].join(" ");
}

/** What `load` reads off the parsed body on its last path, with `body` as the code after it. */
async function bodyShapeOf(body: string): Promise<TypeShape | undefined> {
  return (await bodyShapesOf(body)).at(-1);
}

/** The fields `load` needs on any of its paths. */
async function neededIn(body: string): Promise<string[]> {
  const needed = (await bodyShapesOf(body)).flatMap((shape) =>
    shape?.type === "record" ? neededKeys(shape) : [],
  );
  return [...new Set(needed.map((keys) => keys.join("|")))];
}

/** What `load` reads off the parsed body on each of its paths. */
async function bodyShapesOf(body: string): Promise<(TypeShape | undefined)[]> {
  const project = createTestProject();
  project.createSourceFile(
    "client.ts",
    `
    export async function load(id: string) {
      const res = await fetch("/items/" + id);
      const body = await res.json();
      ${body}
    }
    `,
  );
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [fetchPack],
  });
  const [summary] = await adapter.extractAll();
  return (summary?.transitions ?? []).map(({ expectedInput }) =>
    expectedInput?.type === "record"
      ? expectedInput.properties.json
      : undefined,
  );
}

async function readsIn(body: string): Promise<string> {
  return written(await bodyShapeOf(body));
}

/** Each choice with a default as `a|b.c`. */
async function defaultedIn(body: string): Promise<string[]> {
  const shape = await bodyShapeOf(body);
  return fieldsWithDefault(shape ?? { type: "unknown" }).map((paths) =>
    paths.map((path) => path.join(".")).join("|"),
  );
}

describe("a field the code can do without", () => {
  it.each([
    ["return body.message;", "message"],
    ["return body.message ?? body.error;", "message? error? (message|error)"],
    ["return body.message || body.error;", "message? error? (message|error)"],
    ['return body.message ?? "failed";', "message?"],
    ['return body.message ?? body.error ?? "failed";', "message? error?"],
    [
      "return (body.message as string) ?? (body.error ?? body.detail);",
      "message? error? detail? (message|error|detail)",
    ],
    [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text
      "return body.message ?? `Error ${body.code}`;",
      "message? code? (message|code)",
    ],
    ["return String(body.message) ?? body.error;", "message error?"],
    ["return body.items ? body.items : [];", "items?"],
    ["return body.total > 0 && body.items;", "total? items"],
    ["return body.error?.message ?? body.message;", "message? error{message?}"],
    ['return body.owner.name ?? "nobody";', "owner{name?}"],
    ['return body.owner ? body.owner.name : "nobody";', "owner?{name}"],
  ])("%s", async (code, expected) => {
    expect(await readsIn(code)).toBe(expected);
  });

  it.each([
    [
      "const message = body.message; return message ?? body.error;",
      "message? error? (message|error)",
    ],
    [
      "const { message, error } = body; return message ?? error;",
      "message? error? (message|error)",
    ],
    ['const message = body.message ?? "failed"; return message;', "message?"],
    ['const { message = "failed" } = body; return message;', "message?"],
    ["const items = body.items ?? []; return items.map(String);", "items?"],
    ["const message = body.message; return message;", "message"],
    ["const message = body.message;", "message"],
    [
      'log(body.message ?? "none"); return body.message.length;',
      "message{length}",
    ],
    ['log(body.message ?? "none"); return body.message;', "message"],
  ])("%s", async (code, expected) => {
    expect(await readsIn(code)).toBe(expected);
  });
});

/** `load` with a value of its own to return, which the code between may replace. */
const replacing = (code: string) => `let m: any = "F"; ${code} return m;`;

describe("a field the code tests before it reads it", () => {
  it.each([
    ["if (body.error) { m = body.error.message; }", "error?{message}"],
    [
      "if (body.error) { [1].forEach(() => { m = body.error.message; }); }",
      "error?{message}",
    ],
    [
      'if (typeof body.error === "string") { m = body.error; } else if (typeof body.message === "string") { m = body.message; }',
      "error? message?",
    ],
    [
      'if (typeof body.error !== "undefined") { m = body.error.message; }',
      "error?{message}",
    ],
    [
      'if (typeof body.error === "undefined") { m = "G"; } else { m = body.error.message; }',
      "error?{message}",
    ],
    ['if ("error" in body) { m = body.error.message; }', "error?{message}"],
    [
      'if (Object.hasOwn(body, "error")) { m = body.error.message; }',
      "error?{message}",
    ],
    [
      'if (body.hasOwnProperty("error")) { m = body.error.message; }',
      "error?{message}",
    ],
    [
      'if (Object.prototype.hasOwnProperty.call(body, "error")) { m = body.error.message; }',
      "error?{message}",
    ],
    [
      "if (body.error !== undefined) { m = body.error.message; }",
      "error?{message}",
    ],
    ["if (body.error != null) { m = body.error.message; }", "error?{message}"],
    [
      "if (body.error === undefined) { m = 1; } else { m = body.error.message; }",
      "error?{message}",
    ],
    ["if (!!body.error) { m = body.error.message; }", "error?{message}"],
    ["if (Boolean(body.error)) { m = body.error.message; }", "error?{message}"],
    [
      "if (Array.isArray(body.items)) { m = body.items.length; }",
      "items?{length}",
    ],
    [
      "if (body.items instanceof Array) { m = body.items.length; }",
      "items?{length}",
    ],
    [
      "if (body.error && body.error.message) { m = body.error.message; }",
      "error?{message?}",
    ],
    [
      "if (body.error?.message) { m = body.error.message; }",
      "error?{message?}",
    ],
    [
      'switch (typeof body.error) { case "string": m = body.error; break; case "object": m = body.error.message; break; default: m = 1; }',
      "error?{message}",
    ],
    [
      'const has = typeof body.error === "string"; if (has) { m = body.error; }',
      "error?",
    ],
    [
      "const error = body.error; if (error) { m = error.message; }",
      "error?{message}",
    ],
    [
      "const { error, message } = body; if (error) { m = error; } else if (message) { m = message; }",
      "error? message?",
    ],
  ])("copes without it in %s", async (code, expected) => {
    expect(await readsIn(replacing(code))).toBe(expected);
  });

  it.each([
    ["if (!body.error) { return 1; } return body.error.message;"],
    ["if (body.error === undefined) { return 1; } return body.error.message;"],
    ['if (!("error" in body)) { return 1; } return body.error.message;'],
  ])("copes without it after leaving early in %s", async (code) => {
    expect(await readsIn(code)).toBe("error?{message}");
  });

  it.each([
    ["if (!body.ok) { throw new Error(); } return 1;", ["ok"]],
    [
      'switch (typeof body.ok) { case "undefined": throw new Error(); } return 1;',
      ["ok"],
    ],
    [
      "if (!body.error) { throw new Error(); } return body.error.message;",
      ["error"],
    ],
    [
      "const { error } = body; if (!error) { throw new Error(); } return error.message;",
      ["error"],
    ],
    [
      "if (body.error) { return body.error.message; } throw new Error();",
      ["error"],
    ],
    [
      "if (body.error) { return body.error.message; } else if (id) { return 1; } else { throw new Error(); }",
      ["error"],
    ],
    [
      'switch (typeof body.error) { case "string": return body.error; default: throw new Error(); }',
      ["error"],
    ],
    [
      'switch (typeof body.error) { case "undefined": case "string": throw new Error(); default: return body.error.message; }',
      ["error"],
    ],
    [
      'switch (typeof body.error) { case "object": return body.error.message; } throw new Error();',
      ["error"],
    ],
  ])("needs what it throws without in %s", async (code, fields) => {
    expect(await neededIn(code)).toEqual(fields);
  });

  it.each([
    "if (!body.error) { throw new Error(); } throw new Error(body.error.message);",
    'let m = "F"; if (body.error) { m = body.error.message; } throw new Error(m);',
    'const m = body.error ? body.error.message : "F"; throw new Error(m);',
    "if (body.error) { throw new Error(body.error.message); } return 1;",
    "if (body.error) { return 1; } if (id) { return 2; } return 3;",
    'switch (typeof body.error) { case "undefined": return 1; case "string": return body.error; default: throw new Error(); }',
  ])(
    "copes without what it throws with or goes on without in %s",
    async (code) => {
      expect(await neededIn(code)).toEqual([]);
    },
  );

  it("knows what a project's own check asks, through its body", async () => {
    const check =
      "const isFailure = (one: any) => typeof one.error === 'object';";
    expect(
      await readsIn(
        replacing(`${check} if (isFailure(body)) { m = body.error.message; }`),
      ),
    ).toBe("error?{message}");
  });

  it.each([
    ["m = body.error.message;", "error{message}"],
    ["if (!body.error) { m = body.error.message; }", "error{message}"],
    [
      "if (body.error) { m = 1; } else { m = body.error.message; }",
      "error{message}",
    ],
    [
      'if (typeof body.error === "undefined") { m = body.error.message; }',
      "error{message}",
    ],
    ["if (body.error) { m = 1; } m = body.error.message;", "error{message}"],
    ["m = body.error.message; if (body.error) { log(); }", "error{message}"],
    ["const n = body.error ? 1 : 0; m = body.error.message;", "error{message}"],
    // `undefined !== null`, so a missing error gets past this test.
    ["if (body.error !== null) { m = body.error.message; }", "error{message}"],
    ["if (body.error.message) { m = body.error.message; }", "error{message?}"],
    ["if (body.error) { m = body.error; } m += body.detail;", "error? detail"],
    ["if (body.error) { m = body.detail; }", "error? detail"],
    ["if (options.error) { m = body.error; }", "error"],
  ])("needs it in %s", async (code, expected) => {
    expect(await readsIn(replacing(code))).toBe(expected);
  });

  it.each([
    [
      "let part = body.error; if (!part) { return 1; } part = body.detail; m = part.text;",
      "error? detail{text}",
    ],
    [
      "let part = body.error; m = part; part = body.detail; if (part) { m = part.text; }",
      "error detail?{text}",
    ],
    [
      "let part = body.error; m = part ?? 1; part = body.detail; m = part ?? 1;",
      "error? detail?",
    ],
    ["let part = null; part = body.detail; m = part.text;", "detail{text}"],
    ["let part = null; part = body.detail; if (part) { m = 1; }", "detail?"],
    ["let part = null; part = body.detail;", "detail"],
    [
      "let part: any = 1; if (options) { part = body.detail; } m = part;",
      "detail",
    ],
    ["let part; if (options) { part = body.detail; } m = part;", "detail"],
    ["let part; part = body.detail; m = part;", "detail"],
    [
      "let from = body; if (options) { from = body.data; } if (from.error) { m = 1; }",
      "error? data{error?}",
    ],
  ])(
    "goes by the value a name has at the read in %s",
    async (code, expected) => {
      expect(await readsIn(replacing(code))).toBe(expected);
    },
  );

  it("needs a field that's only compared with a value", async () => {
    expect(
      await readsIn(replacing('if (body.code === "LIMIT") { m = 1; }')),
    ).toBe("code");
    expect(
      await readsIn(
        replacing('switch (body.code) { case "LIMIT": m = 1; break; }'),
      ),
    ).toBe("code");
  });
});

describe("a field that can be null", () => {
  const pageIn = async (code: string) => {
    const shape = await bodyShapeOf(replacing(code));
    const page = shape?.type === "record" ? shape.properties.page : undefined;
    const sent = page === undefined ? undefined : shapeWhereSent(page);
    return sent?.type === "record" ? sent.nullSafe === true : undefined;
  };

  it.each([
    "if (body.page) { m = body.page.next; }",
    "const page = body.page; if (page) { m = page.next; }",
    "if (body.page !== null) { m = body.page.next; }",
    "if (!body.page) { return 1; } m = body.page.next;",
    "m = body.page ? body.page.next : 1;",
    "m = body.page && body.page.next;",
    "const page = body.page; m = page ? page.next : 1;",
  ])("isn't read as an object in %s", async (code) => {
    expect(await pageIn(code)).toBe(true);
  });

  it.each([
    "m = body.page.next;",
    "if (body.page !== undefined) { m = body.page.next; }",
    "m = body.page ? 1 : body.page.next;",
    "m = body.page.next; if (body.page) { log(); }",
    "if (body.page) { log(); } m = body.page.next;",
  ])("is read as an object in %s", async (code) => {
    expect(await pageIn(code)).toBe(false);
  });
});

describe("a field the code has a default for", () => {
  it.each([
    ["return body.items ?? [];", ["items"]],
    ["return body.items || [];", ["items"]],
    ["const { items = [] } = body; return items;", ["items"]],
    ["const { items = makeList() } = body; return items;", ["items"]],
    [
      "const { page: { items = [] } = {} } = body; return items;",
      ["page.items"],
    ],
    ["const items = body.items ?? []; return items.map(String);", ["items"]],
    ["const { items } = body; return items ?? [];", ["items"]],
    ["return body.items ?? body.results ?? [];", ["items|results"]],
    ["return body.data?.items ?? body.items ?? [];", ["data.items|items"]],
    ["return body.page?.total ?? 0;", ["page.total"]],
    [
      "return { items: body.items ?? [], total: body.total ?? 0 };",
      ["items", "total"],
    ],
  ])("%s", async (code, expected) => {
    expect(await defaultedIn(code)).toEqual(expected);
  });

  it.each([
    "return body.items;",
    "return body.items ?? body.results;",
    "return body.items ? body.items : [];",
    "return body.items ?? body;",
    "return body.items ?? normalize(body);",
    "return body.items ?? res;",
    "return Array.isArray(body) ? body : body.items ?? body;",
  ])("none in %s", async (code) => {
    expect(await defaultedIn(code)).toEqual([]);
  });
});
