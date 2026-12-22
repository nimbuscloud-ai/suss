import { describe, expect, it } from "vitest";

import { parseRuby } from "../parser.js";
import { predicateOf } from "./predicates.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { RbNode } from "../parser.js";

/** The condition node of `x = 1 if <source>`, the node a branch is gated on. */
async function conditionOf(source: string): Promise<RbNode> {
  const tree = await parseRuby(`x = 1 if ${source}\n`);
  const modifier = tree.rootNode.namedChildren[0] as RbNode;
  return modifier.childForFieldName("condition") as RbNode;
}

const read = async (source: string) => predicateOf(await conditionOf(source));

describe("what a Ruby condition says", () => {
  it("reads a comparison against a literal, the form a status test takes", async () => {
    expect(await read("response.status == 404")).toEqual({
      type: "comparison",
      left: { type: "dependency", name: "response", accessChain: ["status"] },
      op: "eq",
      right: { type: "literal", value: 404 },
    });
  });

  it("reads a literal written with an underscore as the number it is", async () => {
    expect(await read("response.status == 4_04")).toMatchObject({
      right: { type: "literal", value: 404 },
    });
  });

  it("reads through the conversion a string status is put through", async () => {
    expect(await read("response.code.to_i == 404")).toMatchObject({
      left: { type: "dependency", name: "response", accessChain: ["code"] },
    });
  });

  it("reads each operator the IR models", async () => {
    const cases: [string, string][] = [
      ["a.b == 1", "eq"],
      ["a.b != 1", "neq"],
      ["a.b > 1", "gt"],
      ["a.b >= 1", "gte"],
      ["a.b < 1", "lt"],
      ["a.b <= 1", "lte"],
    ];
    for (const [source, op] of cases) {
      const predicate = await read(source);
      expect(predicate.type === "comparison" && predicate.op, source).toBe(op);
    }
  });

  it("reads nil? as a null check on what it was asked of", async () => {
    expect(await read("order.nil?")).toEqual({
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "order" },
      negated: false,
    });
  });

  it("reads a member read as a truthiness check", async () => {
    expect(await read("response.success?")).toMatchObject({
      type: "truthinessCheck",
      subject: {
        type: "dependency",
        name: "response",
        accessChain: ["success?"],
      },
    });
  });

  it("reads ! as a negation of what it applies to", async () => {
    expect(await read("!flag")).toEqual({
      type: "negation",
      operand: {
        type: "truthinessCheck",
        subject: { type: "unresolved", sourceText: "flag" },
        negated: false,
      },
    });
  });

  it("reads && and || as the compound they are", async () => {
    expect(await read("a.b == 1 && c.d == 2")).toMatchObject({
      type: "compound",
      op: "and",
    });
    expect(await read("a.b == 1 || c.d == 2")).toMatchObject({
      type: "compound",
      op: "or",
    });
  });

  it("keeps a string and a boolean literal as literals", async () => {
    expect(await read("role.name == 'admin'")).toMatchObject({
      right: { type: "literal", value: "admin" },
    });
    expect(await read("flag.set == true")).toMatchObject({
      right: { type: "literal", value: true },
    });
  });

  it("leaves a call with arguments unresolved rather than reading it as a member", async () => {
    expect(await read("response.header('x') == 'y'")).toMatchObject({
      left: { type: "unresolved" },
    });
  });

  it("reads through parentheses", async () => {
    expect(await read("(order.nil?)")).toEqual(await read("order.nil?"));
  });

  describe("two tests in one method", () => {
    const textOf = (ref: ValueRef) =>
      ref.type === "unresolved" ? ref.sourceText : JSON.stringify(ref);

    /** What each trailing `if` in a method with this body tests: the left side, or the whole of any other test. */
    async function subjectsIn(...body: string[]): Promise<string[]> {
      const tree = await parseRuby(
        ["def show", ...body.map((line) => `  ${line}`), "end"].join("\n"),
      );
      return tree.rootNode
        .descendantsOfType("if_modifier")
        .flatMap((test) => test?.childForFieldName("condition") ?? [])
        .map((condition) => predicateOf(condition))
        .flatMap((test) => {
          if (test.type === "comparison") {
            return [textOf(test.left)];
          }
          return test.type === "opaque" ? [test.sourceText] : [];
        });
    }

    it.each([
      ["Event.where(id: a).count", "Event.where(owner: b).count"],
      ["Event.where(id: a).first.state", "Event.where(id: b).first.state"],
      ["Faraday.get(a).status", "Faraday.get(b).status"],
      ["items.select { |i| i.ok }.size", "items.select { |i| i.old }.size"],
    ])("keeps the arguments of %s and %s", async (one, other) => {
      expect(
        await subjectsIn(
          `head 404 if ${one} == 0`,
          `head 403 if ${other} == 0`,
        ),
      ).toEqual([one, other]);
      expect(
        await subjectsIn(
          `mine = ${one}`,
          `theirs = ${other}`,
          "head 404 if mine == 0",
          "head 403 if theirs == 0",
        ),
      ).toEqual(["mine", "theirs"]);
    });

    it("keeps the arguments where a member is tested for truth", async () => {
      expect(
        await subjectsIn(
          "head 404 if Event.where(id: params[:id]).none?",
          "head 403 if Event.where(owner: current_user).none?",
        ),
      ).toEqual([
        "Event.where(id: params[:id]).none?",
        "Event.where(owner: current_user).none?",
      ]);
    });

    it("reads the same lookup written twice as the same test", async () => {
      const [first, second] = await subjectsIn(
        "head 404 if Event.where(id: a).none?",
        "head 404 if Event.where(id: a).none?",
      );
      expect(first).toBe(second);
    });

    it("keeps a local's name when what it copied may have changed since", async () => {
      expect(
        await subjectsIn(
          "before = task.status",
          "task.status = wanted",
          "head 409 if before == task.status",
          "head 409 if before == 'open'",
        ),
      ).toEqual(["before", "before"]);
    });
  });

  it("leaves an operator the IR does not model opaque", async () => {
    expect((await read("a.b + c.d")).type).toBe("opaque");
  });

  it("leaves anything it does not model opaque, with its own text", async () => {
    expect(await read("items.include?(order)")).toMatchObject({
      type: "opaque",
      reason: "complexExpression",
    });
  });
});
