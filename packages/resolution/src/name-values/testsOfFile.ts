/**
 * Whether two tests of a file read the same values.
 *
 * In `if (conn) return; conn = open(); if (conn) close();` the two tests
 * have the same text, and each one reads what another write gave. So this
 * looks for anything on the way from one to the other that may change what
 * they read. That's a write to one of their variables, and also a call or
 * an `await` when other code can change it, as it can a field. Two tests
 * count as different whenever that can't be told.
 *
 * It also says where only one of two arms of a `switch` can run.
 */

import {
  visitExpression,
  visitStep,
  visitTarget,
  visitTest,
} from "../body/visit.js";
import { statementsOfBody } from "./fromBody.js";
import { pointsOf, writesBehindRead } from "./points.js";
import { partsOf } from "./statements.js";

import type {
  Arm,
  Body,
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

/** What a file's language says about it, besides its body. */
export interface FileOfTests {
  readonly calls?: Partial<KnownCalls>;
  lineOf(offset: number): number;
}

export class TestsOfFile {
  private readonly same = new Map<string, boolean>();
  private readonly apart = new Map<string, Span | null>();
  private bodies: Bodies | null = null;

  /** Nobody asks for the file's body before the first question. */
  constructor(
    private readonly file: () => Body,
    private readonly language: FileOfTests,
  ) {}

  /** Whether both read the same values. A test always does with itself. */
  readSame(one: PlacesOfTest, other: PlacesOfTest): boolean {
    const [first, second] = [keyOf(one), keyOf(other)].sort();
    return (
      first === second ||
      keptAs(this.same, `${first} ${second}`, () =>
        readsSameValues(this.inFile(), one, other, this.language.calls ?? {}),
      )
    );
  }

  /**
   * The lines in which only one of two arms of a `switch` can run. They're
   * the ones of the innermost loop or function around it, since the next
   * round or call may enter the other arm. Null when one arm goes on into
   * the other, and for tests that aren't of two arms.
   */
  linesOfOneArm(one: PlacesOfTest, other: PlacesOfTest): Span | null {
    return keptAs(this.apart, `${keyOf(one)} ${keyOf(other)}`, () => {
      const around = aroundOneArm(this.inFile().switches(), one, other);
      return around === null
        ? null
        : {
            start: this.language.lineOf(around.start),
            end: this.language.lineOf(around.end),
          };
    });
  }

  /** Drop the cached body walk while keeping the file's identity and prior answers. */
  dropBodies(): void {
    this.bodies = null;
  }

  private inFile(): Bodies {
    this.bodies ??= new Bodies(this.file());
    return this.bodies;
  }
}

function keptAs<Value>(
  kept: Map<string, Value>,
  key: string,
  make: () => Value,
): Value {
  const known = kept.get(key);
  if (known !== undefined) {
    return known;
  }
  const made = make();
  kept.set(key, made);
  return made;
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
  bodies: Bodies,
  one: PlacesOfTest,
  other: PlacesOfTest,
  calls: Partial<KnownCalls>,
): boolean {
  const [first, second] =
    startOf(one) <= startOf(other) ? [one, other] : [other, one];
  const body = bodies.around([...first, ...second]);
  const inner = [bodies.around(first), bodies.around(second)] as const;
  const read = readBy(inner[0], first);
  const readAgain = readBy(inner[1], second);
  if (
    read === null ||
    readAgain === null ||
    !areSameVariables(read.variables, readAgain.variables)
  ) {
    return false;
  }
  const { parts, byOthers } = changesTo(read, body, startOf(first), calls);
  // Anything can run before a function further in does.
  if (byOthers && inner.some((one) => one !== body)) {
    return false;
  }
  return (
    parts.length === 0 ||
    (!runInOtherRounds(body, parts, [first, second]) &&
      nothingRunsBetween(body, [first, second], parts, calls))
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

/** The parts that `eachPart` shows, as a list. */
function partsIn({ steps }: Body): readonly Part[] {
  const parts: Part[] = [];
  eachPart(steps, (part) => {
    parts.push(part);
  });
  return parts;
}

const hasBody = (part: Part): part is FunctionValue | ClassValue =>
  part.kind === "function" || part.kind === "class";

/** The file's body, and the ones of the functions and classes in it. */
class Bodies {
  /** Each one comes after the ones around it. */
  private readonly inner: readonly (FunctionValue | ClassValue)[];
  private placed: readonly PlacedSwitch[] | null = null;

  constructor(private readonly file: Body) {
    this.inner = functionsAndClassesIn(file);
  }

  /**
   * The innermost body with all of these places in it. Only the places
   * count, since a function isn't always written inside the one that
   * makes it. The value of a class property is a step of the constructor,
   * wherever that is.
   */
  around(places: PlacesOfTest): Body {
    let innermost: FunctionValue | ClassValue | null = null;
    for (const one of this.inner) {
      if (
        isAround(one, places) &&
        (innermost === null || isWithin(one, innermost))
      ) {
        innermost = one;
      }
    }
    return innermost === null ? this.file : innermost.body;
  }

  /** Every `switch` of the file. */
  switches(): readonly PlacedSwitch[] {
    this.placed ??= [
      ...switchesIn(this.file.steps, placeOfSteps(this.file.steps)),
      ...this.inner.flatMap((one) => switchesIn(one.body.steps, one)),
    ];
    return this.placed;
  }
}

interface PlacedSwitch {
  readonly arms: readonly Arm[];
  /** The innermost loop or function around it, or the file. */
  readonly around: Span;
}

const placeOfSteps = (steps: Steps): Span => ({
  start: steps[0]?.start ?? 0,
  end: steps.at(-1)?.end ?? 0,
});

function switchesIn(steps: Steps, around: Span): readonly PlacedSwitch[] {
  const loops: Span[] = [];
  const found: PlacedSwitch[] = [];
  eachPart(steps, (part) => {
    if (part.kind === "loop") {
      loops.push(part);
    }
    if (part.kind === "switch") {
      // A loop comes after the ones around it.
      const innermost = loops.filter((one) => isWithin(part, one)).at(-1);
      found.push({ arms: part.arms, around: innermost ?? around });
    }
  });
  return found;
}

/** Null when both arms can run in one go, and for tests of anything else than two arms. */
function aroundOneArm(
  switches: readonly PlacedSwitch[],
  one: PlacesOfTest,
  other: PlacesOfTest,
): Span | null {
  for (const { arms, around } of switches) {
    const [first, second] = [
      armsTestedIn(arms, one),
      armsTestedIn(arms, other),
    ];
    if (first.length > 0 && second.length > 0) {
      return runsInto(arms, first, second) || runsInto(arms, second, first)
        ? null
        : around;
    }
  }
  return null;
}

/** Which arms have a part of this test. `case "a": case "b":` is one test of two arms. */
const armsTestedIn = (
  arms: readonly Arm[],
  test: PlacesOfTest,
): readonly number[] =>
  arms.flatMap((arm, index) =>
    test.some(
      (place) =>
        isWithin(place, arm) &&
        !arm.steps.some((step) => isWithin(place, step)),
    )
      ? [index]
      : [],
  );

/** Whether a run that enters one of `entered` also gets to one of `others`. */
function runsInto(
  arms: readonly Arm[],
  entered: readonly number[],
  others: readonly number[],
): boolean {
  return entered.some((first) => {
    const last = arms.findIndex((arm, index) => index >= first && !arm.falls);
    return others.some(
      (index) => index >= first && (last === -1 || index <= last),
    );
  });
}

function functionsAndClassesIn({
  steps,
}: Body): readonly (FunctionValue | ClassValue)[] {
  const found: (FunctionValue | ClassValue)[] = [];
  eachPart(steps, (part) => {
    if (hasBody(part)) {
      found.push(part, ...functionsAndClassesIn(part.body));
    }
  });
  return found;
}

interface ReadByTest {
  /** In the order they're read, without the ones nobody wrote. */
  readonly variables: readonly Variable[];
  /** The fields it reads, whatever object they're on. */
  readonly fields: ReadonlySet<string>;
  /** Whether it reads something that code anywhere may change, such as an element or what a call gives. */
  readonly readsMore: boolean;
}

/** Null when nothing in the body is written where the test is. */
function readBy(body: Body, test: PlacesOfTest): ReadByTest | null {
  const parts: Part[] = [];
  eachPart(body.steps, (part) => {
    if (isPartOf(part, test)) {
      parts.push(part);
    }
  });
  if (parts.length === 0) {
    return null;
  }
  return {
    variables: parts.flatMap(variableOf).filter(({ name }) => name !== null),
    fields: new Set(
      parts.flatMap((part) => (part.kind === "member" ? [part.name] : [])),
    ),
    readsMore: parts.some(({ kind }) => READS_MORE.has(kind)),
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

/** What may change the things a test reads. */
interface Changes {
  /** The parts of the body around both tests that do it, or that let other code run. */
  readonly parts: readonly Part[];
  /** Whether code outside of that body, or in a function in it, may do it too. */
  readonly byOthers: boolean;
}

/** `from` is where the first of the two tests starts. */
function changesTo(
  { variables, fields, readsMore }: ReadByTest,
  body: Body,
  from: number,
  { emptyIsFalse = false }: Partial<KnownCalls>,
): Changes {
  const readsObjects = readsMore || fields.size > 0;
  const values = variables.map((one) => valuesOf(one, emptyIsFalse));
  const byOthers =
    readsObjects || values.some((one) => isWrittenByOthers(one, body));
  const settling = new Set(values.flatMap((one) => onlyWrite(one, from)));
  const isRead = (one: Part): boolean =>
    one.kind === "read" && variables.includes(one.variable);

  const isWritten = (target: Target): boolean => {
    if (target.kind === "read") {
      return isRead(target);
    }
    if (target.kind === "member") {
      return readsMore || fields.has(target.name);
    }
    return target.kind === "behind" ? byOthers : readsObjects;
  };
  const parts = partsIn(body).filter(
    (part) =>
      (part.kind === "write" && isWritten(part.to) && !settling.has(part)) ||
      (part.kind === "unset" && isWritten(part.what)) ||
      (part.kind === "giveOut" &&
        part.into !== null &&
        variables.includes(part.into)) ||
      (emptyIsFalse && mayFill(part, isRead)) ||
      (byOthers && LETS_OTHERS_RUN.has(part.kind)),
  );
  return { parts, byOthers };
}

/**
 * Whether a part may put something into a list, or take it out. Python's
 * `if rows:` comes out another way after `rows.append(row)`, `fill(rows)`
 * or `rows[0:] = []`.
 */
function mayFill(part: Part, isList: (one: Part) => boolean): boolean {
  if (part.kind === "call") {
    const { callee, args } = part;
    return (
      (callee.kind === "member" && isList(callee.object)) ||
      args.some(({ value }) => isList(value))
    );
  }
  return (
    (part.kind === "write" && isPlaceIn(part.to, isList)) ||
    (part.kind === "unset" && isPlaceIn(part.what, isList))
  );
}

const isPlaceIn = (target: Target, isList: (one: Part) => boolean): boolean =>
  (target.kind === "element" && isList(target.object)) ||
  (target.kind === "nextPlace" && isList(target.of));

const LETS_OTHERS_RUN: ReadonlySet<Part["kind"]> = new Set<Part["kind"]>([
  "call",
  "giveOut",
  "unknown",
  "wait",
]);

/** How a variable gets its values. */
interface ValuesOf {
  /** Null for a variable that no body of this file declares. */
  readonly declaredBy: Body | null;
  /** How often it gets one. A parameter starts with one, and `let conn;` counts too, since it has none yet. */
  readonly times: number;
  readonly writes: readonly Part[];
  /** Whether a function in that body writes it, or something else that has a reference to it may. */
  readonly isShared: boolean;
  /** Whether a loop writes it again in each round. It's a new variable instead when the loop declares it. */
  readonly isWrittenInRounds: boolean;
}

const NEVER_WRITTEN: ValuesOf = {
  declaredBy: null,
  times: 0,
  writes: [],
  isShared: false,
  isWrittenInRounds: false,
};

function valuesOf(variable: Variable, emptyIsFalse: boolean): ValuesOf {
  const { declaredBy } = variable;
  if (typeof declaredBy === "string") {
    return NEVER_WRITTEN;
  }
  const parts = partsIn(declaredBy);
  const isIt = (target: Part): boolean =>
    target.kind === "read" && target.variable === variable;
  const isFilledIn = ({ reads, body }: FunctionValue | ClassValue): boolean =>
    reads.includes(variable) &&
    partsIn(body).some(
      (one) => mayFill(one, isIt) || (hasBody(one) && isFilledIn(one)),
    );
  const isIn = (some: readonly Part[], loop: Part): boolean =>
    some.some((one) => isWithin(one, loop));

  const isParameter = declaredBy.parameters.some(
    (one) => one.variable === variable,
  );
  const writes = parts.filter((one) => one.kind === "write" && isIt(one.to));
  const declares = parts.filter(
    (one) => one.kind === "declare" && one.variable === variable,
  );
  const withoutValue = parts.filter(
    (one) =>
      one.kind === "declare" && one.variable === variable && one.isWritten,
  );
  return {
    declaredBy,
    times: (isParameter ? 1 : 0) + writes.length + withoutValue.length,
    writes,
    isShared: parts.some(
      (one) =>
        (hasBody(one) &&
          (one.writes.includes(variable) ||
            (emptyIsFalse && isFilledIn(one)))) ||
        (one.kind === "reference" && isIt(one.to)),
    ),
    isWrittenInRounds: parts.some(
      (one) => one.kind === "loop" && isIn(writes, one) && !isIn(declares, one),
    ),
  };
}

/** Whether other code may write the variable while this body runs. */
const isWrittenByOthers = (
  { declaredBy, times, isShared }: ValuesOf,
  body: Body,
): boolean =>
  // The first value is there by the time a function that reads the variable runs.
  declaredBy !== null && (isShared || (declaredBy !== body && times > 1));

/**
 * The write that gives a variable the only value it ever has, when that
 * comes before `from`. All reads from there on get it, and so do the ones
 * in a function that runs later.
 */
const onlyWrite = (
  { times, writes, isShared, isWrittenInRounds }: ValuesOf,
  from: number,
): readonly Part[] =>
  times === 1 && !isShared && !isWrittenInRounds
    ? writes.filter(({ end }) => end <= from)
    : [];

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
  changes: readonly Part[],
  tests: TwoTests,
): boolean {
  return partsIn(body).some((part) => {
    const inside = tests.filter((test) => isAround(part, test)).length;
    return (
      ((part.kind === "loop" && inside === 1) ||
        (part.kind === "unknown" && inside === 2)) &&
      changes.some((change) => isWithin(change, part))
    );
  });
}

/** One name for everything the tests read. Each change writes it, and the first test does too, so that a read shows which came last. */
const VALUE = "value";

/** Only the first test writes this one, so a read of it shows whether that has run. */
const TESTED = "tested";

/** Whether no path from the first test to the second goes past a change. */
function nothingRunsBetween(
  body: Body,
  [first, second]: TwoTests,
  changes: readonly Part[],
  calls: Partial<KnownCalls>,
): boolean {
  const isChange = new Set(changes);
  const firsts = new Set<string>();
  const seconds = new Set<string>();
  let made = 0;
  const keyIn = (keys: Set<string>): string => {
    const key = `${made++}`;
    keys.add(key);
    return key;
  };

  const changed = (): Line[] => {
    const key = `${made++}`;
    return [
      { kind: "read", name: TESTED, key },
      { kind: "write", name: VALUE, key },
    ];
  };
  const tested = (): Line[] => {
    const key = keyIn(firsts);
    return [
      { kind: "write", name: TESTED, key },
      { kind: "write", name: VALUE, key },
    ];
  };
  // A cleanup is there once for each way into it, and so is a test in it.
  let start: Part | null = null;
  const startsSecond = (one: Part): boolean => {
    start ??= isPartOf(one, second) ? one : null;
    return one === start;
  };

  const statements = statementsOfBody(
    body,
    {
      nameOf: () => null,
      keyOf: () => null,
      around: {
        before: (one) =>
          startsSecond(one)
            ? [{ kind: "read", name: VALUE, key: keyIn(seconds) }]
            : [],
        after: (one) => [
          ...(isChange.has(one) ? changed() : []),
          ...(isPartOf(one, first) ? tested() : []),
        ],
      },
    },
    calls,
  );
  const round = oneRoundOf(
    statements,
    (some) => hasLine(some, firsts) && hasLine(some, seconds),
  );
  const points = pointsOf(round, "join ");
  const isFirst = (write: string): boolean => firsts.has(write);
  const comesAfterFirst = (change: string): boolean =>
    writesBehindRead(points, change)?.some(isFirst) ?? false;
  const before = [...seconds].map((key) => writesBehindRead(points, key) ?? []);
  return (
    before.some((writes) => writes.some(isFirst)) &&
    before.flat().every((write) => isFirst(write) || !comesAfterFirst(write))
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

const hasLine = (
  statements: readonly Statement[],
  keys: ReadonlySet<string>,
): boolean =>
  statements.some(
    (one) =>
      (one.kind === "line" && "key" in one.line && keys.has(one.line.key)) ||
      partsOf(one).some((part) => hasLine(part, keys)),
  );
