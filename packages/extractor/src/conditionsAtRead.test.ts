import { expect, it } from "vitest";

import {
  conditionsPassed,
  environmentEntry,
  variablesWithin,
  withPreconditions,
} from "./conditionsAtRead.js";

import type { Effect, Predicate } from "@suss/behavioral-ir";

const isReady: Predicate = {
  type: "opaque",
  sourceText: "ready",
  reason: "complexExpression",
};

const call: Effect = {
  type: "invocation",
  callee: "connect",
  args: [],
  async: false,
};

it("puts conditions on an effect that has somewhere to put them and has none yet", () => {
  const withReady = { ...call, preconditions: [isReady] };
  expect(withPreconditions(call, [isReady])).toEqual(withReady);
  expect(withPreconditions(call, [])).toBe(call);
  expect(withPreconditions(withReady, [isReady, isReady])).toBe(withReady);
  const change: Effect = { type: "stateChange", variable: "open" };
  expect(withPreconditions(change, [isReady])).toBe(change);
});

it("turns a test round when the read comes after it failed", () => {
  const passed = [
    { test: "ready", outcome: true },
    { test: "ready", outcome: false },
  ];
  expect(conditionsPassed(passed, () => isReady)).toEqual([
    isReady,
    { type: "negation", operand: isReady },
  ]);
});

it("finds the outermost parts of a test that are variables", () => {
  interface Part {
    readonly id: number;
    readonly name?: string;
    readonly parts: readonly Part[];
  }
  const inner: Part = { id: 3, name: "KIND", parts: [] };
  const read: Part = { id: 2, name: "KIND", parts: [inner] };
  const test: Part = { id: 1, parts: [read, { id: 4, parts: [] }] };
  const found = variablesWithin(
    [test],
    ({ parts }) => parts,
    ({ name }) => (name === undefined ? null : environmentEntry("ENV", name)),
  );
  expect([...found]).toEqual([[2, environmentEntry("ENV", "KIND")]]);
});
