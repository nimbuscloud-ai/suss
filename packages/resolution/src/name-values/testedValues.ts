/**
 * Which values a name can have at a read, and what the tests on the way
 * there have said about each one:
 *
 *   message = data.get("error")
 *   if not message:
 *       message = data.get("message")
 *   show(message)
 *
 * At `show`, `message` is an `error` for which `not message` was false,
 * or it's what the second write gave.
 */

import { showingEachTo } from "../body/visit.js";
import { statementsOfBody } from "./fromBody.js";
import { writesWithTests } from "./points.js";

import type { Body, Expression, Test, Variable } from "../body/body.js";
import type { KnownCalls } from "./fromBody.js";
import type { Passed, Point } from "./points.js";

interface Span {
  readonly start: number;
  readonly end: number;
}

/** A test, and how it came out. */
export interface TestedWith {
  readonly test: Test;
  readonly isTrue: boolean;
}

/** A value that a read may get. */
export interface TestedValueAt {
  /** Null for a value that isn't written out, as a parameter's or what a loop gives a name. */
  readonly value: Expression | null;
  /** The tests that came out one way since the value was written, on every way to the read, in the order of the source. */
  readonly passed: readonly TestedWith[];
}

export class TestedValues {
  private readonly behind = new Map<
    Variable,
    ReadonlyMap<string, readonly TestedValueAt[]>
  >();
  private names: NamesOfFile | null = null;

  /** Nobody asks for the file's body before the first question. */
  constructor(
    private readonly file: () => Body,
    private readonly calls: Partial<KnownCalls> = {},
  ) {}

  /** The values of the name that's read here, or null when this isn't a read of one of the file's variables. */
  at(read: Span): readonly TestedValueAt[] | null {
    this.names ??= namesOf(this.file());
    const { readAt, writtenTo } = this.names;
    const variable = readAt.get(keyOf(read));
    const declaredBy = variable?.declaredBy ?? "unknown";
    if (variable === undefined || typeof declaredBy === "string") {
      return null;
    }
    const known =
      this.behind.get(variable) ??
      valuesOf(
        variable,
        declaredBy,
        writtenTo.get(variable) ?? new Map(),
        this.calls,
      );
    this.behind.set(variable, known);
    return known.get(keyOf(read)) ?? null;
  }
}

const NAME = "it";

const keyOf = ({ start, end }: Span): string => `${start}-${end}`;

/** A `!a` can have the same place as its `a`, as `unless paid` has in Ruby. */
const keyOfPassed = ({ test, isTrue }: TestedWith): string =>
  `${test.kind} ${keyOf(test)} ${isTrue}`;

/** What each read of one variable may get. A read that no path gets to isn't in it. */
function valuesOf(
  variable: Variable,
  declaredBy: Body,
  written: ReadonlyMap<Point, Expression>,
  calls: Partial<KnownCalls>,
): ReadonlyMap<string, readonly TestedValueAt[]> {
  const tests = new Map<string, TestedWith>();
  const statements = statementsOfBody(
    declaredBy,
    {
      nameOf: (one) => (one === variable ? NAME : null),
      keyOf,
      tests: {
        passedBy: NAME,
        keyOf: (test, isTrue) => {
          const key = keyOfPassed({ test, isTrue });
          tests.set(key, { test, isTrue });
          return key;
        },
      },
    },
    calls,
  );
  const partsOf = (passed: Passed): TestedWith[] => {
    const parts = [...passed]
      .flatMap((key) => tests.get(key) ?? [])
      .flatMap(partsOfTest);
    const byKey = new Map(parts.map((one) => [keyOfPassed(one), one]));
    return [...byKey.values()].sort(
      (one, other) => one.test.start - other.test.start,
    );
  };
  return new Map(
    [...writesWithTests(statements)].map(([read, writes]) => [
      read,
      [...writes].map(([write, passed]) => ({
        value: written.get(write) ?? null,
        passed: partsOf(passed),
      })),
    ]),
  );
}

/** What the outcome says about each test inside: that `a` and `b` are true once `a && b` is, and that `a` is false once `!a` is true. */
function partsOfTest({ test, isTrue }: TestedWith): readonly TestedWith[] {
  if (test.kind === "not") {
    return partsOfTest({ test: test.test, isTrue: !isTrue });
  }
  const saysEach =
    (test.kind === "every" && isTrue) || (test.kind === "some" && !isTrue);
  return saysEach
    ? test.tests.flatMap((part) => partsOfTest({ test: part, isTrue }))
    : [{ test, isTrue }];
}

/** Where a file reads its variables and what it writes to them, by the place of each. */
interface NamesOfFile {
  readonly readAt: ReadonlyMap<string, Variable>;
  readonly writtenTo: ReadonlyMap<Variable, ReadonlyMap<Point, Expression>>;
}

function namesOf(file: Body): NamesOfFile {
  const readAt = new Map<string, Variable>();
  const writtenTo = new Map<Variable, Map<Point, Expression>>();
  const inside = [file];
  const visitor = showingEachTo((part) => {
    if (part.kind === "function" || part.kind === "class") {
      inside.push(part.body);
    }
    // A variable that nobody wrote is read at the place of what it was given.
    if (part.kind === "read" && part.variable.name !== null) {
      readAt.set(keyOf(part), part.variable);
    }
    if (part.kind === "write" && part.to.kind === "read") {
      const { to, value } = part;
      const known = writtenTo.get(to.variable) ?? new Map<Point, Expression>();
      writtenTo.set(to.variable, known.set(keyOf(to), value));
    }
  });
  for (const { steps } of inside) {
    steps.forEach(visitor.step);
  }
  return { readAt, writtenTo };
}
