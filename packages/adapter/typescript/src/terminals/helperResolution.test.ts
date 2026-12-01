// helperResolution.test.ts: reading a project's own response helper.
//
// A handler that returns through a helper of the project's own gives the
// pack nothing to match on but the helper's name, and a pack that guesses
// the argument order from the name gets it wrong half the time. These
// cover reading the helper instead of guessing.

import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { findTerminals } from "./index.js";

import type { TerminalPattern } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";

/** The AWS Lambda pack's response declaration, which gives no helper. */
const RESPONSE_SHAPE: TerminalPattern = {
  kind: "response",
  match: { type: "returnShape", requiredProperties: ["statusCode"] },
  extraction: {
    statusCode: { from: "property", name: "statusCode" },
    body: { from: "property", name: "body", unwrapJsonStringify: true },
  },
};

function terminalsFor(
  source: string,
  patterns: TerminalPattern[] = [RESPONSE_SHAPE],
) {
  const project = createTestProject();
  const file = project.createSourceFile("handler.ts", source);
  const handler = file
    .getDescendantsOfKind(SyntaxKind.FunctionDeclaration)
    .find((fn) => fn.getName() === "handler") as FunctionRoot | undefined;
  if (handler === undefined) {
    throw new Error("the fixture needs a function named handler");
  }
  return findTerminals(handler, patterns);
}

describe("reading a local response helper", () => {
  it("reads the status from whichever argument the helper puts it in", () => {
    const terminals = terminalsFor(`
      function json(statusCode: number, payload: unknown) {
        return { statusCode, headers: {}, body: JSON.stringify(payload) };
      }
      export function handler() {
        return json(200, { status: "ok" });
      }
    `);

    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
    expect(terminals[0]?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { status: { type: "literal", value: "ok" } },
    });
  });

  it("reads the other argument order from the same declaration", () => {
    const terminals = terminalsFor(`
      function json(payload: unknown, statusCode: number) {
        return { statusCode, body: JSON.stringify(payload) };
      }
      export function handler() {
        return json({ status: "ok" }, 201);
      }
    `);

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 201,
    });
    expect(terminals[0]?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { status: { type: "literal", value: "ok" } },
    });
  });

  it("does not care what the helper is called", () => {
    const terminals = terminalsFor(`
      function respond(statusCode: number, payload: unknown) {
        return { statusCode, body: JSON.stringify(payload) };
      }
      export function handler() {
        return respond(404, { error: "gone" });
      }
    `);

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 404,
    });
  });

  it("stands in a parameter's default when the caller omits it", () => {
    const terminals = terminalsFor(`
      function redirect(location: string, cookie?: string, statusCode = 302) {
        return { statusCode, headers: { location }, body: "" };
      }
      export function handler() {
        return redirect("/home", "session=1");
      }
    `);

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 302,
    });
  });

  it("prefers an explicit argument over the default", () => {
    const terminals = terminalsFor(`
      function redirect(location: string, cookie?: string, statusCode = 302) {
        return { statusCode, headers: { location }, body: "" };
      }
      export function handler() {
        return redirect("/home", "session=1", 303);
      }
    `);

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 303,
    });
  });

  it.each([
    ["a rename", "{ status: code = 200 }", "{ status: 404 }"],
    ["a quoted key", '{ "status": code = 200 }', "{ status: 404 }"],
    ["a quoted key at the call", "{ status: code }", '{ "status": 404 }'],
  ])("reads the property a parameter takes under %s", (_, pattern, passed) => {
    const terminals = terminalsFor(`
      function respond(${pattern}: { status?: number }) {
        return { statusCode: code, body: "" };
      }
      export function handler() {
        return respond(${passed});
      }
    `);

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 404,
    });
  });

  it("does not take the default for a property the source computes", () => {
    const terminals = terminalsFor(`
      function respond({ ["status"]: code = 200 }: { status?: number }) {
        return { statusCode: code, body: "" };
      }
      export function handler() {
        return respond({ status: 404 });
      }
    `);

    expect(terminals[0]?.terminal.statusCode).not.toEqual({
      type: "literal",
      value: 200,
    });
  });

  /** The status of a helper with this parameter list and first statement, called with `passed`. */
  function statusOfHelper(parameters: string, write: string, passed: string) {
    return terminalsFor(`
      declare const given: any;
      function respond(${parameters}) {
        ${write}
        return { statusCode: code, body: "" };
      }
      export function handler() {
        return respond(${passed});
      }
    `)[0]?.terminal.statusCode;
  }

  it.each([
    ["nothing writes it", "code?: any", "", "404"],
    [
      "nothing writes the name a pattern takes",
      "{ code }: any",
      "",
      "{ code: 404 }",
    ],
  ])(
    "reads the status a caller passes when %s",
    (_, parameters, write, passed) => {
      expect(statusOfHelper(parameters, write, passed)).toEqual({
        type: "literal",
        value: 404,
      });
    },
  );

  it.each([
    ["the helper sets it", "code?: any", "code = given;", "404"],
    ["a branch sets it", "code?: any", "if (given) { code = 500; }", "404"],
    ["a pattern sets it", "code?: any", "[code] = given;", "404"],
    ["it is counted up", "code?: any", "code++;", "404"],
    [
      "the helper sets the name a pattern takes",
      "{ code }: any",
      "code = given;",
      "{ code: 404 }",
    ],
    ["the helper sets a default", "code: any = 404", "code = given;", ""],
  ])("leaves the status unread when %s", (_, parameters, write, passed) => {
    expect(statusOfHelper(parameters, write, passed)?.type).not.toBe("literal");
  });

  const NULLISH = ["code ??= 200;", "code = code ?? 200;"];
  const FALSY = ["code ||= 200;", "code = code || 200;"];
  const readsAs = (write: string, passed: string) =>
    statusOfHelper("code?: any", write, passed);

  it.each([
    ...NULLISH.map((write) => [write, "0", 0] as const),
    ...NULLISH.map((write) => [write, "404", 404] as const),
    ...FALSY.map((write) => [write, "404", 404] as const),
  ])("%s keeps a passed %s", (write, passed, value) => {
    expect(readsAs(write, passed)).toEqual({ type: "literal", value });
  });

  it.each(NULLISH)("%s reads an empty string as what is passed", (write) => {
    expect(readsAs(write, '""')).toEqual(readsAs("", '""'));
  });

  it.each([
    ...NULLISH.flatMap((write) => [
      [write, "null"],
      [write, "undefined"],
      [write, ""],
      [write, "given"],
    ]),
    ...FALSY.flatMap((write) => [
      [write, "null"],
      [write, "undefined"],
      [write, ""],
      [write, "given"],
      [write, "0"],
      [write, '""'],
      [write, "false"],
    ]),
  ])("%s does not keep a passed %s", (write, passed) => {
    expect(readsAs(write, passed)).toEqual({
      type: "dynamic",
      sourceText: "code",
    });
  });

  it("does not read a helper that is written again", () => {
    const terminals = terminalsFor(`
      declare function other(): { statusCode: number; body: string };
      let respond = () => ({ statusCode: 404, body: "" });
      respond = other;
      export function handler() {
        return respond();
      }
    `);

    expect(terminals[0]?.terminal.statusCode).not.toEqual({
      type: "literal",
      value: 404,
    });
  });

  it("reads an arrow-function helper", () => {
    const terminals = terminalsFor(`
      const json = (statusCode: number, payload: unknown) => ({
        statusCode,
        body: JSON.stringify(payload),
      });
      export function handler() {
        return json(200, { ok: true });
      }
    `);

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
  });

  it("reads a helper written with an explicit property rather than shorthand", () => {
    const terminals = terminalsFor(`
      function json(code: number, payload: unknown) {
        return { statusCode: code, body: JSON.stringify(payload) };
      }
      export function handler() {
        return json(418, { teapot: true });
      }
    `);

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 418,
    });
  });

  it("drops a branch the caller's arguments cannot reach", () => {
    const terminals = terminalsFor(`
      function json(statusCode: number, payload: unknown) {
        if (statusCode > 399) {
          return { statusCode, body: JSON.stringify({ error: payload }) };
        }
        return { statusCode, body: JSON.stringify(payload) };
      }
      export function handler() {
        return json(200, { status: "ok" });
      }
    `);

    // 200 > 399 is false, so the error branch cannot run here. Reporting
    // both would describe an outcome this call site never produces.
    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
    expect(terminals[0]?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { status: { type: "literal", value: "ok" } },
    });
  });

  it("decides a guard whose number is written with a separator", () => {
    const terminals = terminalsFor(`
      function json(statusCode: number, payload: unknown) {
        if (statusCode < 4_00) {
          return { statusCode, body: JSON.stringify(payload) };
        }
        return { statusCode, body: JSON.stringify({ error: payload }) };
      }
      export function handler() {
        return json(200, { status: "ok" });
      }
    `);

    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { status: { type: "literal", value: "ok" } },
    });
  });

  it("takes the error branch when that is the one the caller reaches", () => {
    const terminals = terminalsFor(`
      function json(statusCode: number, payload: unknown) {
        if (statusCode > 399) {
          return { statusCode, body: JSON.stringify({ error: payload }) };
        }
        return { statusCode, body: JSON.stringify(payload) };
      }
      export function handler() {
        return json(500, "boom");
      }
    `);

    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 500,
    });
    expect(terminals[0]?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { error: { type: "literal", value: "boom" } },
    });
  });

  it("reports one outcome per branch when the guard cannot be decided", () => {
    const terminals = terminalsFor(`
      function json(statusCode: number, payload: unknown, terse: boolean) {
        if (terse) {
          return { statusCode: 204, body: "" };
        }
        return { statusCode, body: JSON.stringify(payload) };
      }
      export function handler(flag: boolean) {
        return json(200, { status: "ok" }, flag);
      }
    `);

    // `terse` is whatever the caller was handed, so both branches stand.
    // The IR expresses that as two transitions, not as one status
    // with a set of possibilities on it.
    const statuses = terminals
      .map((t) =>
        t.terminal.statusCode?.type === "literal"
          ? t.terminal.statusCode.value
          : t.terminal.statusCode?.type,
      )
      .sort();
    expect(statuses).toEqual([200, 204]);
  });

  it("leaves a call it cannot follow alone", () => {
    const terminals = terminalsFor(`
      declare function fromLibrary(x: unknown): { statusCode: number };
      export function handler() {
        return fromLibrary({ status: "ok" });
      }
    `);

    // Nothing to read, and no object written at the return site, so no
    // terminal rather than an invented one.
    expect(terminals).toEqual([]);
  });

  it("still reads an object written at the return site", () => {
    const terminals = terminalsFor(`
      export function handler() {
        return { statusCode: 204, body: "" };
      }
    `);

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 204,
    });
  });

  it("reads an object written with quoted keys, including the keys a pack requires", () => {
    const terminals = terminalsFor(`
      export function handler() {
        return { "statusCode": 201, "body": JSON.stringify({ ok: true }) };
      }
    `);

    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 201,
    });
    expect(terminals[0]?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { ok: { type: "literal", value: true } },
    });
  });

  it("reads the status and the body off quoted keys when the pack requires no key", () => {
    const anyObject: TerminalPattern = {
      ...RESPONSE_SHAPE,
      match: { type: "returnShape" },
    };
    const terminals = terminalsFor(
      `
      export function handler() {
        return { "statusCode": 202, "body": JSON.stringify({ ok: true }) };
      }
    `,
      [anyObject],
    );

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 202,
    });
    expect(terminals[0]?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { ok: { type: "literal", value: true } },
    });
  });
});

describe("a pack naming a library's function", () => {
  const LIBRARY_JSON: TerminalPattern = {
    kind: "response",
    match: {
      type: "functionCall",
      functionName: "json",
      requiresImport: ["react-router"],
    },
    extraction: {
      body: { from: "argument", position: 0 },
      defaultStatusCode: 200,
    },
  };

  it("matches the name when it came from that library", () => {
    const terminals = terminalsFor(
      `
      import { json } from "react-router";
      export function handler() {
        return json({ user: 1 });
      }
    `,
      [LIBRARY_JSON],
    );

    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
  });

  it("matches a sub-path of the same library", () => {
    const terminals = terminalsFor(
      `
      import { json } from "react-router/server";
      export function handler() {
        return json({ user: 1 });
      }
    `,
      [LIBRARY_JSON],
    );

    expect(terminals).toHaveLength(1);
  });

  it("ignores a same-named function the project wrote itself", () => {
    const terminals = terminalsFor(
      `
      import { json } from "~/http/response";
      export function handler() {
        return json(200, { user: 1 });
      }
    `,
      [LIBRARY_JSON],
    );

    // Reading react-router's argument order into someone else's `json`
    // is how the status and body ended up swapped.
    expect(terminals).toEqual([]);
  });

  it("follows an alias back to the library", () => {
    const terminals = terminalsFor(
      `
      import { json as toJson } from "react-router";
      export function handler() {
        return toJson({ user: 1 });
      }
    `,
      [
        {
          ...LIBRARY_JSON,
          match: {
            type: "functionCall",
            functionName: "toJson",
            requiresImport: ["react-router"],
          },
        },
      ],
    );

    expect(terminals).toHaveLength(1);
  });
});

describe("a helper resolved through the store", () => {
  it("reads a helper imported through a project barrel", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/helpers.ts",
      `export function json(statusCode: number, payload: unknown) {
        return { statusCode, body: JSON.stringify(payload) };
      }`,
    );
    project.createSourceFile(
      "/barrel.ts",
      'export { json } from "./helpers.js";',
    );
    const file = project.createSourceFile(
      "/handler.ts",
      `import { json } from "./barrel.js";
      export function handler() {
        return json(201, { ok: true });
      }`,
    );
    const handler = file
      .getDescendantsOfKind(SyntaxKind.FunctionDeclaration)
      .find((fn) => fn.getName() === "handler") as FunctionRoot;

    const store = new ResolutionStore();
    const terminals = findTerminals(
      handler,
      [RESPONSE_SHAPE],
      undefined,
      store,
      undefined,
      (value) => store.resolveCallable(value),
    );
    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 201,
    });
  });
});
