/**
 * What this adapter hands the ops in `@suss/recognize/ops`, so a pack
 * declared with `@suss/recognize` runs over Rust the way it runs over
 * the other languages. Rust states every fact before discovery, so
 * nothing is read on demand.
 *
 * A name is read at its own node, which the evaluator follows, so most
 * members look the node up and evaluate it. `bindRustProject` runs once
 * per database before a fact source reads it. It also states what the
 * language says about its own smart pointers, so an `Arc<Client>` is
 * read as the client. DESIGN.md lists the members Rust leaves to the
 * ops' own reading.
 */

import { referenceName } from "@suss/behavioral-ir";
import { readFromConstant } from "@suss/extractor";
import {
  anchorCallKeysOf,
  calleeKeyOf,
  codecCalled,
  codedBy,
  isTypedAs,
  isTypedFrom,
  literalParts,
  nameOriginsOf,
  receiverKeyOf,
  settledArg,
  typeKeysOf,
  valuesComingTo,
  withBindings,
} from "@suss/recognize/ops";
import {
  addPackWords,
  allocationSitesOf,
  answersFromTestsLeftOut,
  askResolution,
  askResolutionUnder,
  callerQuestions,
  givenBackFunction,
  noteKeyRead,
  resolvedFunctions,
  spanOfKey,
  writtenValueOf,
  writtenValuesOf,
  writtenValueUnder,
} from "@suss/resolution";
import {
  fieldReadingOf,
  literalOf as literalOfValue,
  requestUrlOf,
  scalarOf,
  UNREAD_FIELD,
} from "@suss/values";

import { fileLine, fileTreeOf, nodeKey, peeledValue } from "./facts/keys.js";
import { LITERAL_TYPES, literalValue } from "./facts/literals.js";
import { selfTypeOf, typeNameNode } from "./facts/names.js";
import {
  inTestOnlyItem,
  isNoneVariant,
  isWrappingVariant,
  valuesIn,
} from "./facts/values.js";
import { macroPathOf } from "./macros/forms.js";
import { readJson } from "./macros/json.js";
import { reparse, takenBetween } from "./macros/reparse.js";
import { tokensIn } from "./macros/tokens.js";
import { serdeShapes, shapeOfType } from "./serde.js";
import { bindRustEvaluator, evaluatedValue } from "./values/evaluator.js";
import { nodeSpanning } from "./values/macros.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { EffectArg, FactSource, ValueForm } from "@suss/extractor";
import type { Codec } from "@suss/recognize/ops";
import type { PackWords } from "@suss/resolution";
import type { Row, Value } from "@suss/values";
import type { RustFacts } from "./facts/modules.js";
import type { RustParsedFile } from "./facts/names.js";
import type { JsonValue } from "./macros/json.js";
import type { RustNode, RustTree } from "./parser.js";

/** A fact source with the run's whole database, which the rules this adapter asks read. */
export type RustFactSource = FactSource & {
  readonly db: Database;
  /**
   * The struct, enum or trait a written type refers to, found through
   * the file's imports, or null for a type the run can't see.
   */
  itemOfType(type: RustNode): RustNode | null;
  /** The one type the value at the key is declared as, as written, `Vec<Order>` included, or null. */
  declaredTypeOf(key: string): RustNode | null;
  /** The key of a node of the project's files, or null for a node of any other tree. */
  keyOf(node: RustNode): string | null;
  /** The JSON serde writes for a value of a written type, or reads into one. */
  jsonShapeOf(type: RustNode, direction?: ShapeDirection): TypeShape;
};

/** What the run's packs say their libraries' calls give back. */
export interface RustPackWords extends PackWords {
  /** The position in the returned tuple of what a method is called on, by the method's name. */
  readonly receiverInTuple?: Readonly<Record<string, number>>;
}

type ShapeDirection = "serialized" | "deserialized";

/** The parsed files and the facts stated about them. */
export interface RustBoundProject {
  readonly files: readonly RustParsedFile[];
  readonly facts: RustFacts;
  /** What the run's packs say their libraries' calls give back, as `rustPackWords` collects it. */
  readonly words?: RustPackWords;
  /** What the value engine reads the packs' libraries' calls as, as `rustPackRows` collects it. */
  readonly rows?: readonly Row[];
}

interface BoundProject {
  readonly roots: ReadonlyMap<string, RustNode>;
  readonly fileByTree: ReadonlyMap<RustTree, string>;
  readonly tests: ReadonlySet<string>;
  readonly implBlocks: RustFacts["implBlocks"];
}

const projects = new WeakMap<Database, BoundProject>();
const sources = new WeakMap<Database, RustFactSource>();

/**
 * The standard library's types that a value is used through as if it
 * were not inside them, each by the module its `new` is read off.
 */
const TRANSPARENT_BOXES: readonly string[] = [
  "std::sync::Arc",
  "std::rc::Rc",
  "std::boxed::Box",
  "std::sync::Mutex",
  "std::sync::RwLock",
  "std::cell::RefCell",
  "std::cell::Cell",
];

/** `Arc::clone(&x)` gives x, as `x.clone()` does. */
const CLONES: readonly string[] = [
  "std::sync::Arc",
  "std::rc::Rc",
  "std::clone::Clone",
];

/**
 * The standard library's methods that hand back what they are called on:
 * a copy, a borrow, the value behind a lock, and for a `Result` or an
 * `Option` one with the same value inside. A library's, such as anyhow's
 * `context`, are its pack's to declare.
 */
const RETURNS_RECEIVER: readonly string[] = [
  "clone",
  "cloned",
  "to_owned",
  "as_ref",
  "as_mut",
  "as_deref",
  "borrow",
  "borrow_mut",
  "lock",
  "map_err",
  "ok",
  "ok_or",
  "ok_or_else",
];

function boundOver(project: RustBoundProject): BoundProject {
  const roots = new Map<string, RustNode>();
  const fileByTree = new Map<RustTree, string>();
  const tests = new Set<string>();
  for (const file of project.files) {
    roots.set(file.path, file.root);
    fileByTree.set(file.root.tree, file.path);
    if (file.testCode !== null) {
      tests.add(file.path);
    }
  }
  return { roots, fileByTree, tests, implBlocks: project.facts.implBlocks };
}

/**
 * Registers the parsed project with the database, for the value engine
 * and for every fact source over it, and states what the standard
 * library's calls and the packs' give back. A later call replaces the
 * earlier project and forgets what was evaluated.
 */
export function bindRustProject(db: Database, project: RustBoundProject): void {
  bindRustEvaluator(db, project);
  projects.set(db, boundOver(project));
  sources.delete(db);
  importThroughPaths(db);
  typeReceivers(db, project.facts.implBlocks);
  const words = project.words ?? {};
  const returning = [...RETURNS_RECEIVER, ...(words.returnsReceiver ?? [])];
  const own = ownMethodNames(db, project.facts.implBlocks);
  receiversInTuples(
    db,
    Object.entries(words.receiverInTuple ?? {}).filter(
      ([name]) => !own.has(name),
    ),
  );
  addPackWords(db, { ...words, returnsReceiver: [] });
  addPackWords(db, {
    returnsReceiver: returning.filter((name) => !own.has(name)),
    unwrapsByName: [
      ...TRANSPARENT_BOXES.map((module) => ({
        module,
        name: "new",
        argument: 0,
      })),
      ...CLONES.map((module) => ({ module, name: "clone", argument: 0 })),
    ],
  });
  // Every fact that needs no question is stated above here. A key asked
  // about before a fact arrives keeps its first answer, so a fact stated
  // for the whole project goes above this line.
  receiversReturned(
    db,
    returning.filter((name) => own.has(name)),
  );
}

/** The traits whose methods hand back a copy or a borrow of the receiver, whichever type implements them. */
const COPYING_TRAITS: ReadonlySet<string> = new Set([
  "AsMut",
  "AsRef",
  "Borrow",
  "BorrowMut",
  "Clone",
  "ToOwned",
]);

/** The names of the methods the project's impl blocks write, less the ones a copying trait asks for. */
function ownMethodNames(
  db: Database,
  implBlocks: RustFacts["implBlocks"],
): ReadonlySet<string> {
  const blocks = [...implBlocks.values()]
    .flat()
    .map((key) => rustNodeAt(db, key));
  return new Set(
    blocks
      .filter(
        (block) =>
          !COPYING_TRAITS.has(
            typeNameNode(block?.childForFieldName("trait") ?? null)?.text ?? "",
          ),
      )
      .flatMap((block) => block?.childForFieldName("body")?.namedChildren ?? [])
      .flatMap((member) => member.childForFieldName("name")?.text ?? []),
  );
}

/** States each call of these methods as a tuple, with what it is called on at the position the method gives it. */
function receiversInTuples(
  db: Database,
  methods: readonly (readonly [string, number])[],
): void {
  for (const [method, at] of methods) {
    for (const [callee, receiver] of db.lookup("readsProperty", 2, method)) {
      for (const [call] of db.lookup("call", 1, String(callee))) {
        db.add("objectValue", [String(call)]);
        db.add("holdsProperty", [String(call), String(at), String(receiver)]);
      }
    }
  }
}

/**
 * States each call of these methods that hands back its receiver, where
 * the project has a method of the same name. A call that runs the
 * project's is left out, so `door.lock()` is what `Door::lock` returns
 * while `mutex.lock()` is still the value inside.
 */
function receiversReturned(db: Database, methods: readonly string[]): void {
  const callees = methods
    .flatMap((method) => db.lookup("readsProperty", 2, method))
    .map((row) => String(row[0]))
    .filter((callee) => db.lookup("call", 1, callee).length > 0);
  if (callees.length === 0) {
    return;
  }
  askResolution(db, callees, "wanted");
  for (const callee of callees) {
    if (resolvedFunctions(db, callee).length === 0) {
      for (const [call] of db.lookup("call", 1, callee)) {
        db.add("returnsReceiverAt", [String(call)]);
      }
    }
  }
}

/**
 * States that a path into a project module imports its last name, so
 * `alerts::notify(x)` calls `notify` the way a `use` of it would. The
 * rules find a function's callers through its imports, and a path into
 * another crate is stated this way already.
 */
function importThroughPaths(db: Database): void {
  const inside = db
    .facts("imports")
    .filter(
      (row) =>
        row[2] === "*" &&
        db.lookup("importsModule", 1, String(row[1])).length === 0,
    );
  for (const [segment, module] of inside) {
    for (const [path, , name] of db.lookup(
      "readsProperty",
      1,
      String(segment),
    )) {
      db.add("imports", [String(path), String(module), String(name)]);
    }
  }
}

/**
 * States that each `self` is an instance of the struct or enum its impl
 * is for, beside the name the impl writes. The rules that read a method
 * under one construction match the receiver to the type the literal
 * makes, and that is the item, whichever file the impl is in.
 */
function typeReceivers(
  db: Database,
  implBlocks: RustFacts["implBlocks"],
): void {
  for (const [item, impls] of implBlocks) {
    for (const impl of impls) {
      const file = spanOfKey(impl)?.file ?? "";
      const body = rustNodeAt(db, impl)?.childForFieldName("body");
      for (const member of body?.namedChildren ?? []) {
        for (const [, self] of db.lookup(
          "selfReceiver",
          0,
          nodeKey(file, member),
        )) {
          db.add("instanceOf", [String(self), item]);
        }
      }
    }
  }
}

/**
 * The tree of each file bound to the database, by path. Each bind makes a
 * new map, so an index kept by the map goes when the project is replaced.
 */
export function boundRootsOf(db: Database): ReadonlyMap<string, RustNode> {
  return projects.get(db)?.roots ?? NO_ROOTS;
}

const NO_ROOTS: ReadonlyMap<string, RustNode> = new Map();

/** The impl blocks of each struct, enum and trait of the bound project, by the item's key. */
export function boundImplBlocksOf(db: Database): RustFacts["implBlocks"] {
  return projects.get(db)?.implBlocks ?? NO_BLOCKS;
}

const NO_BLOCKS: RustFacts["implBlocks"] = new Map();

/** What the values of a JSON body are keyed on. */
interface JsonNodes {
  /** Each literal, `null`, array and object, as the token it is. */
  readonly tokens: readonly RustNode[];
  /** Each other expression, parsed the way the facts parsed it. */
  readonly parsed: readonly RustNode[];
}

const jsonNodes = new WeakMap<RustNode, JsonNodes>();

function jsonNodesOf(invocation: RustNode): JsonNodes {
  const known = jsonNodes.get(invocation);
  if (known !== undefined) {
    return known;
  }
  const tree = invocation.namedChildren.find(
    (child) => child.type === "token_tree",
  );
  const body = tree === undefined ? null : readJson(tokensIn(tree));
  const written = (body === null ? [] : writtenIn(body)).filter(isWritten);
  const tokens: RustNode[] = [];
  const parsed: RustNode[] = [];
  for (const [first, ...rest] of written) {
    if (
      rest.length === 0 &&
      (first.type !== "identifier" || first.text === "null")
    ) {
      tokens.push(first);
      continue;
    }
    parsed.push(
      reparse(
        takenBetween(first, rest.at(-1) ?? first),
        { before: "f(", after: ");" },
        invocation,
      ),
    );
  }
  const read = { tokens, parsed };
  jsonNodes.set(invocation, read);
  return read;
}

const isWritten = (
  tokens: readonly RustNode[],
): tokens is readonly [RustNode, ...RustNode[]] => tokens.length > 0;

const WRITTEN_IN: {
  readonly [K in JsonValue["kind"]]: (
    value: Extract<JsonValue, { kind: K }>,
  ) => readonly (readonly RustNode[])[];
} = {
  object: ({ tree, entries }) => [
    [tree],
    ...entries.flatMap(({ key, value }) => [key, ...writtenIn(value)]),
  ],
  array: ({ tree, items }) => [[tree], ...items.flatMap(writtenIn)],
  null: ({ token }) => [[token]],
  expression: ({ tokens }) => [tokens],
};

/** The tokens of each value and key in a JSON body. */
function writtenIn(value: JsonValue): readonly (readonly RustNode[])[] {
  const read = WRITTEN_IN[value.kind] as (
    value: JsonValue,
  ) => readonly (readonly RustNode[])[];
  return read(value);
}

/** The node of a JSON body that a key spans, in a macro's tokens that no other reading parsed. */
function nodeInJson(
  root: RustNode,
  start: number,
  end: number,
): RustNode | null {
  let around: RustNode | null = root.descendantForIndex(start, end - 1);
  while (around !== null && around.type !== "macro_invocation") {
    around = around.parent;
  }
  if (around === null) {
    return null;
  }
  const { tokens, parsed } = jsonNodesOf(around);
  const token = tokens.find(
    (one) => one.startIndex === start && one.endIndex === end,
  );
  if (token !== undefined) {
    return token;
  }
  for (const one of parsed) {
    const found = nodeSpanning(one, start, end);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** The node a key refers to, inside a macro's tokens too, or null for a key that is not a node of the bound project. */
export function rustNodeAt(db: Database, key: string): RustNode | null {
  const span = spanOfKey(key);
  const root =
    span === null ? undefined : projects.get(db)?.roots.get(span.file);
  if (span === null || root === undefined || span.end <= span.start) {
    return null;
  }
  noteKeyRead(db, key);
  return (
    nodeSpanning(root, span.start, span.end) ??
    nodeInJson(root, span.start, span.end)
  );
}

/** The one fact source for a run's database, for a reader that asks at every site of every body. */
export function factSourceOf(db: Database): RustFactSource {
  let source = sources.get(db);
  if (source === undefined) {
    source = rustFactSource(db);
    sources.set(db, source);
  }
  return source;
}

/** How many names and calls a value's shape is followed through before it is left unknown. */
const MAX_SHAPE_HOPS = 6;

const UNKNOWN: TypeShape = { type: "unknown" };

/** A node's text, with the `!` after a macro's name. A function can have the same name, as tracing's `trace!` and axum's `trace` do. */
function asWritten(node: RustNode): string {
  const around = node.parent;
  const isMacroName =
    around?.type === "macro_invocation" &&
    around.childForFieldName("macro")?.id === node.id;
  return isMacroName ? `${node.text}!` : node.text;
}

/** The fact source for one run's database. */
export function rustFactSource(db: Database): RustFactSource {
  const bound = projects.get(db);
  if (bound === undefined) {
    throw new Error(
      "A Rust fact source reads a database that bindRustProject has bound to its project.",
    );
  }
  const nodeAt = (key: string | null): RustNode | null =>
    key === null ? null : rustNodeAt(db, key);
  const inTests = (key: string): boolean => {
    const file = spanOfKey(key)?.file;
    if (file !== undefined && bound.tests.has(file)) {
      return true;
    }
    const node = nodeAt(key);
    return node !== null && inTestOnlyItem(node);
  };
  // Code outside the tests never reads a value the tests write.
  const keepFor = (key: string): ((answer: string) => boolean) => {
    const keepFile = answersFromTestsLeftOut(key, (file) =>
      bound.tests.has(file),
    );
    const asked = inTests(key);
    return (answer) => keepFile(answer) && (asked || !inTests(answer));
  };
  const askWritten = (keys: readonly string[]): void => {
    askResolution(db, keys, "wantedWritten");
  };
  const writtenFor = (key: string): string | null => {
    askWritten([key]);
    return writtenValueOf(db, key, askWritten, undefined, keepFor(key));
  };
  const writtenOrInside = (key: string): string | null => {
    const written = writtenFor(key);
    const inside = callUnwrapped(db, written ?? key);
    const found = inside === null ? written : (writtenFor(inside) ?? inside);
    return builderStart(db, found ?? key, nodeAt) ?? found;
  };
  const writtenEach = (key: string): string[] => {
    askWritten([key]);
    return writtenValuesOf(db, key, askWritten).filter(keepFor(key));
  };
  // An `if` or a `match` is a value of its own to the rules, so a reader
  // that wants each value takes its arms from here.
  const writtenInArms = (
    key: string,
    passed: ReadonlySet<string> = new Set(),
  ): string[] => {
    if (passed.has(key)) {
      return [];
    }
    const here = new Set([...passed, key]);
    const arms = db.lookup("conditionalBranch", 0, key);
    if (arms.length > 0) {
      return arms.flatMap((row) => {
        const arm = String(row[1]);
        const inside = writtenInArms(arm, here);
        return inside.length > 0 ? inside : [arm];
      });
    }
    return writtenEach(key).flatMap((written) =>
      db.lookup("conditionalBranch", 0, written).length > 0
        ? writtenInArms(written, here)
        : [written],
    );
  };
  const valueNode = (key: string): RustNode | null =>
    nodeAt(key) ?? nodeAt(writtenFor(key));
  const textOf = (key: string): string => {
    const node = nodeAt(key);
    return node === null ? nameIn(key) : asWritten(node);
  };
  const evaluated = (node: RustNode, site?: string): Value =>
    evaluatedValue(node, db, site);
  const itemAt = (typeKey: string): RustNode | null =>
    itemNamedBy(nodeAt(writtenFor(typeKey)));
  const fileOf = (node: RustNode): string | null =>
    bound.fileByTree.get(fileTreeOf(node)) ?? null;
  const itemOfType = (type: RustNode): RustNode | null => {
    const name = typeNameNode(type);
    const file = name === null ? null : fileOf(name);
    return name === null || file === null ? null : itemAt(nodeKey(file, name));
  };
  const declaredTypeOf = (key: string): RustNode | null => {
    // A receiver is stated as the item it is one of too, which isn't written as its type.
    const [name, ...more] = typeKeysOf(db, key)
      .map(nodeAt)
      .filter((node) => node !== null && itemNamedBy(node) === null);
    return name === undefined || name === null || more.length > 0
      ? null
      : wholeTypeOf(name);
  };
  const shapes: ShapeReading = {
    db,
    nodeAt,
    itemOfType,
    declaredTypeOf,
    writtenFor: writtenOrInside,
    evaluated,
  };

  return {
    db,
    itemOfType,
    declaredTypeOf,
    keyOf: (node) => {
      const file = fileOf(node);
      return file === null ? null : nodeKey(file, node);
    },
    jsonShapeOf: (type, direction) => typeShape(shapes, type, direction),
    readsMembersAsCalls: true,
    read: () => undefined,
    writtenAs: writtenOrInside,
    writtenAsEach: (key) => {
      const each = [...new Set(writtenInArms(key))];
      const call = each.length === 0 ? callUnwrapped(db, key) : null;
      return call === null ? each : [call];
    },
    writtenUnder: (key, site) => {
      const ask = (pairs: readonly (readonly [string, string])[]) =>
        askResolutionUnder(db, pairs);
      return ask([[key, site]]) === "abandoned"
        ? null
        : writtenValueUnder(db, key, site, ask);
    },
    anchorCalls: (key) => anchorCallKeysOf(db, key),
    importedFrom: (key, module) =>
      nameOriginsOf(db, key).some((origin) => origin.module === module),
    importedAs: (key, module) =>
      nameOriginsOf(db, key)
        .filter((origin) => origin.module === module)
        .map((origin) => origin.name),
    importSpecifierOf: (key) => {
      const modules = new Set(outsideRowsOf(db, key).map((row) => row.module));
      const [only] = modules;
      return modules.size === 1 && only !== undefined ? only : null;
    },
    importsProjectFile: (module) =>
      bound.roots.has(module.replace(/(#\d+)?(@tests)?$/, "")),
    memberName: (stated) => (stated.includes("::") ? null : stated),
    constructedClass: (callee) => constructedType(db, callee, nodeAt),
    otherDeclarationsOf: (key) => bound.implBlocks.get(key) ?? [],
    shapeOf: (key) => collectionAt(db, key, nodeAt(key)),
    writtenItemsOf: (key) =>
      collectionAt(db, key, nodeAt(key)) === "list"
        ? [...db.lookup("writtenEntryAt", 0, key)]
            .sort((a, b) => Number(a[1]) - Number(b[1]))
            .map((row) => nodeAt(String(row[2]))?.text ?? "")
        : null,
    formOf: (key) => {
      const node = nodeAt(key);
      return formOf(node, collectionAt(db, key, node));
    },
    textOf,
    lineOf: (key) => {
      const node = nodeAt(key);
      return node === null ? null : fileLine(node);
    },
    extendValue: (key, ops) => {
      const node = nodeAt(key);
      return node === null ? ops : Object.assign(ops, { ast: () => node });
    },
    literalOf: (key) => {
      const node = nodeAt(key);
      return node === null ? null : literalValue(node);
    },
    writesNothing: (key) => writesNothing(nodeAt(key)),
    nameOf: (key, unsettled) => {
      const node = valueNode(key);
      const settled = node === null ? null : literalOfValue(evaluated(node));
      return settled !== null || unsettled !== "reference"
        ? settled
        : pathWritten(nodeAt(key));
    },
    argOf: (key): EffectArg => {
      const node = valueNode(key);
      return node === null
        ? { kind: "identifier", name: nameIn(key) }
        : readFromConstant(effectArgOf(node, evaluated), textOf(key));
    },
    encodedOf: (key) =>
      codedBy(codecCalled(db, callUnwrapped(db, key) ?? key, ENCODERS)),
    decodedOf: (key) =>
      codedBy(codecCalled(db, callUnwrapped(db, key) ?? key, DECODERS)),
    typedAs: (call, origin) => {
      const receiver = receiverKeyOf(db, call);
      return receiver !== null && isTypedAs(db, receiver, origin);
    },
    valueTypedAs: (key, origin) => isTypedAs(db, key, origin),
    declares: (call, module) => {
      const receiver = receiverKeyOf(db, call);
      return receiver !== null && isTypedFrom(db, receiver, module);
    },
    typeShapeOf: (key) => shapeAt(shapes, key, 0),
    spellsGlobal: (key, path) => spelledPathsOf(db, key).includes(path),
    callsGlobal: (call, path) => {
      const node = nodeAt(call);
      if (node?.type === "macro_invocation") {
        return `${macroPathOf(node)}!` === path;
      }
      const callee = calleeKeyOf(db, call);
      return callee !== null && spelledPathsOf(db, callee).includes(path);
    },
    evaluatedOf: (key) => {
      const node = valueNode(key);
      return node === null ? null : scalarOf(evaluated(node));
    },
    evaluatedWith: (key, bindings) => {
      const node = valueNode(key);
      return node === null
        ? null
        : scalarOf(withBindings(evaluated(node), bindings));
    },
    urlOf: (key, site) => {
      const node = valueNode(key);
      return node === null ? null : requestUrlOf(evaluated(node, site));
    },
    fieldReadingOf: (key, name) => {
      const node = valueNode(key);
      return node === null
        ? UNREAD_FIELD
        : fieldReadingOf(evaluated(node), name);
    },
    partsOf: (key) => {
      const node = valueNode(key);
      return node === null ? null : literalParts(evaluated(node));
    },
    constructionSitesOf: (call) => {
      const node = nodeAt(call);
      const type = node === null ? null : selfTypeOf(node);
      const file = type === null ? null : fileOf(type);
      if (type === null || file === null) {
        return [];
      }
      // A struct literal calls the type's name, which binds the struct.
      const typeKey = nodeKey(file, type);
      const classes = [
        typeKey,
        ...db.lookup("binds", 0, typeKey).map((row) => String(row[1])),
      ];
      askResolution(db, classes, "wantedSites");
      return [...new Set(classes.flatMap((cls) => allocationSitesOf(db, cls)))];
    },
    declarationOf: (key) => {
      const [item, ...more] = valuesComingTo(db, key)
        .filter(keepFor(key))
        .map(nodeAt);
      const name = item?.childForFieldName("name") ?? null;
      const file = name === null ? null : fileOf(name);
      return name === null || file === null || more.length > 0
        ? null
        : { file, name: name.text };
    },
    // A struct literal is stated as a call of its type, so the rules that
    // look for values stop at it and the written one is added here.
    comesTo: (key) => [
      ...new Set([
        ...valuesComingTo(db, key),
        ...writtenEach(key).filter(
          (written) => nodeAt(written)?.type === "struct_expression",
        ),
      ]),
    ],
    returnedBy: writtenOrInside,
    givesBack: (key) => {
      askResolution(db, [key], "wanted");
      return givenBackFunction(db, key);
    },
    callers: callerQuestions(db),
  };
}

/** The text a key with no node ends with, `0` for a tuple's field `/app/main.rs:4-9#0`. */
function nameIn(key: string): string {
  return key.slice(key.lastIndexOf("#") + 1);
}

/** The object a `?`, an `unwrap()` or an `expect(..)` at the key reads inside of, or null for any other key. */
function unwrappedAt(db: Database, key: string): string | null {
  const reads = db.lookup("readsProperty", 0, key);
  const objects = new Set(reads.map((row) => String(row[1])));
  const [only] = objects;
  return only !== undefined &&
    objects.size === 1 &&
    reads.every((row) => String(row[2]).includes("::"))
    ? only
    : null;
}

/** The receiver of a call that hands it back, as `r.map_err(f)` gives `r` with another error, or null. */
function receiverReturned(db: Database, call: string): string | null {
  const callee = calleeKeyOf(db, call);
  const [read] = callee === null ? [] : db.lookup("readsProperty", 0, callee);
  return read !== undefined &&
    (db.has("returnsReceiverAt", [call]) ||
      db.lookup("returnsReceiver", 0, String(read[2])).length > 0)
    ? String(read[1])
    : null;
}

/** The argument a wrapper's constructor keeps, as `Arc::new(x)` keeps `x`, or null for any other call. */
function wrappedArgument(db: Database, call: string): string | null {
  const callee = calleeKeyOf(db, call);
  const [read] = callee === null ? [] : db.lookup("readsProperty", 0, callee);
  // Where a name came from is a question for the rules, and a method such
  // as `route` that no wrapper has doesn't need asking about.
  if (
    callee === null ||
    (read !== undefined &&
      db.lookup("unwrapsByName", 1, String(read[2])).length === 0)
  ) {
    return null;
  }
  const position = nameOriginsOf(db, callee).flatMap(({ module, name }) =>
    db
      .lookup("unwrapsByName", 0, module)
      .filter((row) => row[1] === name)
      .map((row) => String(row[2])),
  )[0];
  const argument = db
    .lookup("callArg", 0, call)
    .find((row) => String(row[1]) === position);
  return argument === undefined ? null : String(argument[2]);
}

/**
 * The call a value is read out of, as `body` is out of the call in
 * `let body = serde_json::to_string(&v)?`. The rules give nothing for
 * what is inside a library call's `Result`, since nothing in the run
 * writes it, so a reader following the name stops at the call. Null when
 * nothing on the way is unwrapped.
 */
function callUnwrapped(db: Database, key: string): string | null {
  const seen = new Set<string>();
  let unwrapped = false;
  let at: string | null = key;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const inside = unwrappedAt(db, at);
    if (inside !== null) {
      unwrapped = true;
      at = inside;
      continue;
    }

    const wrapped = wrappedArgument(db, at);
    if (wrapped !== null) {
      unwrapped = true;
      at = wrapped;
      continue;
    }

    if (calleeKeyOf(db, at) !== null) {
      const receiver = receiverReturned(db, at);
      if (receiver === null) {
        return unwrapped ? at : null;
      }
      at = receiver;
      continue;
    }
    at = onlyBinding(db, at);
  }
  return null;
}

/**
 * The call a builder starts with, `Client::builder()` in
 * `Client::builder().timeout(t).build()`, or null for any other call.
 */
function builderStart(
  db: Database,
  made: string,
  nodeAt: (key: string) => RustNode | null,
): string | null {
  let call = made;
  let last: string | null = null;
  for (;;) {
    const callee = calleeKeyOf(db, call);
    const [read] = callee === null ? [] : db.lookup("readsProperty", 0, callee);
    if (callee === null || read === undefined) {
      return null;
    }

    if (nodeAt(callee)?.type !== "field_expression") {
      return last === "build" && constructedType(db, callee, nodeAt) !== null
        ? call
        : null;
    }
    last ??= String(read[2]);
    call = String(read[1]);
  }
}

/** The one value a name binds, or null for none and for several. */
function onlyBinding(db: Database, key: string): string | null {
  const bound = new Set(
    db.lookup("binds", 0, key).map((row) => String(row[1])),
  );
  const [only] = bound;
  return bound.size === 1 && only !== undefined ? only : null;
}

/** The rows that import the name at the key, or the one it binds, from outside the project. */
function outsideRowsOf(
  db: Database,
  key: string,
): { module: string; name: string }[] {
  return [key, ...db.lookup("binds", 0, key).map((row) => String(row[1]))]
    .flatMap((one) => db.lookup("imports", 0, one))
    .filter((row) => db.lookup("importsModule", 1, String(row[1])).length > 0)
    .map((row) => ({ module: String(row[1]), name: String(row[2]) }));
}

/** The full paths the name or path at the key is written for, `std::env::var` for `env::var`. */
function spelledPathsOf(db: Database, key: string): string[] {
  return outsideRowsOf(db, key).map(({ module, name }) =>
    name === "*" ? module : `${module}::${name}`,
  );
}

/** `new`, `default`, `builder`, and a name that starts with `new_` or `with_`, by which Rust types name the functions that make one. */
const CONSTRUCTOR_NAME = /^(new|default|builder)$|^(new|with)_/;

/**
 * The type a path such as `Router::new` makes one of, by the name its
 * module exports it under, or null for a callee that isn't a path to a
 * constructor. Only a type's name starts with a capital, which tells
 * `Client::new` from the function `new` of a module.
 */
function constructedType(
  db: Database,
  callee: string,
  nodeAt: (key: string) => RustNode | null,
): string | null {
  const [read, ...more] = db.lookup("readsProperty", 0, callee);
  if (
    read === undefined ||
    more.length > 0 ||
    !CONSTRUCTOR_NAME.test(String(read[2]))
  ) {
    return null;
  }
  const type = String(read[1]);
  const node = nodeAt(callee);
  if (node === null || peeledValue(node).type !== "scoped_identifier") {
    return null;
  }
  const exported = new Set(
    outsideRowsOf(db, type).map(({ module, name }) =>
      lastSegment(name === "*" ? module : name),
    ),
  );
  const [only] = exported;
  const name =
    exported.size === 1 && only !== undefined
      ? only
      : lastSegment(withoutTypeArguments(nodeAt(type)));
  return /^[A-Z]/.test(name) ? name : null;
}

function lastSegment(path: string): string {
  return path.slice(path.lastIndexOf(":") + 1).trim();
}

/** A path's text without the types it is given, `Router` for `Router::<AppState>`. */
function withoutTypeArguments(node: RustNode | null): string {
  return (node?.childForFieldName("type") ?? node)?.text ?? "";
}

const NAMED_ITEMS: ReadonlySet<string> = new Set([
  "struct_item",
  "enum_item",
  "trait_item",
  "union_item",
  "type_item",
]);

/** The type item a node is, or is the name of. */
function itemNamedBy(node: RustNode | null): RustNode | null {
  const item = node?.fieldName === "name" ? node.parent : node;
  return item !== null && item !== undefined && NAMED_ITEMS.has(item.type)
    ? item
    : null;
}

/** The nodes a type's name can be written inside of and still be one type. */
const TYPE_PARTS: ReadonlySet<string> = new Set([
  "generic_type",
  "type_arguments",
  "reference_type",
  "array_type",
]);

/** The whole type a name is part of, `Vec<Order>` for its `Vec` and `Arc<Order>` for its `Order`. */
function wholeTypeOf(name: RustNode): RustNode {
  let type = name;
  for (
    let at = name.parent;
    at !== null && TYPE_PARTS.has(at.type);
    at = at.parent
  ) {
    type = at;
  }
  return type;
}

/**
 * The kind of collection a macro the facts state as one writes: a JSON
 * body's top is one token tree, and any other is a list, as `vec!` is.
 */
function macroCollection(node: RustNode): "object" | "list" {
  const tree = node.namedChildren.find((child) => child.type === "token_tree");
  const [top, ...rest] = tree === undefined ? [] : tokensIn(tree);
  return top?.type === "token_tree" &&
    top.text.startsWith("{") &&
    rest.length === 0
    ? "object"
    : "list";
}

const COLLECTIONS: Readonly<
  Record<string, (node: RustNode) => "object" | "list" | null>
> = {
  struct_expression: () => "object",
  array_expression: () => "list",
  tuple_expression: () => "list",
  /** The brackets of an object or a list nested in a JSON body. */
  token_tree: (node) => (node.text.startsWith("{") ? "object" : "list"),
  macro_invocation: macroCollection,
  /** `Ok(x)` and `Some(x)`, an object of the variant with x as its field. */
  call_expression: (node) => {
    const callee = node.childForFieldName("function");
    return callee !== null && isWrappingVariant(callee) ? "object" : null;
  },
};

/** Whether the node at the key writes out an object, a list, or neither. The facts know which macros write one, by what a pack declares. */
function collectionAt(
  db: Database,
  key: string,
  node: RustNode | null,
): "object" | "list" | null {
  if (
    node === null ||
    (node.type === "macro_invocation" &&
      db.lookup("objectValue", 0, key).length === 0)
  ) {
    return null;
  }
  return COLLECTIONS[node.type]?.(node) ?? null;
}

const NAME_TYPES: ReadonlySet<string> = new Set([
  "identifier",
  "scoped_identifier",
  "self",
]);

/** How the source wrote the value at a node. */
function formOf(
  node: RustNode | null,
  collection: "object" | "list" | null,
): ValueForm {
  if (node?.type === "closure_expression") {
    return "function";
  }

  if (node !== null && NAME_TYPES.has(node.type)) {
    return "name";
  }
  return collection === "object" ? "object" : "other";
}

/** `None`, `()`, and the `null` of a JSON body. */
function writesNothing(node: RustNode | null): boolean {
  if (node === null) {
    return false;
  }
  return (
    node.type === "unit_expression" ||
    isNoneVariant(node) ||
    (node.text === "null" && node.parent?.type === "token_tree")
  );
}

/** A name, or fields read off one, as a reference such as `self.table`, or null for any other expression. */
function pathWritten(node: RustNode | null): string | null {
  const fields: string[] = [];
  let at = node;
  while (at?.type === "field_expression") {
    fields.unshift(at.childForFieldName("field")?.text ?? "");
    at = at.childForFieldName("value");
  }
  return at !== null && NAME_TYPES.has(at.type)
    ? referenceName({ root: at.text, fields })
    : null;
}

/** The value at a node as an effect argument: a literal it settles to, a call with its arguments, or the expression as written. */
function effectArgOf(
  node: RustNode,
  evaluate: (node: RustNode) => Value,
): EffectArg {
  if (writesNothing(node)) {
    return { kind: "null" };
  }
  const settled = settledArg(evaluate(node));
  if (settled !== null) {
    return readFromConstant(settled, node.text);
  }

  if (node.type === "call_expression") {
    return {
      kind: "call",
      callee: node.childForFieldName("function")?.text ?? node.text,
      args: valuesIn(node.childForFieldName("arguments")).map((argument) =>
        effectArgOf(peeledValue(argument), evaluate),
      ),
    };
  }
  return { kind: "identifier", name: node.text };
}

/** What reading the JSON shape of a value needs of the fact source. */
interface ShapeReading {
  readonly db: Database;
  readonly nodeAt: (key: string | null) => RustNode | null;
  readonly itemOfType: (type: RustNode) => RustNode | null;
  readonly declaredTypeOf: (key: string) => RustNode | null;
  readonly writtenFor: (key: string) => string | null;
  readonly evaluated: (node: RustNode) => Value;
}

const LITERAL_SHAPES: Readonly<Record<string, TypeShape>> = {
  integer_literal: { type: "integer" },
  float_literal: { type: "number" },
  boolean_literal: { type: "boolean" },
};

/**
 * The JSON a value is written in. A name with a declared type is written
 * the way serde writes that type, whatever was assigned to it. A
 * collection written out has its own entries, and any other value is
 * followed to what it was written as.
 */
function shapeAt(
  reading: ShapeReading,
  key: string,
  hops: number,
): TypeShape | null {
  const node = reading.nodeAt(key);
  if (writesNothing(node)) {
    return { type: "null" };
  }

  if (node !== null && LITERAL_TYPES.has(node.type)) {
    return LITERAL_SHAPES[node.type] ?? { type: "text" };
  }
  const collection = collectionAt(reading.db, key, node);
  if (node !== null && collection !== null) {
    return node.type === "struct_expression"
      ? structShape(reading, node)
      : COLLECTION_SHAPES[collection](reading, key, hops);
  }
  const declared = reading.declaredTypeOf(key);
  if (declared !== null) {
    return typeShape(reading, declared);
  }

  const evaluated = node === null ? null : evaluatedShape(reading, node);
  if (evaluated !== null) {
    return evaluated;
  }
  const written = hops >= MAX_SHAPE_HOPS ? null : reading.writtenFor(key);
  return written === null || written === key
    ? null
    : shapeAt(reading, written, hops + 1);
}

/**
 * What a value that evaluates to text, to true or to false is written as,
 * and `-1` as the number it negates. Another number is left to what it
 * was written as, since `2.0` evaluates to 2 and is no integer in JSON.
 */
function evaluatedShape(
  reading: ShapeReading,
  node: RustNode,
): TypeShape | null {
  const operand =
    node.type === "unary_expression" && node.text.startsWith("-")
      ? node.namedChildren[0]
      : undefined;
  if (operand !== undefined) {
    return LITERAL_SHAPES[operand.type] ?? null;
  }
  const value = reading.evaluated(node);
  if (value.kind === "string") {
    return { type: "text" };
  }
  return typeof scalarOf(value) === "boolean" ? { type: "boolean" } : null;
}

/** `Order { .. }` is written the way serde writes an `Order`. */
function structShape(
  reading: ShapeReading,
  literal: RustNode,
): TypeShape | null {
  const name = literal.childForFieldName("name");
  const item = name === null ? null : reading.itemOfType(name);
  return item === null
    ? null
    : (serdeShapes(item, reading.itemOfType)?.serialized ?? null);
}

const COLLECTION_SHAPES: Record<
  "object" | "list",
  (reading: ShapeReading, key: string, hops: number) => TypeShape
> = {
  object: (reading, key, hops) => {
    const { db } = reading;
    // A key the program works out can be any key at all.
    if (db.lookup("holdsUnderKey", 0, key).length > 0) {
      return { type: "dictionary", values: UNKNOWN };
    }
    const entries = db
      .lookup("holdsProperty", 0, key)
      .map((row) => [String(row[1]), String(row[2])] as const);
    const [first] = entries;
    if (first?.[0].includes("::") === true) {
      return shapeAt(reading, first[1], hops) ?? UNKNOWN;
    }
    return {
      type: "record",
      properties: Object.fromEntries(
        entries.map(([name, value]) => [
          name,
          shapeAt(reading, value, hops) ?? UNKNOWN,
        ]),
      ),
    };
  },
  list: (reading, key, hops) => {
    const items = reading.db
      .lookup("holdsProperty", 0, key)
      .map((row) => shapeAt(reading, String(row[2]), hops) ?? UNKNOWN);
    const distinct = new Map(
      items.map((item) => [JSON.stringify(item), item] as const),
    );
    const variants = [...distinct.values()];
    const [only] = variants;
    return {
      type: "array",
      items:
        only !== undefined && variants.length > 1
          ? { type: "union", variants }
          : (only ?? UNKNOWN),
    };
  },
};

/** The JSON serde writes for a written type, or reads into it, with each project type in it read from its item rather than left as its name. */
function typeShape(
  reading: ShapeReading,
  type: RustNode,
  direction: ShapeDirection = "serialized",
): TypeShape {
  const named = new Map<string, TypeShape>();
  for (const name of [type, ...type.descendantsOfType(TYPE_NAMES)]) {
    const item = TYPE_NAMES.includes(name.type)
      ? reading.itemOfType(name)
      : null;
    const shape =
      item === null ? null : serdeShapes(item, reading.itemOfType)?.[direction];
    if (shape !== null && shape !== undefined) {
      named.set(lastSegment(name.text), shape);
    }
  }
  return withNamed(shapeOfType(type), named);
}

const TYPE_NAMES: string[] = ["type_identifier", "scoped_type_identifier"];

type ShapeOf<K extends TypeShape["type"]> = Extract<TypeShape, { type: K }>;

/** The shapes a type's arguments are inside of, each rebuilt around the shape its argument was read as. */
const AROUND: {
  readonly [K in "array" | "dictionary" | "union" | "ref"]: (
    shape: ShapeOf<K>,
    named: ReadonlyMap<string, TypeShape>,
  ) => TypeShape;
} = {
  array: (shape, named) => ({
    ...shape,
    items: withNamed(shape.items, named),
  }),
  dictionary: (shape, named) => ({
    ...shape,
    values: withNamed(shape.values, named),
  }),
  union: (shape, named) => ({
    ...shape,
    variants: shape.variants.map((variant) => withNamed(variant, named)),
  }),
  ref: (shape, named) => named.get(shape.name) ?? shape,
};

function withNamed(
  shape: TypeShape,
  named: ReadonlyMap<string, TypeShape>,
): TypeShape {
  const around = Object.hasOwn(AROUND, shape.type)
    ? (AROUND[shape.type as keyof typeof AROUND] as (
        shape: TypeShape,
        named: ReadonlyMap<string, TypeShape>,
      ) => TypeShape)
    : null;
  return around === null ? shape : around(shape, named);
}

function json(name: string, argument = 0): Codec {
  return { module: "serde_json", name, argument, codec: "json" };
}

/** `serde_json::to_string(&v)` and its siblings encode `v`, and `to_writer(w, &v)` encodes its second argument. */
const ENCODERS: readonly Codec[] = [
  json("to_string"),
  json("to_string_pretty"),
  json("to_vec"),
  json("to_vec_pretty"),
  json("to_value"),
  json("to_writer", 1),
  json("to_writer_pretty", 1),
];

/** `serde_json::from_str(&body)` and its siblings decode their argument. */
const DECODERS: readonly Codec[] = [
  json("from_str"),
  json("from_slice"),
  json("from_reader"),
  json("from_value"),
];
