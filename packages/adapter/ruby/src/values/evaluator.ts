/**
 * One evaluator per project, over the parsed files and the resolution
 * facts. A reader passes in a node and gets back the abstract value it
 * comes down to. A route path or a prefix is then built from that value,
 * so every way of writing it gives the same result.
 *
 * The facts key a node by file and span, so the evaluator keeps every
 * file's root to find the node a fact refers to. Without facts, as in a
 * unit test or when a routes file is read on its own, the evaluator
 * still follows names within the file through the engine's own scope
 * walk.
 */

import { writtenValueRef } from "@suss/extractor";
import {
  fileOfKey,
  nodeOfKey,
  noteKeyRead,
  writtenValuesByKey,
} from "@suss/resolution";
import {
  Evaluator,
  force,
  literalOf,
  settledLiteralOf,
  text,
} from "@suss/values";

import { children, enclosingDefinition, field, METHOD_TYPES } from "../ast.js";
import { contains } from "../facts/locals.js";
import {
  constructionSites,
  evaluatedAsOf,
  evaluatedAsUnder,
  evaluatedFromCaller,
  resolveValues,
  settledFunction,
  writtenOrFallbackOf,
  writtenValuesOf,
} from "../facts/resolve.js";
import {
  calleeKeyOf,
  localWithValue,
  nodeId,
  readKey,
  writesBehind,
} from "../facts/values.js";
import { argumentsLeftAloneIn } from "./argumentsLeftAlone.js";
import { forkTests } from "./forks.js";
import { declaredParameters, rubyLowering } from "./lowering.js";
import { rubyRows } from "./rows.js";
import { rubySoundLowering } from "./soundLowering.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { CallForks, RequestRecognizer } from "@suss/extractor";
import type { Value } from "@suss/values";
import type { RbNode } from "../parser.js";
import type { EvaluationContext } from "./lowering.js";

export interface EvaluatedFile {
  readonly file: string;
  readonly root: RbNode;
}

export interface ProjectNodes {
  readonly files: readonly EvaluatedFile[];
  /** Every method definition by its node key, for a resolved callee. */
  readonly definitions: ReadonlyMap<string, RbNode>;
}

const evaluators = new WeakMap<Database, Evaluator<RbNode>>();
const contexts = new WeakMap<Database, EvaluationContext>();
const withoutFacts = new WeakMap<object, Evaluator<RbNode>>();
/** The file a parsed tree came from, for a reader that has only a node. */
const filesByTree = new WeakMap<object, string>();

/** Every file's root, by the path the facts key it on, per database. */
const rootsByDb = new WeakMap<Database, ReadonlyMap<string, RbNode>>();

const soundEvaluators = new WeakMap<Database, Evaluator<RbNode>>();
const soundWithoutFacts = new WeakMap<object, Evaluator<RbNode>>();
const definitionCounts = new WeakMap<Database, ReadonlyMap<string, number>>();

/**
 * Registers the parsed project, so reads through `db` can follow the
 * facts back to nodes. `argumentsLeftAloneBy` are the request
 * recognizers whose packs mark some calls as leaving their arguments
 * alone, and `catches` says which errors a `rescue` takes. Without it,
 * any `rescue` may take any error.
 */
export function bindEvaluator(
  db: Database,
  nodes: ProjectNodes,
  argumentsLeftAloneBy: readonly RequestRecognizer[] = [],
  catches: NonNullable<EvaluationContext["catches"]> = () => "maybe",
): void {
  for (const entry of nodes.files) {
    filesByTree.set(entry.root.tree, entry.file);
  }
  rootsByDb.set(
    db,
    new Map(nodes.files.map((entry) => [entry.file, entry.root])),
  );
  const context: EvaluationContext = {
    ...contextOver(db, nodes),
    catches,
    leavesArgumentsAlone: argumentsLeftAloneIn(
      db,
      argumentsLeftAloneBy,
      (node) => filesByTree.get(node.tree) ?? null,
    ),
  };
  contexts.set(db, context);
  const named = namesOfDefinitions(nodes.definitions.values());
  definitionCounts.set(db, named);
  startEvaluators(db, context, named);
}

function startEvaluators(
  db: Database,
  context: EvaluationContext,
  named: ReadonlyMap<string, number>,
): void {
  evaluators.set(db, plainEvaluatorOver(context));
  soundEvaluators.set(db, soundEvaluatorOver(context, named));
}

function plainEvaluatorOver(
  context: EvaluationContext | null,
): Evaluator<RbNode> {
  return new Evaluator({
    ...rubyLowering({ context, rows: rubyRows }),
    forkTest: forkTests(),
  });
}

function soundEvaluatorOver(
  context: EvaluationContext | null,
  named: ReadonlyMap<string, number>,
): Evaluator<RbNode> {
  return new Evaluator(
    rubySoundLowering({
      context,
      definitionsNamed: (name) => named.get(name) ?? 0,
    }),
    { sound: true },
  );
}

/** How many method definitions there are under each name. */
function namesOfDefinitions(
  definitions: Iterable<RbNode>,
): ReadonlyMap<string, number> {
  const named = new Map<string, number>();
  for (const definition of definitions) {
    const name = field(definition, "name")?.text;
    if (name !== undefined) {
      named.set(name, (named.get(name) ?? 0) + 1);
    }
  }
  return named;
}

/**
 * Every value `node` can have when the program runs, or a hole where
 * the sound evaluator cannot cover every run. Without facts, only the
 * methods in the node's own file count as the project's.
 */
export function soundValueOf(node: RbNode, db: Database | undefined): Value {
  const bound = db === undefined ? undefined : soundEvaluators.get(db);
  if (bound !== undefined) {
    return bound.evaluate(node);
  }
  let local = soundWithoutFacts.get(node.tree);
  if (local === undefined) {
    const inFile = methodDefinitionsIn("", node.tree.rootNode).values();
    local = soundEvaluatorOver(null, namesOfDefinitions(inFile));
    soundWithoutFacts.set(node.tree, local);
  }
  return local.evaluate(node);
}

/**
 * The node a key the rules gave back refers to. Null for a name key,
 * and until a project has been bound.
 */
export function nodeOfResolutionKey(
  key: string,
  db: Database | undefined,
): RbNode | null {
  const roots = db === undefined ? undefined : rootsByDb.get(db);
  return roots === undefined ? null : rubyNodeOfKey(roots, key);
}

/**
 * The node a key the facts state refers to. A `%w[users]` word and its
 * content share one span, and the facts key the word, never its content.
 */
export function rubyNodeOfKey(
  rootsByFile: ReadonlyMap<string, RbNode>,
  key: string,
): RbNode | null {
  return nodeOfKey(rootsByFile, key, NEVER_KEYED);
}

const NEVER_KEYED: ReadonlySet<string> = new Set(["string_content"]);

/** The path the facts key this node's file on, or undefined for a file the run did not bind. */
export function boundFileOf(node: RbNode): string | undefined {
  return filesByTree.get(node.tree);
}

/**
 * The key the rules join a read of this expression on. Null for a node
 * in a file the run did not bind.
 */
export function resolutionKeyOf(node: RbNode): string | null {
  const file = filesByTree.get(node.tree);
  return file === undefined
    ? null
    : readKey(file, node, enclosingDefinition(node));
}

/**
 * Starts the evaluator over `db` again with nothing remembered, so what
 * the next reads ask the rules is charged to whoever asks it rather than
 * to an earlier reader that computed the same value.
 */
export function forgetEvaluations(db: Database): void {
  const context = contexts.get(db);
  if (context !== undefined) {
    startEvaluators(db, context, definitionCounts.get(db) ?? new Map());
  }
}

/** What an evaluator asks the facts through `db`, or null until a project has been bound. */
export function evaluationContextOf(db: Database): EvaluationContext | null {
  return contexts.get(db) ?? null;
}

/**
 * An object that lives as long as the evaluator over `db` does, for a
 * memo that has to start over whenever `forgetEvaluations` does.
 * Undefined until a project has been bound.
 */
export function evaluationScope(db: Database): object | undefined {
  return evaluators.get(db);
}

/**
 * The node of the one expression `node` was written as, for a reader
 * that needs the arguments of the call behind a name instead of the
 * value the name comes down to. It follows a name the same way the
 * evaluator does, so it returns null for a database with no project
 * bound. With a site, it returns what `node` was written as when its
 * receiver is the instance that site made.
 */
export function writtenNodeOf(
  node: RbNode,
  db: Database | undefined,
  site?: string,
): RbNode | null {
  const context = db === undefined ? undefined : contexts.get(db);
  return context === undefined ? null : context.writtenTo(node, site);
}

/**
 * Every node the facts say `node` was written as, with a null for an
 * answer that leads to no node. Empty for a database with no project
 * bound, and for a value the facts settle on nothing.
 */
export function writtenNodesOf(
  node: RbNode,
  db: Database | undefined,
): Array<RbNode | null> {
  const roots = db === undefined ? undefined : rootsByDb.get(db);
  const file = filesByTree.get(node.tree);
  if (db === undefined || roots === undefined || file === undefined) {
    return [];
  }
  const key = readKey(file, node, enclosingDefinition(node));
  const written = writtenValuesOf(db, key);
  // The rules never list a value among what it was itself written as.
  const settled = written.length === 0 && valueOfLocal(roots, node, key);
  return (settled ? [key] : written).map((answer) => {
    noteKeyRead(db, answer);
    return rubyNodeOfKey(roots, answer);
  });
}

/** The expression a local was given, when `read` is a read of it and has that expression's key. */
function valueOfLocal(
  roots: ReadonlyMap<string, RbNode>,
  read: RbNode,
  key: string,
): RbNode | null {
  const isRead =
    LOCAL_READ_TYPES.has(read.type) &&
    localWithValue(fileOfKey(key), read.tree, key) !== null;
  const value = isRead ? rubyNodeOfKey(roots, key) : null;
  return value === null || contains(read, value) ? null : value;
}

/** `{ id: }` and `(id)` read the local `id` too. */
const LOCAL_READ_TYPES = new Set([
  "identifier",
  "hash_key_symbol",
  "parenthesized_statements",
]);

/** What the source calls the value at a key, when a local's reads have the key of the local's value. */
export function localWithKey(key: string, db: Database): string | null {
  const file = fileOfKey(key);
  const root = rootsByDb.get(db)?.get(file);
  return root === undefined ? null : localWithValue(file, root.tree, key);
}

/**
 * The lambda, block or method that `node` evaluates to, however many
 * names it went through on the way. Null when the facts settle on none
 * or on more than one, and for a database with no project bound.
 */
export function functionBehind(
  node: RbNode,
  db: Database | undefined,
): RbNode | null {
  const roots = db === undefined ? undefined : rootsByDb.get(db);
  const file = filesByTree.get(node.tree);
  if (db === undefined || roots === undefined || file === undefined) {
    return null;
  }
  const key = readKey(file, node, enclosingDefinition(node));
  resolveValues(db, [key]);
  const settled = settledFunction(db, key);
  if (settled === null) {
    return null;
  }
  noteKeyRead(db, settled);
  return rubyNodeOfKey(roots, settled);
}

/** How many conditionals deep `possibleValueNodes` follows, each one through what its arms are written as. */
const ARMS_DEPTH = 4;

/**
 * Every expression `node` can come down to: what it is written as, with a
 * conditional among those replaced by its arms and a project method's
 * call by the values it returns, each read from one-hop facts. A null is
 * a value the facts give no expression for. Empty for a database with no
 * project bound.
 */
export function possibleValueNodes(
  node: RbNode,
  db: Database | undefined,
): Array<RbNode | null> {
  const roots = db === undefined ? undefined : rootsByDb.get(db);
  const file = filesByTree.get(node.tree);
  if (db === undefined || roots === undefined || file === undefined) {
    return [];
  }
  const found: Array<RbNode | null> = [];
  const seen = new Set<string>();
  const visit = (key: string, depth: number): void => {
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    const written = writtenValuesOf(db, key);
    for (const answer of written.length === 0 ? [key] : written) {
      noteKeyRead(db, answer);
      const value = rubyNodeOfKey(roots, answer);
      const behind =
        value === null || depth === 0 ? [] : valuesBehind(value, db);
      if (behind.length === 0) {
        found.push(value);
      }
      for (const next of behind) {
        visit(next, depth - 1);
      }
    }
  };
  visit(readKey(file, node, enclosingDefinition(node)), ARMS_DEPTH);
  return found;
}

/** The keys of a conditional's arms, or of the values the project method a call runs returns, or none for any other expression. */
function valuesBehind(value: RbNode, db: Database): string[] {
  const file = filesByTree.get(value.tree);
  // A rescue here is the exception it caught, and a read of it would go on to its body's last value.
  if (file === undefined || value.type === "rescue") {
    return [];
  }
  const arms = db
    .lookup("conditionalBranch", 0, nodeId(file, value))
    .map((row) => String(row[1]));
  if (arms.length > 0) {
    return arms;
  }
  const site = readKey(file, value, enclosingDefinition(value));
  const callees = db.lookup("call", 0, site).map((row) => String(row[1]));
  if (callees.length === 0) {
    return [];
  }
  resolveValues(db, callees);
  return callees.flatMap((callee) => {
    const method = settledFunction(db, callee);
    return method === null
      ? []
      : db.lookup("returnsValue", 0, method).map((row) => String(row[1]));
  });
}

/**
 * The project method a call runs, as the rules settle it. Null when they
 * settle on none or on more than one, and for a database with no
 * project bound.
 */
export function calledDefinition(
  call: RbNode,
  db: Database | undefined,
): RbNode | null {
  const context = db === undefined ? undefined : contexts.get(db);
  return context === undefined ? null : context.callable(call);
}

/**
 * Settles what each of these nodes was written as, in one question.
 *
 * The rules run over the whole project's facts either way, so one
 * question about a thousand keys costs about the same as one about a
 * single key. A reader with many nodes asks here first, and each later
 * read of one of them finds its answer already derived.
 */
export function askWrittenValues(
  nodes: readonly RbNode[],
  db: Database | undefined,
): void {
  if (db === undefined || !contexts.has(db)) {
    return;
  }
  const keys = new Set<string>();
  for (const node of nodes) {
    const file = filesByTree.get(node.tree);
    if (file !== undefined) {
      keys.add(readKey(file, node, enclosingDefinition(node)));
    }
  }
  if (keys.size === 0) {
    return;
  }
  const asked = [...keys];
  // This asks `wanted` rather than `wantedWritten` because the reach
  // closure and the storage recognizer later ask about many of the same
  // keys, and `writtenValueOf` has to ask the same way to find them settled.
  resolveValues(db, asked);
  // A key the rules settle on a call has to be asked about again. Asking
  // for the whole batch keeps that second round to one question too.
  writtenValuesByKey(db, asked, (more) => resolveValues(db, more));
}

/**
 * What each parameter of a method takes when a caller passes nothing for
 * it, by name: the literal its default comes down to, or a hole quoting
 * the default when the method works it out as it runs.
 */
export function parameterDefaults(
  fn: RbNode,
  db?: Database,
): ReadonlyMap<string, ValueRef> {
  const found = new Map<string, ValueRef>();
  for (const parameter of declaredParameters(fn)) {
    const written = parameter.default;
    if (written !== null) {
      const literal = settledLiteralOf(evaluatedValue(written, db));
      found.set(parameter.name, writtenValueRef(literal, written.text));
    }
  }
  return found;
}

/** Values to use for the parameters of the block or method around `node`, as a caller would supply them. */
export type ParameterBindings = ReadonlyMap<string, string | Value>;

/**
 * The abstract value `node` comes down to, through the facts when `db`
 * was bound. With a site, the value when its receiver is the instance
 * that site made. That evaluation is not memoized. With arms, a branch
 * in its method whose key is listed takes the arm given.
 */
export function evaluatedValue(
  node: RbNode,
  db?: Database,
  bindings?: ParameterBindings,
  site?: string,
  arms?: ReadonlyMap<string, number>,
): Value {
  const evaluator = evaluatorFor(node, db);
  const taking = arms === undefined ? {} : { arms };
  if (bindings === undefined) {
    return force(
      site === undefined
        ? evaluator.evaluate(node, taking)
        : evaluator.evaluate(node, { site, ...taking }),
    );
  }
  const supplied = new Map(
    [...bindings].map(([name, value]) => [
      name,
      typeof value === "string" ? text(value) : value,
    ]),
  );
  return force(
    evaluator.evaluate(node, {
      bindings: supplied,
      ...(site === undefined ? {} : { site }),
      ...taking,
    }),
  );
}

/**
 * The value `node` comes down to in the summary of `unit`, whose own
 * parameters are its inputs, so they read as unwritten rather than as
 * what the project's calls to it pass.
 */
export function evaluatedForUnit(
  node: RbNode,
  unit: RbNode,
  db: Database,
): Value {
  return force(evaluatorFor(node, db).evaluate(node, { openParameters: unit }));
}

/**
 * The forks in the method the nodes are written in that reading them
 * left open, under the arms already taken, each fork as the facts key it.
 */
export function forksAt(
  nodes: readonly RbNode[],
  db: Database,
  arms: ReadonlyMap<string, number>,
): CallForks | null {
  const [first] = nodes;
  if (first === undefined) {
    return null;
  }
  const met = evaluatorFor(first, db).forksIn(nodes, { arms });
  const forks = met.forks.flatMap((fork) => {
    const file = filesByTree.get(fork.at.tree);
    return file === undefined
      ? []
      : [
          {
            key: fork.key,
            at: nodeId(file, fork.at),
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
 * Every construction of the class this node is written inside, as the
 * keys to read a value under. Empty for a node outside a class, or for
 * one whose class nothing in the run constructs.
 */
export function constructionSitesOf(
  node: RbNode,
  db: Database | undefined,
): string[] {
  const cls = enclosingClass(node);
  const file = cls === null ? undefined : filesByTree.get(cls.tree);
  if (db === undefined || cls === null || file === undefined) {
    return [];
  }
  return constructionSites(db, nodeId(file, cls));
}

function enclosingClass(node: RbNode): RbNode | null {
  let current = node.parent;
  while (current !== null) {
    if (current.type === "class") {
      return current;
    }
    current = current.parent;
  }
  return null;
}

/** The one string `node` comes down to, or null when it does not settle on one. */
export function stringValueOf(
  node: RbNode,
  db?: Database,
  bindings?: ParameterBindings,
): string | null {
  return literalOf(evaluatedValue(node, db, bindings));
}

/** Every method a file defines, keyed the way the facts key it, for `bindEvaluator`. */
export function methodDefinitionsIn(
  file: string,
  root: RbNode,
): Map<string, RbNode> {
  const found = new Map<string, RbNode>();
  const visit = (node: RbNode): void => {
    if (METHOD_TYPES.has(node.type)) {
      found.set(nodeId(file, node), node);
    }
    for (const child of children(node)) {
      if (child !== null) {
        visit(child);
      }
    }
  };
  visit(root);
  return found;
}

/** The evaluator over `db`, or one that reads the node's own file when no project has been bound. */
export function evaluatorFor(
  node: RbNode,
  db: Database | undefined,
): Evaluator<RbNode> {
  const bound = db === undefined ? undefined : evaluators.get(db);
  if (bound !== undefined) {
    return bound;
  }
  const tree = node.tree;
  let local = withoutFacts.get(tree);
  if (local === undefined) {
    local = plainEvaluatorOver(null);
    withoutFacts.set(tree, local);
  }
  return local;
}

function contextOver(db: Database, nodes: ProjectNodes): EvaluationContext {
  const filesByRoot = new Map<number, EvaluatedFile>();
  const rootsByFile = new Map<string, RbNode>();
  for (const entry of nodes.files) {
    filesByRoot.set(entry.root.id, entry);
    rootsByFile.set(entry.file, entry.root);
  }

  const fileOf = (node: RbNode): string | null =>
    filesByRoot.get(node.tree.rootNode.id)?.file ?? null;

  const answerFor = (
    node: RbNode,
    site: string | undefined,
    readAnySite: (db: Database, key: string) => string | null,
  ): RbNode | null => {
    const file = fileOf(node);
    if (file === null) {
      return null;
    }
    const key = readKey(file, node, enclosingDefinition(node));
    const answer =
      site === undefined
        ? readAnySite(db, key)
        : evaluatedAsUnder(db, key, site);
    if (answer === null) {
      return null;
    }
    // The reader goes on to read the syntax around the answer.
    noteKeyRead(db, answer);
    return rubyNodeOfKey(rootsByFile, answer);
  };

  const localsValue = (node: RbNode): RbNode | null => {
    const file = LOCAL_READ_TYPES.has(node.type) ? fileOf(node) : null;
    return file === null
      ? null
      : valueOfLocal(
          rootsByFile,
          node,
          readKey(file, node, enclosingDefinition(node)),
        );
  };

  return {
    writtenTo: (node, site) =>
      answerFor(node, site, writtenOrFallbackOf) ?? localsValue(node),
    evaluatedAs: (node, site) =>
      localsValue(node) ?? answerFor(node, site, evaluatedAsOf),
    writesBehind: (read) => {
      const file = read.type === "identifier" ? fileOf(read) : null;
      return file === null ? null : writesBehind(file, read);
    },
    isTakenFromCaller: (node) => {
      const file = fileOf(node);
      return (
        file !== null &&
        evaluatedFromCaller(db, readKey(file, node, enclosingDefinition(node)))
      );
    },
    callable: (call) => {
      const file = fileOf(call);
      const key =
        file === null
          ? null
          : calleeKeyOf(file, call, enclosingDefinition(call));
      if (key === null) {
        return null;
      }
      resolveValues(db, [key]);
      const settled = settledFunction(db, key);
      if (settled === null) {
        return null;
      }
      noteKeyRead(db, settled);
      return nodes.definitions.get(settled) ?? null;
    },
  };
}
