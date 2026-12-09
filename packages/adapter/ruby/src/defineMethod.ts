/**
 * The methods a class defines under a name the source computes.
 *
 * `KEYS.each { |key| define_method(key) { ... } }` defines one method
 * per element of `KEYS`, and a class method called from a class body
 * such as `remotable_attachment :file` can call `define_method` for the
 * calling class too. Knowing the names lets a lookup for any other name
 * continue up the ancestry, and keeping each call's block or lambda body
 * lets the lookup follow it when the ancestry has a single match.
 *
 * The calls come in as `definesMethodFrom` facts, and the loops around
 * them as `elementOf` and `positionOf`. The shared value evaluator reads
 * each name once for each element of each loop, binding a class method's
 * parameters to the class-body call's arguments first. A name that
 * settles only in part becomes a pattern the whole name has to match.
 */

import {
  classBodyCalls,
  classMemberName,
  fileOfKey,
  type KeySpan,
  spanOfKey,
} from "@suss/resolution";
import { hole, literalOf, piecesOf, sequence } from "@suss/values";

import {
  BLOCK_TYPES,
  bodyStatements,
  field,
  LAMBDA_TYPE,
  readCallArgs,
} from "./ast.js";
import { BLOCK_WRAPPERS } from "./facts/languageWords.js";
import {
  RUBY_PROGRAM,
  resolveValues,
  settledFunction,
} from "./facts/resolve.js";
import { calleeKeyOf, nodeId } from "./facts/values.js";
import { nestingAt } from "./scope.js";
import { evaluatedValue, rubyNodeOfKey } from "./values/evaluator.js";
import { type LoopElement, loopElementsOf } from "./values/literals.js";

import type { Database } from "@suss/datalog";
import type { Value } from "@suss/values";
import type { RbNode } from "./parser.js";
import type { ParameterBindings } from "./values/evaluator.js";

/** The body a `define_method` call passes inline, with the file and class it is written in. */
export interface DynamicBody {
  readonly file: string;
  readonly node: RbNode;
  readonly enclosingQualifiedName: string | null;
}

/** One pattern a `define_method` call produced when its name settled only in part. */
export interface DynamicPattern {
  readonly pattern: RegExp;
  /** The inline block or lambda, or null when the call passes a value whose body can't be read. */
  readonly body: DynamicBody | null;
}

/** What the dynamic definitions in one class define. */
export interface DefinedNames {
  /** Every name a dynamic definition settled on. */
  readonly names: ReadonlySet<string>;
  /** The bodies defined under each exact name, with null where a call had no readable body. */
  readonly bodiesByName: ReadonlyMap<string, readonly (DynamicBody | null)[]>;
  /** One pattern per name that settled only in part. A name matching one may be defined by the class. */
  readonly patterns: readonly DynamicPattern[];
  /** Whether any definition's name settled on nothing at all. */
  readonly unreadable: boolean;
}

/** What each class defines dynamically, keyed by the class node's value fact key. */
export type DynamicNames = ReadonlyMap<string, DefinedNames>;

const NOTHING: DefinedNames = {
  names: new Set(),
  bodiesByName: new Map(),
  patterns: [],
  unreadable: false,
};

/** Whether the class may define `name` through a definition whose name did not fully settle. */
export function couldBeDefined(defined: DefinedNames, name: string): boolean {
  return (
    defined.unreadable ||
    defined.patterns.some(({ pattern }) => pattern.test(name))
  );
}

/** What a class defines dynamically, or an empty result for a class with no dynamic definitions. */
export function definedNamesOf(
  dynamic: DynamicNames | undefined,
  classKey: string,
): DefinedNames {
  return dynamic?.get(classKey) ?? NOTHING;
}

/**
 * Reads every dynamic definition in the run, both directly in class
 * bodies and inside class methods called from class bodies. Settled
 * names go into the facts as `declaresName`, so `wantedDeclaredName`
 * reports them next to `def` names. Call after the evaluator is bound.
 */
export function readDynamicNames(
  db: Database,
  rootsByFile: ReadonlyMap<string, RbNode>,
): DynamicNames {
  const byClass = new Map<string, DefinedNames>();
  const definitions = db.facts("definesMethodFrom");
  if (definitions.length === 0) {
    return byClass;
  }
  const loops = loopsByFile(db);
  const macroDefs = new Map<string, string[]>();

  for (const [owner, nameKey] of definitions) {
    const ownerKey = String(owner);
    const name = String(nameKey);
    if (db.lookup("func", 0, ownerKey).length > 0) {
      macroDefs.set(ownerKey, [...(macroDefs.get(ownerKey) ?? []), name]);
      continue;
    }

    const around = loopsAround(loops, ownerKey, name);
    byClass.set(
      ownerKey,
      foldReading(
        byClass.get(ownerKey) ?? NOTHING,
        readOne(db, rootsByFile, name, around),
      ),
    );
  }

  if (macroDefs.size > 0) {
    readMacroDefinitions(db, rootsByFile, loops, macroDefs, byClass);
  }

  for (const [classKey, reading] of byClass) {
    for (const name of reading.names) {
      db.add("declaresName", [classKey, name]);
    }
  }
  return byClass;
}

interface OneReading {
  readonly exact: readonly { name: string; body: DynamicBody | null }[];
  readonly patterns: readonly DynamicPattern[];
}

/** Adds one more call's result to what the calls read so far found. */
function foldReading(
  soFar: DefinedNames,
  reading: OneReading | null,
): DefinedNames {
  if (reading === null) {
    return { ...soFar, unreadable: true };
  }
  const names = new Set(soFar.names);
  const bodiesByName = new Map(soFar.bodiesByName);
  for (const { name, body } of reading.exact) {
    names.add(name);
    bodiesByName.set(name, [...(bodiesByName.get(name) ?? []), body]);
  }
  return {
    names,
    bodiesByName,
    patterns: [...soFar.patterns, ...reading.patterns],
    unreadable: soFar.unreadable,
  };
}

/**
 * What one `define_method` call defines: an exact name or pattern for
 * each turn of the loops around it, paired with the call's inline body.
 * Null when some turn gives neither a name nor a pattern.
 */
function readOne(
  db: Database,
  rootsByFile: ReadonlyMap<string, RbNode>,
  nameKey: string,
  loops: readonly LoopBlock[],
  baseBindings?: ReadonlyMap<string, Value>,
): OneReading | null {
  // A key with no node in the run is treated like an unreadable name.
  const node = rubyNodeOfKey(rootsByFile, nameKey);
  const body =
    node === null
      ? null
      : dynamicBodyOf(defineMethodCallOf(node), fileOfKey(nameKey));
  const exact: { name: string; body: DynamicBody | null }[] = [];
  const patterns: DynamicPattern[] = [];

  for (const turn of loopTurns(db, rootsByFile, loops, baseBindings)) {
    const merged = mergeBindings(baseBindings, turn);
    const value =
      node === null
        ? hole(nameKey)
        : evaluatedValue(node, db, merged.size === 0 ? undefined : merged);
    const name = literalOf(value);
    if (name !== null) {
      exact.push({ name, body });
      continue;
    }

    const pattern = patternOf(value);
    if (pattern === null) {
      return null;
    }

    patterns.push({ pattern, body });
  }
  return { exact, patterns };
}

function mergeBindings(
  base: ReadonlyMap<string, Value> | undefined,
  extra: ReadonlyMap<string, string>,
): Map<string, string | Value> {
  const merged = new Map<string, string | Value>();
  if (base !== undefined) {
    for (const [k, v] of base) {
      merged.set(k, v);
    }
  }
  for (const [k, v] of extra) {
    merged.set(k, v);
  }
  return merged;
}

/** The `define_method` call wrapping its name argument node. */
function defineMethodCallOf(node: RbNode): RbNode | null {
  let current: RbNode | null = node;
  while (current !== null) {
    if (
      current.type === "call" &&
      field(current, "method")?.text === "define_method"
    ) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

/**
 * The inline block or lambda body a `define_method` call passes, or null
 * when the call hands over a proc variable, `&block`, or `method(:name)`
 * whose body isn't written here.
 */
function dynamicBodyOf(call: RbNode | null, file: string): DynamicBody | null {
  if (call === null) {
    return null;
  }
  const block = field(call, "block");
  if (block !== null && BLOCK_TYPES.has(block.type)) {
    return {
      file,
      node: block,
      enclosingQualifiedName: nestingAt(block)[0] ?? null,
    };
  }

  const second = readCallArgs(field(call, "arguments")).positional[1];
  if (second !== undefined && second.type === LAMBDA_TYPE) {
    return {
      file,
      node: second,
      enclosingQualifiedName: nestingAt(second)[0] ?? null,
    };
  }

  if (
    second !== undefined &&
    second.type === "call" &&
    field(second, "receiver") === null &&
    BLOCK_WRAPPERS.has(field(second, "method")?.text ?? "")
  ) {
    const wrapped = field(second, "block");
    if (wrapped !== null && BLOCK_TYPES.has(wrapped.type)) {
      return {
        file,
        node: wrapped,
        enclosingQualifiedName: nestingAt(wrapped)[0] ?? null,
      };
    }
  }
  return null;
}

/**
 * Resolves class-body calls that invoke a class method containing
 * `define_method`, binds the call's arguments to that method's
 * parameters, and records the resulting methods on the calling class.
 */
function readMacroDefinitions(
  db: Database,
  rootsByFile: ReadonlyMap<string, RbNode>,
  loops: ReadonlyMap<string, readonly LoopBlock[]>,
  macroDefs: ReadonlyMap<string, readonly string[]>,
  byClass: Map<string, DefinedNames>,
): void {
  const macroNames = new Set<string>();
  const macroNodes = new Map<string, RbNode>();
  for (const methodKey of macroDefs.keys()) {
    const methodNode = rubyNodeOfKey(rootsByFile, methodKey);
    const name =
      methodNode === null ? undefined : field(methodNode, "name")?.text;
    if (methodNode !== null && name !== undefined) {
      macroNames.add(name);
      macroNodes.set(methodKey, methodNode);
    }
  }
  if (macroNames.size === 0) {
    return;
  }

  const classKeys = [
    ...new Set(
      db
        .facts("bodyCallAt")
        .map((row) => String(row[0]))
        .filter((key) => db.lookup("objectValue", 0, key).length > 0),
    ),
  ];
  const callsByClass = classBodyCalls(db, classKeys, RUBY_PROGRAM);

  interface MacroCallSite {
    readonly classKey: string;
    readonly callKey: string;
    readonly callNode: RbNode;
    readonly methodName: string;
    readonly calleeKey: string | null;
  }
  const candidates: MacroCallSite[] = [];
  for (const [classKey, callKeys] of callsByClass) {
    for (const callKey of callKeys) {
      const callNode = rubyNodeOfKey(rootsByFile, callKey);
      if (callNode === null) {
        continue;
      }
      const methodName = receiverlessCallName(callNode);
      if (methodName === null || !macroNames.has(methodName)) {
        continue;
      }
      candidates.push({
        classKey,
        callKey,
        callNode,
        methodName,
        calleeKey: calleeKeyOf(fileOfKey(callKey), callNode, null),
      });
    }
  }
  if (candidates.length === 0) {
    return;
  }

  const calleeKeys = candidates
    .map((c) => c.calleeKey)
    .filter((k): k is string => k !== null);
  resolveValues(db, calleeKeys);

  let ancestryGraph: AncestryGraph | null = null;
  const graph = (): AncestryGraph => {
    if (ancestryGraph === null) {
      ancestryGraph = buildAncestryGraph(db);
    }
    return ancestryGraph;
  };

  const applyCall = (
    targetClassKey: string,
    callClassKey: string,
    callKey: string,
    callNode: RbNode,
    methodKey: string,
  ): void => {
    const methodNode = macroNodes.get(methodKey);
    const nameKeys = macroDefs.get(methodKey);
    if (methodNode === undefined || nameKeys === undefined) {
      return;
    }
    const outerLoops = loopsAround(loops, callClassKey, callKey);
    for (const outerTurn of loopTurns(db, rootsByFile, outerLoops)) {
      const paramBindings = bindCallArguments(
        callNode,
        methodNode,
        db,
        outerTurn,
      );
      for (const nameKey of nameKeys) {
        const innerLoops = loopsAround(loops, methodKey, nameKey);
        byClass.set(
          targetClassKey,
          foldReading(
            byClass.get(targetClassKey) ?? NOTHING,
            readOne(db, rootsByFile, nameKey, innerLoops, paramBindings),
          ),
        );
      }
    }
  };

  for (const candidate of candidates) {
    const direct =
      candidate.calleeKey === null
        ? null
        : settledFunction(db, candidate.calleeKey);
    if (direct !== null && macroDefs.has(direct)) {
      applyCall(
        candidate.classKey,
        candidate.classKey,
        candidate.callKey,
        candidate.callNode,
        direct,
      );
      continue;
    }

    // A concern's `included do` can call a class method supplied by another
    // concern the target class also includes.
    const ownerNode = rubyNodeOfKey(rootsByFile, candidate.classKey);
    if (ownerNode?.type !== "module") {
      continue;
    }
    for (const includer of includersOf(graph(), candidate.classKey)) {
      const includerNode = rubyNodeOfKey(rootsByFile, includer);
      if (includerNode?.type !== "class") {
        continue;
      }
      const methodKey = findClassMethodIn(
        db,
        graph(),
        includer,
        candidate.methodName,
      );
      if (methodKey !== null && macroDefs.has(methodKey)) {
        applyCall(
          includer,
          candidate.classKey,
          candidate.callKey,
          candidate.callNode,
          methodKey,
        );
      }
    }
  }
}

/** The method name of a receiverless or `self.` class-body call, or null for any other node. */
function receiverlessCallName(node: RbNode): string | null {
  if (node.type === "identifier") {
    return node.text;
  }
  if (node.type !== "call") {
    return null;
  }
  const receiver = field(node, "receiver");
  if (receiver !== null && receiver.type !== "self") {
    return null;
  }
  return field(node, "method")?.text ?? null;
}

/** Forward and reverse inheritance edges built directly from class facts for concern macro lookup. */
interface AncestryGraph {
  readonly parents: ReadonlyMap<string, readonly string[]>;
  readonly children: ReadonlyMap<string, readonly string[]>;
  readonly reopenings: ReadonlyMap<string, readonly string[]>;
}

function buildAncestryGraph(db: Database): AncestryGraph {
  const parents = new Map<string, string[]>();
  const childrenMap = new Map<string, string[]>();
  const byName = new Map<string, string[]>();
  const nameOf = new Map<string, string>();

  for (const [key, name] of db.facts("rbConstantName")) {
    const k = String(key);
    const n = String(name);
    nameOf.set(k, n);
    byName.set(n, [...(byName.get(n) ?? []), k]);
  }
  const reopenings = new Map<string, readonly string[]>();
  for (const [key, name] of nameOf) {
    reopenings.set(key, byName.get(name) ?? [key]);
  }

  const addEdge = (child: string, refKey: string): void => {
    for (const row of db.lookup("binds", 0, refKey)) {
      const target = String(row[1]);
      parents.set(child, [...(parents.get(child) ?? []), target]);
      childrenMap.set(target, [...(childrenMap.get(target) ?? []), child]);
    }
  };
  for (const [child, ref] of db.facts("extends")) {
    addEdge(String(child), String(ref));
  }
  for (const [child, ref] of db.facts("prepends")) {
    addEdge(String(child), String(ref));
  }
  return { parents, children: childrenMap, reopenings };
}

function includersOf(graph: AncestryGraph, moduleKey: string): string[] {
  const seen = new Set<string>([moduleKey]);
  const queue = [moduleKey];
  const result: string[] = [];
  for (
    let current = queue.shift();
    current !== undefined;
    current = queue.shift()
  ) {
    for (const sibling of graph.reopenings.get(current) ?? [current]) {
      for (const child of graph.children.get(sibling) ?? []) {
        if (!seen.has(child)) {
          seen.add(child);
          result.push(child);
          queue.push(child);
        }
      }
    }
  }
  return result;
}

function findClassMethodIn(
  db: Database,
  graph: AncestryGraph,
  classKey: string,
  methodName: string,
): string | null {
  const spelled = classMemberName(methodName);
  const seen = new Set<string>();
  const queue = [classKey];
  const found = new Set<string>();
  for (
    let current = queue.shift();
    current !== undefined;
    current = queue.shift()
  ) {
    if (seen.has(current)) {
      continue;
    }
    seen.add(current);
    for (const sibling of graph.reopenings.get(current) ?? [current]) {
      for (const row of db.lookup("holdsProperty", 0, sibling)) {
        if (String(row[1]) === spelled) {
          found.add(String(row[2]));
        }
      }
      for (const parent of graph.parents.get(sibling) ?? []) {
        if (!seen.has(parent)) {
          queue.push(parent);
        }
      }
    }
  }
  const [only] = found;
  return found.size === 1 && only !== undefined ? only : null;
}

/**
 * Binds `methodNode`'s parameters to the evaluated arguments of `callNode`,
 * evaluating defaults for omitted optional or keyword parameters. Parameters
 * whose arguments can't be placed stay unbound so the evaluator treats them
 * as holes and `patternOf` falls back to a pattern.
 */
function bindCallArguments(
  callNode: RbNode,
  methodNode: RbNode,
  db: Database,
  outerBindings: ReadonlyMap<string, string>,
): Map<string, Value> {
  const bindings = new Map<string, Value>();
  const paramsNode = field(methodNode, "parameters");
  if (paramsNode === null) {
    return bindings;
  }
  const argList =
    callNode.type === "call" ? field(callNode, "arguments") : null;
  const { positional, keyword } = readCallArgs(argList);
  const hasHashSplat = positional.some(
    (arg) => arg.type === "hash_splat_argument",
  );
  const plainPositional = positional.filter(
    (arg) =>
      arg.type !== "hash_splat_argument" && arg.type !== "block_argument",
  );
  const outer = outerBindings.size === 0 ? undefined : outerBindings;

  let posIndex = 0;
  let sawSplat = false;
  for (const param of bodyStatements(paramsNode)) {
    if (param.type === "identifier") {
      const arg = sawSplat ? undefined : plainPositional[posIndex];
      posIndex += 1;
      if (arg === undefined || arg.type === "splat_argument") {
        sawSplat = true;
        continue;
      }
      bindings.set(param.text, evaluatedValue(arg, db, outer));
      continue;
    }

    if (param.type === "optional_parameter") {
      const name = field(param, "name")?.text;
      const fallback = field(param, "value");
      const arg = sawSplat ? undefined : plainPositional[posIndex];
      posIndex += 1;
      if (arg?.type === "splat_argument") {
        sawSplat = true;
        continue;
      }
      if (name === undefined) {
        continue;
      }
      if (arg !== undefined) {
        bindings.set(name, evaluatedValue(arg, db, outer));
      } else if (!sawSplat && fallback !== null) {
        bindings.set(name, evaluatedValue(fallback, db, bindings));
      }
      continue;
    }

    if (param.type === "splat_parameter") {
      const name = field(param, "name")?.text;
      const rest = sawSplat ? [] : plainPositional.slice(posIndex);
      sawSplat = true;
      if (
        name !== undefined &&
        !rest.some((arg) => arg.type === "splat_argument")
      ) {
        bindings.set(
          name,
          sequence(rest.map((arg) => evaluatedValue(arg, db, outer))),
        );
      }
      continue;
    }

    if (param.type === "keyword_parameter") {
      const name = field(param, "name")?.text;
      const fallback = field(param, "value");
      if (name === undefined) {
        continue;
      }
      const passed = keyword[name];
      if (passed !== undefined) {
        bindings.set(name, evaluatedValue(passed, db, outer));
      } else if (!hasHashSplat && fallback !== null) {
        bindings.set(name, evaluatedValue(fallback, db, bindings));
      }
    }
  }
  return bindings;
}

/**
 * The pattern a partly read name matches: its literal parts in order,
 * with anything at all where a part went unread. Null when no part was
 * read, since such a pattern would match every name.
 */
function patternOf(value: Value): RegExp | null {
  const pieces = piecesOf(value);
  let source = "^";
  let readSomething = false;
  for (const piece of pieces) {
    if (piece.kind === "hole") {
      source += "[\\s\\S]*";
      continue;
    }
    const options = piece.options.filter((option) => option.length > 0);
    if (options.length === 0) {
      continue;
    }
    readSomething = true;
    source += `(?:${options.map(escapeForPattern).join("|")})`;
  }
  return readSomething ? new RegExp(`${source}$`) : null;
}

function escapeForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One set of block variable bindings per turn of the loops the name is
 * written inside. A loop whose elements cannot be listed adds no turns,
 * so a name taken from its variables stays unread.
 */
function loopTurns(
  db: Database,
  rootsByFile: ReadonlyMap<string, RbNode>,
  loops: readonly LoopBlock[],
  baseBindings?: ParameterBindings,
): Map<string, string>[] {
  let turns: Array<Map<string, string>> = [new Map()];
  for (const loop of loops) {
    const bindings = bindingsOf(db, rootsByFile, loop, baseBindings);
    if (bindings === null) {
      continue;
    }
    turns = turns.flatMap((base) =>
      bindings.map((binding) => new Map([...base, ...binding])),
    );
  }
  return turns;
}

/**
 * What each of a loop block's variables is given on each turn, one map
 * per element. A variable that some element gives no literal is left out
 * of every turn, and a loop with no variable left is null.
 */
function bindingsOf(
  db: Database,
  rootsByFile: ReadonlyMap<string, RbNode>,
  loop: LoopBlock,
  baseBindings?: ParameterBindings,
): Map<string, string>[] | null {
  const node = collectionNode(rootsByFile, loop);
  const elements =
    node === null ? null : loopElementsOf(node, db, baseBindings);
  if (elements === null) {
    return null;
  }
  const bound = [...loop.variables].flatMap(([name, takes]) => {
    const values = elements.map((element, position) =>
      GIVEN[takes.kind](element, position, takes),
    );
    return values.every((value) => value !== null)
      ? [{ name, values: values as string[] }]
      : [];
  });
  if (bound.length === 0) {
    return null;
  }
  return elements.map(
    (_, position) =>
      new Map(bound.map(({ name, values }) => [name, values[position] ?? ""])),
  );
}

/** What a block variable is given each time round: the element, one part of it, or its position. */
type Takes =
  | { readonly kind: "element" }
  | { readonly kind: "part"; readonly part: number }
  | { readonly kind: "position" };

/** The literal one element gives a variable, by what the variable takes, or null when it gives none. */
const GIVEN: Record<
  Takes["kind"],
  (element: LoopElement, position: number, takes: Takes) => string | null
> = {
  element: (element) => literalOf(element.whole),
  part: (element, _, takes) => {
    const part = takes.kind === "part" ? element.parts[takes.part] : undefined;
    return part === undefined ? null : literalOf(part);
  },
  position: (_, position) => String(position),
};

/**
 * The syntax of the collection a loop block runs over, for the evaluator
 * to read. A name's key has no node of its own, so a name is read where
 * the call the block is passed to writes it.
 */
function collectionNode(
  rootsByFile: ReadonlyMap<string, RbNode>,
  loop: LoopBlock,
): RbNode | null {
  const written = rubyNodeOfKey(rootsByFile, loop.over);
  if (written !== null) {
    return written;
  }
  const call = rubyNodeOfKey(rootsByFile, loop.block.key)?.parent ?? null;
  return call === null ? null : field(call, "receiver");
}

/** A loop block, with where it is written, what it runs over and what each of its variables is given. */
interface LoopBlock {
  readonly block: KeySpan & { readonly key: string };
  /** The key of the collection the block runs over. */
  readonly over: string;
  readonly variables: Map<string, Takes>;
}

/**
 * The block and the name a block variable's key is made of. The adapter
 * keys a block's variable on the block, then `#`, then the name, the way
 * it keys a read of it. Null for any other key.
 */
function blockVariableOf(
  key: string,
): { block: KeySpan & { key: string }; name: string } | null {
  const at = key.lastIndexOf("#");
  const span = at < 0 ? null : spanOfKey(key.slice(0, at));
  return span === null
    ? null
    : { block: { ...span, key: key.slice(0, at) }, name: key.slice(at + 1) };
}

/** Every loop block in the run that elementOf or elementPartOf states, by the file it is in. */
function loopsByFile(db: Database): Map<string, LoopBlock[]> {
  const blocks = new Map<string, LoopBlock>();
  const note = (key: unknown, over: unknown, takes: Takes): void => {
    const variable = blockVariableOf(String(key));
    if (variable === null) {
      return;
    }
    const known = blocks.get(variable.block.key);
    const loop = known ?? {
      block: variable.block,
      over: String(over),
      variables: new Map(),
    };
    loop.variables.set(variable.name, takes);
    blocks.set(variable.block.key, loop);
  };
  for (const [element, over] of db.facts("elementOf")) {
    note(element, over, { kind: "element" });
  }
  for (const [element, over, part] of db.facts("elementPartOf")) {
    note(element, over, { kind: "part", part: Number(part) });
  }
  // A position belongs to the block of the variable it is tied to.
  for (const [position, element] of db.facts("positionOf")) {
    const block = blockVariableOf(String(element))?.block.key;
    if (block !== undefined && blocks.has(block)) {
      note(position, blocks.get(block)?.over, { kind: "position" });
    }
  }
  const byFile = new Map<string, LoopBlock[]>();
  for (const loop of blocks.values()) {
    byFile.set(loop.block.file, [...(byFile.get(loop.block.file) ?? []), loop]);
  }
  return byFile;
}

/**
 * The loops an owner (class body or class method) writes around a key,
 * outermost first: each block inside the owner whose span covers the key's.
 */
function loopsAround(
  loops: ReadonlyMap<string, readonly LoopBlock[]>,
  ownerKey: string,
  targetKey: string,
): LoopBlock[] {
  const owner = spanOfKey(ownerKey);
  const target = spanOfKey(targetKey);
  if (owner === null || target === null) {
    return [];
  }
  return (loops.get(target.file) ?? [])
    .filter(
      ({ block }) =>
        owner.start <= block.start &&
        block.end <= owner.end &&
        block.start <= target.start &&
        target.end <= block.end,
    )
    .sort((a, b) => a.block.start - b.block.start);
}

/** The cache description key of one dynamic body. */
export function describeDynamicBody(body: DynamicBody | null): string {
  return body === null ? "none" : nodeId(body.file, body.node);
}
