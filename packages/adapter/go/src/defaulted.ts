/**
 * Decides what a Go program does when a read comes back empty. Go
 * returns errors where Python raises them, so the rule is read over
 * failing exits. A read is required when a missing value always ends in
 * one: a `return` whose last value is a non-nil error, `panic`, or a call
 * that ends the process, such as `log.Fatal`. It is defaulted when a
 * missing value gets past its test another way, such as an arm that
 * writes a default, `if port == "" { port = "8080" }`. It is unsettled
 * when the code never tests the value, or a missing value ends in an
 * exit the path reader can't settle.
 *
 * The rule reads the paths `goBodyPaths` gives for the function the read
 * is in. The stdlib README lists the tests it reads.
 */

import {
  askedAround,
  comparedWhenMissing,
  eitherWayRound,
  isSafeUse,
} from "@suss/extractor";
import { scalarOf } from "@suss/values";

import {
  enclosingFunction,
  enclosingScope,
  FUNCTION_TYPES,
  localNameKey,
  nameKey,
  nodeKey,
  readName,
  valueKeyOf,
} from "./facts/names.js";
import { goBodyPaths } from "./paths/bodyPaths.js";
import { ownNodesOfType, statementsOf } from "./paths/syntax.js";
import {
  environmentReadAt,
  readsSameVariable,
} from "./stdlib/environmentRead.js";
import { evaluatedValue } from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type {
  AskedAt,
  ComparisonReading,
  ConditionInfo,
  FixedComparison,
  PassedTest,
  UseReading,
} from "@suss/extractor";
import type { SiteRead } from "@suss/recognize";
import type { GoFactSource } from "./factSource.js";
import type { GoFileNames } from "./facts/names.js";
import type { GoNode } from "./parser.js";
import type { GoBodyPaths } from "./paths/bodyPaths.js";
import type { GoExit, GoExitKind, ReturnOutcome } from "./paths/exits.js";

export type Coping = "required" | "defaulted" | "unsettled";

export interface GoCoping {
  readonly coping: Coping;
  /** The value the program falls back to when the read comes back empty, or null. */
  readonly fallback: GoNode | null;
}

/** What the rule reads a read in one file through. */
export interface CopingReading {
  readonly names: GoFileNames;
  readonly source: GoFactSource;
}

/** What a test can be about: the read, the names it is assigned to, and other reads of its variable. */
interface Subject {
  /** Whether an expression, with no parentheses around it, is the read. */
  is(expression: GoNode): boolean;
  /** Where the assignment of the read ends. A test of one of its names before there tests an earlier value. */
  readonly from: number;
  /** The keys of the names the value is assigned to. */
  readonly values: ReadonlySet<string>;
  /** The key of the flag `v, ok := os.LookupEnv("X")` assigns beside the value. */
  readonly flags: ReadonlySet<string>;
  /** What the environment chain says the read reads, or null for any other read. */
  readonly variable: SiteRead | null;
}

/** Which way a test comes out when the read came back empty, or null when that doesn't decide it. */
type Missing = boolean | null;

interface Asking {
  readonly subject: Subject;
  readonly reading: CopingReading;
  /** What each condition already asked about came to, by node. */
  readonly asked: Map<number, Missing>;
  /** The function whose paths have said what follows each test, with the closures in it. */
  readonly settled?: GoNode | null;
}

const copings = new WeakMap<Database, Map<string, GoCoping>>();
const bodies = new WeakMap<Database, Map<string, GoBodyPaths>>();

function cacheOf<T>(
  caches: WeakMap<Database, Map<string, T>>,
  db: Database,
): Map<string, T> {
  let cache = caches.get(db);
  if (cache === undefined) {
    cache = new Map();
    caches.set(db, cache);
  }
  return cache;
}

/** What the program does when the read at `read` comes back empty, and the value it falls back to. */
export function copingAt(read: GoNode, reading: CopingReading): GoCoping {
  const cache = cacheOf(copings, reading.source.db);
  const key = nodeKey(reading.names.path, read);
  const known = cache.get(key);
  if (known !== undefined) {
    return known;
  }
  const found = copingOf(read, reading);
  cache.set(key, found);
  return found;
}

function copingOf(read: GoNode, reading: CopingReading): GoCoping {
  const passedOn = orFallbackOf(read, reading);
  if (passedOn !== null) {
    return { coping: "defaulted", fallback: passedOn };
  }
  const asking: Asking = {
    subject: subjectOf(read, reading),
    reading,
    asked: new Map(),
  };
  const fn = enclosingFunction(read);
  const overPaths = fn === null ? null : copingOverPaths(fn, asking);
  const settled = overPaths === null ? null : outermostFunction(read);
  const tested = { ...asking, settled };
  const uses = usesIn(fn, read, asking);
  const unsafe = uses.filter((use) => !isSafeUse(use, tested, USES));
  if (overPaths === null) {
    const isOnlyTested = unsafe.length === 0 && uses.length > 0;
    return {
      coping: isOnlyTested ? "defaulted" : "unsettled",
      fallback: null,
    };
  }
  // A test of a field asks whether the code fails there, whatever uses it later.
  const isUsed =
    asking.subject.variable !== null &&
    overPaths.coping === "defaulted" &&
    unsafe.some((use) => reachedWithout(use, asking));
  return isUsed ? { coping: "required", fallback: null } : overPaths;
}

/** Where the function uses what the read gave: the names it was assigned to, or the read itself. */
function usesIn(fn: GoNode | null, read: GoNode, asking: Asking): GoNode[] {
  const { values, flags } = asking.subject;
  if (fn !== null && values.size > 0) {
    return usesOfNames(fn, asking);
  }
  // `_, ok := os.LookupEnv("X")` only asks whether it is set.
  return flags.size > 0 ? [] : [read];
}

/** Whether a missing value gets to this node for sure, past every test on the way. */
function reachedWithout(node: GoNode, asking: Asking): boolean {
  const { parent } = node;
  if (parent === null || FUNCTION_TYPES.has(node.type)) {
    return true;
  }
  const passed = [...testsInto(parent, node), ...testsLeftBefore(parent, node)];
  return (
    passed.every(
      ({ test, outcome }) => missingGoes(test, asking) === outcome,
    ) && reachedWithout(parent, asking)
  );
}

/** `cmp.Or(os.Getenv("X"), "d")` gives back its first argument that is not empty. */
function orFallbackOf(read: GoNode, reading: CopingReading): GoNode | null {
  const value = climbParens(read);
  const list = value.parent;
  const call = list?.type === "argument_list" ? list.parent : null;
  if (
    call?.type !== "call_expression" ||
    reading.source.callsGlobal?.(
      nodeKey(reading.names.path, call),
      "cmp.Or",
    ) !== true
  ) {
    return null;
  }
  const passed = namedOf(list);
  const at = passed.findIndex((argument) => argument.id === value.id);
  return passed[at + 1] ?? null;
}

const BLANK = "_";

function subjectOf(read: GoNode, reading: CopingReading): Subject {
  const variable = environmentReadAt(read, reading.names.path, reading.source);
  const value = climbParens(read);
  const list = value.parent;
  const owner = list?.type === "expression_list" ? list.parent : null;
  const alone: Subject = {
    is: (expression) => expression.id === read.id,
    from: read.endIndex,
    values: new Set(),
    flags: new Set(),
    variable,
  };
  if (owner === null || list === null) {
    return alone;
  }
  const written = namedOf(list);
  const keys = assignedKeysOf(owner, reading.names);
  // `v, ok := os.LookupEnv("X")` assigns the value and whether it was set.
  const flag =
    variable !== null && written.length === 1 && keys.length === 2
      ? (keys[1] ?? null)
      : null;
  if (written.length !== keys.length && flag === null) {
    return alone;
  }
  const assigned = keys[written.findIndex((one) => one.id === value.id)];
  return {
    ...alone,
    from: owner.endIndex,
    values: new Set(
      assigned === null || assigned === undefined ? [] : [assigned],
    ),
    flags: new Set(flag === null ? [] : [flag]),
  };
}

/** How each kind of statement keys the names it writes, the way the facts key each write. */
const ASSIGNED_KEYS: Record<
  string,
  (owner: GoNode, names: GoFileNames) => (string | null)[]
> = {
  short_var_declaration: (owner, names) =>
    targetsOf(owner).map((target) =>
      isNamed(target) ? localNameKey(names.path, owner, target.text) : null,
    ),
  assignment_statement: (owner, names) =>
    targetsOf(owner).map((target) =>
      isNamed(target) ? valueKeyOf(names, target) : null,
    ),
  var_spec: (owner, names) => {
    const declaration = enclosingDeclaration(owner);
    const scope = declaration === null ? null : enclosingScope(declaration);
    return owner
      .childrenForFieldName("name")
      .map((name) =>
        scope === null || !isNamed(name)
          ? null
          : nameKey(nodeKey(names.path, scope), name.text),
      );
  },
};

function assignedKeysOf(owner: GoNode, names: GoFileNames): (string | null)[] {
  return ASSIGNED_KEYS[owner.type]?.(owner, names) ?? [];
}

function targetsOf(owner: GoNode): GoNode[] {
  return namedOf(owner.childForFieldName("left"));
}

function isNamed(target: GoNode): boolean {
  return target.type === "identifier" && target.text !== BLANK;
}

/** The `var` declaration a spec is written in, alone or in a parenthesized list. */
function enclosingDeclaration(spec: GoNode): GoNode | null {
  const parent = spec.parent;
  if (parent?.type === "var_declaration") {
    return parent;
  }
  return parent?.parent?.type === "var_declaration" ? parent.parent : null;
}

/** A run along one path: the exit it ends at, or null for one that runs off the end of a function with no results. */
interface Run {
  readonly exit: GoExit | null;
  readonly conditions: readonly ConditionInfo<GoNode>[];
  readonly outcome: ReturnOutcome | null;
}

/** The first test of the read on a run, and whether the run went the way a missing value goes. */
interface Tested {
  readonly condition: ConditionInfo<GoNode>;
  readonly missing: boolean;
}

type Verdict = "copes" | "fails" | "unsettled";

/**
 * What a missing value does across the function's paths, or null when
 * nothing in the function tests it. Each path is decided at its first
 * test of the read, since a later one may test a value the program has
 * filled in.
 */
function copingOverPaths(fn: GoNode, asking: Asking): GoCoping | null {
  const paths = bodyPathsOf(fn, asking.reading);
  if (paths.degraded !== null) {
    return null;
  }
  const runs = runsOf(fn, paths);
  const rewrittenAt = rewrittenAtOf(fn, asking);
  const tested = runs.flatMap((run) => {
    const test = firstTest(run, asking, rewrittenAt);
    return test === null ? [] : [{ run, test }];
  });
  const rejoined = rejoinedTests(fn, runs, asking);
  if (tested.length === 0 && rejoined.length === 0) {
    return null;
  }
  const defaulting = rejoined.filter(({ writes }) => writes.length > 0);
  const reachedPresent = new Set(
    tested.flatMap(({ run, test }) =>
      test.missing || run.exit === null ? [] : [run.exit],
    ),
  );
  const fallbacks = new Map<number, GoNode>();
  const verdicts = tested
    .filter(({ test }) => test.missing)
    .map(({ run, test }): Verdict => {
      const written = [
        ...defaulting
          .filter(({ endsAt }) => endsAt <= startOf(test.condition))
          .flatMap(({ writes }) => writes),
        ...defaultsWrittenOn(run.exit, test.condition, asking),
      ];
      for (const value of written) {
        fallbacks.set(value.id, value);
      }
      return written.length > 0
        ? "copes"
        : verdictOf(run, test, reachedPresent, paths.recovers !== null);
    });
  if (tested.length === 0) {
    for (const value of defaulting.flatMap(({ writes }) => writes)) {
      fallbacks.set(value.id, value);
    }
  }
  const coping = tested.length === 0 ? "defaulted" : copingOfVerdicts(verdicts);
  const [only, ...more] = fallbacks.values();
  return {
    coping,
    fallback:
      coping === "defaulted" && only !== undefined && more.length === 0
        ? only
        : null,
  };
}

function startOf(condition: ConditionInfo<GoNode>): number {
  return condition.expression?.startIndex ?? Number.POSITIVE_INFINITY;
}

/** A test of the read whose arms both run on to what follows it, with the defaults its missing arm writes. */
interface Rejoined {
  readonly endsAt: number;
  readonly writes: readonly GoNode[];
}

const BRANCHES: ReadonlySet<string> = new Set([
  "if_statement",
  "expression_case",
]);

/**
 * The tests of the read that appear on no path. The path engine leaves
 * out an `if` whose arms both run on, since no exit depends on it, so a
 * missing value goes through the arm and on to what follows the `if`.
 */
function rejoinedTests(
  fn: GoNode,
  runs: readonly Run[],
  asking: Asking,
): Rejoined[] {
  const onPaths = new Set(
    runs.flatMap((run) =>
      run.conditions.flatMap(({ expression }) =>
        expression === null ? [] : [expression.id],
      ),
    ),
  );
  return ownNodesOfType(fn, BRANCHES).flatMap((branch) => {
    const expression = testOfBranch(branch);
    const goes =
      expression === null || onPaths.has(expression.id)
        ? null
        : missingAt(expression, asking);
    if (expression === null || goes === null) {
      return [];
    }
    const condition: ConditionInfo<GoNode> = {
      sourceText: expression.text,
      polarity: goes ? "positive" : "negative",
      source: "explicit",
      expression,
    };
    return [
      {
        endsAt: branch.endIndex,
        writes: defaultsWrittenOn(null, condition, asking),
      },
    ];
  });
}

/**
 * The node the lowering keys a branch's test on: an `if`'s condition, a
 * case's one test in a switch with no tag, or else the case itself.
 */
function testOfBranch(branch: GoNode): GoNode | null {
  if (branch.type === "if_statement") {
    return branch.childForFieldName("condition");
  }
  const tagged = branch.parent?.childForFieldName("value") ?? null;
  const [only, ...more] = namedOf(branch.childForFieldName("value"));
  return tagged === null && only !== undefined && more.length === 0
    ? only
    : branch;
}

/** Any way past without failing defaults the read. Otherwise one exit the reader can't settle leaves it unsettled. */
function copingOfVerdicts(verdicts: readonly Verdict[]): Coping {
  if (verdicts.includes("copes")) {
    return "defaulted";
  }
  if (verdicts.length === 0 || verdicts.includes("unsettled")) {
    return "unsettled";
  }
  return "required";
}

function bodyPathsOf(fn: GoNode, reading: CopingReading): GoBodyPaths {
  const { db } = reading.source;
  const cache = cacheOf(bodies, db);
  const key = nodeKey(reading.names.path, fn);
  const known = cache.get(key);
  if (known !== undefined) {
    return known;
  }
  const paths = goBodyPaths(fn, { names: reading.names, facts: db });
  cache.set(key, paths);
  return paths;
}

/**
 * Every path through the function. Go doesn't compile a function with
 * results that runs off its end, so those paths are left out.
 */
function runsOf(fn: GoNode, paths: GoBodyPaths): Run[] {
  const toExits = paths.exits.flatMap(({ exit, paths: each }) =>
    each.map((path) => ({ exit, ...path })),
  );
  if (fn.childForFieldName("result") !== null) {
    return toExits;
  }
  return [
    ...toExits,
    ...paths.fallthrough.map((conditions) => ({
      exit: null,
      conditions,
      outcome: null,
    })),
  ];
}

/**
 * The first test of the read on a run, or null when there is none or
 * when a later test before the names are written again sends a missing
 * value another way, since then no missing value takes the run.
 */
function firstTest(
  run: Run,
  asking: Asking,
  rewrittenAt: number,
): Tested | null {
  const decided = run.conditions.flatMap((condition): Tested[] => {
    const { expression } = condition;
    const goes = expression === null ? null : missingAt(expression, asking);
    return goes === null
      ? []
      : [{ condition, missing: goes === (condition.polarity === "positive") }];
  });
  const [first, ...later] = decided;
  if (first === undefined) {
    return null;
  }
  const contradicted = later.some(
    ({ condition, missing }) => !missing && startOf(condition) < rewrittenAt,
  );
  return first.missing && contradicted ? null : first;
}

const ASSIGNMENTS: ReadonlySet<string> = new Set(["assignment_statement"]);

/** Where the function first writes the read's names again after the read, by any assignment. */
function rewrittenAtOf(fn: GoNode, asking: Asking): number {
  const { subject, reading } = asking;
  const names = new Set([...subject.values, ...subject.flags]);
  const starts = ownNodesOfType(fn, ASSIGNMENTS)
    .filter(
      (statement) =>
        statement.startIndex >= subject.from &&
        targetsOf(statement).some(
          (target) =>
            isNamed(target) && names.has(valueKeyOf(reading.names, target)),
        ),
    )
    .map((statement) => statement.startIndex);
  return Math.min(Number.POSITIVE_INFINITY, ...starts);
}

function missingAt(expression: GoNode, asking: Asking): Missing {
  const known = asking.asked.get(expression.id);
  if (known !== undefined) {
    return known;
  }
  const goes = missingGoes(expression, asking);
  asking.asked.set(expression.id, goes);
  return goes;
}

/**
 * What happens to a missing value on a run that took it past its test
 * without a default. An exit counts against the read only when a present
 * value doesn't reach it the same way: it is in the arm the missing value
 * took, or no path with the value present ends there.
 */
function verdictOf(
  run: Run,
  test: Tested,
  reachedPresent: ReadonlySet<GoExit>,
  recovers: boolean,
): Verdict {
  const { exit } = run;
  if (exit === null) {
    return "copes";
  }
  const arm = armTaken(test.condition);
  const inArm = arm !== null && contains(arm, exit.statement);
  if (!inArm && reachedPresent.has(exit)) {
    return "copes";
  }
  return EXIT_VERDICT[exit.kind](run.outcome, recovers);
}

const RETURN_VERDICT: Record<ReturnOutcome, Verdict> = {
  fails: "fails",
  succeeds: "copes",
  unsettled: "unsettled",
};

/** A panic a deferred `recover()` can stop may return after all. */
const EXIT_VERDICT: Record<
  GoExitKind,
  (outcome: ReturnOutcome | null, recovers: boolean) => Verdict
> = {
  return: (outcome) => RETURN_VERDICT[outcome ?? "unsettled"],
  panic: (_outcome, recovers) => (recovers ? "unsettled" : "fails"),
  fatal: () => "fails",
  processExit: () => "fails",
};

/**
 * The values the arm a missing value took writes to the read's names
 * before a path leaves the arm at `exit`. Only the arm's own statements
 * count, since each of them runs whenever the arm does.
 */
function defaultsWrittenOn(
  exit: GoExit | null,
  condition: ConditionInfo<GoNode>,
  asking: Asking,
): GoNode[] {
  const arm = armTaken(condition);
  if (arm === null) {
    return [];
  }
  const leavesAt =
    exit !== null && contains(arm, exit.statement)
      ? exit.statement.startIndex
      : Number.POSITIVE_INFINITY;
  return statementsOf(arm)
    .filter((statement) => statement.startIndex < leavesAt)
    .flatMap((statement) => valuesWrittenBy(statement, asking));
}

/** The values a plain `=` assignment writes to the names the read was assigned to. */
function valuesWrittenBy(statement: GoNode, asking: Asking): GoNode[] {
  if (
    statement.type !== "assignment_statement" ||
    statement.childForFieldName("operator")?.text !== "="
  ) {
    return [];
  }
  const targets = targetsOf(statement);
  const values = namedOf(statement.childForFieldName("right"));
  return targets.flatMap((target, at) => {
    const value = values.length === targets.length ? values[at] : undefined;
    return isNamed(target) &&
      value !== undefined &&
      asking.subject.values.has(valueKeyOf(asking.reading.names, target))
      ? [value]
      : [];
  });
}

/** The arm a run took at a condition: the branch of an `if`, or the case a switch tested into. */
function armTaken(condition: ConditionInfo<GoNode>): GoNode | null {
  const { expression } = condition;
  if (expression === null) {
    return null;
  }
  const positive = condition.polarity === "positive";
  const owner = expression.parent;
  if (
    owner?.type === "if_statement" &&
    owner.childForFieldName("condition")?.id === expression.id
  ) {
    return owner.childForFieldName(positive ? "consequence" : "alternative");
  }
  return positive ? caseClauseOf(expression) : null;
}

/** The case clause a test is written in, or the clause itself, which a switch with a tag tests. */
function caseClauseOf(expression: GoNode): GoNode | null {
  if (expression.type === "expression_case") {
    return expression;
  }
  const clause = expression.parent?.parent;
  return expression.parent?.type === "expression_list" &&
    clause?.type === "expression_case"
    ? clause
    : null;
}

function contains(outer: GoNode, inner: GoNode): boolean {
  return (
    inner.startIndex >= outer.startIndex && inner.endIndex <= outer.endIndex
  );
}

/** Which way a test comes out when the value `is` picks has its type's zero value, or null when that doesn't decide it. */
export function emptyGoes(
  test: GoNode,
  is: Subject["is"],
  reading: CopingReading,
): boolean | null {
  const none: ReadonlySet<string> = new Set();
  return missingGoes(test, {
    subject: { is, from: 0, values: none, flags: none, variable: null },
    reading,
    asked: new Map(),
  });
}

/** How each kind of test comes out when the read came back empty. */
const MISSING_GOES: Record<string, (node: GoNode, asking: Asking) => Missing> =
  {
    parenthesized_expression: (node, asking) => {
      const [inner] = namedOf(node);
      return inner === undefined ? null : missingGoes(inner, asking);
    },
    unary_expression: (node, asking) => {
      const operand = node.childForFieldName("operand");
      if (
        node.childForFieldName("operator")?.text !== "!" ||
        operand === null
      ) {
        return null;
      }
      const goes = missingGoes(operand, asking);
      return goes === null ? null : !goes;
    },
    binary_expression: (node, asking) => {
      const operator = node.childForFieldName("operator")?.text ?? "";
      const joined = JOINS[operator];
      if (joined === undefined) {
        return (
          comparedWithFixed(node, asking) ??
          orderedWhenMissing(node, operator, asking)
        );
      }
      return joined(
        sideMissing(node, "left", asking),
        sideMissing(node, "right", asking),
      );
    },
    call_expression: (node, asking) => comparedWithFixed(node, asking),
    identifier: (node, asking) => {
      const kept = keptIn(node, asking);
      return kept === null ? null : missingGoes(kept, asking);
    },
    expression_case: (node, asking) =>
      tagOf(node) === null
        ? caseWithNoTag(node, asking)
        : comparedWithFixed(node, asking),
  };

function missingGoes(node: GoNode, asking: Asking): Missing {
  // A flag, or a bool the test is made of.
  return isFlag(node, asking) || isValue(node, asking)
    ? false
    : (MISSING_GOES[node.type]?.(node, asking) ?? null);
}

const WRITES: ReadonlySet<string> = new Set([
  "short_var_declaration",
  "var_spec",
  "assignment_statement",
]);

/** The test whose outcome a name is given, `on := v == "a"`, when nothing else writes the name. */
function keptIn(
  name: GoNode,
  { subject, reading: { names } }: Asking,
): GoNode | null {
  const key = valueKeyOf(names, name);
  // Only a variable is read outside of the function that tests it.
  const scope =
    subject.variable === null ? outermostFunction(name) : scopeOf(name, names);
  const writes = (scope?.descendantsOfType(WRITES) ?? [])
    .map((owner) => ({ owner, keys: assignedKeysOf(owner, names) }))
    .filter(({ keys }) => keys.includes(key));
  const [only, ...more] = writes;
  if (only === undefined || more.length > 0) {
    return null;
  }
  const { owner, keys } = only;
  const values = namedOf(
    owner.childForFieldName("right") ?? owner.childForFieldName("value"),
  );
  const kept = values[keys.indexOf(key)];
  return kept !== undefined &&
    values.length === keys.length &&
    KEPT_TESTS.has(peelParens(kept).type)
    ? kept
    : null;
}

const KEPT_TESTS: ReadonlySet<string> = new Set([
  "binary_expression",
  "unary_expression",
  "call_expression",
]);

/** The function a node is in, outside of any literal: a closure sees the names of the functions around it. */
function outermostFunction(node: GoNode): GoNode | null {
  const fn = enclosingFunction(node);
  const around = fn?.parent ? outermostFunction(fn.parent) : null;
  return around ?? fn;
}

/** Where a name can be used: the whole file for one of the package, and else the function it is in. */
function scopeOf(name: GoNode, names: GoFileNames): GoNode | null {
  return readName(names, name).kind === "package"
    ? name.tree.rootNode
    : outermostFunction(name);
}

/** Every use of the name that a test's outcome is given to, or null when it isn't given to one. */
function usesOfKept(
  test: GoNode,
  { reading: { names } }: Asking,
): GoNode[] | null {
  const list = test.parent;
  const owner = list?.type === "expression_list" ? list.parent : null;
  const at = namedOf(list).findIndex(({ id }) => id === test.id);
  const key = owner === null ? null : assignedKeysOf(owner, names)[at];
  const target = owner === null ? undefined : targetsOf(owner)[at];
  if (owner === null || !key || target === undefined) {
    return null;
  }
  const around = outermostFunction(test);
  // Another function can run at any time, so the order says nothing there.
  return (scopeOf(target, names)?.descendantsOfType(IDENTIFIERS) ?? []).filter(
    (name) =>
      valueKeyOf(names, name) === key &&
      (name.startIndex >= owner.endIndex ||
        outermostFunction(name)?.id !== around?.id),
  );
}

function sideMissing(node: GoNode, side: string, asking: Asking): Missing {
  const operand = node.childForFieldName(side);
  return operand === null ? null : missingGoes(operand, asking);
}

/** `a && b` is false when either side is, and `a || b` true when either side is. */
const JOINS: Record<string, (left: Missing, right: Missing) => Missing> = {
  "&&": (left, right) => {
    if (left === false || right === false) {
      return false;
    }
    return left === true && right === true ? true : null;
  },
  "||": (left, right) => {
    if (left === true || right === true) {
      return true;
    }
    return left === false && right === false ? false : null;
  },
};

type Scalar = string | number | boolean;

const EQUALITIES: Record<string, boolean> = { "==": true, "!=": false };

const ORDERS: Record<string, (left: Scalar, right: Scalar) => boolean> = {
  "<": (left, right) => left < right,
  "<=": (left, right) => left <= right,
  ">": (left, right) => left > right,
  ">=": (left, right) => left >= right,
};

/** `v == ""`, `v != "false"`, `len(v) == 0`, `strings.EqualFold(v, "true")` and a case of `switch v`. */
const comparisonsOf = (asking: Asking): ComparisonReading<GoNode> => ({
  comparisonsAt: (test) => comparisonsAt(test, asking),
  fixedValue: (value) => settledOf(value, asking) ?? undefined,
  whenMissing: (side, other) => zeroOf(side, other, asking),
});

const comparedWithFixed = (node: GoNode, asking: Asking): Missing =>
  comparedWhenMissing(node, comparisonsOf(asking));

function comparisonsAt(
  node: GoNode,
  asking: Asking,
): FixedComparison<GoNode>[] {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  const whenEqual = EQUALITIES[node.childForFieldName("operator")?.text ?? ""];
  if (left !== null && right !== null && whenEqual !== undefined) {
    return eitherWayRound(left, right, whenEqual);
  }
  if (node.type === "expression_case") {
    const value = tagOf(node);
    const fixed = namedOf(node.childForFieldName("value"));
    return value === null ? [] : [{ value, fixed, whenEqual: true }];
  }
  const [one, other] = namedOf(node.childForFieldName("arguments"));
  return one !== undefined && other !== undefined && calls(node, FOLDED, asking)
    ? eitherWayRound(one, other, true)
    : [];
}

/** What `switch v` compares in each of its cases, or null in a switch with no tag. */
function tagOf(clause: GoNode): GoNode | null {
  return clause.parent?.childForFieldName("value") ?? null;
}

/** A length or a value compared by its order: `len(v) > 0`. */
function orderedWhenMissing(
  node: GoNode,
  operator: string,
  asking: Asking,
): Missing {
  const compare = ORDERS[operator];
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (compare === undefined || left === null || right === null) {
    return null;
  }
  const settled = [settledOf(left, asking), settledOf(right, asking)] as const;
  const empty = [
    zeroOf(left, settled[1], asking),
    zeroOf(right, settled[0], asking),
  ] as const;
  const one = empty[0] ?? settled[0];
  const other = empty[1] ?? settled[1];
  return (empty[0] ?? empty[1]) !== undefined &&
    one !== null &&
    other !== null &&
    typeof one === typeof other
    ? compare(one, other)
    : null;
}

/**
 * What a side of a test is when the read came back empty, or undefined
 * for a side that isn't the read. Go only compares values of one type,
 * so the other side says which zero value it is.
 */
function zeroOf(
  side: GoNode,
  other: Scalar | null,
  asking: Asking,
): Scalar | undefined {
  if (isValue(side, asking)) {
    return zeroLike(other);
  }
  if (isFlag(side, asking)) {
    return false;
  }
  const measured = lengthOf(peelParens(side), asking);
  return measured !== null && isValue(measured, asking) ? 0 : undefined;
}

const FOLDED = ["strings.EqualFold"];

/** Functions that give an empty string back for an empty one. */
const KEEP_EMPTY = ["strings.ToLower", "strings.ToUpper", "strings.TrimSpace"];

function calls(
  call: GoNode,
  functions: readonly string[],
  { reading }: Asking,
): boolean {
  const key = nodeKey(reading.names.path, call);
  return (
    call.type === "call_expression" &&
    functions.some((path) => reading.source.callsGlobal?.(key, path) === true)
  );
}

/** The argument of the builtin `len(x)`, or null for anything else. */
function lengthOf(call: GoNode, asking: Asking): GoNode | null {
  const callee =
    call.type === "call_expression" ? call.childForFieldName("function") : null;
  if (
    callee?.type !== "identifier" ||
    callee.text !== "len" ||
    readName(asking.reading.names, callee).kind !== "universe"
  ) {
    return null;
  }
  const [only, ...more] = namedOf(call.childForFieldName("arguments"));
  return only === undefined || more.length > 0 ? null : only;
}

function zeroLike(value: Scalar | null): Scalar {
  if (typeof value === "number") {
    return 0;
  }
  return typeof value === "boolean" ? false : "";
}

function settledOf(node: GoNode, asking: Asking): Scalar | null {
  // A nil is the zero value of what it's compared with, as "" is of a string.
  return peelParens(node).type === "nil"
    ? ""
    : scalarOf(evaluatedValue(node, asking.reading.source.db));
}

/** In a switch with no tag, a case takes a missing value when one of its tests does. */
function caseWithNoTag(clause: GoNode, asking: Asking): Missing {
  const each = namedOf(clause.childForFieldName("value")).map((value) =>
    missingGoes(value, asking),
  );
  if (each.includes(true)) {
    return true;
  }
  return each.length > 0 && each.every((one) => one === false) ? false : null;
}

/** The read, a name it was assigned to, or another read of the same variable. */
function isValue(node: GoNode, asking: Asking): boolean {
  const { subject, reading } = asking;
  const value = peelParens(node);
  if (subject.is(value)) {
    return true;
  }
  if (value.type === "identifier") {
    return (
      value.startIndex >= subject.from &&
      subject.values.has(valueKeyOf(reading.names, value))
    );
  }
  const [passed] = namedOf(value.childForFieldName("arguments"));
  if (passed !== undefined && calls(value, KEEP_EMPTY, asking)) {
    return isValue(passed, asking);
  }
  if (subject.variable === null || value.type !== "call_expression") {
    return false;
  }
  const other = environmentReadAt(value, reading.names.path, reading.source);
  return other !== null && readsSameVariable(subject.variable, other);
}

function isFlag(node: GoNode, asking: Asking): boolean {
  const { subject, reading } = asking;
  const value = peelParens(node);
  return (
    value.type === "identifier" &&
    value.startIndex >= subject.from &&
    subject.flags.has(valueKeyOf(reading.names, value))
  );
}

/** Every use of the names the read was assigned to, up to where the function writes them again. */
function usesOfNames(fn: GoNode, asking: Asking): GoNode[] {
  const { subject, reading } = asking;
  const rewrittenAt = rewrittenAtOf(fn, asking);
  return fn
    .descendantsOfType(IDENTIFIERS)
    .filter(
      (name) =>
        name.startIndex >= subject.from &&
        name.startIndex < rewrittenAt &&
        subject.values.has(valueKeyOf(reading.names, name)) &&
        !isThrownAway(name),
    );
}

const IDENTIFIERS: ReadonlySet<string> = new Set(["identifier"]);

/** `_ = v` keeps the compiler quiet about a name that isn't used. */
function isThrownAway(name: GoNode): boolean {
  const statement = name.parent?.parent ?? null;
  return (
    statement?.type === "assignment_statement" &&
    targetsOf(statement).every(({ text }) => text === BLANK)
  );
}

/** How Go writes the uses of a value, for the rule every adapter shares. The paths have looked at what fails. */
const USES: UseReading<GoNode, Asking> = {
  parentOf: ({ parent }) => parent,
  isFunction: ({ type }) => FUNCTION_TYPES.has(type),
  fallbackOf: () => null,
  askedAround: testAround,
  throwsAfter: ({ child }, asking) =>
    isBranchedOn(child) || child.type === SWITCH
      ? mayFailAfter(child, asking)
      : null,
  failingExits: () => [],
  keptOutcome: (test, asking) => {
    const uses = usesOfKept(test, asking);
    return uses === null ? null : { uses, tested: asking };
  },
  testsInto,
  testsLeftBefore,
  isShownBy: (test, outcome, asking) => missingGoes(test, asking) === !outcome,
  missingThrowsAt: () => false,
  assignedBefore: () => false,
};

const SWITCH = "expression_switch_statement";

/** Whether a test may end in a failing exit, for one that the read's own paths haven't settled. */
function mayFailAfter(test: GoNode, asking: Asking): boolean {
  const around = outermostFunction(test);
  const fn = enclosingFunction(test);
  const { settled } = asking;
  if (settled && around?.id === settled.id) {
    return false;
  }
  return fn === null || copingOverPaths(fn, asking)?.coping !== "defaulted";
}

function testAround(use: GoNode, asking: Asking): AskedAt<GoNode> | null {
  return askedAround(
    use,
    {
      // An argument is a part of its call, and the list around it says nothing.
      parentOf: ({ parent }) =>
        parent?.type === "argument_list" ? parent.parent : parent,
      climbed: climbParens,
      stepOf: (parent, child, isAnswer) => {
        if (isAnswer) {
          return isJoinedTest(parent) ? "throughLogical" : "answer";
        }
        if (isBranchedOn(child)) {
          return "answer";
        }
        return missingGoes(parent, asking) === null
          ? "uses"
          : "comparedWithFixed";
      },
      isLeftOfAnd: () => false,
      armsOf: (node) =>
        node.type === SWITCH
          ? namedOf(node).filter(({ type }) => type === "expression_case")
          : null,
    },
    comparisonsOf(asking),
  );
}

/** The tests `parent` makes before it runs `child`, one of its own parts. */
function testsInto(parent: GoNode, child: GoNode): PassedTest<GoNode>[] {
  const condition = parent.childForFieldName("condition");
  if (parent.type === "if_statement" && condition !== null) {
    return ARMS.flatMap(([arm, outcome]) =>
      parent.childForFieldName(arm)?.id === child.id
        ? [{ test: condition, outcome }]
        : [],
    );
  }
  const [first] = namedOf(parent);
  if (parent.type === "expression_case") {
    return first?.id === child.id ? [] : [{ test: parent, outcome: true }];
  }
  if (parent.type === "default_case") {
    return namedOf(parent.parent)
      .filter(({ type }) => type === "expression_case")
      .map((test) => ({ test, outcome: false }));
  }
  const operator = parent.childForFieldName("operator")?.text ?? "";
  return operator in JOINS &&
    first !== undefined &&
    parent.childForFieldName("right")?.id === child.id
    ? [{ test: first, outcome: operator === "&&" }]
    : [];
}

const ARMS: readonly (readonly [string, boolean])[] = [
  ["consequence", true],
  ["alternative", false],
];

const LEAVING: ReadonlySet<string> = new Set([
  "return_statement",
  "continue_statement",
  "break_statement",
]);

/** The test of each `if` before `child` whose arm leaves, since `child` runs when it came out the other way. */
function testsLeftBefore(parent: GoNode, child: GoNode): PassedTest<GoNode>[] {
  return namedOf(parent)
    .filter(
      (before) =>
        before.type === "if_statement" && before.endIndex <= child.startIndex,
    )
    .flatMap((before) => {
      const test = before.childForFieldName("condition");
      const arm = before.childForFieldName("consequence");
      return test !== null &&
        arm !== null &&
        statementsOf(arm).some(({ type }) => LEAVING.has(type))
        ? [{ test, outcome: false }]
        : [];
    });
}

/** `!a`, `a && b` and `a || b` pass a test's outcome on to the test around them. */
export function isJoinedTest(node: GoNode): boolean {
  const operator = node.childForFieldName("operator")?.text ?? "";
  if (node.type === "unary_expression") {
    return operator === "!";
  }
  return node.type === "binary_expression" && operator in JOINS;
}

/** A test an `if`, a `for` or a case of a switch with no tag branches on. */
export function isBranchedOn(test: GoNode): boolean {
  const owner = test.parent;
  if (owner?.type === "if_statement" || owner?.type === "for_statement") {
    return owner.childForFieldName("condition")?.id === test.id;
  }
  return caseClauseOf(test) !== null;
}

function namedOf(node: GoNode | null | undefined): GoNode[] {
  return (node?.namedChildren ?? []).filter(
    (child) => child.type !== "comment",
  );
}

function peelParens(node: GoNode): GoNode {
  const [inner] = node.type === "parenthesized_expression" ? namedOf(node) : [];
  return inner === undefined ? node : peelParens(inner);
}

export function climbParens(node: GoNode): GoNode {
  let current = node;
  while (current.parent?.type === "parenthesized_expression") {
    current = current.parent;
  }
  return current;
}
