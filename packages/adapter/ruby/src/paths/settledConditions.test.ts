import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { field } from "../ast.js";
import { emitValueFacts } from "../facts/values.js";
import { parseRuby } from "../parser.js";
import { bindEvaluator, methodDefinitionsIn } from "../values/evaluator.js";
import { settledConditionOf } from "./settledConditions.js";

const FILE = "/app/orders.rb";

/** The condition of the last `if` in `def check`, and what it comes to on every run. */
async function settled(source: string) {
  const { rootNode: root } = await parseRuby(source);
  expect(root.hasError).toBe(false);
  const db = new Database();
  emitValueFacts(db, FILE, root);
  bindEvaluator(db, {
    files: [{ file: FILE, root }],
    definitions: new Map(methodDefinitionsIn(FILE, root)),
  });
  const condition = root
    .descendantsOfType("method")
    .filter((method) => field(method, "name")?.text === "check")
    .flatMap((method) => method.descendantsOfType(["if", "if_modifier"]))
    .flatMap((test) => field(test, "condition") ?? [])
    .at(-1);
  if (condition === undefined) {
    throw new Error("check has no if");
  }
  return settledConditionOf(condition, db);
}

const STARTS = ["[]", "[1]", "{}", "{ a: 1 }", '""'];

/** A `<<` on its own line reads as an assignment, so nothing about the name settles after one. */
const APPENDS = ["box << 1", "box << 1 if flag"];

const CHANGES = [
  "nil",
  "first, second = fill(box)",
  "rows.each { |row| box << row }",
  "flag && box.push(1)",
  "box.clear",
  "box[0] = 1",
  "kept = box\n    kept.clear",
];

const TESTS = [
  "box.empty?",
  "!box.empty?",
  "not box.empty?",
  "box.any?",
  "box.none?",
  "box.nil?",
  "box&.empty?",
  "box.length",
  "box.size",
  "box.count",
  "box.size.zero?",
  "box.length == 0",
  "box.size > 0",
  "box == []",
  "box != {}",
  "box.first",
  "box[0]",
  "box.blank?",
  "box.present?",
  "bare?(box)",
  "!bare?(box)",
  "counted(box)",
];

/** A method that starts with a container, changes it one way, and tests it. */
const check = (start: string, change: string, test: string) => `
class Orders
  def check(flag, rows)
    box = ${start}
    ${change}
    if ${test}
      nil
    end
  end

  private

  def bare?(one)
    one.empty?
  end

  def counted(one)
    one.size
  end
end
`;

describe("a condition on what is in a container", () => {
  describe.each([...CHANGES, ...APPENDS])("after %s", (change) => {
    it.each(
      STARTS.flatMap((start) => TESTS.map((test) => [test, start] as const)),
    )(
      "is left alone when it is %s and it starts as %s",
      async (test, start) => {
        expect(await settled(check(start, change, test))).toBeNull();
      },
    );
  });

  describe.each(CHANGES)("after %s", (change) => {
    it.each(STARTS)(
      "settles on the container itself, which is true in Ruby, when it starts as %s",
      async (start) => {
        expect(await settled(check(start, change, "box"))).toMatchObject({
          truth: true,
          every: "truthy",
        });
      },
    );
  });
});
