// The parameter list the lowering hands the evaluator. What the
// evaluator then does with these names is covered in evaluator.test.ts.
import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { typescriptLowering } from "./lowering.js";

import type { Parameter } from "@suss/values";
import type { Node } from "ts-morph";

/** The parameters of the single function declared in `source`. */
function parametersOf(source: string): readonly Parameter<Node>[] {
  const project = createTestProject();
  const file = project.createSourceFile("/repo.ts", source);
  const fn = file.getFunctionOrThrow("route");
  const shape = typescriptLowering({ rows: [] }).functionOf(fn);
  return shape?.parameters ?? [];
}

/** Each parameter as its name, the argument it reads, and its default. */
function shapesOf(source: string) {
  return parametersOf(source).map((parameter) => ({
    name: parameter.name,
    position: parameter.position ?? null,
    path: parameter.path ?? null,
    default: parameter.default?.getText() ?? null,
  }));
}

describe("parameter lowering", () => {
  it("keeps a plain parameter and its default", () => {
    expect(shapesOf(`function route(prefix = "/") { return prefix; }`)).toEqual(
      [{ name: "prefix", position: 0, path: null, default: `"/"` }],
    );
  });

  it("gives an object binding pattern one name per property", () => {
    expect(
      shapesOf("function route({ prefix, method }: any) { return prefix; }"),
    ).toEqual([
      { name: "prefix", position: 0, path: ["prefix"], default: null },
      { name: "method", position: 0, path: ["method"], default: null },
    ]);
  });

  it("binds a renamed property to the local name", () => {
    expect(
      shapesOf("function route({ prefix: p }: any) { return p; }"),
    ).toEqual([{ name: "p", position: 0, path: ["prefix"], default: null }]);
  });

  it("gives a nested pattern a path of two", () => {
    expect(
      shapesOf("function route({ opts: { prefix } }: any) { return prefix; }"),
    ).toEqual([
      {
        name: "prefix",
        position: 0,
        path: ["opts", "prefix"],
        default: null,
      },
    ]);
  });

  it("keeps an element default", () => {
    expect(
      shapesOf(`function route({ prefix = "/" }: any) { return prefix; }`),
    ).toEqual([
      { name: "prefix", position: 0, path: ["prefix"], default: `"/"` },
    ]);
  });

  it("reads a quoted property name", () => {
    expect(
      shapesOf(`function route({ "x-prefix": p }: any) { return p; }`),
    ).toEqual([{ name: "p", position: 0, path: ["x-prefix"], default: null }]);
  });

  it("keeps the declared position of a parameter a pattern shifted", () => {
    expect(
      shapesOf(
        "function route({ prefix, method }: any, suffix: string) { return suffix; }",
      ),
    ).toEqual([
      { name: "prefix", position: 0, path: ["prefix"], default: null },
      { name: "method", position: 0, path: ["method"], default: null },
      { name: "suffix", position: 1, path: null, default: null },
    ]);
  });

  it("drops a rest element, a computed property and an array pattern", () => {
    expect(
      shapesOf(
        "function route({ ...rest }: any, [first]: any[]) { return first; }",
      ),
    ).toEqual([]);
    expect(
      shapesOf(`const k = "p"; function route({ [k]: v }: any) { return v; }`),
    ).toEqual([]);
  });

  it("keeps the default a whole pattern carries beside each name", () => {
    const parameters = parametersOf(
      `function route({ prefix, ...rest }: any = { prefix: "/" }) { return prefix; }`,
    );
    expect(
      parameters.map((parameter) => ({
        name: parameter.name,
        path: parameter.path ?? null,
        patternDefault: parameter.patternDefault?.getText() ?? null,
      })),
    ).toEqual([
      { name: "prefix", path: ["prefix"], patternDefault: `{ prefix: "/" }` },
    ]);
  });
});

describe("enum member lowering", () => {
  it("lowers a member the checker gives a value to that literal, and keeps a computed member a member read", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/codes.ts",
      [
        "export enum Status { Gone = 410, Later = Gone + 1 }",
        'export enum Code { Gone = "GONE" }',
        'export enum Computed { Length = "abc".length }',
      ].join("\n"),
    );
    const file = project.createSourceFile(
      "/repo.ts",
      'import { Code, Computed, Status } from "./codes";\nexport const reads = [Status.Gone, Status.Later, Code["Gone"], Computed.Length];',
    );
    const reads = file
      .getVariableDeclarationOrThrow("reads")
      .getInitializerIfKindOrThrow(SyntaxKind.ArrayLiteralExpression)
      .getElements();
    const lowering = typescriptLowering({ rows: [] });

    expect(
      reads.map((read) => {
        const shape = lowering.expression(read);
        return shape.kind === "literal" ? shape.value : shape.kind;
      }),
    ).toEqual([410, 411, "GONE", "member"]);
  });
});
