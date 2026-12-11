/**
 * Where a value in a Python body came from, written as the value
 * references a guard uses.
 *
 * The walk is the shared one in `@suss/resolution`, and the extractor's
 * `sourceRefsOf` turns where it ended into references. What an input is
 * in Python is said here: a path off one of the unit's own parameters,
 * or off an object a pack says the library puts the request on, such as
 * Flask's `request`.
 */

import { sourceRefsOf } from "@suss/extractor";
import { valueKeyOf } from "@suss/recognize/ops";
import { writtenLiteralOf } from "@suss/values";

import { children, field, NodeMap, stripDecorators } from "./ast.js";
import { askSourceQuestions, sourcesOf } from "./facts/resolve.js";
import { functionBinding } from "./facts/values.js";
import { attributeChain, operandsOf } from "./paths/predicates.js";
import { mayBeWrittenBy } from "./reach/runWrites.js";
import { functionsRunWith } from "./reach/unitCalls.js";
import { bodyStorage } from "./storage.js";
import {
  evaluatedForUnit,
  nodeOfResolutionKey,
  resolutionKeyOf,
} from "./values/evaluator.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  RawProvenance,
  SourceSpelling,
  SourcesOfValues,
  ValueOps,
} from "@suss/extractor";
import type { SourceLeaf, SourceQuestion } from "@suss/resolution";
import type { RequestObject } from "./pack.js";
import type { PyNode } from "./parser.js";
import type { EffectSlot, StorageLookup } from "./storage.js";

/** What a place the walk ended at means, for one unit. */
export interface SourceContext {
  readonly facts: Database;
  /** The function whose parameters are the unit's inputs. */
  readonly unit: PyNode;
}

/** The objects the run's packs say a library puts the request on, per database. */
const requestObjectsByDb = new WeakMap<Database, readonly RequestObject[]>();

/** Say which objects the run's packs put the request on, for reads through `db`. */
export function bindRequestObjects(
  db: Database,
  objects: readonly RequestObject[],
): void {
  requestObjectsByDb.set(db, objects);
}

/**
 * The input each operand of a unit's conditions reads, by node id, for
 * the operands whose value came from exactly one input, and what each
 * operand that starts at a captured name reads. Asked as one question,
 * so a body pays one evaluation for all its guards.
 */
export function guardInputs(
  operands: readonly PyNode[],
  context: SourceContext,
): Map<number, ValueRef> {
  const leaves = valueLeaves(operands, context, "wantedInputRead");
  const found = capturedReads(leaves, context);
  const spelling = spellingFor(context);
  for (const [operand, ends] of leaves) {
    const refs = sourceRefsOf(ends, spelling);
    const [only] = refs;
    if (refs.length === 1 && only?.type === "input") {
      found.set(operand.id, only);
    }
  }
  return found;
}

/**
 * What each operand that starts at a name the unit captures from a
 * function around it reads, by node id. A value that starts at a call, or
 * that the walk can't follow, is whatever that function left it with when
 * the unit runs, which the IR calls `state`. One that starts at a
 * parameter reads as before. When the run writes the name, or writes
 * through it, the read is unresolved.
 */
function capturedReads(
  leaves: NodeMap<SourceLeaf[]>,
  context: SourceContext,
): Map<number, ValueRef> {
  const unit = stripDecorators(context.unit).definition;
  const found = new Map<number, ValueRef>();
  for (const [operand, ends] of leaves) {
    const [name, ...properties] = attributeChain(operand) ?? [];
    const start = chainStart(operand);
    const binding = start === null ? null : capturedFrom(start, unit);
    if (
      name === undefined ||
      binding === null ||
      ends.some((leaf) => leaf.end.is === "parameter")
    ) {
      continue;
    }
    const run = functionsRunWith(unit, context.facts);
    const written =
      run === null ||
      mayBeWrittenBy(
        run.filter((fn) => isInside(fn, binding)),
        name,
        context.facts,
      );
    const read: ValueRef = written
      ? { type: "unresolved", sourceText: name }
      : { type: "state", name };
    found.set(
      operand.id,
      properties.reduce<ValueRef>(
        (from, property) => ({
          type: "derived",
          from,
          derivation: { type: "propertyAccess", property },
        }),
        read,
      ),
    );
  }
  return found;
}

/** The name an attribute chain starts at: `settings` in `settings.retry.limit`. */
function chainStart(node: PyNode): PyNode | null {
  if (node.type === "identifier") {
    return node;
  }
  const object = node.type === "attribute" ? field(node, "object") : null;
  return object === null ? null : chainStart(object);
}

/** The function around the unit that binds the name, or null when the unit, the module or nothing does. */
function capturedFrom(name: PyNode, unit: PyNode): PyNode | null {
  const binding = functionBinding(name);
  return binding !== null && isInside(unit, binding) ? binding : null;
}

function isInside(node: PyNode, around: PyNode): boolean {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.id === around.id) {
      return true;
    }
  }
  return false;
}

/**
 * Asks both source questions for these functions at once, so each body's
 * own questions find their keys already asked. DESIGN.md says why a
 * caller passes only the functions that become units.
 */
export function askFileSources(
  functions: readonly PyNode[],
  facts: Database,
  lookup: StorageLookup | undefined,
): void {
  const operands = functions.flatMap(guardSubjectsIn);
  const values =
    lookup === undefined
      ? []
      : functions.flatMap((fn) =>
          bodyStorage(fn, lookup).slots.flatMap((one) => one.key ?? []),
        );
  askSourceQuestions(facts, keysOf(operands, facts), "wantedInputRead");
  askSourceQuestions(facts, [...new Set(values)], "wantedSource");
}

/** The statements whose `condition` a body's paths branch on. */
const BRANCHING = new Set(["if_statement", "elif_clause", "while_statement"]);

/** The subjects of every branch condition written in a function, nested ones included. */
function guardSubjectsIn(fn: PyNode): PyNode[] {
  const found: PyNode[] = [];
  const visit = (node: PyNode): void => {
    const condition = BRANCHING.has(node.type)
      ? field(node, "condition")
      : null;
    if (condition !== null) {
      found.push(...conditionSubjects(condition));
    }
    // A case of a `match` is a condition of its own, read off the clause.
    if (node.type === "case_clause") {
      found.push(...operandsOf(node));
    }
    for (const child of children(node)) {
      visit(child);
    }
  };
  visit(fn);
  return found;
}

/** `a and not b` branches on `a` and on `b`, each on its own path. */
function conditionSubjects(condition: PyNode): PyNode[] {
  if (condition.type !== "boolean_operator") {
    return operandsOf(condition);
  }
  const left = field(condition, "left");
  const right = field(condition, "right");
  return [
    ...(left === null ? [] : conditionSubjects(left)),
    ...(right === null ? [] : conditionSubjects(right)),
  ];
}

function keysOf(nodes: readonly PyNode[], facts: Database): string[] {
  const keys = new Set<string>();
  for (const node of nodes) {
    const key = resolutionKeyOf(node, facts);
    if (key !== null) {
      keys.add(key);
    }
  }
  return [...keys];
}

/** Where each slot's value came from, as the entries a branch records. */
export function slotProvenance(
  slots: readonly EffectSlot[],
  context: SourceContext,
): RawProvenance[] {
  const found = keySources(
    slots.flatMap((one) => one.key ?? []),
    context,
  );
  return slots.map((one) => ({
    effect: one.effect,
    slot: one.slot,
    name: one.name,
    from: (one.key === null ? undefined : found.get(one.key)) ?? [],
  }));
}

/**
 * Asks where the values a file's request hooks handed back came from, as
 * one question, so each unit's own question finds them asked.
 */
export function askSourcesOfValues(
  values: readonly ValueOps[],
  facts: Database,
): void {
  askSourceQuestions(
    facts,
    [...new Set(values.flatMap((value) => valueKeyOf(value) ?? []))],
    "wantedSource",
  );
}

/** Where each value a request hook handed back came from, as one question. */
export function sourcesOfValues(context: SourceContext): SourcesOfValues {
  return (values) => {
    const keys = values.flatMap((value) => valueKeyOf(value) ?? []);
    const found = keySources(keys, context);
    return new Map(
      values.map((value) => {
        const key = valueKeyOf(value);
        return [value, key === null ? [] : (found.get(key) ?? [])];
      }),
    );
  };
}

/** Where each value came from, asked as one question. */
export function valueSources(
  values: readonly PyNode[],
  context: SourceContext,
  question: SourceQuestion = "wantedSource",
): NodeMap<ValueRef[]> {
  const spelling = spellingFor(context);
  const found = new NodeMap<ValueRef[]>();
  for (const [value, ends] of valueLeaves(values, context, question)) {
    found.set(value, sourceRefsOf(ends, spelling));
  }
  return found;
}

/** Where each value's walk ended, asked as one question. A value with no key is left out. */
function valueLeaves(
  values: readonly PyNode[],
  context: SourceContext,
  question: SourceQuestion,
): NodeMap<SourceLeaf[]> {
  const keys = new NodeMap<string>();
  for (const value of values) {
    const key = resolutionKeyOf(value, context.facts);
    if (key !== null) {
      keys.set(value, key);
    }
  }
  const leaves = sourcesOf(
    context.facts,
    [...new Set([...keys].map(([, key]) => key))],
    question,
  );
  const found = new NodeMap<SourceLeaf[]>();
  for (const [value, key] of keys) {
    found.set(value, leaves.get(key) ?? []);
  }
  return found;
}

/** Where the value at each key came from, asked as one question. */
function keySources(
  keys: readonly string[],
  context: SourceContext,
  question: SourceQuestion = "wantedSource",
): Map<string, ValueRef[]> {
  const asked = [...new Set(keys)];
  const leaves = sourcesOf(context.facts, asked, question);
  const spelling = spellingFor(context);
  return new Map(
    asked.map((key) => [key, sourceRefsOf(leaves.get(key) ?? [], spelling)]),
  );
}

function spellingFor(context: SourceContext): SourceSpelling<SourceLeaf> {
  const { facts } = context;
  const { definition } = stripDecorators(context.unit);
  const unitKey = resolutionKeyOf(definition, facts);
  const requestObjects = requestObjectsByDb.get(facts) ?? [];
  return {
    inputOf: (leaf) => inputOf(leaf, unitKey, requestObjects),
    literalAt: (key) => literalAt(key, definition, facts),
    textAt: (key) => nodeOfResolutionKey(key, facts)?.text ?? null,
  };
}

/**
 * A path off the unit's own parameter, or off an object a pack says the
 * library puts the request on. A parameter's key is the function's key,
 * a `#`, and the parameter's name.
 */
function inputOf(
  leaf: SourceLeaf,
  unitKey: string | null,
  requestObjects: readonly RequestObject[],
): ValueRef | null {
  const { end } = leaf;
  if (end.is === "parameter" && end.of === unitKey) {
    const name = leaf.key.slice(leaf.key.lastIndexOf("#") + 1);
    return { type: "input", inputRef: name, path: leaf.path };
  }
  if (end.is !== "import") {
    return null;
  }
  const isRequest = requestObjects.some(
    (one) => one.module === end.module && one.name === end.name,
  );
  return isRequest
    ? { type: "input", inputRef: end.name, path: leaf.path }
    : null;
}

/** The literal a written value is for any caller of the unit, or undefined when it is not one. */
function literalAt(
  key: string,
  unit: PyNode,
  facts: Database,
): string | number | boolean | null | undefined {
  const node = nodeOfResolutionKey(key, facts);
  if (node === null) {
    return undefined;
  }
  return writtenLiteralOf(evaluatedForUnit(node, unit, facts));
}
