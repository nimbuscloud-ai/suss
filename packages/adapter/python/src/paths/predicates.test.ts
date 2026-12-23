import { describe, expect, it } from "vitest";

import { parsePython } from "../parser.js";
import { predicateOf } from "./predicates.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { PyNode } from "../parser.js";

/** The condition of `if <source>:`, which is what a branch is gated on. */
async function conditionOf(source: string): Promise<PyNode> {
  const tree = await parsePython(`if ${source}:\n    pass\n`);
  const statement = tree.rootNode.namedChildren[0] as PyNode;
  return statement.childForFieldName("condition") as PyNode;
}

const read = async (source: string) => predicateOf(await conditionOf(source));

/** The condition of the `if` written after `before`, so a name the module binds is in scope. */
async function conditionAfter(
  before: string[],
  source: string,
): Promise<PyNode> {
  const tree = await parsePython(
    `${before.join("\n")}\nif ${source}:\n    pass\n`,
  );
  const statement = tree.rootNode.namedChildren.find(
    (child) => child?.type === "if_statement",
  ) as PyNode;
  return statement.childForFieldName("condition") as PyNode;
}

describe("what a condition says", () => {
  it("reads `is None` as a null check", async () => {
    expect(await read("order is None")).toEqual({
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "order" },
      negated: false,
    });
  });

  it("reads `is not None` as a negated null check", async () => {
    expect(await read("order is not None")).toEqual({
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "order" },
      negated: true,
    });
  });

  it("reads a null check written the other way round", async () => {
    expect(await read("None is order")).toEqual({
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "order" },
      negated: false,
    });
  });

  it("reads a comparison against a literal, which is what a status test looks like", async () => {
    // The checker asks which member the test reads, so the parts of the
    // name are what it gets rather than the text they were written as.
    expect(await read("response.status_code == 404")).toEqual({
      type: "comparison",
      left: {
        type: "dependency",
        name: "response",
        accessChain: ["status_code"],
      },
      op: "eq",
      right: { type: "literal", value: 404 },
    });
  });

  it("reads a member of a member as the whole chain", async () => {
    expect(await read("result.response.status_code == 404")).toMatchObject({
      left: {
        type: "dependency",
        name: "result",
        accessChain: ["response", "status_code"],
      },
    });
  });

  it("leaves a name with a call in it unresolved", async () => {
    expect(await read("response.json().get('code') == 404")).toMatchObject({
      left: { type: "unresolved" },
    });
  });

  it("reads each operator the IR models", async () => {
    const cases: [string, string][] = [
      ["a == b", "eq"],
      ["a != b", "neq"],
      ["a > b", "gt"],
      ["a >= b", "gte"],
      ["a < b", "lt"],
      ["a <= b", "lte"],
    ];
    for (const [source, op] of cases) {
      const predicate = await read(source);
      expect(predicate.type === "comparison" && predicate.op, source).toBe(op);
    }
  });

  it("reads a bare name as a truthiness check", async () => {
    expect(await read("missing")).toEqual({
      type: "truthinessCheck",
      subject: { type: "unresolved", sourceText: "missing" },
      negated: false,
    });
  });

  it("reads `not` as a negation of what it applies to", async () => {
    expect(await read("not found")).toEqual({
      type: "negation",
      operand: {
        type: "truthinessCheck",
        subject: { type: "unresolved", sourceText: "found" },
        negated: false,
      },
    });
  });

  it("reads through parentheses", async () => {
    expect(await read("(order is None)")).toEqual(await read("order is None"));
  });

  it("keeps a string and a boolean literal as literals", async () => {
    expect(await read("role == 'admin'")).toMatchObject({
      right: { type: "literal", value: "admin" },
    });
    expect(await read("flag == True")).toMatchObject({
      right: { type: "literal", value: true },
    });
  });

  it("reads a status written as a named constant as the number behind the name", async () => {
    const condition = await conditionAfter(
      ["NOT_FOUND = 404"],
      "response.status_code == NOT_FOUND",
    );
    expect(predicateOf(condition)).toMatchObject({
      right: { type: "literal", value: 404 },
    });
  });

  it("reads a name an f-string folds as the string it comes down to", async () => {
    const condition = await conditionAfter(
      ['ENV = "prod"', 'BUCKET = f"assets-{ENV}"'],
      "bucket == BUCKET",
    );
    expect(predicateOf(condition)).toMatchObject({
      right: { type: "literal", value: "assets-prod" },
    });
  });

  describe("two tests in one function", () => {
    const textOf = (ref: ValueRef) =>
      ref.type === "unresolved" ? ref.sourceText : JSON.stringify(ref);

    /** What each `if` in a function with this body tests: the left side, or the whole of a truth test. */
    async function subjectsIn(...body: string[]): Promise<string[]> {
      const tree = await parsePython(
        ["def view():", ...body.map((line) => `    ${line}`)].join("\n"),
      );
      return tree.rootNode
        .descendantsOfType("if_statement")
        .flatMap((test) => test?.childForFieldName("condition") ?? [])
        .map((condition) => predicateOf(condition))
        .flatMap((test) => {
          if (test.type === "comparison") {
            return [textOf(test.left)];
          }
          return test.type === "truthinessCheck" ? [textOf(test.subject)] : [];
        });
    }

    it.each([
      ["Event.where(id=a).count", "Event.where(owner=b).count"],
      ["Event.filter(id=a).count()", "Event.filter(id=b).count()"],
      ["session.get(a).status_code", "session.get(b).status_code"],
      ["type(a).__name__", "type(b).__name__"],
    ])("keeps the arguments of %s and %s", async (one, other) => {
      expect(
        await subjectsIn(`if ${one} == 0: pass`, `if ${other} == 0: pass`),
      ).toEqual([one, other]);
      expect(
        await subjectsIn(
          `mine = ${one}`,
          `theirs = ${other}`,
          "if mine == 0: pass",
          "if theirs == 0: pass",
        ),
      ).toEqual(["mine", "theirs"]);
    });

    it("keeps the arguments where a member is tested for truth", async () => {
      expect(
        await subjectsIn(
          "if Event.where(open=True).any: pass",
          "if Event.where(open=False).any: pass",
        ),
      ).toEqual(["Event.where(open=True).any", "Event.where(open=False).any"]);
    });

    it("reads the same lookup written twice as the same test", async () => {
      const [first, second] = await subjectsIn(
        "if Event.where(id=a).count == 0: pass",
        "if Event.where(id=a).count == 0: pass",
      );
      expect(first).toBe(second);
    });

    it("keeps a local's name when what it copied may have changed since", async () => {
      expect(
        await subjectsIn(
          "before = task.status",
          "task.status = wanted",
          "if before != task.status: pass",
          "if before == 'open': pass",
        ),
      ).toEqual(["before", "before"]);
    });
  });

  it("leaves anything it does not model opaque, with its own text", async () => {
    const predicate = await read("a in b");
    expect(predicate).toEqual({
      type: "opaque",
      sourceText: "a in b",
      reason: "complexExpression",
    });
  });

  it("leaves a call opaque rather than guessing what it returns", async () => {
    expect((await read("is_ready()")).type).toBe("opaque");
  });
});
