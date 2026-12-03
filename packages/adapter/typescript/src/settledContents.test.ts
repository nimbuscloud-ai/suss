// A condition on what is in a container, such as `box.length === 0`,
// never settles, whatever did or didn't change the container before it.
import { Node } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "./facts/store.js";
import { settledConditionOf } from "./settledConditions.js";

/** The condition of the last `if` in `check`, and what it comes to on every run. */
function settled(source: string) {
  const project = createTestProject();
  const file = project.createSourceFile("/repo.ts", source);
  const check = file.getFunctionOrThrow("check");
  const test = check.getDescendants().filter(Node.isIfStatement).at(-1);
  if (test === undefined) {
    throw new Error("check has no if");
  }
  return settledConditionOf(test.getExpression(), new ResolutionStore());
}

const STARTS = [
  "[]",
  "[1]",
  "{}",
  "{ a: 1 }",
  "new Map()",
  "new Set([1])",
  '""',
];

const CHANGES = [
  "",
  "const [first, second] = fill(box);",
  "rows.forEach((row: any) => box.push(row));",
  "if (flag) box.push(1);",
  "flag && box.push(1);",
  "box.length = 0;",
  "box[0] = 1;",
  "const kept = box; kept.clear();",
];

const TESTS = [
  "box.length === 0",
  "box.length == 0",
  "box.length !== 0",
  "box.length > 0",
  "box.length",
  "!box.length",
  "!!box.length",
  "box?.length",
  "box.size",
  "!box.size",
  "box.size === 0",
  "box[0]",
  "!box[0]",
  "box.a",
  "!box.a",
  "box.includes(1)",
  "Object.keys(box).length",
  "Object.keys(box).length === 0",
  "box === []",
  "bare(box)",
  "!bare(box)",
  "counted(box)",
  "box.length || box.size",
  "flag && box.length",
];

const check = (start: string, change: string, test: string) => `
function bare(one: any) { return one.length === 0; }
function counted(one: any) { return one.size; }
function check(flag: any, rows: any) {
  const box: any = ${start};
  ${change}
  if (${test}) {}
}`;

describe("a condition on what is in a container", () => {
  describe.each(CHANGES)("after %s", (change) => {
    it.each(TESTS)("is left alone when it is %s", (test) => {
      for (const start of STARTS) {
        expect([start, settled(check(start, change, test))]).toEqual([
          start,
          null,
        ]);
      }
    });

    it.each(["[]", "{}"])(
      "settles on the container itself, which is true in JavaScript, when it starts as %s",
      (start) => {
        expect(settled(check(start, change, "box"))).toMatchObject({
          truth: true,
          every: "truthy",
        });
      },
    );
  });
});
