/**
 * What a name written more than once has at each place that reads it.
 *
 * The caller says which names a file writes and where. The file is walked
 * once for all of them. A read the walk doesn't get to, such as one after
 * a `return`, isn't known here, and neither is a name that a class body
 * or a comprehension has for itself. The caller gives those the key of
 * the whole name, which has every value the name may take.
 */

import {
  keyOfWrite,
  type Language,
  mentionsOf,
  type NamedFunction,
  type NamePoints,
  NameValues,
  pointsOf,
  statementsOf,
  type WrittenPoint,
} from "@suss/resolution";

import {
  children,
  FUNCTION_TYPES,
  field,
  isBesideItsBody,
  isFunction,
  parameterIdentifier,
} from "../ast.js";
import {
  flowOf,
  nameOfLambda,
  nameThatRuns,
  WORDS_THAT_LEAVE,
  writesTo,
} from "./nameFlow.js";

import type { Database } from "@suss/datalog";
import type { Flow } from "@suss/resolution";
import type { PyNode } from "../parser.js";

/** One write to a name in a scope, before its value is keyed. */
export interface RawWrite {
  /** The expression written, or null when the write states no value of its own. */
  value: PyNode | null;
  /** A value the source never writes out, such as the argument a parameter receives. */
  given: string | null;
  /** The node whose position orders this write among the scope's others. */
  at: PyNode;
  /** The name in the source that gets the value. */
  target: PyNode;
  /** Whether the write is a direct statement of the scope's own statement list. */
  direct: boolean;
  /** The call a `with` opened, when this write is the `as` target of one. */
  entered?: PyNode;
  /** The list an unpacked target takes one entry of, and which entry the name gets. */
  taken?: { list: PyNode; entry: number };
}

/** A name with the function or module it belongs to, and the places that write it. */
export interface WrittenName {
  /** The key the facts give the name. */
  readonly key: string;
  readonly name: string;
  /** The function it is a local of, or null for the module's. */
  readonly owner: PyNode | null;
  /** The name in the parameter list, when the name starts as what a caller passes. */
  readonly parameter: PyNode | null;
  /** The writes after that, without the ones a comprehension makes. */
  readonly writes: readonly RawWrite[];
  /** Whether a comprehension in the same scope has a variable of this name, which the facts give the same key. */
  readonly isInComprehension: boolean;
}

/** What the caller knows about the names of a file. */
export interface NamesOfFile {
  readonly path: string;
  /** Every function and lambda, and every import statement. */
  readonly functions: readonly PyNode[];
  readonly imports: readonly PyNode[];
  readonly written: readonly WrittenName[];
  /** The key of the name a node refers to, by the scopes around it. */
  readonly keyOfName: (name: PyNode) => string;
  readonly keyOfNode: (node: PyNode) => string;
  /** The names a class body gives a value. */
  readonly boundInClass: (cls: PyNode) => ReadonlySet<string>;
}

/** The names of a file that have a different value in different places. */
export interface RewrittenNames {
  /** By the name's key. */
  readonly names: ReadonlyMap<string, WrittenName>;
  /** The text of each of them, to rule another identifier out early. */
  readonly texts: ReadonlySet<string>;
  readonly points: NamePoints;
  /** The key of the name behind each read, by the read's key. */
  readonly nameOfRead: ReadonlyMap<string, string>;
}

/** Walks a file with names it writes more than once, or gives null for a file without any. */
export function rewrittenNamesIn(
  root: PyNode,
  file: NamesOfFile,
): RewrittenNames | null {
  const several = file.written.filter(needsTheWalk);
  const imported = several.length === 0 ? null : importedNamesIn(file.imports);
  const names = new Map(
    several
      .filter((one) => imported?.has(one.name) !== true)
      .map((one) => [one.key, one]),
  );
  if (names.size === 0) {
    return null;
  }
  const texts = new Set([...names.values()].map((one) => one.name));
  const nameOfRead = new Map<string, string>();
  const language = languageOf(root, names, texts, file);
  const statements = statementsOf(children(root), {
    ...language,
    nameAt: (node, use) => {
      const key = language.nameAt(node, use);
      if (key !== null && use === "read") {
        nameOfRead.set(file.keyOfNode(node), key);
      }
      return key;
    },
  });
  const points = pointsOf(statements, `${file.path}:join`);
  return { names, texts, points, nameOfRead };
}

/** How the caller keys and describes what a write gives. */
export interface ValuesOfFile extends Pick<NamesOfFile, "keyOfNode"> {
  readonly keyOfValue: (value: PyNode) => string;
  /** The text of a value built where it is written, or null for any other. */
  readonly constructionOf: (value: PyNode) => string | null;
  /** The key of the argument that a name takes out of `*args`, or null for any other write. */
  readonly keyTakenBy: (write: RawWrite) => string | null;
}

/** States what each read of the names has, under the read's own key. */
export function stateRewrittenReads(
  db: Database,
  { names, points, nameOfRead }: RewrittenNames,
  file: ValuesOfFile,
): void {
  const given = new Map<string, Given>();
  for (const { key, parameter, writes } of names.values()) {
    if (parameter !== null) {
      given.set(file.keyOfNode(parameter), { of: "caller", key });
    }
    for (const write of writes) {
      const taken = file.keyTakenBy(write);
      given.set(
        file.keyOfNode(write.target),
        taken === null
          ? { of: "write", write }
          : { of: "argument", key: taken },
      );
      if (write.entered !== undefined) {
        const opened = keyOfWrite(file.keyOfNode(write.target));
        db.add("entersAs", [opened, file.keyOfValue(write.entered)]);
      }
    }
  }
  const values = new NameValues(points, {
    describe: (point) => describeGiven(given.get(point), file),
    valueOf: (point) => keyOfGiven(point, given.get(point), file),
  });
  for (const read of points.reads.keys()) {
    values.stateRead(db, read, read);
    db.add("readsName", [read, nameOfRead.get(read) as string]);
  }
}

type Given =
  | { readonly of: "caller" | "argument"; readonly key: string }
  | { readonly of: "write"; readonly write: RawWrite };

function describeGiven(
  given: Given | undefined,
  { constructionOf }: ValuesOfFile,
): WrittenPoint {
  const plain = { isStated: true, placeholder: false, construction: null };
  if (given === undefined) {
    return { ...plain, isStated: false };
  }
  if (given.of !== "write") {
    return { ...plain, isPassed: true };
  }
  if (given.write.entered !== undefined) {
    return plain;
  }
  const { value, at } = given.write;
  return value === null
    ? { ...plain, isStated: false, hasFacts: at.type === "for_statement" }
    : {
        ...plain,
        placeholder: value.type === "none",
        construction: constructionOf(value),
      };
}

/** A name a `with` opened is keyed by its write, since only a pack knows what the object gives. */
function keyOfGiven(
  point: string,
  given: Given | undefined,
  { keyOfValue }: ValuesOfFile,
): string {
  if (given !== undefined && given.of !== "write") {
    return given.key;
  }
  const value = given?.write.value ?? null;
  return value === null ? keyOfWrite(point) : keyOfValue(value);
}

/** Whether the facts under the name's one key mix values that different reads have. */
function needsTheWalk(one: WrittenName): boolean {
  const own = one.writes.length + (one.parameter === null ? 0 : 1);
  return own > 1 || (own === 1 && one.isInComprehension);
}

/**
 * The names a file imports, in a function or not. An import gives a name a
 * value without a write the caller lists, so such a name isn't walked.
 */
function importedNamesIn(imports: readonly PyNode[]): ReadonlySet<string> {
  return new Set(
    imports
      .flatMap((one) => one.descendantsOfType("identifier"))
      .map((one) => one.text),
  );
}

function languageOf(
  root: PyNode,
  names: ReadonlyMap<string, WrittenName>,
  texts: ReadonlySet<string>,
  { functions, keyOfName, keyOfNode, boundInClass }: NamesOfFile,
): Language<PyNode> {
  const madeIn = new Map<string, ReadonlySet<number>>();
  for (const { key, owner } of names.values()) {
    madeIn.set(key, around(owner));
  }
  const { inPart, inFunction, callable } = mentionsOf({
    source: root.tree.source,
    names: [...names.values()].map(({ name, owner }) => ({
      text: name,
      owner: owner === null ? null : spanOf(owner),
    })),
    functions: functions.flatMap(calledByName),
    leaving: WORDS_THAT_LEAVE,
  });
  return {
    flowOf: (node) =>
      isFunction(node) ? withParameters(node, flowOf(node)) : flowOf(node),
    childrenOf: children,
    nameAt: (node) => {
      if (
        node.type !== "identifier" ||
        !texts.has(node.text) ||
        isBoundOnTheWay(node, boundInClass)
      ) {
        return null;
      }
      const key = keyOfName(node);
      return names.has(key) ? key : null;
    },
    keyOf: keyOfNode,
    startsNew: (name, inside) => madeIn.get(name)?.has(inside.id) ?? false,
    functionNamed: (node) => (callable.has(node.text) ? node.text : null),
    matters: (node) =>
      (isFunction(node) ? inFunction : inPart)(node.startIndex, node.endIndex),
  };
}

const spanOf = ({ startIndex, endIndex }: PyNode) => ({
  start: startIndex,
  end: endIndex,
});

function calledByName(fn: PyNode): NamedFunction[] {
  const name = fn.type === "lambda" ? nameOfLambda(fn) : nameThatRuns(fn);
  return name === null ? [] : [{ name: name.text, ...spanOf(fn) }];
}

/** A parameter has what the caller passes when the body starts. */
function withParameters(
  fn: PyNode,
  flow: Flow<PyNode> | undefined,
): Flow<PyNode> | undefined {
  const parameters = field(fn, "parameters");
  if (parameters === null || flow?.does !== "later") {
    return flow;
  }
  const given = children(parameters).flatMap((one) =>
    writesTo(parameterIdentifier(one)),
  );
  return { ...flow, body: [...given, ...flow.body] };
}

/** The ids of a function and of everything around it, each of which makes new locals when it runs again. */
function around(owner: PyNode | null): ReadonlySet<number> {
  const found = new Set<number>();
  for (let at = owner; at !== null; at = at.parent) {
    found.add(at.id);
  }
  return found;
}

const COMPREHENSIONS: ReadonlySet<string> = new Set([
  "list_comprehension",
  "set_comprehension",
  "dictionary_comprehension",
  "generator_expression",
]);

/** Whether a comprehension or a class body between a name and the function around it has the name for itself. */
function isBoundOnTheWay(
  name: PyNode,
  boundInClass: NamesOfFile["boundInClass"],
): boolean {
  let child = name;
  for (let at = name.parent; at !== null; at = at.parent) {
    if (FUNCTION_TYPES.has(at.type) && !isBesideItsBody(name, at)) {
      return false;
    }
    if (COMPREHENSIONS.has(at.type) && bindsForItself(at, name)) {
      return true;
    }
    if (
      at.type === "class_definition" &&
      child.id === field(at, "body")?.id &&
      boundInClass(at).has(name.text)
    ) {
      return true;
    }
    child = at;
  }
  return false;
}

/** Whether a comprehension gives this name its elements. The first collection is read outside it. */
function bindsForItself(comprehension: PyNode, name: PyNode): boolean {
  const clauses = children(comprehension).filter(
    (one) => one.type === "for_in_clause",
  );
  const [first] = clauses;
  const collection = first === undefined ? null : field(first, "right");
  if (
    collection !== null &&
    collection.startIndex <= name.startIndex &&
    name.endIndex <= collection.endIndex
  ) {
    return false;
  }
  return clauses.some((clause) =>
    (field(clause, "left")?.descendantsOfType("identifier") ?? []).some(
      (one) => one.text === name.text,
    ),
  );
}
