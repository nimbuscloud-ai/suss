import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { NO_BARRIERS } from "../walk/descent.js";
import {
  isJsonMediaType,
  isTextBodyShape,
  setsJsonContentTypeInBody,
  withoutJsonTextBodies,
} from "./jsonContentType.js";

import type { ContentTypeWritePattern, RawBranch } from "@suss/extractor";
import type { FunctionDeclaration } from "ts-morph";

function parseFunc(code: string): FunctionDeclaration {
  const project = createTestProject();
  const file = project.createSourceFile("/handler.ts", code);
  const fn = file.getFunctions()[0];
  if (fn === undefined) {
    throw new Error("expected function");
  }
  return fn;
}

function makeBranch(
  kind: RawBranch["terminal"]["kind"],
  shape: NonNullable<RawBranch["terminal"]["body"]>["shape"] | null,
): RawBranch {
  return {
    conditions: [],
    terminal: {
      kind,
      statusCode: { type: "literal", value: 200 },
      body: shape === null ? null : { typeText: null, shape },
      exceptionType: null,
      message: null,
      component: null,
      delegateTarget: null,
      emitEvent: null,
      renderTree: null,
      location: { start: 1, end: 1 },
    },
    effects: [],
    location: { start: 1, end: 1 },
    isDefault: true,
  };
}

describe("jsonContentType", () => {
  it("recognizes JSON media types, +json suffixes, charset parameters, and shorthands", () => {
    expect(isJsonMediaType("application/json")).toBe(true);
    expect(isJsonMediaType("Application/JSON; charset=utf-8")).toBe(true);
    expect(isJsonMediaType("application/problem+json")).toBe(true);
    expect(isJsonMediaType("json", ["json"])).toBe(true);
    expect(isJsonMediaType(".json", ["json"])).toBe(true);
    expect(isJsonMediaType("json")).toBe(false);
    expect(isJsonMediaType("text/plain")).toBe(false);
    expect(isJsonMediaType("")).toBe(false);
  });

  it("identifies text-only body shapes and clears only text response bodies when JSON content type is set", () => {
    expect(isTextBodyShape({ type: "text" })).toBe(true);
    expect(isTextBodyShape({ type: "literal", value: '{"ok":true}' })).toBe(
      true,
    );
    expect(isTextBodyShape({ type: "literal", value: 42 })).toBe(false);
    expect(
      isTextBodyShape({
        type: "union",
        variants: [{ type: "text" }, { type: "literal", value: "a" }],
      }),
    ).toBe(true);
    expect(
      isTextBodyShape({
        type: "union",
        variants: [{ type: "text" }, { type: "number" }],
      }),
    ).toBe(false);
    expect(isTextBodyShape({ type: "record", properties: {} })).toBe(false);

    const textBranch = makeBranch("response", { type: "text" });
    const objBranch = makeBranch("response", {
      type: "record",
      properties: { id: { type: "text" } },
    });
    const nullBranch = makeBranch("response", null);
    const returnBranch = makeBranch("return", { type: "text" });

    expect(
      withoutJsonTextBodies(
        [textBranch, objBranch, nullBranch, returnBranch],
        false,
      ),
    ).toEqual([textBranch, objBranch, nullBranch, returnBranch]);

    const cleared = withoutJsonTextBodies(
      [textBranch, objBranch, nullBranch, returnBranch],
      true,
    );
    expect(cleared[0]?.terminal.body).toBeNull();
    expect(cleared[1]?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { id: { type: "text" } },
    });
    expect(cleared[2]?.terminal.body).toBeNull();
    expect(cleared[3]?.terminal.body?.shape).toEqual({ type: "text" });
  });

  it("detects mime calls, header pair calls, and header object calls on the response parameter", () => {
    const patterns: ContentTypeWritePattern[] = [
      {
        type: "parameterMethodCall",
        parameterPosition: 1,
        method: "type",
        mimeArgument: 0,
        shorthands: ["json"],
        passThroughMethods: ["status"],
      },
      {
        type: "parameterMethodCall",
        parameterPosition: 1,
        method: "set",
        nameArgument: 0,
        valueArgument: 1,
        headersArgument: 0,
        passThroughMethods: ["status"],
      },
      {
        type: "parameterMethodCall",
        parameterPosition: 1,
        method: "writeHead",
        headersArgument: 1,
      },
      {
        type: "parameterMethodCall",
        parameterPosition: 1,
        method: "barePair",
        nameArgument: 0,
        valueArgument: 1,
      },
    ];

    expect(
      setsJsonContentTypeInBody(
        parseFunc("function h(req: any, res: any) { res.send('x'); }"),
        [],
        { barriers: NO_BARRIERS },
      ),
    ).toBe(false);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          'function h(req: any, res: any) { res.status(200).type("json").send(raw); }',
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(true);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          "function h(req: any, res: any) { res.type(); function inner() { res.type('json'); } }",
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(false);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          'function h(req: any, res: any) { res.set("X-Other", "1"); res.set("Content-Type", "application/json"); }',
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(true);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          'function h(req: any, res: any) { if (req.q) { res.type("json"); return res.send(raw); } res.type("text/plain"); return res.send("plain"); }',
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(true);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          'function h(req: any, res: any) { res.type("text/plain"); res.set("Content-Type", "text/html"); }',
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(false);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          "function h(req: any, res: any, mime: string) { res.type(mime); }",
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(true);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          "function h(req: any, res: any, headers: Record<string, string>) { res.set(headers); }",
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(true);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          "function h(req: any, res: any, name: string, val: string) { res.set(name, val); }",
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(true);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          'function h(req: any, res: any, extra: Record<string, string>) { res.set({ ...extra, "X-Id": "1" }); }',
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(true);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          'function h(req: any, res: any) { res.set({ "Content-Type": "application/problem+json" }); }',
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(true);

    expect(
      setsJsonContentTypeInBody(
        parseFunc(
          'function h(req: any, res: any) { res.writeHead(200); res.writeHead(200, "OK"); res.set({ "X-Id": "1" }); res.set({ "Content-Type": "text/plain" }); res.barePair("only-one"); }',
        ),
        patterns,
        { barriers: NO_BARRIERS },
      ),
    ).toBe(false);
  });
});
