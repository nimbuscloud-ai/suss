import { describe, expect, it } from "vitest";

import { enumerateStructuredPaths, UnmodeledFlow } from "@suss/extractor";
import { pointsOf, statementsOfBody } from "@suss/resolution";

import { field } from "../ast.js";
import { parseRuby } from "../parser.js";
import { lowerRubyBody } from "../paths/lowering.js";
import { bodiesIn } from "./index.js";
import { KNOWN_CALLS } from "./knownCalls.js";

import type { RbNode } from "../parser.js";

type Construct = (one: string, other: string) => string;

const CONSTRUCTS: Record<string, Construct> = {
  if: (one) => `if c\n${one}\nend`,
  "if else": (one, other) => `if c\n${one}\nelse\n${other}\nend`,
  elsif: (one, other) => `if c\n${one}\nelsif d\n${other}\nelse\nraise E\nend`,
  unless: (one, other) => `unless c\n${one}\nelse\n${other}\nend`,
  "modifier if": (one) => `(${one}) if c`,
  "ternary operator": (one, other) => `c ? (${one}) : (${other})`,
  and: (one) => `c && (${one})`,
  or: (one) => `(${one}) || c`,
  case: (one, other) => `case c\nwhen 1\n${one}\nwhen 2, d\n${other}\nend`,
  "case with a default": (one, other) =>
    `case c\nwhen 1\n${one}\nelse\n${other}\nend`,
  "case in": (one, other) =>
    `case c\nin { a: } if a\n${one}\nin [b, *]\n${other}\nend`,
  "case in with a default": (one, other) =>
    `case c\nin { a: }\n${one}\nelse\n${other}\nend`,
  rescue: (one, other) => `begin\n${one}\nrescue E\n${other}\nend`,
  "rescue else": (one, other) =>
    `begin\nf\nrescue E => e\n${one}\nelse\n${other}\nend`,
  ensure: (one, other) => `begin\n${one}\nensure\n${other}\nend`,
  while: (one) => `while c\n${one}\nend`,
  "while true": (one) => `while true\n${one}\nend`,
  "begin while": (one) => `begin\n${one}\nend while c`,
  for: (one) => `for x in xs\n${one}\nend`,
  "a block": (one) => `f do\n${one}\nend`,
};

const EXITS = ["f", "return", "raise E", "break", "next"];

/** Each construct with every pair of ways out, on its own and in every other construct. */
function* blocks(): Generator<[string, string]> {
  for (const [name, construct] of Object.entries(CONSTRUCTS)) {
    for (const one of EXITS) {
      for (const other of EXITS) {
        const written = construct(one, other);
        yield [name, written];
        for (const [around, outer] of Object.entries(CONSTRUCTS)) {
          yield [`${name} in ${around}`, outer(written, "return")];
        }
      }
    }
  }
}

describe("the steps of a body and the paths of a summary", () => {
  it("agree on which arms end", async () => {
    let compared = 0;
    const apart = new Set<string>();
    for (const [name, written] of blocks()) {
      const { rootNode } = await parseRuby(
        `after = 1\nwhile go\n${written}\nf(after)\nend\n`,
      );
      const loop = rootNode.namedChildren[1] as RbNode;
      const body = field(loop, "body") as RbNode;
      const ends = endsInPaths(body);
      if (ends === null) {
        continue;
      }
      if (ends || body.descendantsOfType(MAY_GO_ON_IN_PATHS).length === 0) {
        compared++;
        if (endsInSteps(rootNode) !== ends) {
          apart.add(`${name}\n${written}`);
        }
      }
    }
    expect([...apart]).toEqual([]);
    expect(compared).toBeGreaterThan(1000);
  });
});

/** The paths take a loop as one that may not run, and go on after an `ensure` whose body ended. */
const MAY_GO_ON_IN_PATHS = [
  "while",
  "while_modifier",
  "for",
  "do_block",
  "ensure",
];

/** Whether nothing after the block runs, by the paths. Null for a block they don't read. */
function endsInPaths(body: RbNode): boolean | null {
  try {
    const { statements, terminalsByStmt } = lowerRubyBody(body, [], {
      endings: true,
    });
    return (
      enumerateStructuredPaths({ statements, terminalsByStmt }).fallthrough
        .length === 0
    );
  } catch (error) {
    if (error instanceof UnmodeledFlow) {
      return null;
    }
    throw error;
  }
}

/** The same by the steps: whether no path gets to the name after the block. */
function endsInSteps(root: RbNode): boolean {
  const statements = statementsOfBody(
    bodiesIn("mod.rb", root).file.body,
    {
      nameOf: ({ name }) => (name === "after" ? name : null),
      keyOf: (_place, use) => use,
    },
    KNOWN_CALLS,
  );
  return !pointsOf(statements, "join").reads.has("read");
}
