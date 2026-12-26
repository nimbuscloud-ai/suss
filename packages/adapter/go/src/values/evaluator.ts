/**
 * One evaluator per project, over the parsed Go files and the facts
 * stated about them: which declaration each name refers to, and what
 * each expression is. A reader passes in a node and gets back the
 * abstract value it evaluates to, so a route path, a status or a URL
 * reads the same whichever way the code builds it.
 *
 * The facts key a node by file and span, so the evaluator keeps every
 * file's root to find the node a fact refers to. A test or a single file
 * runs without facts, and then only what one function writes is read.
 */

import path from "node:path";

import {
  answersFromTestsLeftOut,
  nodeOfKey,
  noteKeyRead,
} from "@suss/resolution";
import { Evaluator, force, literalOf, withSecretsOf } from "@suss/values";

import {
  enclosingFunction,
  FUNCTION_TYPES,
  nodeKey,
  typeKeyOf,
  valueKeyOf,
} from "../facts/names.js";
import { spellingOf } from "./bindings.js";
import { forkTests } from "./forks.js";
import { goLowering, WITHOUT_FACTS } from "./lowering.js";
import { derived, isDerived, peelParens } from "./nodes.js";
import {
  calledFunctionKey,
  evaluatedAs,
  everyWrittenAs,
  mayGiveNil,
  writtenAs,
  writtenAsUnder,
} from "./resolve.js";
import { goRows } from "./rows.js";
import { goSoundLowering } from "./soundLowering.js";
import { testedCasesOf } from "./switches.js";

import type { Database } from "@suss/datalog";
import type { CallForks } from "@suss/extractor";
import type { Piece, Value } from "@suss/values";
import type { GoFacts, GoParsedFile } from "../facts/modules.js";
import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";
import type { EvaluationContext } from "./lowering.js";
import type { GoValueNode } from "./nodes.js";

export interface GoEvaluatedProject {
  readonly files: readonly GoParsedFile[];
  readonly facts: GoFacts;
}

/** The project a database was bound to, so a reader can go from a node to a key and back. */
interface BoundProject {
  readonly keyOf: (node: GoNode) => string | null;
  readonly roots: ReadonlyMap<string, GoNode>;
  readonly context: EvaluationContext;
}

const projects = new WeakMap<Database, BoundProject>();
const evaluators = new WeakMap<Database, Evaluator<GoValueNode>>();
const soundEvaluators = new WeakMap<Database, Evaluator<GoValueNode>>();
const withoutFacts = new WeakMap<object, Evaluator<GoValueNode>>();
const soundWithoutFacts = new WeakMap<object, Evaluator<GoValueNode>>();

function plainEvaluatorOver(
  context: EvaluationContext,
): Evaluator<GoValueNode> {
  return new Evaluator({
    ...goLowering({ context, rows: goRows }),
    forkTest: forkTests(),
  });
}

function soundEvaluatorOver(
  context: EvaluationContext,
): Evaluator<GoValueNode> {
  return new Evaluator(goSoundLowering(context), { sound: true });
}

/** Registers the parsed project, so reads through `db` can follow the facts back to nodes. */
export function bindGoEvaluator(
  db: Database,
  project: GoEvaluatedProject,
): void {
  const bound = projectOver(db, project);
  projects.set(db, bound);
  startEvaluators(db, bound.context);
}

function startEvaluators(db: Database, context: EvaluationContext): void {
  evaluators.set(db, plainEvaluatorOver(context));
  soundEvaluators.set(db, soundEvaluatorOver(context));
}

/**
 * Starts the evaluators over `db` again with nothing remembered, so what
 * the next reads ask the rules is charged to whoever asks it.
 */
export function forgetEvaluations(db: Database): void {
  const bound = projects.get(db);
  if (bound !== undefined) {
    startEvaluators(db, bound.context);
  }
}

function evaluatorFor(
  node: GoNode,
  db: Database | undefined,
  bound: WeakMap<Database, Evaluator<GoValueNode>>,
  local: WeakMap<object, Evaluator<GoValueNode>>,
  over: (context: EvaluationContext) => Evaluator<GoValueNode>,
): Evaluator<GoValueNode> {
  const forProject = db === undefined ? undefined : bound.get(db);
  if (forProject !== undefined) {
    return forProject;
  }
  let forTree = local.get(node.tree);
  if (forTree === undefined) {
    forTree = over(WITHOUT_FACTS);
    local.set(node.tree, forTree);
  }
  return forTree;
}

/** A hole named the way the source spells the variable, without the suffix that keeps two declarations apart. */
function spelledName(name: string): string {
  return name.startsWith("\u0001") ? "value" : spellingOf(name);
}

function spelledPiece(piece: Piece): Piece {
  return piece.kind === "hole"
    ? { ...piece, name: spelledName(piece.name) }
    : piece;
}

/** A value with no hole of its own to spell, which a constant and a reference into the heap are. */
const unspelled = (value: Value): Value => value;

const SPELLED: {
  [K in Value["kind"]]: (value: Extract<Value, { kind: K }>) => Value;
} = {
  hole: (value) => ({ kind: "hole", name: spelledName(value.name) }),
  string: (value) => ({
    kind: "string",
    pieces: value.pieces.map(spelledPiece),
  }),
  sequence: (value) => ({
    kind: "sequence",
    items: value.items.map((item) => ({ ...item, value: spelled(item.value) })),
  }),
  unbounded: (value) => ({
    kind: "unbounded",
    element: spelled(value.element),
  }),
  record: (value) => ({
    ...value,
    fields: new Map(
      [...value.fields].map(([name, item]) => [
        name,
        { ...item, value: spelled(item.value) },
      ]),
    ),
  }),
  constant: unspelled,
  ref: unspelled,
  deferred: (value) => spelled(force(value)),
};

function spelled(value: Value): Value {
  const spell = SPELLED[value.kind] as (value: Value) => Value;
  return withSecretsOf(value, spell(value));
}

/**
 * The abstract value `node` evaluates to, through the facts when `db`
 * was bound. With a site, the value when its receiver is the one built
 * at that site, which is not remembered. With arms, a fork in its
 * function whose key is listed takes the arm given.
 */
export function evaluatedValue(
  node: GoNode,
  db?: Database,
  site?: string,
  arms?: ReadonlyMap<string, number>,
): Value {
  const evaluator = evaluatorFor(
    node,
    db,
    evaluators,
    withoutFacts,
    plainEvaluatorOver,
  );
  const taking = {
    ...(site === undefined ? {} : { site }),
    ...(arms === undefined ? {} : { arms }),
  };
  return spelled(force(evaluator.evaluate(node, taking)));
}

/**
 * Every value `node` can have when the program runs, or a hole where the
 * sound evaluator can't cover every run. `known` has the value of some
 * expressions, as of each read of a parameter for one call.
 */
export function soundValueOf(
  node: GoNode,
  db?: Database,
  known?: ReadonlyMap<GoNode, Value>,
): Value {
  const evaluator = evaluatorFor(
    node,
    db,
    soundEvaluators,
    soundWithoutFacts,
    soundEvaluatorOver,
  );
  return spelled(
    evaluator.evaluate(node, known === undefined ? {} : { given: known }),
  );
}

/** The one string `node` evaluates to, or null when it doesn't settle on one. */
export function stringValueOf(node: GoNode, db?: Database): string | null {
  return literalOf(evaluatedValue(node, db));
}

/** The parsed node a fork is keyed by: the `if`, or the case clause of a switch read as a chain. */
function forkNodeOf(fork: GoValueNode): GoNode | null {
  if (!isDerived(fork)) {
    return fork;
  }
  const statement = fork.node;
  if (statement === null) {
    return null;
  }
  return fork.derived === "caseLink"
    ? (testedCasesOf(statement)[fork.index] ?? null)
    : statement;
}

/**
 * The forks in the function the nodes are written in that reading them
 * left open, under the arms already taken, each keyed the way the facts
 * key its node.
 */
export function forksAt(
  nodes: readonly GoNode[],
  db: Database,
  arms: ReadonlyMap<string, number>,
): CallForks | null {
  const [first] = nodes;
  const bound = projects.get(db);
  if (first === undefined || bound === undefined) {
    return null;
  }
  const evaluator = evaluatorFor(
    first,
    db,
    evaluators,
    withoutFacts,
    plainEvaluatorOver,
  );
  const met = evaluator.forksIn(nodes, { arms });
  const forks = met.forks.flatMap((fork) => {
    const at = forkNodeOf(fork.at);
    const key = at === null ? null : bound.keyOf(at);
    return key === null
      ? []
      : [
          {
            key: fork.key,
            at: key,
            arms: fork.arms,
            negated: fork.negated,
            under: fork.under,
          },
        ];
  });
  // A fork with no key can't be taken again, so the reading is not one to split.
  return forks.length < met.forks.length
    ? null
    : { forks, reached: met.reached, exhausted: met.exhausted };
}

/** The expression the facts say a value was written as, in whichever file writes it. Null until a project is bound. */
export function writtenNodeOf(
  node: GoNode,
  db: Database | undefined,
): GoValueNode | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound?.context.writtenTo(node) ?? null;
}

/** The project function a call runs, as the facts settle it. Null when they settle on none or on several. */
export function calledDefinition(
  call: GoNode,
  db: Database | undefined,
): GoNode | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound?.context.calledFunction(call) ?? null;
}

/** The variable or constant a package-level spec declares at a value's position, or null for any other value. */
function packageSpecNameOf(value: GoNode): GoNode | null {
  const list = value.parent;
  const spec = list?.parent ?? null;
  if (
    list?.fieldName !== "value" ||
    spec === null ||
    enclosingFunction(spec) !== null
  ) {
    return null;
  }
  const names = spec.childrenForFieldName("name");
  const values = list.namedChildren;
  return names.length === values.length
    ? (names[values.indexOf(value)] ?? null)
    : null;
}

/**
 * The values of one package-level name that files of one package each
 * declare, which only build constraints let a package do. Null for any
 * other set of answers, which stays ambiguous.
 */
function buildVariants(
  answers: readonly string[],
  roots: ReadonlyMap<string, GoNode>,
  fileOf: (node: GoNode) => string | null,
): GoNode[] | null {
  const nodes = answers.flatMap((answer) => nodeOfKey(roots, answer) ?? []);
  if (nodes.length < 2 || nodes.length !== answers.length) {
    return null;
  }
  const spellings = new Set(nodes.map((node) => packageSpecNameOf(node)?.text));
  const files = nodes.map(fileOf);
  const folders = new Set(
    files.map((file) => (file === null ? null : path.dirname(file))),
  );
  const oneName = spellings.size === 1 && !spellings.has(undefined);
  const apart = new Set(files).size === files.length && !files.includes(null);
  return oneName && apart && folders.size === 1 ? nodes : null;
}

/** The declarations the facts settle a named type on, whose `type` is the type it is declared as. */
const TYPE_DECLARATIONS = new Set(["type_spec", "type_alias"]);

function projectOver(db: Database, project: GoEvaluatedProject): BoundProject {
  const roots = new Map<string, GoNode>();
  const fileByRoot = new Map<number, string>();
  const tests = new Set<string>();
  for (const file of project.files) {
    roots.set(file.path, file.root);
    fileByRoot.set(file.root.id, file.path);
    if (file.testCode !== null) {
      tests.add(file.path);
    }
  }
  const typesByScope = new Map<string, ReadonlySet<string>>();
  for (const names of project.facts.files.values()) {
    typesByScope.set(names.package.key, names.package.typeNames);
  }

  const fileOf = (node: GoNode): string | null =>
    fileByRoot.get(node.tree.rootNode.id) ?? null;
  const namesOf = (node: GoNode): GoFileNames | null => {
    const file = fileOf(node);
    return file === null ? null : (project.facts.files.get(file) ?? null);
  };
  const keyOf = (node: GoNode): string | null => {
    const file = fileOf(node);
    return file === null ? null : nodeKey(file, node);
  };
  const nodeAt = (answer: string): GoNode | null => {
    noteKeyRead(db, answer);
    return nodeOfKey(roots, answer);
  };

  const lookupThrough =
    (read: typeof writtenAs) =>
    (node: GoNode, site?: string): GoValueNode | null => {
      const names = namesOf(node);
      if (names === null) {
        return null;
      }
      const key = valueKeyOf(names, node);
      if (node.type === "call_expression" && mayGiveNil(db, key)) {
        return null;
      }
      if (site !== undefined) {
        const under = writtenAsUnder(db, key, site);
        return under === null ? null : nodeAt(under);
      }
      const keep = answersFromTestsLeftOut(key, (file) => tests.has(file));
      const answer = read(db, key, keep);
      if (answer !== null) {
        return nodeAt(answer);
      }
      const variants = buildVariants(
        everyWrittenAs(db, key).filter(keep),
        roots,
        fileOf,
      );
      return variants === null ? null : derived("oneOf", null, 0, variants);
    };

  const calledFunction = (call: GoNode): GoNode | null => {
    const callee = call.childForFieldName("function");
    const names = namesOf(call);
    if (callee === null || names === null) {
      return null;
    }
    const settled = calledFunctionKey(
      db,
      valueKeyOf(names, peelParens(callee)),
    );
    const fn = settled === null ? null : nodeAt(settled);
    return fn !== null && FUNCTION_TYPES.has(fn.type) ? fn : null;
  };

  const declaredTypeOf = (type: GoNode): GoNode | null => {
    const names = namesOf(type);
    const key = names === null ? null : typeKeyOf(names, type);
    if (key === null) {
      return null;
    }
    const keep = answersFromTestsLeftOut(key, (file) => tests.has(file));
    const answer = writtenAs(db, key, keep);
    const declaration = answer === null ? null : nodeAt(answer);
    return declaration !== null && TYPE_DECLARATIONS.has(declaration.type)
      ? declaration.childForFieldName("type")
      : null;
  };

  const context: EvaluationContext = {
    viewOf: (node) => ({ names: namesOf(node) }),
    packageTypes: (scope) => typesByScope.get(scope) ?? null,
    declaredTypeOf,
    calledFunction,
    writtenTo: lookupThrough(writtenAs),
    evaluatedAs: lookupThrough(evaluatedAs),
  };
  return { keyOf, roots, context };
}
