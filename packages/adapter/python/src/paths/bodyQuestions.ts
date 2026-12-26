/**
 * What the shared reader of paths asks about a body, for Python.
 *
 * A step only says where it's written. The syntax it's from is found by
 * that place, since a summary prints a test the way the source has it, and
 * the readers of conditions take a node.
 */

import { field, spanOf } from "../ast.js";
import { partsOf } from "../body/making.js";
import { suppressorIn } from "../suppressors.js";
import { caseArmOf, caseArmText } from "./caseArms.js";

import type {
  Catches,
  ConditionHandle,
  PathQuestions,
  Span,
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
  /** For the test of an `a if test else b`, as a client wants for its tests on a status. */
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
    testOf: (step) => {
      if (isEndOfLoop(step)) {
        return { condition: nodes.conditionAt(step), holdsInSteps: true };
      }
      const node = nodes.at(step, TESTED);
      const decides = node === null ? null : TESTS[node.type]?.(node);
      return decides?.test === undefined
        ? { condition: nodes.conditionAt(step.test), holdsInSteps: true }
        : { condition: handleOf(decides.test), holdsInSteps: decides.isTrue };
    },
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
      const test = partsOf(node)[isReturn ? 0 : 1];
      const isSplit = isReturn ? onReturned : onTest;
      return test !== undefined && isSplit?.(test) === true
        ? handleOf(test)
        : null;
    },
  };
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

const handleOf = (node: PyNode): ConditionHandle<PyNode> => ({
  sourceText: node.text,
  expression: node,
});

const NO_TEXT: ConditionHandle<PyNode> = { sourceText: "", expression: null };

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

interface Decides {
  readonly test: PyNode | undefined;
  /** Whether the steps of the branch run when it's true. */
  readonly isTrue: boolean;
}

const nthPart =
  (index: number) =>
  (node: PyNode): Decides => ({ test: partsOf(node)[index], isTrue: true });

const itsCondition = (node: PyNode): Decides => ({
  test: field(node, "condition") ?? undefined,
  isTrue: true,
});

/** The test a branch is written with. `a < b < c` isn't here, because the source doesn't write `b < c`. */
const TESTS: Readonly<Record<string, (node: PyNode) => Decides>> = {
  if_statement: itsCondition,
  elif_clause: itsCondition,
  if_clause: nthPart(0),
  conditional_expression: nthPart(1),
  boolean_operator: (node) => ({
    test: field(node, "left") ?? undefined,
    isTrue: field(node, "operator")?.type === "and",
  }),
};

/** `while await next():` needs steps for its test, and then it's a branch that leaves the loop. */
function isEndOfLoop({ isWritten, steps, otherwise }: If): boolean {
  const [only] = otherwise;
  return (
    !isWritten &&
    steps.length === 0 &&
    otherwise.length === 1 &&
    only?.kind === "leave" &&
    !only.isWritten
  );
}

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

/** The part of a loop that says what it goes through, or how long it goes on. */
const HEADERS: Readonly<Record<string, string>> = {
  for_statement: "right",
  for_in_clause: "right",
  while_statement: "condition",
};

type Types = ReadonlySet<string>;

const TESTED: Types = new Set(Object.keys(TESTS));
const LOOPS: Types = new Set(Object.keys(HEADERS));
const BRANCHES: Types = new Set(["if_statement", "elif_clause"]);
const SPLITS: Types = new Set(["conditional_expression", "return_statement"]);
const CASES: Types = new Set(["case_clause"]);
const GENERATORS: Types = new Set(["generator_expression"]);
const ITEMS: Types = new Set(["with_item"]);
const CATCHERS: Types = new Set([
  "except_clause",
  "except_group_clause",
  "with_item",
]);
const RAISED: Types = new Set(["raise_statement", "call"]);

/** One number for two offsets, exact for any file under 64 MB. */
const placeKey = ({ start, end }: Span): number => start * 2 ** 26 + end;

const isWithin = (inner: Span, outer: Span): boolean =>
  inner.start >= outer.start && inner.end <= outer.end;

class NodesByPlace {
  constructor(private readonly root: PyNode) {}

  /** The node of one of these types that has exactly this place. */
  at(place: Span, types: Types): PyNode | null {
    return this.find(
      place,
      (node) => node.endIndex === place.end && types.has(node.type),
    );
  }

  /** The smallest node of one of these types that starts there. */
  startingAt(start: number, types: Types): PyNode | null {
    return this.find({ start, end: start }, (node) => types.has(node.type));
  }

  /** What a summary prints for a test that has no syntax of its own, with the node when one has exactly this place. */
  conditionAt(place: Span): ConditionHandle<PyNode> {
    const node = this.find(place, ({ endIndex }) => endIndex === place.end);
    return node === null
      ? {
          sourceText: this.root.tree.source.slice(place.start, place.end),
          expression: null,
        }
      : handleOf(node);
  }

  private find(
    { start, end }: Span,
    fits: (node: PyNode) => boolean,
  ): PyNode | null {
    let at: PyNode | null = this.root.descendantForIndex(start, end);
    while (at !== null && at.startIndex === start) {
      if (fits(at)) {
        return at;
      }
      at = at.parent;
    }
    return null;
  }
}
