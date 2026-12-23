/**
 * What each parameter of a method is given, for one `def` and one call
 * to it. A value the source doesn't settle prints as `?`, and a list or
 * a hash that may contain more ends in `...`.
 */

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { force, literalOf } from "@suss/values";

import { children } from "./ast.js";
import {
  argumentsPassedBy,
  boundParameters,
  withOptionsAtTheEnd,
} from "./callArguments.js";
import { emitValueFacts } from "./facts/values.js";
import { parseRuby } from "./parser.js";
import { bindEvaluator } from "./values/evaluator.js";

import type { Value } from "@suss/values";
import type { PassedArguments } from "./callArguments.js";
import type { RbNode } from "./parser.js";

/** The first two statements of a file, a method and a call, with the facts to evaluate them. */
async function methodAndCall(source: string) {
  const root = (await parseRuby(source)).rootNode as unknown as RbNode;
  const db = new Database();
  emitValueFacts(db, "/a.rb", root);
  bindEvaluator(db, {
    files: [{ file: "/a.rb", root }],
    definitions: new Map(),
  });
  const [method, call] = children(root);
  return { db, method: method as RbNode, call: call as RbNode };
}

function printed(value: Value): string {
  const text = literalOf(value);
  if (text !== null) {
    return text;
  }
  if (value.kind === "constant") {
    return value.options.map((option) => String(option)).join("|");
  }
  if (value.kind === "sequence") {
    const items = value.items.map((item) => printed(force(item.value)));
    return `[${items.join(" ")}]`;
  }
  if (value.kind === "record") {
    const fields = [...value.fields].map(
      ([name, item]) => `${name}:${printed(force(item.value))}`,
    );
    return `hash(${[...fields, ...(value.open ? ["..."] : [])].join(" ")})`;
  }
  return "?";
}

async function bound(source: string): Promise<Record<string, string>> {
  const { db, method, call } = await methodAndCall(source);
  const given = boundParameters(method, argumentsPassedBy(call, db), db);
  return Object.fromEntries(
    [...given].map(([name, value]) => [name, printed(value)]),
  );
}

const BOUND: ReadonlyArray<
  readonly [
    name: string,
    parameters: string,
    passed: string,
    given: Record<string, string>,
  ]
> = [
  ["a value by position", "a, b", "run :x, 'y'", { a: "x", b: "y" }],
  ["a default that is left out", "a, b = :z", "run :x", { a: "x", b: "z" }],
  [
    "a default read from an earlier parameter",
    "a, b = a",
    "run :x",
    { a: "x", b: "x" },
  ],
  ["an argument that isn't passed", "a, b", "run :x", { a: "x", b: "?" }],
  [
    "the rest of a list",
    "a, *rest",
    "run :x, :y, :z",
    { a: "x", rest: "[y z]" },
  ],
  ["no rest at all", "*rest", "run", { rest: "[]" }],
  [
    "a parameter after the rest",
    "*rest, last",
    "run :x, :y",
    { rest: "[x y]", last: "?" },
  ],
  ["an unnamed rest", "*", "run :x", { "*": "[x]" }],
  ["a splat of a list", "a, b", "run(*%i[x y])", { a: "x", b: "y" }],
  [
    "a splat that isn't read",
    "a, b, *rest",
    "run(:x, *list, :y)",
    { a: "x", b: "?", rest: "?" },
  ],
  [
    "keywords, given and left out",
    "only:, except: nil",
    "run only: :x",
    { only: "x", except: "null" },
  ],
  ["a required keyword that isn't passed", "only:", "run", { only: "?" }],
  [
    "the other keywords",
    "only: nil, **options",
    "run only: :x, if: :y",
    { only: "x", options: "hash(if:y)" },
  ],
  ["unnamed other keywords", "**", "run only: :x", { "**": "hash(only:x)" }],
  [
    "a double splat of a hash",
    "only: nil, **options",
    "run(**{ only: :x, if: :y })",
    { only: "x", options: "hash(if:y)" },
  ],
  [
    "a double splat that isn't read",
    "only: nil, **options",
    "run(if: :y, **more)",
    { only: "?", options: "hash(if:y ...)" },
  ],
  ["a double splat of nil", "**options", "run(**nil)", { options: "hash()" }],
  [
    "everything, forwarded",
    "...",
    "run :x, only: :y",
    { "*": "[x]", "**": "hash(only:y)" },
  ],
  [
    "keywords passed to a method that has none",
    "a, options = {}",
    "run :x, only: :y",
    { a: "x", options: "hash(only:y)" },
  ],
  [
    "an options hash that is left out",
    "a, options = {}",
    "run :x",
    { a: "x", options: "hash()" },
  ],
];

describe("what a call gives a method's parameters", () => {
  for (const [name, parameters, passed, given] of BOUND) {
    it(`binds ${name}`, async () => {
      const source = `def run(${parameters})\nend\n${passed}\n`;
      expect(await bound(source)).toEqual(given);
    });
  }

  it("binds nothing for a method with no parameters", async () => {
    expect(await bound("def run\nend\nrun :x\n")).toEqual({});
  });

  it("keeps the block a call passes on", async () => {
    const { db, call } = await methodAndCall("def run\nend\nrun(:x, &check)\n");
    const passed = argumentsPassedBy(call, db);
    expect(passed.block?.text).toBe("&check");
    expect(passed.positional).toHaveLength(1);
  });
});

/** What a call passes by position and by keyword, with the text of anything unread. */
function passedText(passed: PassedArguments): string {
  const parts = [
    ...passed.positional.map((argument) => printed(argument.value())),
    ...Object.entries(passed.keyword).map(
      ([name, argument]) => `${name}:${printed(argument.value())}`,
    ),
    ...(passed.unreadKeywords === null
      ? []
      : [`unread ${passed.unreadKeywords.text}`]),
  ];
  return parts.join(", ");
}

const OPTIONS: ReadonlyArray<
  readonly [name: string, call: string, passed: string]
> = [
  ["a hash at the end", "run :x, { only: :y }", "x, only:y"],
  [
    "a hash with a key that isn't read",
    "run :x, { only: :y, **more }",
    "x, only:y, unread { only: :y, **more }",
  ],
  ["a last argument that isn't read", "run :x, more", "x, ?, unread more"],
  ["an only argument that isn't read", "run more", "?"],
  ["a call that passes none", "run :x, :y", "x, y"],
  ["a list at the end", "run :x, [:y]", "x, [y]"],
  ["no arguments", "run()", ""],
];

describe("the options at the end of a call", () => {
  for (const [name, call, expected] of OPTIONS) {
    it(`reads ${name}`, async () => {
      const read = await methodAndCall(`def run(*names)\nend\n${call}\n`);
      const passed = argumentsPassedBy(read.call, read.db);
      expect(passedText(withOptionsAtTheEnd(passed))).toBe(expected);
    });
  }
});
