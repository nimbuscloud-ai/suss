/**
 * One evaluator per project, over the parsed files and the resolution
 * facts. A reader passes in a node and gets back the abstract value it
 * evaluates to, so a route path or a prefix is read from that value and
 * any way of writing it reads the same.
 *
 * The facts key a node by file and span, so the evaluator keeps every
 * file's root to find the node a fact refers to. A unit test or a single
 * file runs without facts, and the evaluator then follows names within
 * the file through the engine's own scope walk.
 */

import { writtenValueRef } from "@suss/extractor";
import { fileOfKey, nodeOfKey, noteKeyRead } from "@suss/resolution";
import { Evaluator, force, literalOf, settledLiteralOf } from "@suss/values";

import { enclosingFunction, field } from "../ast.js";
import { BUILTINS_READING_ARGUMENTS } from "../facts/languageWords.js";
import {
  constructionSites,
  evaluatedAsOf,
  evaluatedAsUnder,
  evaluatedFromCaller,
  originsOf,
  resolveCalls,
  settledFunction,
  settleWrittenValues,
  writtenOrFallbackOf,
  writtenValuesOf,
} from "../facts/resolve.js";
import {
  isImportOverVariable,
  localWithValue,
  parameterShapes,
  readKey,
  writesBehind,
} from "../facts/values.js";
import { bindModule } from "../scope.js";
import { HTTP_STATUS } from "../stdlib/httpStatus.js";
import { argumentsLeftAloneIn } from "./argumentsLeftAlone.js";
import { forkTests } from "./forks.js";
import { libraryConstants, pythonLowering } from "./lowering.js";
import { originOf } from "./origin.js";
import { pythonRows } from "./rows.js";
import { pythonSoundLowering } from "./soundLowering.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { CallForks } from "@suss/extractor";
import type { Origin, Value } from "@suss/values";
import type { PyNode } from "../parser.js";
import type { ModuleBinding } from "../scope.js";
import type { ArgumentsLeftAloneBy } from "./argumentsLeftAlone.js";
import type { EvaluationContext, LibraryConstants } from "./lowering.js";

export interface EvaluatedFile {
  readonly file: string;
  readonly root: PyNode;
  readonly module: ModuleBinding;
}

export interface ProjectNodes {
  readonly files: readonly EvaluatedFile[];
  /** Every function definition by its node key, for a resolved callee. */
  readonly definitions: ReadonlyMap<string, PyNode>;
}

const evaluators = new WeakMap<Database, Evaluator<PyNode>>();
const soundEvaluators = new WeakMap<Database, Evaluator<PyNode>>();
const projects = new WeakMap<Database, BoundProject>();
const withoutFacts = new WeakMap<object, Evaluator<PyNode>>();
const soundWithoutFacts = new WeakMap<object, Evaluator<PyNode>>();
const modulesByTree = new WeakMap<object, ModuleBinding>();

/**
 * Register the parsed project, so reads through `db` can follow the
 * facts back to nodes. `leftAloneBy` says which calls the run's packs
 * mark as leaving their arguments alone, and `catches` which errors an
 * `except` takes. Without it, any `except` may take any error.
 */
export function bindEvaluator(
  db: Database,
  nodes: ProjectNodes,
  leftAloneBy: ArgumentsLeftAloneBy = NOTHING_LEFT_ALONE,
  packConstants: Readonly<Record<string, number>> = {},
  catches: NonNullable<EvaluationContext["catches"]> = () => "maybe",
): void {
  for (const entry of nodes.files) {
    modulesByTree.set(entry.root.tree, entry.module);
  }
  const project = projectOver(
    db,
    nodes,
    leftAloneBy,
    libraryConstants({ ...packConstants, ...HTTP_STATUS }),
  );
  const bound = { ...project, context: { ...project.context, catches } };
  projects.set(db, bound);
  startEvaluators(db, bound);
}

const NOTHING_LEFT_ALONE: ArgumentsLeftAloneBy = { hooks: [], words: [] };

/**
 * Whether a call suss can't follow reads what it is given and writes
 * none of it back: a builtin the language says so of, or a call one of
 * the run's packs declares.
 */
export function readsArgumentsOnly(call: PyNode, db: Database): boolean {
  const callee = field(call, "function");
  const origin = callee === null ? null : calleeOrigin(callee);
  return (
    (origin?.module === "builtins" &&
      BUILTINS_READING_ARGUMENTS.has(origin.name)) ||
    projects.get(db)?.context.leavesArgumentsAlone?.(call) === true
  );
}

/** What an evaluator reads beyond the syntax: the facts, when there are any, and the constants. */
type EvaluatorReads = Pick<BoundProject, "constants"> & {
  context: EvaluationContext | null;
};

/** A read without facts still knows the standard library's constants. */
const WITHOUT_FACTS: EvaluatorReads = {
  context: null,
  constants: libraryConstants(HTTP_STATUS),
};

function startEvaluators(db: Database, bound: BoundProject): void {
  evaluators.set(db, plainEvaluatorOver(bound));
  soundEvaluators.set(db, soundEvaluatorOver(bound));
}

function plainEvaluatorOver({
  context,
  constants,
}: EvaluatorReads): Evaluator<PyNode> {
  return new Evaluator({
    ...pythonLowering({
      context,
      originOf: calleeOrigin,
      rows: pythonRows,
      constants,
    }),
    forkTest: forkTests(),
  });
}

function soundEvaluatorOver({
  context,
  constants,
}: EvaluatorReads): Evaluator<PyNode> {
  return new Evaluator(
    pythonSoundLowering({ context, originOf: calleeOrigin, constants }),
    { sound: true },
  );
}

/**
 * Every value `node` can have when the program runs, or a hole where
 * the sound evaluator cannot cover every run.
 */
export function soundValueOf(node: PyNode, db: Database | undefined): Value {
  const bound = db === undefined ? undefined : soundEvaluators.get(db);
  if (bound !== undefined) {
    return bound.evaluate(node);
  }
  let local = soundWithoutFacts.get(node.tree);
  if (local === undefined) {
    local = soundEvaluatorOver(WITHOUT_FACTS);
    soundWithoutFacts.set(node.tree, local);
  }
  return local.evaluate(node);
}

/**
 * Starts the evaluator over `db` again with nothing remembered, so what
 * the next reads ask the rules is charged to whoever asks it rather than
 * to an earlier reader that computed the same value.
 */
export function forgetEvaluations(db: Database): void {
  const bound = projects.get(db);
  if (bound !== undefined) {
    startEvaluators(db, bound);
  }
}

/**
 * An object that lives as long as the evaluator over `db` does, for a
 * memo that has to start over whenever `forgetEvaluations` does.
 * Undefined until a project has been bound.
 */
export function evaluationScope(db: Database): object | undefined {
  return evaluators.get(db);
}

/** What an evaluator asks the facts through `db`, or null until a project has been bound. */
export function evaluationContextOf(db: Database): EvaluationContext | null {
  return projects.get(db)?.context ?? null;
}

/**
 * The single expression the rules say a value was written as, as a node
 * in whichever file writes it. Null until a project has been bound,
 * because a key leads back to a node only once the run's files are known.
 */
export function writtenNodeOf(
  node: PyNode,
  db: Database | undefined,
): PyNode | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound?.context.writtenTo(node) ?? null;
}

/**
 * Every node the rules say a value was written as, with a null for an
 * answer that leads to no node. Empty until a project has been bound, and
 * for a value the rules settle on nothing.
 */
export function writtenNodesOf(
  node: PyNode,
  db: Database | undefined,
): Array<PyNode | null> {
  const bound = db === undefined ? undefined : projects.get(db);
  const key = bound?.keyOf(node);
  if (
    db === undefined ||
    bound === undefined ||
    key === null ||
    key === undefined
  ) {
    return [];
  }
  return valuesWrittenAs(db, bound, node, key).map((answer) => {
    noteKeyRead(db, answer);
    return nodeOfKey(bound.roots, answer);
  });
}

/**
 * The expressions the rules say a node was written as. A local with one
 * value has the key of that value, and the rules never list a value among
 * what it was itself written as.
 */
function valuesWrittenAs(
  db: Database,
  bound: BoundProject,
  node: PyNode,
  key: string,
): string[] {
  const written = writtenValuesOf(db, key);
  return written.length === 0 && valueOfLocal(bound, node, key) !== null
    ? [key]
    : written;
}

/** The expression a local was given, when its reads have that expression's key. */
function valueOfLocal(
  { roots }: Pick<BoundProject, "roots">,
  name: PyNode,
  key: string,
): PyNode | null {
  return name.type === "identifier" &&
    localWithValue(fileOfKey(key), name.tree, key) !== null
    ? nodeOfKey(roots, key)
    : null;
}

/**
 * The project function a call runs, as the rules settle it. Null when
 * they settle on none or on more than one, and until a project has been
 * bound.
 */
export function calledDefinition(
  call: PyNode,
  db: Database | undefined,
): PyNode | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound?.context.callable(call) ?? null;
}

/**
 * The key the rules join a read of this expression on, for a caller that
 * has a node and no file path. Null until a project has been bound, and
 * for a node in a file the run did not cover.
 */
export function resolutionKeyOf(
  node: PyNode,
  db: Database | undefined,
): string | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound?.keyOf(node) ?? null;
}

/**
 * The node a key the rules gave back refers to, for a caller holding a
 * key rather than a node. Null for a name key, and until a project has
 * been bound.
 */
export function nodeOfResolutionKey(
  key: string,
  db: Database | undefined,
): PyNode | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound === undefined ? null : nodeOfKey(bound.roots, key);
}

/** What the source calls the value at a key, when a local's reads have the key of the local's value. */
export function localWithKey(
  key: string,
  db: Database | undefined,
): string | null {
  const file = fileOfKey(key);
  const root = db === undefined ? undefined : projects.get(db)?.roots.get(file);
  return root === undefined ? null : localWithValue(file, root.tree, key);
}

/** A place a name comes from, and whether it is a file of the run. */
export interface ImportOrigin extends Origin {
  inProject: boolean;
}

/**
 * Where a name or a member of a module comes from, from the import in this
 * file outward, past the project's modules that export it again. Empty for
 * a name the file doesn't import, and until a project has been bound.
 */
export function importOriginsOf(
  node: PyNode,
  db: Database | undefined,
): ImportOrigin[] {
  const bound = db === undefined ? undefined : projects.get(db);
  const key = bound?.keyOf(node) ?? null;
  if (db === undefined || bound === undefined || key === null) {
    return [];
  }
  return originsOf(db, key).map(({ module, name }) => ({
    module,
    name,
    inProject: bound.roots.has(module) || module.startsWith("."),
  }));
}

/** The call a value was built by, and where that call's callee came from. */
export interface Construction {
  /** The value key of the call. A router index keys its constructions the same way. */
  key: string;
  /** The name the callee's module exports it under, so a caller can tell a router from an app. */
  origin: Origin;
}

/**
 * What the rules say built a value. `severalCalls` is a value written
 * more than one way. It is kept apart from `noCall` so a caller can report
 * the conflict at the site.
 */
export type BuiltValue =
  | { type: "oneCall"; construction: Construction }
  | { type: "severalCalls"; constructions: Construction[] }
  | { type: "noCall" };

const NOTHING_BUILT: BuiltValue = { type: "noCall" };

/**
 * The call the rules say a name was written as, so `app` in
 * `app = FastAPI()` comes from `fastapi`. An answer that is not a call,
 * or whose callee has no known origin, is left out.
 */
export function constructionBehind(
  node: PyNode,
  db: Database | undefined,
): BuiltValue {
  if (db === undefined) {
    return NOTHING_BUILT;
  }
  const bound = projects.get(db);
  const key = bound?.keyOf(node);
  if (bound === undefined || key === null || key === undefined) {
    return NOTHING_BUILT;
  }

  const built = valuesWrittenAs(db, bound, node, key)
    .map((answer) => {
      noteKeyRead(db, answer);
      return constructionAt(answer, bound.roots);
    })
    .filter((candidate): candidate is Construction => candidate !== null);
  if (built.length === 0) {
    return NOTHING_BUILT;
  }
  const only = built[0];
  return built.length === 1 && only !== undefined
    ? { type: "oneCall", construction: only }
    : { type: "severalCalls", constructions: built };
}

/** The construction one answer describes, or null when the answer is not a call out of some module. */
function constructionAt(
  answer: string,
  roots: ReadonlyMap<string, PyNode>,
): Construction | null {
  const written = nodeOfKey(roots, answer);
  if (written === null || written.type !== "call") {
    return null;
  }
  const callee = field(written, "function");
  const origin = callee === null ? null : calleeOrigin(callee);
  return origin === null ? null : { key: answer, origin };
}

/**
 * Settles all of these against the rules at once, along with what each
 * was written as, since a reader follows that hop next. Each round of the
 * rules runs over the whole project's facts, so a reader that then asks
 * one node at a time pays for one round instead of one per question.
 */
export function askWrittenValues(
  nodes: readonly PyNode[],
  db: Database | undefined,
): void {
  if (db === undefined) {
    return;
  }
  const bound = projects.get(db);
  if (bound === undefined) {
    return;
  }
  settleWrittenValues(db, resolutionKeysOf(nodes, bound));
}

/** The keys these nodes are asked about under, without repeats and without the ones no file in the run covers. */
function resolutionKeysOf(
  nodes: readonly PyNode[],
  bound: BoundProject,
): string[] {
  const keys = new Set<string>();
  for (const node of nodes) {
    const key = bound.keyOf(node);
    if (key !== null) {
      keys.add(key);
    }
  }
  return [...keys];
}

/**
 * The abstract value `node` evaluates to, through the facts when `db` was
 * bound. With a site, the value when its receiver is the instance built
 * at that site. An evaluation under a site is not memoized. With arms, a
 * branch in its function whose key is listed takes the arm given.
 */
export function evaluatedValue(
  node: PyNode,
  db?: Database,
  site?: string,
  arms?: ReadonlyMap<string, number>,
): Value {
  const taking = {
    ...(site === undefined ? {} : { site }),
    ...(arms === undefined ? {} : { arms }),
  };
  return force(evaluatorFor(node, db).evaluate(node, taking));
}

/**
 * The value `node` comes down to in the summary of `unit`, whose own
 * parameters are its inputs, so they read as unwritten rather than as
 * what the project's calls to it pass.
 */
export function evaluatedForUnit(
  node: PyNode,
  unit: PyNode,
  db: Database,
): Value {
  return force(evaluatorFor(node, db).evaluate(node, { openParameters: unit }));
}

/**
 * The forks in the function the nodes are written in that reading them
 * left open, under the arms already taken, each fork as the facts key it.
 */
export function forksAt(
  nodes: readonly PyNode[],
  db: Database,
  arms: ReadonlyMap<string, number>,
): CallForks | null {
  const [first] = nodes;
  const bound = projects.get(db);
  if (first === undefined || bound === undefined) {
    return null;
  }
  const met = evaluatorFor(first, db).forksIn(nodes, { arms });
  const forks = met.forks.flatMap((fork) => {
    const at = bound.keyOf(fork.at);
    return at === null
      ? []
      : [
          {
            key: fork.key,
            at,
            arms: fork.arms,
            negated: fork.negated,
            under: fork.under,
          },
        ];
  });
  // A fork with no key cannot be taken again, so the reading is not one to split.
  return forks.length < met.forks.length
    ? null
    : { forks, reached: met.reached, exhausted: met.exhausted };
}

/**
 * What each parameter of a function takes when a caller passes nothing
 * for it, by name: the literal its default comes down to, or a hole
 * quoting the default when the function works it out as it runs.
 */
export function parameterDefaults(
  fn: PyNode,
  db?: Database,
): ReadonlyMap<string, ValueRef> {
  const found = new Map<string, ValueRef>();
  for (const parameter of parameterShapes(fn)) {
    const written = parameter.default;
    if (written !== null) {
      const literal = settledLiteralOf(evaluatedValue(written, db));
      found.set(parameter.name, writtenValueRef(literal, written.text));
    }
  }
  return found;
}

/** The one string `node` evaluates to, or null when it does not settle on one. */
export function stringValueOf(node: PyNode, db?: Database): string | null {
  return literalOf(evaluatedValue(node, db));
}

/**
 * Every construction of the class this node is written inside, as the
 * keys to read a value under. Empty for a node outside a class, or for
 * one whose class nothing in the run constructs.
 */
export function constructionSitesOf(
  node: PyNode,
  db: Database | undefined,
): string[] {
  const cls = enclosingClass(node);
  const bound = db === undefined ? undefined : projects.get(db);
  if (cls === null || db === undefined || bound === undefined) {
    return [];
  }
  const key = bound.keyOf(cls);
  return key === null ? [] : constructionSites(db, key);
}

function enclosingClass(node: PyNode): PyNode | null {
  let current = node.parent;
  while (current !== null) {
    if (current.type === "class_definition") {
      return current;
    }
    current = current.parent;
  }
  return null;
}

/** The evaluator over `db`, or one that reads the node's own file when no project has been bound. */
export function evaluatorFor(
  node: PyNode,
  db: Database | undefined,
): Evaluator<PyNode> {
  const bound = db === undefined ? undefined : evaluators.get(db);
  if (bound !== undefined) {
    return bound;
  }
  const tree = node.tree;
  let local = withoutFacts.get(tree);
  if (local === undefined) {
    local = plainEvaluatorOver(WITHOUT_FACTS);
    withoutFacts.set(tree, local);
  }
  return local;
}

/** The scope binding of the file a node is in, built once per tree when the project did not supply it. */
export function moduleOf(node: PyNode): ModuleBinding {
  const tree = node.tree;
  let module = modulesByTree.get(tree);
  if (module === undefined) {
    module = bindModule(tree.rootNode);
    modulesByTree.set(tree, module);
  }
  return module;
}

function calleeOrigin(callee: PyNode): Origin | null {
  return originOf(callee, moduleOf(callee));
}

/** The project a database was bound to, so a reader can go from a node to a key and back. */
interface BoundProject {
  /** The key the rules join a read of this expression on, or null for a file the run did not cover. */
  keyOf: (node: PyNode) => string | null;
  roots: ReadonlyMap<string, PyNode>;
  context: EvaluationContext;
  constants: LibraryConstants;
}

function projectOver(
  db: Database,
  nodes: ProjectNodes,
  leftAloneBy: ArgumentsLeftAloneBy,
  constants: LibraryConstants,
): BoundProject {
  const filesByRoot = new Map<number, EvaluatedFile>();
  const rootsByFile = new Map<string, PyNode>();
  for (const entry of nodes.files) {
    filesByRoot.set(entry.root.id, entry);
    rootsByFile.set(entry.file, entry.root);
  }

  const fileOf = (node: PyNode): string | null =>
    filesByRoot.get(node.tree.rootNode.id)?.file ?? null;

  const keyOf = (node: PyNode): string | null => {
    const file = fileOf(node);
    return file === null ? null : readKey(file, node, enclosingFunction(node));
  };

  const answerFor = (
    node: PyNode,
    read: (key: string) => string | null,
  ): PyNode | null => {
    const key = isImportOverVariable(node) ? null : keyOf(node);
    const answer = key === null ? null : read(key);
    if (answer === null) {
      return null;
    }
    // The reader goes on to read the syntax around the answer.
    noteKeyRead(db, answer);
    return nodeOfKey(rootsByFile, answer);
  };

  const localsValue = (node: PyNode): PyNode | null => {
    const key = node.type === "identifier" ? keyOf(node) : null;
    return key === null
      ? null
      : valueOfLocal({ roots: rootsByFile }, node, key);
  };

  const context: EvaluationContext = {
    leavesArgumentsAlone: argumentsLeftAloneIn(
      db,
      leftAloneBy,
      fileOf,
      calleeOrigin,
    ),
    writtenTo: (node) =>
      answerFor(node, (key) => writtenOrFallbackOf(db, key)) ??
      localsValue(node),
    evaluatedAs: (node, site) =>
      localsValue(node) ??
      answerFor(node, (key) =>
        site === undefined
          ? evaluatedAsOf(db, key)
          : evaluatedAsUnder(db, key, site),
      ),
    writesBehind: (read) => {
      const file = read.type === "identifier" ? fileOf(read) : null;
      return file === null ? null : writesBehind(file, read);
    },
    isTakenFromCaller: (node) => {
      const key = keyOf(node);
      return key !== null && evaluatedFromCaller(db, key);
    },
    callable: (call) => {
      const callee = field(call, "function");
      const key = callee === null ? null : keyOf(callee);
      if (key === null) {
        return null;
      }
      resolveCalls(db, [key]);
      const settled = settledFunction(db, key);
      if (settled === null) {
        return null;
      }
      noteKeyRead(db, settled);
      return nodes.definitions.get(settled) ?? null;
    },
  };

  return { keyOf, roots: rootsByFile, context, constants };
}
