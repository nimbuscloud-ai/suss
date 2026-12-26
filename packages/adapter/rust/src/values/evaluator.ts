/**
 * One evaluator per project, over the parsed Rust files and the facts
 * stated about them. A reader passes in a node and gets back the
 * abstract value it evaluates to, so a route path, a status or a URL
 * reads the same whichever way the code builds it.
 *
 * The facts key a node by file and span, so the evaluator keeps every
 * file's root to find the node a fact refers to, inside a macro's tokens
 * too. A value declared in test code, in a test file or under
 * `#[cfg(test)]`, gives nothing to a read outside it. A test or a single
 * file runs without facts, and then only what one function writes is
 * read.
 */

import {
  answersFromTestsLeftOut,
  askResolution,
  askResolutionUnder,
  noteKeyRead,
  settledFunction,
  writtenValueOf,
  writtenValueUnder,
} from "@suss/resolution";
import { Evaluator, force, literalOf } from "@suss/values";

import { fileTreeOf, nodeKey, peeledValue, valueKeyOf } from "../facts/keys.js";
import { inTestOnlyItem } from "../facts/values.js";
import { rustLowering, WITHOUT_FACTS } from "./lowering.js";
import { nodeSpanning } from "./macros.js";
import { derived } from "./nodes.js";

import type { Database } from "@suss/datalog";
import type { Origin, Row, Value } from "@suss/values";
import type { RustParsedFile } from "../facts/names.js";
import type { RustNode, RustTree } from "../parser.js";
import type { EvaluationContext } from "./lowering.js";
import type { RustValueNode } from "./nodes.js";

export interface RustEvaluatedProject {
  readonly files: readonly RustParsedFile[];
  /** What the libraries' calls the run's packs describe give, beside the standard library's. */
  readonly rows?: readonly Row[];
}

interface BoundProject {
  readonly context: EvaluationContext;
  readonly rows: readonly Row[];
}

const projects = new WeakMap<Database, BoundProject>();
const evaluators = new WeakMap<Database, Evaluator<RustValueNode>>();
const withoutFacts = new WeakMap<object, Evaluator<RustValueNode>>();

function evaluatorOver({
  context,
  rows,
}: BoundProject): Evaluator<RustValueNode> {
  return new Evaluator(rustLowering(context, rows));
}

/** Registers the parsed project, so reads through `db` can follow the facts back to nodes. */
export function bindRustEvaluator(
  db: Database,
  project: RustEvaluatedProject,
): void {
  const bound = {
    context: contextOver(db, project),
    rows: project.rows ?? [],
  };
  projects.set(db, bound);
  evaluators.set(db, evaluatorOver(bound));
}

/** Starts the evaluator over `db` again with nothing remembered. */
export function forgetEvaluations(db: Database): void {
  const bound = projects.get(db);
  if (bound !== undefined) {
    evaluators.set(db, evaluatorOver(bound));
  }
}

function evaluatorFor(
  node: RustNode,
  db: Database | undefined,
): Evaluator<RustValueNode> {
  const forProject = db === undefined ? undefined : evaluators.get(db);
  if (forProject !== undefined) {
    return forProject;
  }
  const tree = fileTreeOf(node);
  let forTree = withoutFacts.get(tree);
  if (forTree === undefined) {
    forTree = evaluatorOver({ context: WITHOUT_FACTS, rows: [] });
    withoutFacts.set(tree, forTree);
  }
  return forTree;
}

/** The abstract value `node` evaluates to, through the facts when `db` was bound. With a site, the value when its receiver is the one built there. */
export function evaluatedValue(
  node: RustNode,
  db?: Database,
  site?: string,
): Value {
  const evaluator = evaluatorFor(node, db);
  return force(evaluator.evaluate(node, site === undefined ? {} : { site }));
}

/**
 * What `fn` gives when a library calls it with `argument`, which no call
 * in the source writes: the `into_response` axum runs on what a handler
 * returns, or the closure `map_err` runs on an error. `fn` can be a
 * closure, a function, or a tuple struct or variant used as a function.
 */
export function valueOfApplying(
  fn: RustNode,
  argument: Value,
  db: Database,
): Value {
  const passed = derived("unknown", fn);
  return force(
    evaluatorFor(fn, db).evaluate(derived("applied", fn, { reads: passed }), {
      given: new Map([[passed, argument]]),
    }),
  );
}

/** The one string `node` evaluates to, or null when it doesn't settle on one. */
export function stringValueOf(node: RustNode, db?: Database): string | null {
  return literalOf(evaluatedValue(node, db));
}

/** The expression the facts say a value was written as, in whichever file writes it. Null until a project is bound. */
export function writtenNodeOf(
  node: RustNode,
  db: Database | undefined,
): RustValueNode | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound?.context.writtenTo(node) ?? null;
}

/** The project function or closure a value is, or the tuple struct or variant whose name is used as one. */
export function functionValueOf(
  node: RustNode,
  db: Database | undefined,
): RustNode | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound?.context.functionOf(node) ?? null;
}

/** The project function a call runs, or the tuple struct or variant it constructs, as the facts settle it. */
export function calledDefinition(
  call: RustNode,
  db: Database | undefined,
): RustNode | null {
  const bound = db === undefined ? undefined : projects.get(db);
  return bound?.context.calledFunction(call) ?? null;
}

const KEY = /^(.*):(\d+)-(\d+)$/;

/** The items the facts give by their name rather than by the whole item. */
const NAMED_ITEMS: ReadonlySet<string> = new Set([
  "enum_variant",
  "struct_item",
  "function_item",
]);

/** The item a node is the name of, such as the variant `Missing` for its name, or the node itself. */
function declarationOf(node: RustNode): RustNode {
  const parent = node.parent;
  return node.fieldName === "name" &&
    parent !== null &&
    NAMED_ITEMS.has(parent.type)
    ? parent
    : node;
}

/** A tuple struct or a tuple variant, which a call constructs. */
function isConstructor(node: RustValueNode | null): node is RustNode {
  return (
    node !== null &&
    "type" in node &&
    (node.type === "struct_item" || node.type === "enum_variant") &&
    node.childForFieldName("body")?.type === "ordered_field_declaration_list"
  );
}

function contextOver(
  db: Database,
  project: RustEvaluatedProject,
): EvaluationContext {
  const roots = new Map<string, RustNode>();
  const fileByTree = new Map<RustTree, string>();
  const testFiles = new Set<string>();
  for (const file of project.files) {
    roots.set(file.path, file.root);
    fileByTree.set(file.root.tree, file.path);
    if (file.testCode !== null) {
      testFiles.add(file.path);
    }
  }

  const fileOf = (node: RustNode): string | null =>
    fileByTree.get(fileTreeOf(node)) ?? null;

  const nodeAt = (answer: string): RustNode | null => {
    noteKeyRead(db, answer);
    const span = KEY.exec(answer);
    const root = span === null ? undefined : roots.get(span[1] ?? "");
    const found =
      span === null || root === undefined
        ? null
        : nodeSpanning(root, Number(span[2]), Number(span[3]));
    return found === null ? null : declarationOf(found);
  };

  /** Whether an answer is in an item only a test build has. `answersFromTestsLeftOut` already leaves out one in a test file. */
  const inTestItem = (answer: string): boolean => {
    const node = nodeAt(answer);
    return node !== null && inTestOnlyItem(node);
  };

  const writtenTo = (node: RustNode, site?: string): RustValueNode | null => {
    const file = fileOf(node);
    if (file === null) {
      return null;
    }
    const key = valueKeyOf(file, node);
    if (site !== undefined) {
      const ask = (pairs: readonly (readonly [string, string])[]) =>
        askResolutionUnder(db, pairs);
      if (ask([[key, site]]) === "abandoned") {
        return null;
      }
      const under = writtenValueUnder(db, key, site, ask);
      return under === null ? null : nodeAt(under);
    }
    const asked = testFiles.has(file) || inTestOnlyItem(node);
    const keepFile = answersFromTestsLeftOut(key, (one) => testFiles.has(one));
    const keep = (answer: string): boolean =>
      keepFile(answer) && (asked || !inTestItem(answer));
    const ask = (keys: readonly string[]): void => {
      askResolution(db, keys, "wantedWritten");
    };
    ask([key]);
    const answer = writtenValueOf(db, key, ask, undefined, keep);
    return answer === null ? null : nodeAt(answer);
  };

  const functionOf = (value: RustNode): RustNode | null => {
    const file = fileOf(value);
    if (file === null) {
      return null;
    }
    const key = valueKeyOf(file, value);
    askResolution(db, [key], "wanted");
    const settled = settledFunction(db, key);
    const fn = settled === null ? null : nodeAt(settled);
    if (fn !== null) {
      return fn;
    }
    const written = writtenTo(peeledValue(value));
    return isConstructor(written) ? written : null;
  };

  // The lowering asks this for every method call it reads, and the engine asks again to follow it.
  const called = new Map<number, RustNode | null>();
  const calledFunction = (call: RustNode): RustNode | null => {
    const known = called.get(call.id);
    if (known !== undefined) {
      return known;
    }
    const callee = call.childForFieldName("function");
    const fn = callee === null ? null : functionOf(callee);
    called.set(call.id, fn);
    return fn;
  };

  const originOf = (path: RustNode): Origin | null => {
    const file = fileOf(path);
    if (file === null) {
      return null;
    }
    const key = nodeKey(file, path);
    askResolution(db, [key], "wantedOrigin");
    const found = new Set(
      db
        .lookup("wantedComesFrom", 0, key)
        .map((row) => `${String(row[1])}\n${String(row[2])}`),
    );
    const [only] = found;
    if (found.size !== 1 || only === undefined) {
      return null;
    }
    const [module = "", name = ""] = only.split("\n");
    return { module, name };
  };

  return { originOf, writtenTo, functionOf, calledFunction };
}
