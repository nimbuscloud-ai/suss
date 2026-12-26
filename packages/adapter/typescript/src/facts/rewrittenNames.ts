/**
 * What a local written more than once has at each place that reads it.
 *
 * The file is walked once, on the first question about such a local in
 * it, and the walk covers every one the file has. A read the walk doesn't
 * get to, such as one after a `return`, isn't known here, and the caller
 * states every value the name may take instead.
 */

import { Node, ts } from "ts-morph";

import {
  type Language,
  mentionsOf,
  type NamePoints,
  NameValues,
  pointsOf,
  type Statement,
  statementsOf,
  type WrittenPoint,
  type WrittenPoints,
} from "@suss/resolution";

import {
  describeWrites,
  type LocalDeclaration,
  localsWrittenAgainIn,
  startsUnstated,
  startsWithAValue,
  valuesReplacedAt,
  type Write,
} from "./assignments.js";
import {
  flowOf,
  flowWhileUnset,
  functionsWithNamesIn,
  WORDS_THAT_LEAVE,
} from "./nameFlow.js";

import type { Expression, SourceFile, VariableDeclaration } from "ts-morph";

/** The parts of a store the walk's answers go through. */
export interface StatesValues {
  /** Dotted paths of the calls that end the process. */
  readonly exitCalls: readonly string[];
  /** The key a node goes by in the facts. */
  readonly keyOf: (node: ts.Node, file: SourceFile) => string;
  /** States a value's own facts and returns its key. */
  readonly stateValue: (value: Expression) => string;
  /** Notes the node behind a key, for a value with no facts to state. */
  readonly noteNode: (node: Node) => string;
}

/** One local, under every declaration it has. */
interface RewrittenLocal {
  readonly key: string;
  readonly symbol: ts.Symbol;
  readonly declarations: LocalDeclaration[];
  /** Each write after a declaration, by the name it writes. */
  readonly writes: Map<Node, Write>;
  /** The nodes around the local, so the functions and loops that make a new one each time they run. */
  readonly madeIn: ReadonlySet<ts.Node>;
}

/** What each read of the file's rewritten locals has, or null for a file without any. */
export function nameValuesIn(
  file: SourceFile,
  states: StatesValues,
): NameValues | null {
  const walk = rewrittenNamesIn(file, states);
  return walk === null
    ? null
    : new NameValues(walk.points, writtenPointsOf(file, walk.locals, states));
}

/** One walk over a file with locals it writes more than once. */
interface RewrittenNames {
  readonly locals: readonly RewrittenLocal[];
  readonly language: Language<ts.Node>;
  /** Where each read got its value. The keys start the way a node's key does, with the file and a colon. */
  readonly points: NamePoints;
}

export function rewrittenNamesIn(
  file: SourceFile,
  keys: Pick<StatesValues, "exitCalls" | "keyOf">,
): RewrittenNames | null {
  const checker = file.getProject().getTypeChecker().compilerObject;
  const locals = rewrittenLocalsIn(file, checker);
  if (locals.length === 0) {
    return null;
  }
  const language = languageOf(file, locals, checker, keys);
  const statements = [
    ...statementsOf(file.compilerNode.statements, language),
    ...readsByOtherModules(locals, (node) => keys.keyOf(node, file)),
  ];
  const points = pointsOf(statements, `${file.getFilePath()}:join`);
  return { locals, language, points };
}

/**
 * The keys of the reads where a variable declared without a value may
 * still be undefined, as `ok` is in `let ok; if (admin) { ok = true; }
 * return ok;`. The facts have the values written to a name and leave this
 * start out, so a reader that needs all it can be asks here as well.
 */
export function unsetReadsOf(
  declaration: VariableDeclaration,
  keys: Pick<StatesValues, "exitCalls" | "keyOf">,
): ReadonlySet<string> {
  const file = declaration.getSourceFile();
  const checker = file.getProject().getTypeChecker().compilerObject;
  const name = declaration.compilerNode.name;
  const symbol = checker.getSymbolAtLocation(name);
  if (symbol === undefined || startsWithAValue(declaration)) {
    return new Set();
  }
  const local: RewrittenLocal = {
    key: "0",
    symbol,
    declarations: [declaration],
    writes: new Map(),
    madeIn: scopesAround(declaration.compilerNode),
  };
  const language = languageOf(file, [local], checker, keys);
  const { reads, joins } = pointsOf(
    statementsOf(file.compilerNode.statements, {
      ...language,
      flowOf: (node) =>
        flowWhileUnset(node, symbol.name) ?? language.flowOf(node),
    }),
    `${file.getFilePath()}:join`,
  );

  const unset = new Set<string | null>([null, keys.keyOf(name, file)]);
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

/**
 * Another module gets a name once this one has run, and after any of its
 * functions may have. The read goes by the key of the declaration, which
 * is what an export leads to.
 */
function readsByOtherModules(
  locals: readonly RewrittenLocal[],
  keyOf: (node: ts.Node) => string,
): Statement[] {
  return locals
    .filter(({ madeIn }) => madeIn.size === 0)
    .flatMap(({ key: name, declarations }) =>
      declarations.map(
        ({ compilerNode }): Statement => ({
          kind: "line",
          line: { kind: "read", key: keyOf(compilerNode), name },
        }),
      ),
    );
}

// ---------------------------------------------------------------------------
// Which locals
// ---------------------------------------------------------------------------

function rewrittenLocalsIn(
  file: SourceFile,
  checker: ts.TypeChecker,
): RewrittenLocal[] {
  const bySymbol = new Map<ts.Symbol, RewrittenLocal>();
  for (const { local, writes } of localsWrittenAgainIn(file)) {
    const name = local.compilerNode.name;
    const symbol = ts.isIdentifier(name)
      ? checker.getSymbolAtLocation(name)
      : undefined;
    if (symbol === undefined) {
      continue;
    }
    const known = bySymbol.get(symbol);
    if (known === undefined) {
      bySymbol.set(symbol, {
        key: `${bySymbol.size}`,
        symbol,
        declarations: [local],
        writes: new Map(writes.map((write) => [write.target, write])),
        madeIn: scopesAround(local.compilerNode),
      });
      continue;
    }
    // Two `var`s of one name each list the other's writes.
    known.declarations.push(local);
    writes.forEach((write) => known.writes.set(write.target, write));
  }
  return [...bySymbol.values()].filter(needsTheWalk);
}

/**
 * Whether what the local has depends on where it is read. With one write
 * it doesn't, and neither does it for a parameter whose writes only fill
 * in what a caller left out.
 */
function needsTheWalk({ declarations, writes }: RewrittenLocal): boolean {
  const isParameter = declarations.some(Node.isParameterDeclaration);
  const starts = declarations.filter(
    (one) => startsWithAValue(one) && !writes.has(one.getNameNode()),
  );
  const all = [...writes.values()];
  const byName = all.filter(({ target }) => Node.isIdentifier(target));
  // A constructor's parameter can share its declaration with a field, and
  // `this.dao = x` leaves the parameter alone. Any other write through an
  // object, `Config.url = x`, is one the walk doesn't see.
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
function filledIn({ declarations, writes }: RewrittenLocal): ts.Node[] {
  return declarations.some(Node.isParameterDeclaration)
    ? [...writes.values()]
        .filter((write) => valuesReplacedAt(write) !== "any")
        .map(({ target }) => target.compilerNode)
    : [];
}

/**
 * Every node around the place a local is declared, from the function or
 * the round of a loop that makes a new one outwards.
 */
function scopesAround(declaration: ts.Declaration): ReadonlySet<ts.Node> {
  const isBlockScoped =
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) !== 0;
  const found = new Set<ts.Node>();
  for (let at = declaration.parent; at !== undefined; at = at.parent) {
    const makesOne =
      ts.isFunctionLike(at) ||
      ts.isClassStaticBlockDeclaration(at) ||
      (isBlockScoped && ts.isIterationStatement(at, false));
    // Each round of `for (let i = 0; ...; i++)` goes on with the `i` of
    // the round before.
    const goesOn =
      ts.isForStatement(at) && declaration.parent === at.initializer;
    if ((found.size > 0 || makesOne) && !goesOn) {
      found.add(at);
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

function languageOf(
  file: SourceFile,
  locals: readonly RewrittenLocal[],
  checker: ts.TypeChecker,
  { exitCalls, keyOf }: Pick<StatesValues, "exitCalls" | "keyOf">,
): Language<ts.Node> {
  const byText = new Map<string, RewrittenLocal[]>();
  const byKey = new Map(locals.map((one) => [one.key, one]));
  const filled = new Set(locals.flatMap(filledIn));
  for (const local of locals) {
    const text = local.symbol.name;
    byText.set(text, [...(byText.get(text) ?? []), local]);
  }
  const { inPart, inFunction, callable } = mentionsOf({
    source: file.compilerNode.text,
    names: [
      ...locals.map(({ symbol, madeIn }) => ({
        text: symbol.name,
        owner: spanOf(madeIn.values().next().value),
      })),
      { text: ESCAPE, owner: null },
    ],
    functions: functionsWithNamesIn(file.compilerNode),
    leaving: [
      ...WORDS_THAT_LEAVE,
      ...exitCalls.map((path) => path.slice(path.lastIndexOf(".") + 1)),
    ],
  });
  return {
    flowOf: (node) =>
      exitCalls.length > 0 && isCallOf(exitCalls, node)
        ? { does: "leave", first: [...node.arguments], how: "return" }
        : flowOf(node),
    childrenOf,
    nameAt: (node, use) => {
      const candidates = ts.isIdentifier(node)
        ? byText.get(node.text)
        : undefined;
      if (candidates === undefined || (use === "write" && filled.has(node))) {
        return null;
      }
      const symbol = symbolAt(node, checker);
      // In a `with` the checker can't tell what a name is, and it may be
      // this one, so a write there counts.
      const found =
        symbol === undefined && use === "write"
          ? candidates[0]
          : candidates.find((one) => one.symbol === symbol);
      return found?.key ?? null;
    },
    keyOf: (node) => keyOf(node, file),
    startsNew: (name, inside) => byKey.get(name)?.madeIn.has(inside) ?? false,
    functionNamed: (node) =>
      ts.isIdentifier(node) && callable.has(node.text) ? node.text : null,
    matters: (node) =>
      (ts.isFunctionLike(node) ? inFunction : inPart)(node.pos, node.end),
  };
}

/** The start of an escape. A name can be written with one, and then the source doesn't contain its text. */
const ESCAPE = "\\u";

const spanOf = (node: ts.Node | undefined) =>
  node === undefined ? null : { start: node.pos, end: node.end };

function childrenOf(node: ts.Node): ts.Node[] {
  const children: ts.Node[] = [];
  ts.forEachChild(node, (child) => {
    children.push(child);
  });
  return children;
}

/** The local a name refers to. In `{ url }` the checker gives a name the property's symbol. */
function symbolAt(
  name: ts.Node,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  const { parent } = name;
  return ts.isShorthandPropertyAssignment(parent) && parent.name === name
    ? checker.getShorthandAssignmentValueSymbol(parent)
    : checker.getSymbolAtLocation(name);
}

/** Whether a node calls one of these, such as `process.exit`. */
function isCallOf(
  paths: readonly string[],
  node: ts.Node,
): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    paths.includes(dottedText(node.expression) ?? "")
  );
}

function dottedText(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) {
    return node.text;
  }
  const object = ts.isPropertyAccessExpression(node)
    ? dottedText(node.expression)
    : null;
  return object === null || !ts.isPropertyAccessExpression(node)
    ? null
    : `${object}.${node.name.text}`;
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
    given.set(states.keyOf(target.compilerNode, file), value);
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
    isPassed: Node.isParameterDeclaration(value),
  };
}
