/**
 * Whether two tests of a file read the same values.
 *
 * In `if (conn) return; conn = open(); if (conn) close();` the two tests
 * have the same text, and each one reads what another write gave. So this
 * looks for anything on the way from one to the other that may change what
 * they read. That's a write to one of their variables, and also a call or
 * an `await` when other code can change it, as it can a field.
 *
 * Two tests count as different whenever that can't be told.
 */

import {
  visitExpression,
  visitStep,
  visitTarget,
  visitTest,
} from "../body/visit.js";
import { statementsOfBody } from "./fromBody.js";
import { pointsOf } from "./points.js";
import { partsOf } from "./statements.js";

import type {
  Body,
  Call,
  ClassValue,
  Expression,
  FunctionValue,
  Step,
  Steps,
  Target,
  Test,
  Variable,
} from "../body/body.js";
import type { Visitor } from "../body/visit.js";
import type { KnownCalls } from "./fromBody.js";
import type { Line, Statement } from "./statements.js";

interface Span {
  readonly start: number;
  readonly end: number;
}

/** Where one test is written. A `case` is in two places, its value and its pattern. */
export type PlacesOfTest = readonly Span[];

export class TestsOfFile {
  private readonly known = new Map<string, boolean>();

  /** Nobody asks for the file's body before the first question. */
  constructor(
    private readonly file: () => Body,
    private readonly calls: Partial<KnownCalls> = {},
  ) {}

  /** Whether both read the same values. A test always does with itself. */
  readSame(one: PlacesOfTest, other: PlacesOfTest): boolean {
    const [first, second] = [keyOf(one), keyOf(other)].sort();
    if (first === second) {
      return true;
    }
    const key = `${first} ${second}`;
    const known = this.known.get(key);
    if (known !== undefined) {
      return known;
    }
    const isSame = readsSameValues(this.file(), one, other, this.calls);
    this.known.set(key, isSame);
    return isSame;
  }
}

const keyOf = (places: PlacesOfTest): string =>
  places.map(({ start, end }) => `${start}-${end}`).join(",");

const isWithin = (inner: Span, outer: Span): boolean =>
  inner.start >= outer.start && inner.end <= outer.end;

const isAround = (outer: Span, places: PlacesOfTest): boolean =>
  places.every((place) => isWithin(place, outer));

const isPartOf = (part: Span, test: PlacesOfTest): boolean =>
  test.some((place) => isWithin(part, place));

const startOf = (test: PlacesOfTest): number =>
  Math.min(...test.map(({ start }) => start));

function readsSameValues(
  file: Body,
  one: PlacesOfTest,
  other: PlacesOfTest,
  calls: Partial<KnownCalls>,
): boolean {
  const [first, second] =
    startOf(one) <= startOf(other) ? [one, other] : [other, one];
  const body = bodyAround(file, [...first, ...second]);
  const read = readBy(body, first);
  const readAgain = readBy(body, second);
  if (!areSameVariables(read.variables, readAgain.variables)) {
    return false;
  }
  const changes = changesTo(read, body, calls);
  if (changes.length === 0) {
    return true;
  }
  return (
    read.isInItsSteps &&
    readAgain.isInItsSteps &&
    !runInOtherRounds(body, changes, [first, second]) &&
    nothingRunsBetween(body, [first, second], changes, calls)
  );
}

// ---------------------------------------------------------------------------
// What a test reads
// ---------------------------------------------------------------------------

type Part = Step | Expression | Target | Test;

/** Shows every part of these steps to `see`. It gets a function in them, and nothing of what that one does. */
function eachPart(steps: Steps, see: (part: Part) => void): void {
  const visitor: Visitor = {
    step: (step) => {
      see(step);
      visitStep(step, visitor);
    },
    expression: (expression) => {
      see(expression);
      visitExpression(expression, visitor);
    },
    target: (target) => {
      see(target);
      visitTarget(target, visitor);
    },
    test: (test) => {
      see(test);
      visitTest(test, visitor);
    },
    fragment: () => {},
  };
  steps.forEach(visitor.step);
}

const hasBody = (part: Part): part is FunctionValue | ClassValue =>
  part.kind === "function" || part.kind === "class";

/** The body of the function or class directly in this one that all these places are in. */
function innerBodyAround(body: Body, places: PlacesOfTest): Body | null {
  let inner: Body | null = null;
  eachPart(body.steps, (part) => {
    if (hasBody(part) && isAround(part, places)) {
      inner = part.body;
    }
  });
  return inner;
}

function bodyAround(body: Body, places: PlacesOfTest): Body {
  const inner = innerBodyAround(body, places);
  return inner === null ? body : bodyAround(inner, places);
}

interface ReadByTest {
  /** In the order they're read, without the ones nobody wrote. */
  readonly variables: readonly Variable[];
  /** The fields it reads, whatever object they're on. */
  readonly fields: ReadonlySet<string>;
  /** Whether it reads something that code anywhere may change, such as an element or what a call gives. */
  readonly readsMore: boolean;
  /** False for a test in a function further in, which runs at some other time. */
  readonly isInItsSteps: boolean;
}

function readBy(body: Body, test: PlacesOfTest): ReadByTest {
  const inner = innerBodyAround(body, test);
  if (inner !== null) {
    return { ...readBy(inner, test), isInItsSteps: false };
  }
  const parts: Part[] = [];
  eachPart(body.steps, (part) => {
    if (isPartOf(part, test)) {
      parts.push(part);
    }
  });
  return {
    variables: parts.flatMap(variableOf).filter(({ name }) => name !== null),
    fields: new Set(
      parts.flatMap((part) => (part.kind === "member" ? [part.name] : [])),
    ),
    readsMore: parts.some(({ kind }) => READS_MORE.has(kind)),
    isInItsSteps: parts.length > 0,
  };
}

const variableOf = (part: Part): readonly Variable[] => {
  if (part.kind === "read") {
    return [part.variable];
  }
  return part.kind === "isLeftOut" ? [part.of] : [];
};

const READS_MORE: ReadonlySet<Part["kind"]> = new Set<Part["kind"]>([
  "behind",
  "call",
  "element",
  "hasKey",
  "isEmpty",
  "isIn",
  "unknown",
  "wait",
]);

const areSameVariables = (
  some: readonly Variable[],
  others: readonly Variable[],
): boolean =>
  some.length === others.length &&
  some.every(
    (variable, index) =>
      variable === others[index] && variable.declaredBy !== "unknown",
  );

// ---------------------------------------------------------------------------
// What can change it
// ---------------------------------------------------------------------------

type Change = Step | Expression;

/** The parts of a body that may change what a test reads. */
function changesTo(
  { variables, fields, readsMore }: ReadByTest,
  body: Body,
  { emptyIsFalse = false }: Partial<KnownCalls>,
): Change[] {
  const readsObjects = readsMore || fields.size > 0;
  const othersCanWrite =
    readsObjects ||
    variables.some((variable) => isWrittenByOthers(variable, body));
  const isRead = (one: Part): boolean =>
    one.kind === "read" && variables.includes(one.variable);

  const isWritten = (target: Target): boolean => {
    if (target.kind === "read") {
      return isRead(target);
    }
    if (target.kind === "member") {
      return readsMore || fields.has(target.name);
    }
    if (target.kind === "behind") {
      return othersCanWrite;
    }
    return readsObjects || (emptyIsFalse && isRead(objectOf(target)));
  };
  // Python's `if rows:` comes out another way after `rows.append(row)` or `fill(rows)`.
  const mayFill = (call: Call): boolean =>
    emptyIsFalse &&
    ((call.callee.kind === "member" && isRead(call.callee.object)) ||
      call.args.some(({ value }) => isRead(value)));

  const changes: Change[] = [];
  eachPart(body.steps, (part) => {
    const isChange =
      (part.kind === "write" && isWritten(part.to)) ||
      (part.kind === "unset" && isWritten(part.what)) ||
      (part.kind === "giveOut" &&
        part.into !== null &&
        variables.includes(part.into)) ||
      (part.kind === "call" && mayFill(part)) ||
      (othersCanWrite && LETS_OTHERS_RUN.has(part.kind));
    if (isChange) {
      changes.push(part as Change);
    }
  });
  return changes;
}

const objectOf = (
  target: Extract<Target, { kind: "element" | "nextPlace" }>,
): Expression => (target.kind === "element" ? target.object : target.of);

const LETS_OTHERS_RUN: ReadonlySet<Part["kind"]> = new Set<Part["kind"]>([
  "call",
  "giveOut",
  "unknown",
  "wait",
]);

/** Whether other code may write the variable while this body runs. */
function isWrittenByOthers(variable: Variable, body: Body): boolean {
  const { declaredBy } = variable;
  if (typeof declaredBy === "string") {
    return false;
  }
  let writes = declaredBy.parameters.some((one) => one.variable === variable)
    ? 1
    : 0;
  let isShared = false;
  const isIt = (target: Target): boolean =>
    target.kind === "read" && target.variable === variable;
  eachPart(declaredBy.steps, (part) => {
    if (part.kind === "write" && isIt(part.to)) {
      writes += 1;
    }
    isShared ||=
      (hasBody(part) && part.writes.includes(variable)) ||
      (part.kind === "reference" && isIt(part.to));
  });
  // The first write is over by the time a function that reads the variable runs.
  return isShared || (declaredBy !== body && writes > 1);
}

// ---------------------------------------------------------------------------
// What runs between the two
// ---------------------------------------------------------------------------

type TwoTests = readonly [PlacesOfTest, PlacesOfTest];

/**
 * Whether the tests can run in different rounds with a change in between.
 * That's so for a loop with only one of them in it, and for syntax the
 * adapter doesn't know, since its parts may run in any order.
 */
function runInOtherRounds(
  body: Body,
  changes: readonly Change[],
  tests: TwoTests,
): boolean {
  let isFound = false;
  eachPart(body.steps, (part) => {
    const inside = tests.filter((test) => isAround(part, test)).length;
    if (
      (part.kind === "loop" && inside === 1) ||
      (part.kind === "unknown" && inside === 2)
    ) {
      isFound ||= changes.some((change) => isWithin(change, part));
    }
  });
  return isFound;
}

/** One name stands for everything the tests read, and each change writes it. */
const READ_BY_BOTH = "read";

/** Whether no path from the first test to the second goes past a change. */
function nothingRunsBetween(
  body: Body,
  [first, second]: TwoTests,
  changes: readonly Change[],
  calls: Partial<KnownCalls>,
): boolean {
  const isChange = new Set<Step | Expression>(changes);
  const afterFirst: string[] = [];
  const beforeSecond: string[] = [];
  let made = 0;
  const line = (kind: "read" | "write"): Line & { key: string } => ({
    kind,
    name: READ_BY_BOTH,
    key: `${kind} ${made++}`,
  });
  const readInto = (keys: string[]): Line => {
    const read = line("read");
    keys.push(read.key);
    return read;
  };

  const before: Statement = { kind: "line", line: line("write") };
  const statements = statementsOfBody(
    body,
    {
      nameOf: () => null,
      keyOf: () => null,
      around: {
        before: (one) =>
          isPartOf(one, second) ? [readInto(beforeSecond)] : [],
        after: (one) => [
          ...(isChange.has(one) ? [line("write")] : []),
          ...(isPartOf(one, first) ? [readInto(afterFirst)] : []),
        ],
      },
    },
    calls,
  );
  const round = oneRoundOf(
    statements,
    (some) => reads(some, afterFirst) && reads(some, beforeSecond),
  );
  const { reads: points } = pointsOf([before, ...round], "join ");
  // What no path gets to has no point, and a cleanup that's read twice keeps one of the two.
  const last = afterFirst.filter((key) => points.has(key)).at(-1);
  const next = beforeSecond.find((key) => points.has(key));
  return (
    last !== undefined &&
    next !== undefined &&
    points.get(last) === points.get(next)
  );
}

/**
 * The statements of the innermost loop around both tests, or all of them.
 * What one round changes for the next one doesn't count, because a path
 * only lists the tests of the last round.
 */
function oneRoundOf(
  statements: readonly Statement[],
  hasBoth: (statements: readonly Statement[]) => boolean,
): readonly Statement[] {
  for (const statement of statements) {
    const part = partsOf(statement).find(hasBoth);
    if (part !== undefined) {
      const inner = oneRoundOf(part, hasBoth);
      return statement.kind === "loop" || inner !== part ? inner : statements;
    }
  }
  return statements;
}

const reads = (
  statements: readonly Statement[],
  keys: readonly string[],
): boolean =>
  statements.some(
    (one) =>
      (one.kind === "line" &&
        one.line.kind === "read" &&
        keys.includes(one.line.key)) ||
      partsOf(one).some((part) => reads(part, keys)),
  );
