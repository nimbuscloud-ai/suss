/** What the shared reader of paths asks about a body, for Python. */

import {
  handleOf,
  isWithin,
  NO_TEXT,
  NodesByPlace,
  placeKey,
} from "@suss/extractor";

import { field, spanOf } from "../ast.js";
import { partsOf } from "../body/making.js";
import { suppressorIn } from "../suppressors.js";
import { caseArmOf, caseArmText } from "./caseArms.js";

import type {
  Catches,
  ConditionHandle,
  DecidedBy,
  Decides,
  PathQuestions,
} from "@suss/extractor";
import type { Call, If, Return, Try } from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

/** A call that a path goes no further than. */
export interface EndingCall {
  readonly call: PyNode;
  /** `call_next(request)` hands the request on, and nothing after it is read. */
  readonly exit: "return" | "throw";
  /** For a call that ends the path only sometimes, the condition on which it comes back. */
  readonly unless?: ConditionHandle<PyNode>;
}

/** The tests to list both ways through, although no path ends in either. */
export interface Splits {
  /** For the test of an `a if test else b`, a `test and a` or a `test or a`, as a client wants for its tests on a status. */
  readonly onTest?: ((test: PyNode) => boolean) | undefined;
  /** The same for a test that is what a `return` gives back, `return r.ok`. */
  readonly onReturned?: ((value: PyNode) => boolean) | undefined;
}

/** What is known about a function besides its body. */
export interface AroundBody {
  readonly endings?: readonly EndingCall[];
  readonly splits?: Splits;
  /**
   * Whether an `except`, or a call of `suppress`, takes what a raise or a
   * call raises. Without this only an `except` that lists no class does.
   */
  readonly catches?: (by: PyNode, raised: PyNode) => Catches;
}

/** The questions about the steps that are written in `root`. */
export function questionsAbout(
  root: PyNode,
  { endings = [], splits = {}, catches = () => "never" }: AroundBody,
): PathQuestions<PyNode> {
  const nodes = new NodesByPlace(root);
  const exits = new Map(
    endings.map((ending) => [placeKey(spanOf(ending.call)), ending]),
  );

  return {
    testOf: (step) => nodes.testOf(step, TESTS),
    isBranch: (step) => nodes.at(step, BRANCHES) !== null,
    ...splitting(splits, nodes),
    armTest: (arm) => {
      const clause = nodes.at(arm, CASES);
      const tests = clause === null ? null : caseArmOf(clause);
      return tests === null
        ? nodes.conditionAt(arm)
        : { sourceText: caseArmText(tests), expression: clause };
    },
    headerOf: ({ start }) => {
      const loop = nodes.startingAt(start, LOOPS);
      const header =
        loop === null ? null : field(loop, HEADERS[loop.type] ?? "");
      return header === null ? NO_TEXT : handleOf(header);
    },
    endingOf: (call) => exits.get(placeKey(call)) ?? null,
    // Only the first collection of a generator is read where it's written.
    // One that a path ends in is taken to run whole, as if something read it.
    runsOf: (value) =>
      endings.some(({ call }) => isWithin(spanOf(call), value)) &&
      nodes.at(value, GENERATORS) !== null
        ? { how: "once" }
        : null,
    entersOn: (handler) => {
      const item = nodes.at(handler, ITEMS);
      return item === null || suppressorIn(item) !== null
        ? "always"
        : "whenStranded";
    },
    catches: (handler, thrown) => {
      const by = nodes.at(handler, CATCHERS);
      const catcher = by?.type === "with_item" ? suppressorIn(by) : by;
      const raised =
        thrown.kind === "errorInstead" ? null : nodes.at(thrown, RAISED);
      return catcher === null || raised === null
        ? "maybe"
        : catches(catcher, raised);
    },
    siteOf: (tried) => siteOf(tried, nodes),
    lineOf: (offset) => root.tree.pointAt(offset).row + 1,
  };
}

/** Left out when nothing is split, because the reader asks it about every step. */
function splitting(
  { onTest, onReturned }: Splits,
  nodes: NodesByPlace,
): Pick<PathQuestions<PyNode>, "splitsOn"> {
  if (onTest === undefined && onReturned === undefined) {
    return {};
  }
  return {
    splitsOn: (step: If | Return) => {
      const node = nodes.at(step, SPLITS);
      if (node === null) {
        return null;
      }
      const isReturn = node.type === "return_statement";
      const test = isReturn ? partsOf(node)[0] : TESTS[node.type]?.(node).test;
      const isSplit = isReturn ? onReturned : onTest;
      return test != null && isSplit?.(test) === true && !isInTest(node)
        ? handleOf(test)
        : null;
    },
  };
}

/**
 * Whether this is a part of what another branch tests. That test is one
 * condition on a path, and `resp.ok and fresh` split in two as well would
 * list a path where `resp.ok` is false and the whole test is true.
 */
function isInTest(node: PyNode): boolean {
  for (
    let part = node, around = node.parent;
    around !== null;
    part = around, around = around.parent
  ) {
    const decides =
      around.type === "while_statement" ? itsCondition : TESTS[around.type];
    if (decides?.(around).test?.id === part.id) {
      return true;
    }
    if (!TRUTH_KEPT.has(around.type)) {
      return false;
    }
  }
  return false;
}

function siteOf(tried: Try | Call, nodes: NodesByPlace): unknown {
  const [handler] = tried.kind === "try" ? tried.handlers : [];
  const by = handler === undefined ? null : nodes.at(handler, CATCHERS);
  return by === null ? undefined : siteOfCatcher(by);
}

/**
 * What a `try` is known by, from the first thing in it that catches. An
 * `except` belongs to its `try` statement. Each `except*` has a `try` for
 * itself, and so has each object of a `with`.
 */
export const siteOfCatcher = (by: PyNode): unknown =>
  by.type === "except_clause" ? by.parent?.id : by.id;

// ---------------------------------------------------------------------------
// Syntax
// ---------------------------------------------------------------------------

const nthPart =
  (index: number) =>
  (node: PyNode): Decides => ({ test: partsOf(node)[index], isTrue: true });

const itsCondition = (node: PyNode): Decides => ({
  test: field(node, "condition"),
  isTrue: true,
});

/** The test a branch is written with. `a < b < c` isn't here, because the source doesn't write `b < c`. */
const TESTS: DecidedBy = {
  if_statement: itsCondition,
  elif_clause: itsCondition,
  if_clause: nthPart(0),
  conditional_expression: nthPart(1),
  boolean_operator: (node) => ({
    test: field(node, "left"),
    isTrue: field(node, "operator")?.type === "and",
  }),
};

/** The part of a loop that says what it goes through, or how long it goes on. */
const HEADERS: Readonly<Record<string, string>> = {
  for_statement: "right",
  for_in_clause: "right",
  while_statement: "condition",
};

type Types = ReadonlySet<string>;

const LOOPS: Types = new Set(Object.keys(HEADERS));
const BRANCHES: Types = new Set(["if_statement", "elif_clause"]);
const SPLITS: Types = new Set([
  "conditional_expression",
  "boolean_operator",
  "return_statement",
]);
/** What a test can be written in and still decide the same branch. */
const TRUTH_KEPT: Types = new Set([
  "parenthesized_expression",
  "not_operator",
  "boolean_operator",
]);
const CASES: Types = new Set(["case_clause"]);
const GENERATORS: Types = new Set(["generator_expression"]);
const ITEMS: Types = new Set(["with_item"]);
const CATCHERS: Types = new Set([
  "except_clause",
  "except_group_clause",
  "with_item",
]);
const RAISED: Types = new Set(["raise_statement", "call"]);
