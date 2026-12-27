/**
 * What a local written more than once has at each place that reads it.
 *
 * The body of each function with such a local is read once, on the first
 * question about one of them in the file. A read that no path gets to,
 * such as one after a `return`, isn't known here, and the caller states
 * every value the name may take instead.
 */

import { Node } from "ts-morph";

import {
  type KnownCalls,
  type NamePoints,
  NameValues,
  pointsOf,
  type Statement,
  statementsOfBody,
  type WrittenPoint,
  type WrittenPoints,
} from "@suss/resolution";

import { bodiesOf, type FileScopes } from "../body/index.js";
import { endsWith } from "../body/knownCalls.js";
import {
  describeWrites,
  type LocalDeclaration,
  localsWrittenAgainIn,
  startsUnstated,
  startsWithAValue,
  valuesReplacedAt,
  type Write,
} from "./assignments.js";

import type { Body, Variable } from "@suss/resolution/body";
import type { Expression, SourceFile, VariableDeclaration } from "ts-morph";

/** Where a node starts and ends in its file. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** What the reads and the writes of a file go by in the facts. */
export interface NameKeys {
  /** Dotted paths of the calls that end the process. */
  readonly exitCalls: readonly string[];
  /** The key of the node at a place. */
  readonly keyAt: (place: Span, file: SourceFile) => string;
}

/** The parts of a store the values go through. */
export interface StatesValues extends NameKeys {
  /** States a value's own facts and returns its key. */
  readonly stateValue: (value: Expression) => string;
  /** Notes the node behind a key, for a value with no facts to state. */
  readonly noteNode: (node: Node) => string;
}

/** One local, under every declaration it has. */
interface RewrittenLocal {
  readonly variable: Variable;
  /** The key of the first name that declares it. What a caller passes goes by it too. */
  readonly key: string;
  readonly declarations: LocalDeclaration[];
  /** Each write after a declaration, by the name it writes. */
  readonly writes: Map<Node, Write>;
}

/** What a file's rewritten locals have at each read. */
export interface RewrittenReads {
  /** States it as facts. */
  readonly values: NameValues;
  readonly points: NamePoints;
  /** The name in the source at each write, by the write's key. */
  readonly targets: ReadonlyMap<string, Node>;
}

/** What each read of the file's rewritten locals has, or null for a file without any. */
export function rewrittenReadsIn(
  file: SourceFile,
  states: StatesValues,
): RewrittenReads | null {
  const rewritten = rewrittenNamesIn(file, states);
  if (rewritten === null) {
    return null;
  }
  const { points, locals } = rewritten;
  const targets = locals
    .flatMap(({ declarations, writes }) => [
      ...declarations.map((declaration) => declaration.getNameNode()),
      ...writes.keys(),
    ])
    .map((name) => [states.keyAt(spanOf(name), file), name] as const);
  return {
    values: new NameValues(points, writtenPointsOf(file, locals, states)),
    points,
    targets: new Map(targets),
  };
}

/** The locals a file writes more than once, and where each read of one got its value. */
interface RewrittenNames {
  readonly locals: readonly RewrittenLocal[];
  /** The keys of the joins start the way a node's key does, with the file and a colon. */
  readonly points: NamePoints;
}

export function rewrittenNamesIn(
  file: SourceFile,
  keys: NameKeys,
): RewrittenNames | null {
  // Only a file that writes a local again needs its bodies.
  const writtenAgain = localsWrittenAgainIn(file);
  if (writtenAgain.length === 0) {
    return null;
  }
  const bodies = bodiesOf(file.compilerNode);
  const locals = rewrittenLocalsOf(writtenAgain, bodies, (name) =>
    keys.keyAt(spanOf(name), file),
  );
  const filled = new Set(
    locals.flatMap(filledIn).map((target) => keys.keyAt(spanOf(target), file)),
  );
  const known = knownCallsFor(keys);

  const reads = new Map<string, string | null>();
  const joins = new Map<string, readonly string[]>();
  for (const [index, [body, own]] of [...byBody(locals)].entries()) {
    const statements = statementsOfBody(
      body,
      {
        nameOf: (variable) => own.get(variable)?.key ?? null,
        keyOf: (place, use) => {
          const key = keys.keyAt(place, file);
          return use === "write" && filled.has(key) ? null : key;
        },
      },
      known,
    );
    if (body === bodies.file.body) {
      statements.push(
        { kind: "line", line: { kind: "others" } },
        ...readsByOtherModules(own.values(), bodies, file, keys),
      );
    }
    const points = pointsOf(statements, `${file.getFilePath()}:join${index}.`);
    points.reads.forEach((point, read) => reads.set(read, point));
    points.joins.forEach((inputs, join) => joins.set(join, inputs));
  }
  bodies.dropSteps();
  return locals.length === 0 ? null : { locals, points: { reads, joins } };
}

/** What a variable has where it's declared without a value. */
const NO_VALUE = "no value";

/**
 * The keys of the reads where a variable declared without a value may
 * still be undefined, as `ok` is in `let ok; if (admin) { ok = true; }
 * return ok;`. The facts have the values written to a name and leave this
 * start out, so a reader that needs all it can be asks here as well.
 */
export function unsetReadsOf(
  declaration: VariableDeclaration,
  keys: NameKeys,
): ReadonlySet<string> {
  const file = declaration.getSourceFile();
  const bodies = bodiesOf(file.compilerNode);
  const variable = bodies.declaredAt(declaration.compilerNode.name);
  const body = variable?.declaredBy;
  if (typeof body !== "object" || startsWithAValue(declaration)) {
    return new Set();
  }
  const statements = statementsOfBody(
    body,
    {
      nameOf: (one) => (one === variable ? "0" : null),
      keyOf: (place) => keys.keyAt(place, file),
      keyOfNoValue: () => NO_VALUE,
    },
    knownCallsFor(keys),
  );
  bodies.dropSteps();

  const { reads, joins } = pointsOf(statements, `${file.getFilePath()}:join`);
  const unset = new Set<string | null>([null, NO_VALUE]);
  for (const [join, inputs] of joins) {
    // A join comes after the joins it brings together.
    if (inputs.some((input) => unset.has(input))) {
      unset.add(join);
    }
  }
  return new Set(
    [...reads].flatMap(([read, point]) => (unset.has(point) ? [read] : [])),
  );
}

const knownCallsFor = ({ exitCalls }: NameKeys): Partial<KnownCalls> => ({
  endsTheRun: endsWith(exitCalls),
});

const spanOf = (node: Node): Span => ({
  start: node.getStart(),
  end: node.getEnd(),
});

/**
 * Another module gets a name once this one has run, and after any of its
 * functions may have. The read goes by the key of the declaration, which
 * is what an export leads to.
 */
function readsByOtherModules(
  locals: Iterable<RewrittenLocal>,
  { file: { names } }: FileScopes,
  file: SourceFile,
  { keyAt }: NameKeys,
): Statement[] {
  return [...locals]
    .filter(({ variable }) => names.get(variable.name ?? "") === variable)
    .flatMap(({ key: name, declarations }) =>
      declarations.map(
        (declaration): Statement => ({
          kind: "line",
          line: { kind: "read", key: keyAt(spanOf(declaration), file), name },
        }),
      ),
    );
}

// ---------------------------------------------------------------------------
// Which locals
// ---------------------------------------------------------------------------

function rewrittenLocalsOf(
  writtenAgain: ReturnType<typeof localsWrittenAgainIn>,
  bodies: FileScopes,
  keyOf: (name: Node) => string,
): RewrittenLocal[] {
  const byVariable = new Map<Variable, RewrittenLocal>();
  for (const { local, writes } of writtenAgain) {
    const variable = bodies.declaredAt(local.compilerNode.name);
    if (variable === null) {
      continue;
    }
    const known = byVariable.get(variable);
    if (known === undefined) {
      byVariable.set(variable, {
        variable,
        key: keyOf(local.getNameNode()),
        declarations: [local],
        writes: new Map(writes.map((write) => [write.target, write])),
      });
      continue;
    }
    // Two `var`s of one name each list the other's writes.
    known.declarations.push(local);
    writes.forEach((write) => known.writes.set(write.target, write));
  }
  return [...byVariable.values()].filter(dependsOnTheRead);
}

/** The locals each body declares. */
function byBody(
  locals: readonly RewrittenLocal[],
): Map<Body, Map<Variable, RewrittenLocal>> {
  const found = new Map<Body, Map<Variable, RewrittenLocal>>();
  for (const local of locals) {
    const { variable } = local;
    const body = variable.declaredBy;
    if (typeof body === "object") {
      const own = found.get(body) ?? new Map<Variable, RewrittenLocal>();
      found.set(body, own.set(variable, local));
    }
  }
  return found;
}

/**
 * Whether what the local has depends on where it is read. With one write
 * it doesn't, and neither does it for a parameter whose writes only fill
 * in what a caller left out.
 */
function dependsOnTheRead({ declarations, writes }: RewrittenLocal): boolean {
  const isParameter = declarations.some(Node.isParameterDeclaration);
  const starts = declarations.filter(
    (one) => startsWithAValue(one) && !writes.has(one.getNameNode()),
  );
  const all = [...writes.values()];
  const byName = all.filter(({ target }) => Node.isIdentifier(target));
  // A constructor's parameter can share its declaration with a field, and
  // `this.dao = x` leaves the parameter alone. Any other write through an
  // object, `Config.url = x`, is one a body has no variable for.
  if (byName.length < all.length && !isParameter) {
    return false;
  }
  const replacing = isParameter
    ? byName.filter((write) => valuesReplacedAt(write) === "any")
    : byName;
  return starts.length + replacing.length > 1;
}

/**
 * The names of a parameter's writes that give it what a default would, as
 * `opts = opts || {}` does. It goes on being what callers pass.
 */
function filledIn({ declarations, writes }: RewrittenLocal): Node[] {
  return declarations.some(Node.isParameterDeclaration)
    ? [...writes.values()]
        .filter((write) => valuesReplacedAt(write) !== "any")
        .map(({ target }) => target)
    : [];
}

// ---------------------------------------------------------------------------
// The writes
// ---------------------------------------------------------------------------

/** What a write gives: an expression, a parameter for what a caller passes, or null for a value written nowhere. */
type Given = Expression | LocalDeclaration | null;

function writtenPointsOf(
  file: SourceFile,
  locals: readonly RewrittenLocal[],
  states: StatesValues,
): WrittenPoints {
  const given = new Map<string, Given>();
  const note = (target: Node, value: Given): void => {
    given.set(states.keyAt(spanOf(target), file), value);
  };
  for (const { declarations, writes } of locals) {
    for (const declaration of declarations) {
      note(declaration.getNameNode(), startOf(declaration));
    }
    for (const { target, value } of writes.values()) {
      note(target, value);
    }
  }
  return {
    describe: (write) => describeGiven(given.get(write) ?? null),
    valueOf: (write) => {
      const value = given.get(write) as Expression | LocalDeclaration;
      return Node.isExpression(value)
        ? states.stateValue(value)
        : states.noteNode(value);
    },
  };
}

function startOf(declaration: LocalDeclaration): Given {
  if (Node.isParameterDeclaration(declaration)) {
    return declaration;
  }
  return Node.isVariableDeclaration(declaration) && !startsUnstated(declaration)
    ? (declaration.getInitializer() ?? null)
    : null;
}

const UNSTATED: WrittenPoint = {
  isStated: false,
  placeholder: false,
  construction: null,
};

function describeGiven(value: Given): WrittenPoint {
  if (value === null) {
    return UNSTATED;
  }
  const [described] = describeWrites([value]);
  return {
    isStated: true,
    placeholder: described?.placeholder ?? false,
    construction: described?.construction ?? null,
  };
}
