import { describe, expect, it } from "vitest";

import {
  fieldsWithDefault,
  isOptionalShape,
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

/** What `load` reads off the parsed body, with `body` as the code after it. */
async function bodyShapeOf(body: string): Promise<TypeShape | undefined> {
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
  const input = summary?.transitions.at(-1)?.expectedInput;
  return input?.type === "record" ? input.properties.json : undefined;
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
