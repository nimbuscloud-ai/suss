/**
 * What this adapter hands the ops in `@suss/recognize/ops`, so a pack
 * declared with `@suss/recognize` runs over Go the way it runs over the
 * other languages. Go states every fact before discovery, so nothing is
 * read on demand.
 *
 * A read of a name is keyed by the name's scope and has no node, so a
 * name is read through the expression it was written as, and an argument
 * where the call writes it. Values go through the value engine, so
 * `bindGoProject` runs once per database before a fact source reads it.
 * README.md lists the members Go leaves to the ops' own reading.
 */

import { referenceName } from "@suss/behavioral-ir";
import {
  allocationSitesOf,
  answersFor,
  answersFromTestsLeftOut,
  askResolution,
  declaredTypesOf,
  fileOfKey,
  givenBackFunction,
  nodeOfKey,
  noteKeyRead,
  spanOfKey,
} from "@suss/resolution";
import {
  fieldReadingOf,
  literalOf as literalOfValue,
  normalizePieces,
  piecesOf,
  requestUrlOf,
  scalarOf,
  string as stringValue,
  textPiece,
  UNREAD_FIELD,
} from "@suss/values";

import { copingAt } from "./defaulted.js";
import {
  baseOfType,
  enclosingFunction,
  isUniverseName,
  nodeKey,
  rangeMember,
  readName,
  typeKeyOf,
} from "./facts/names.js";
import {
  listItemsOf,
  literalKindOf,
  shapeOfType,
  writtenShapeOf,
} from "./typeShapes.js";
import {
  bindGoEvaluator,
  evaluatedValue,
  forksAt,
} from "./values/evaluator.js";
import { argumentsOf } from "./values/expressions.js";
import {
  calledFunctionKey,
  everyWrittenAs,
  writtenAs,
  writtenAsUnder,
} from "./values/resolve.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  ArgumentRead,
  Declaration,
  EffectArg,
  FactSource,
  Typed,
  ValueForm,
} from "@suss/extractor";
import type { Value } from "@suss/values";
import type { GoCoping } from "./defaulted.js";
import type { GoFileNames } from "./facts/names.js";
import type { GoNode } from "./parser.js";
import type { ResolveType } from "./tags.js";
import type { GoEvaluatedProject } from "./values/evaluator.js";

/** A fact source with the run's whole database, which the rules this adapter asks read. */
export type GoFactSource = FactSource & {
  readonly db: Database;
  /**
   * What the call at the key decodes into, when it is a decoder that
   * fills an argument: `json.Unmarshal(b, &req)` and
   * `json.NewDecoder(r.Body).Decode(&req)` fill `req`, and so does a
   * library method in `methods`, such as gin's `c.ShouldBindJSON(&req)`.
   * Null for any other call.
   */
  decodedInto(
    call: string,
    methods?: readonly FillingMethod[],
  ): DecodedInto | null;
  /**
   * The type the key is declared as, through a pointer. A type declared
   * in the same package comes back as its declaration, and one from
   * another package as written, such as `shapes.Order`, for
   * `resolveType` to follow. Null when the key has no one declared type.
   */
  declaredTypeOf(key: string): GoNode | null;
  /** What a named type written in any file of the run is declared as. */
  readonly resolveType: ResolveType;
};

/** A decode that writes what it decoded into one of its arguments. */
export interface DecodedInto {
  /** The encoding, `json`. */
  readonly codec: string;
  /**
   * The key of what is decoded: the bytes `json.Unmarshal` is handed,
   * the stream a decoder was built on, or the receiver a library
   * method decodes off.
   */
  readonly value: string;
  /** The key of the argument the decoded value is written into, `req` for `&req`. */
  readonly into: string;
}

/**
 * A library method that decodes into one of its arguments, as gin's
 * `c.ShouldBindJSON(&req)` fills `req` from the request behind `c`. A
 * pack lists its library's methods, and the standard library's
 * decoders are built in.
 */
export interface FillingMethod {
  readonly codec: string;
  /** The type the method is called on. */
  readonly on: Typed;
  readonly method: string;
  /** The argument the method writes the decoded value into. */
  readonly into: number;
}

/** What the fact source needs of the project a database was built from. */
interface BoundProject {
  readonly roots: ReadonlyMap<string, GoNode>;
  readonly fileByRoot: ReadonlyMap<number, string>;
  readonly names: ReadonlyMap<string, GoFileNames>;
  readonly tests: ReadonlySet<string>;
  /** The import paths that resolve to a package of the run. */
  readonly projectImports: ReadonlySet<string>;
}

const projects = new WeakMap<Database, BoundProject>();
const sources = new WeakMap<Database, GoFactSource>();

function boundOver(project: GoEvaluatedProject): BoundProject {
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
  const projectImports = new Set<string>();
  for (const names of project.facts.files.values()) {
    for (const binding of [...names.imports.values(), ...names.dotImports]) {
      if (binding.scope !== null) {
        projectImports.add(binding.path);
      }
    }
  }
  return {
    roots,
    fileByRoot,
    names: project.facts.files,
    tests,
    projectImports,
  };
}

/**
 * Registers the parsed project with the database, for the value engine
 * and for every fact source over it. A later call replaces the earlier
 * project and forgets what was evaluated.
 */
export function bindGoProject(db: Database, project: GoEvaluatedProject): void {
  bindGoEvaluator(db, project);
  projects.set(db, boundOver(project));
  sources.delete(db);
}

/** The node a key refers to, or null for a key that is not a node of the bound project, such as a name. */
export function goNodeAt(db: Database, key: string): GoNode | null {
  const bound = projects.get(db);
  if (bound === undefined || spanOfKey(key) === null) {
    return null;
  }
  noteKeyRead(db, key);
  return nodeOfKey(bound.roots, key);
}

/** The one fact source for a run's database, for a reader that asks at every site of every body. */
export function factSourceOf(db: Database): GoFactSource {
  let source = sources.get(db);
  if (source === undefined) {
    source = goFactSource(db);
    sources.set(db, source);
  }
  return source;
}

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "type_spec",
  "type_alias",
]);

/**
 * The member names the facts state for a position rather than a field:
 * a range clause's names, an index and a receive. Each value of a
 * multi-value result is a member named by its position.
 */
const POSITION_MEMBERS: ReadonlySet<string> = new Set([
  rangeMember(0),
  rangeMember(1),
]);

const LITERAL_TYPES: ReadonlySet<string> = new Set([
  "interpreted_string_literal",
  "raw_string_literal",
  "int_literal",
  "float_literal",
  "rune_literal",
  "true",
  "false",
]);

/**
 * The fact source for one run's database. With arms, every value it
 * evaluates takes them, as `CallOps.takingArms` reads a call.
 */
export function goFactSource(
  db: Database,
  arms?: ReadonlyMap<string, number>,
): GoFactSource {
  const bound = projects.get(db);
  if (bound === undefined) {
    throw new Error(
      "A Go fact source reads a database that bindGoProject has bound to its project.",
    );
  }
  const nodeAt = (key: string | null): GoNode | null =>
    key === null ? null : goNodeAt(db, key);
  const keepFor = (key: string) =>
    answersFromTestsLeftOut(key, (file) => bound.tests.has(file));
  const writtenFor = (key: string): string | null =>
    writtenAs(db, key, keepFor(key));
  // The rules give nothing for a library call's results, so a reader
  // following `req` in `req, err := http.NewRequest(..)` reaches the call.
  const writtenOrFirstResult = (key: string): string | null =>
    writtenFor(key) ?? firstResultOf(db, key);
  // A name has no node, so its value is what it was written as.
  const valueNode = (key: string): GoNode | null =>
    nodeAt(key) ?? nodeAt(writtenFor(key));
  const evaluated = (node: GoNode, site?: string): Value =>
    evaluatedValue(node, db, site, arms);
  // The argument as the call writes it, so a name is read where the call reads it.
  const argumentNode = (at: ArgumentRead | undefined): GoNode | null => {
    const call = at === undefined ? null : nodeAt(at.call);
    if (call?.type !== "call_expression" || typeof at?.at !== "number") {
      return null;
    }
    return argumentsOf(call)[at.at] ?? null;
  };
  const namesOf = (node: GoNode): GoFileNames | null => {
    const file = bound.fileByRoot.get(node.tree.rootNode.id);
    return file === undefined ? null : (bound.names.get(file) ?? null);
  };
  const declaredBy = (key: string | null): GoNode | null => {
    const declaration = key === null ? null : nodeAt(writtenFor(key));
    return declaration !== null && TYPE_DECLARATIONS.has(declaration.type)
      ? declaration.childForFieldName("type")
      : null;
  };
  const resolveType: ResolveType = (named) => {
    const names = namesOf(named);
    return declaredBy(names === null ? null : typeKeyOf(names, named));
  };
  // A type key is a type written out, or a name a type spec binds.
  const typeNodeOf = (typeKey: string): GoNode | null =>
    nodeAt(typeKey) ?? declaredBy(typeKey);
  const declaredTypeOf = (key: string): GoNode | null => {
    const types = db.lookup("instanceOf", 0, key);
    const [only] = types;
    return types.length === 1 && only !== undefined
      ? typeNodeOf(String(only[1]))
      : null;
  };
  const typeAccepted = (key: string, origin: Typed): boolean =>
    typesOf(db, key).some((type) =>
      originsOf(db, type).some(
        (found) =>
          origin.importedFrom.includes(found.module) &&
          (origin.named === undefined || origin.named.includes(found.name)),
      ),
    );
  const copingFor = (key: string): GoCoping | null => {
    const node = nodeAt(key);
    const names = node === null ? null : namesOf(node);
    return node === null || names === null
      ? null
      : copingAt(node, { names, source: factSourceOf(db) });
  };

  return {
    db,
    declaredTypeOf,
    resolveType,
    read: () => undefined,
    writtenAs: writtenOrFirstResult,
    writtenAsEach: (key) => {
      const each = everyWrittenAs(db, key).filter(keepFor(key));
      const call = each.length === 0 ? firstResultOf(db, key) : null;
      return call === null ? each : [call];
    },
    writtenUnder: (key, site) => writtenAsUnder(db, key, site),
    anchorCalls: (key) => anchorCallsOf(db, key),
    importedFrom: (key, module) =>
      originsOf(db, key).some((origin) => origin.module === module),
    importedAs: (key, module) =>
      originsOf(db, key)
        .filter((origin) => origin.module === module)
        .map((origin) => origin.name),
    importSpecifierOf: (key) => importSpecifierOf(db, key),
    declarationOf: (key) => declarationOf(db, key),
    importsProjectFile: (module) => bound.projectImports.has(module),
    memberName: (stated) =>
      POSITION_MEMBERS.has(stated) || /^\d+$/.test(stated) ? null : stated,
    constructedClass: (callee) => constructedType(db, callee, nodeAt),
    shapeOf: (key) => {
      const node = nodeAt(key);
      return node === null ? null : literalKindOf(node, resolveType);
    },
    writtenItemsOf: (key) => {
      const node = nodeAt(key);
      return node === null ? null : listItemsOf(node, resolveType);
    },
    formOf: (key) => formOf(nodeAt(key), resolveType),
    textOf: (key) => nodeAt(key)?.text ?? nameIn(key),
    lineOf: (key) => {
      const node = nodeAt(key);
      return node === null ? null : node.startPosition.row + 1;
    },
    extendValue: (key, ops) => {
      const node = nodeAt(key);
      return node === null ? ops : Object.assign(ops, { ast: () => node });
    },
    literalOf: (key) => {
      const node = nodeAt(key);
      return node !== null && LITERAL_TYPES.has(node.type)
        ? scalarOf(evaluated(node))
        : null;
    },
    writesNothing: (key) => nodeAt(key)?.type === "nil",
    nameOf: (key, unsettled) => {
      const node = valueNode(key);
      const settled = node === null ? null : literalOfValue(evaluated(node));
      if (settled !== null || unsettled !== "reference") {
        return settled;
      }
      return nodeAt(key) === null
        ? referenceName({ root: nameIn(key), fields: [] })
        : null;
    },
    argOf: (key): EffectArg => {
      const node = valueNode(key);
      return node === null
        ? { kind: "identifier", name: nameIn(key) }
        : effectArgOf(node, (one) => evaluated(one));
    },
    encodedOf: (key) => {
      const call = firstResultCall(db, key);
      return codedBy(
        codecCalled(db, call, ENCODERS) ??
          streamCodecCalled(db, call, STREAM_ENCODERS, writtenFor),
      );
    },
    decodedOf: (call) =>
      codedBy(
        codecCalled(db, call, DECODERS) ??
          streamCodecCalled(db, call, STREAM_DECODERS, writtenFor),
      ),
    decodedInto: (call, methods = []) =>
      fillingDecoderCalled(db, call, writtenFor) ??
      fillingMethodCalled(db, call, methods, typeAccepted),
    typedAs: (call, origin) => {
      const receiver = receiverOf(db, call);
      return receiver !== null && typeAccepted(receiver, origin);
    },
    valueTypedAs: (key, origin) => typeAccepted(key, origin),
    declares: (call, module) => {
      const receiver = receiverOf(db, call);
      return (
        receiver !== null &&
        typesOf(db, receiver).some((type) =>
          originsOf(db, type).some((found) => found.module === module),
        )
      );
    },
    typeShapeOf: (key): TypeShape | null => {
      const node = nodeAt(key);
      if (node !== null) {
        return writtenShapeOf(node, resolveType);
      }
      // Go writes a value in the shape of its declared type, whatever
      // was assigned to it, so a name with one declared type reads as that.
      const declared = declaredTypeOf(key);
      if (declared !== null) {
        return shapeOfType(declared, resolveType);
      }
      const written = nodeAt(writtenFor(key));
      return written === null ? null : writtenShapeOf(written, resolveType);
    },
    spellsGlobal: (key, path) => globalPathOf(db, key) === path,
    callsGlobal: (call, path) => {
      const callee = calleeOf(db, call);
      const node = callee === null ? null : nodeAt(callee);
      const names = node === null ? null : namesOf(node);
      if (node?.type === "identifier" && names !== null) {
        return node.text === path && readName(names, node).kind === "universe";
      }
      return callee !== null && globalPathOf(db, callee) === path;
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
    urlOf: (key, site, at) => {
      const node = argumentNode(at) ?? valueNode(key);
      return node === null ? null : requestUrlOf(evaluated(node, site));
    },
    fieldReadingOf: (key, name, at) => {
      const node = argumentNode(at) ?? valueNode(key);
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
      const receiverType = node === null ? null : receiverTypeOf(node);
      const names = receiverType === null ? null : namesOf(receiverType);
      const typeKey =
        receiverType === null || names === null
          ? null
          : typeKeyOf(names, receiverType);
      if (typeKey === null) {
        return [];
      }
      // A struct literal calls the type's name, which binds its type spec.
      const declared = db
        .lookup("binds", 0, typeKey)
        .map((row) => String(row[1]));
      askResolution(db, [typeKey, ...declared], "wantedSites");
      return [
        ...new Set(
          [typeKey, ...declared].flatMap((cls) => allocationSitesOf(db, cls)),
        ),
      ];
    },
    forksOf: (call) => {
      const node = nodeAt(call);
      return node?.type === "call_expression"
        ? forksAt(argumentsOf(node), db, arms ?? new Map())
        : null;
    },
    takingArms: (taken) => goFactSource(db, taken),
    splatsOf: (call) => {
      const node = nodeAt(call);
      const spread =
        node?.type === "call_expression"
          ? argumentsOf(node).findIndex(
              (argument) => argument.type === "variadic_argument",
            )
          : -1;
      return { positionalFrom: spread === -1 ? null : spread, keywords: false };
    },
    comesTo: (key) => valuesComingTo(db, key),
    givesBack: (key) => {
      askResolution(db, [key], "wanted");
      return givenBackFunction(db, key);
    },
    defaultedAt: (key) => copingFor(key)?.coping === "defaulted",
    fallbackOf: (key) => {
      const node = nodeAt(key);
      const fallback = copingFor(key)?.fallback ?? null;
      const names = node === null ? null : namesOf(node);
      return fallback === null || names === null
        ? null
        : nodeKey(names.path, fallback);
    },
  };
}

/** The name at the end of a name key, `/app#prefix` to `prefix`. */
function nameIn(key: string): string {
  return key.slice(key.lastIndexOf("#") + 1);
}

/** The callee of the call at the key, or null when it is not one call. */
function calleeOf(db: Database, call: string): string | null {
  const [row, ...more] = db.lookup("call", 0, call);
  return row === undefined || more.length > 0 ? null : String(row[1]);
}

/** What a method call is made on, `s.client` in `s.client.Do(req)`, or null for a call with no receiver. */
function receiverOf(db: Database, call: string): string | null {
  const callee = calleeOf(db, call);
  return callee === null ? null : (onlyRead(db, callee)?.object ?? null);
}

/**
 * The call a value is the first result of: the call itself, or the call
 * `body, err := json.Marshal(v)` reads `body` off, since a Go function
 * gives back its value before its error. A library call's results have
 * nothing written behind them, so the name is followed to where it binds.
 */
function firstResultCall(db: Database, key: string): string {
  return firstResultOf(db, key) ?? key;
}

/** The call a name is read off the first result of, or null when it is no call's first result. */
function firstResultOf(db: Database, key: string): string | null {
  for (const bound of [
    key,
    ...db.lookup("binds", 0, key).map((row) => String(row[1])),
  ]) {
    const read = onlyRead(db, bound);
    if (
      read !== null &&
      read.member === "0" &&
      calleeOf(db, read.object) !== null
    ) {
      return read.object;
    }
  }
  return null;
}

/** The values a value comes to, less the types it is an instance of, which the rules reach to find its methods. */
function valuesComingTo(db: Database, key: string): string[] {
  askResolution(db, [key], "wanted");
  return answersFor(db, "wantedComesTo", key).filter(
    (to) => db.lookup("instanceOf", 1, to).length === 0,
  );
}

/** Where a name came from, as the import path and the name the package exports, `*` for the package. */
function originsOf(
  db: Database,
  key: string,
): { module: string; name: string }[] {
  askResolution(db, [key], "wantedNameOrigin");
  return db
    .lookup("wantedComesFrom", 0, key)
    .map((row) => ({ module: String(row[1]), name: String(row[2]) }));
}

/** Every call the anchor rules reach behind a value. */
function anchorCallsOf(db: Database, key: string): string[] {
  askResolution(db, [key], "wantedAnchor");
  return db.lookup("wantedAnchorCall", 0, key).map((row) => String(row[1]));
}

/** The types a value is declared as: its own `instanceOf` rows, and the types the rules follow to it. */
function typesOf(db: Database, key: string): string[] {
  return [
    ...new Set([
      ...db.lookup("instanceOf", 0, key).map((row) => String(row[1])),
      ...declaredTypesOf(db, key),
    ]),
  ];
}

/** The rows of an import of the name, left out where the row is under a package directory, which no file states it imports. */
function importRowsOf(db: Database, key: string): (readonly unknown[])[] {
  return db
    .lookup("imports", 0, key)
    .filter((row) => db.lookup("importsModule", 1, String(row[1])).length > 0);
}

/** The import path a name is bound to, for a name an import binds. */
function importPathOf(db: Database, key: string): string | null {
  const paths = new Set(importRowsOf(db, key).map((row) => String(row[1])));
  const [one] = paths;
  return paths.size === 1 && one !== undefined ? one : null;
}

/** What one member read gives: the object it reads off and the member's name. */
function onlyRead(
  db: Database,
  key: string,
): { object: string; member: string } | null {
  const [read, ...more] = db.lookup("readsProperty", 0, key);
  return read === undefined || more.length > 0
    ? null
    : { object: String(read[1]), member: String(read[2]) };
}

/** The import path a value comes from: the one its name is bound to, or the package `things.Thing` reads `Thing` off. */
function importSpecifierOf(db: Database, key: string): string | null {
  const read = onlyRead(db, key);
  return (
    importPathOf(db, key) ??
    (read === null ? null : importPathOf(db, read.object))
  );
}

/**
 * The file and name a value is declared under at the top of a package:
 * the declaration a name binds, or the member a package exports that
 * `things.Thing` reads off its import.
 */
function declarationOf(db: Database, key: string): Declaration | null {
  const read = onlyRead(db, key);
  const exported = [
    ...db.lookup("exportsAs", 2, key),
    ...db
      .lookup("binds", 0, key)
      .flatMap((row) => db.lookup("exportsAs", 2, String(row[1]))),
    ...(read === null
      ? []
      : db
          .lookup("imports", 0, read.object)
          .flatMap((row) => db.lookup("exportsAs", 0, String(row[1])))
          .filter((row) => row[1] === read.member)),
  ];
  const [row] = exported;
  return row === undefined
    ? null
    : { file: fileOfKey(String(row[2])), name: String(row[1]) };
}

/**
 * The global path a value is spelled as through the file's imports: the
 * import path, then each member read off it, `os.Stdout` and
 * `net/http.DefaultClient`. Null for a value no import spells.
 */
function globalPathOf(db: Database, key: string): string | null {
  const spelled = new Set(
    importRowsOf(db, key).map((row) =>
      row[2] === "*" ? String(row[1]) : `${String(row[1])}.${String(row[2])}`,
    ),
  );
  if (spelled.size > 0) {
    const [one] = spelled;
    return spelled.size === 1 && one !== undefined ? one : null;
  }
  const read = onlyRead(db, key);
  const object = read === null ? null : globalPathOf(db, read.object);
  return object === null ? null : `${object}.${read?.member}`;
}

/** The type a method's receiver is declared as, through a pointer, for a node inside the method. */
function receiverTypeOf(node: GoNode): GoNode | null {
  const method = enclosingFunction(node);
  if (method?.type !== "method_declaration") {
    return null;
  }
  const receiver = method
    .childForFieldName("receiver")
    ?.namedChildren.find((child) => child.type === "parameter_declaration");
  const type = receiver?.childForFieldName("type") ?? null;
  return type === null ? null : baseOfType(type);
}

/**
 * The type a call to a project function whose name starts with `New`
 * constructs: the `T` it returns, `T` or `*T`, alone or before an error.
 * Null for any other callee, such as a library's function, whose return
 * type the run cannot see.
 */
function constructedType(
  db: Database,
  callee: string,
  nodeAt: (key: string | null) => GoNode | null,
): string | null {
  const fn = nodeAt(calledFunctionKey(db, callee));
  const name =
    fn?.type === "function_declaration" ? fn.childForFieldName("name") : null;
  if (fn === null || name === null || !CONSTRUCTOR_NAME.test(name.text)) {
    return null;
  }
  const result = fn.childForFieldName("result");
  const returned =
    result?.type === "parameter_list" ? soleResultBeforeError(result) : result;
  const type = returned === null ? null : typeNameOf(baseOfType(returned));
  return type === null || isUniverseName(type) ? null : type;
}

/** `New` alone or before a capital, as `NewRouter`, and never a word such as `Newest`. */
const CONSTRUCTOR_NAME = /^New($|[A-Z_])/;

/** The type of a result list's first result, when the list is that result alone or it and an `error`. */
function soleResultBeforeError(list: GoNode): GoNode | null {
  const types = list.namedChildren
    .filter((child) => child.type === "parameter_declaration")
    .map((declaration) => declaration.childForFieldName("type"));
  const [first, second, ...more] = types;
  if (first === undefined || first === null || more.length > 0) {
    return null;
  }
  return second === undefined || second?.text === "error" ? first : null;
}

const TYPE_NAMES: Record<string, (type: GoNode) => string | null> = {
  type_identifier: (type) => type.text,
  qualified_type: (type) => type.childForFieldName("name")?.text ?? null,
  generic_type: (type) => {
    const named = type.childForFieldName("type");
    return named === null ? null : typeNameOf(named);
  },
};

function typeNameOf(type: GoNode): string | null {
  return TYPE_NAMES[type.type]?.(type) ?? null;
}

/** How the source wrote the value at a node. A key with no node is a name, since only a name is keyed by its scope. */
function formOf(node: GoNode | null, resolve: ResolveType): ValueForm {
  if (node === null) {
    return "name";
  }
  if (node.type === "func_literal") {
    return "function";
  }
  return literalKindOf(node, resolve) === "object" ? "object" : "other";
}

/** The value at a node as an effect argument: a literal it settles to, a call with its arguments, or the expression as written. */
function effectArgOf(
  node: GoNode,
  evaluate: (node: GoNode) => Value,
): EffectArg {
  if (node.type === "nil") {
    return { kind: "null" };
  }
  const value = evaluate(node);
  const text = literalOfValue(value);
  if (text !== null) {
    return { kind: "string", value: text };
  }
  const scalar = scalarOf(value);
  if (typeof scalar === "number") {
    return { kind: "number", value: scalar };
  }
  if (typeof scalar === "boolean") {
    return { kind: "boolean", value: scalar };
  }
  if (node.type === "call_expression") {
    return {
      kind: "call",
      callee: node.childForFieldName("function")?.text ?? node.text,
      args: argumentsOf(node).map((argument) =>
        effectArgOf(argument, evaluate),
      ),
    };
  }
  return { kind: "identifier", name: node.text };
}

/**
 * The value with each hole named in `bindings` read as the string it is
 * bound to, as a loop variable is when a route table walks the loop.
 */
function withBindings(
  value: Value,
  bindings: ReadonlyMap<string, string>,
): Value {
  if (
    bindings.size === 0 ||
    (value.kind !== "hole" && value.kind !== "string")
  ) {
    return value;
  }
  return stringValue(
    normalizePieces(
      piecesOf(value).map((piece) => {
        const bound =
          piece.kind === "hole" ? bindings.get(piece.name) : undefined;
        return bound === undefined ? piece : textPiece([bound]);
      }),
    ),
  );
}

/**
 * The literal text on either side of each piece of a string the
 * evaluator did not settle, which is the form the SQL reader takes. Null
 * for a value that is not a string.
 */
function literalParts(value: Value): string[] | null {
  if (value.kind !== "string") {
    return null;
  }
  const parts: string[] = [""];
  for (const piece of value.pieces) {
    const only = piece.kind === "text" ? piece.options : [];
    if (only.length === 1) {
      parts[parts.length - 1] += only[0] ?? "";
      continue;
    }
    parts.push("");
  }
  return parts;
}

/**
 * A function of the standard library that encodes or decodes the
 * argument at `argument`. A decoder that writes what it decoded into an
 * argument says which one in `fills`.
 */
interface Codec {
  readonly module: string;
  readonly name: string;
  readonly argument: number;
  readonly codec: string;
  readonly fills?: number;
}

/** `json.Marshal(v)` and `json.MarshalIndent(v, "", "  ")` encode `v`. */
const ENCODERS: readonly Codec[] = [
  { module: "encoding/json", name: "Marshal", argument: 0, codec: "json" },
  {
    module: "encoding/json",
    name: "MarshalIndent",
    argument: 0,
    codec: "json",
  },
];

/** `json.Unmarshal(body, &v)` decodes `body` into `v`. */
const DECODERS: readonly Codec[] = [
  {
    module: "encoding/json",
    name: "Unmarshal",
    argument: 0,
    codec: "json",
    fills: 1,
  },
];

/**
 * A function that builds an encoder or a decoder on a stream, and the
 * method that codes. `json.NewEncoder(w).Encode(v)` encodes `v`, the
 * method's argument, and `json.NewDecoder(r).Decode(&v)` decodes `r`,
 * the argument the decoder was built on, into `v`, the method's argument
 * at `fills`.
 */
interface StreamCodec {
  readonly module: string;
  readonly name: string;
  readonly method: string;
  readonly argument: {
    readonly of: "method" | "builder";
    readonly at: number;
  };
  readonly codec: string;
  readonly fills?: number;
}

const STREAM_ENCODERS: readonly StreamCodec[] = [
  {
    module: "encoding/json",
    name: "NewEncoder",
    method: "Encode",
    argument: { of: "method", at: 0 },
    codec: "json",
  },
];

const STREAM_DECODERS: readonly StreamCodec[] = [
  {
    module: "encoding/json",
    name: "NewDecoder",
    method: "Decode",
    argument: { of: "builder", at: 0 },
    codec: "json",
    fills: 0,
  },
];

function argumentAt(db: Database, call: string, at: number): string | null {
  const row = db
    .lookup("callArg", 0, call)
    .find((one) => Number(one[1]) === at);
  return row === undefined ? null : String(row[2]);
}

/** The codec a call of one of the functions is, and the argument it codes. */
function codecCalled(
  db: Database,
  call: string,
  table: readonly Codec[],
): CodecRead | null {
  const callee = calleeOf(db, call);
  if (callee === null) {
    return null;
  }
  for (const origin of originsOf(db, callee)) {
    const found = table.find(
      (one) => one.module === origin.module && one.name === origin.name,
    );
    const value =
      found === undefined ? null : argumentAt(db, call, found.argument);
    if (found !== undefined && value !== null) {
      return {
        codec: found.codec,
        value,
        fills: filledAt(db, call, found.fills),
      };
    }
  }
  return null;
}

/** What one call of a codec in a table reads: the encoding, the argument it codes, and the argument a decoder fills, or null. */
interface CodecRead {
  readonly codec: string;
  readonly value: string;
  readonly fills: string | null;
}

/** The codec and the argument it codes, which is what `encodedOf` and `decodedOf` say. */
function codedBy(
  read: CodecRead | null,
): { codec: string; value: string } | null {
  return read === null ? null : { codec: read.codec, value: read.value };
}

function filledAt(
  db: Database,
  call: string,
  at: number | undefined,
): string | null {
  return at === undefined ? null : argumentAt(db, call, at);
}

/** What a decoder of the standard library fills, called in place or through a decoder built on a stream. */
function fillingDecoderCalled(
  db: Database,
  call: string,
  writtenFor: (key: string) => string | null,
): DecodedInto | null {
  const read =
    codecCalled(db, call, DECODERS) ??
    streamCodecCalled(db, call, STREAM_DECODERS, writtenFor);
  if (read === null || read.fills === null) {
    return null;
  }
  return { codec: read.codec, value: read.value, into: read.fills };
}

/** What a library method a pack lists fills, when the call's receiver is of the type it is declared on. */
function fillingMethodCalled(
  db: Database,
  call: string,
  methods: readonly FillingMethod[],
  typeAccepted: (key: string, origin: Typed) => boolean,
): DecodedInto | null {
  const callee = calleeOf(db, call);
  const read = callee === null ? null : onlyRead(db, callee);
  if (read === null) {
    return null;
  }
  for (const method of methods) {
    if (
      method.method !== read.member ||
      !typeAccepted(read.object, method.on)
    ) {
      continue;
    }
    const into = argumentAt(db, call, method.into);
    return into === null
      ? null
      : { codec: method.codec, value: read.object, into };
  }
  return null;
}

/** The codec a method call on a stream encoder or decoder is, kept in a name or called in place. */
function streamCodecCalled(
  db: Database,
  call: string,
  table: readonly StreamCodec[],
  writtenFor: (key: string) => string | null,
): CodecRead | null {
  const callee = calleeOf(db, call);
  const read = callee === null ? null : onlyRead(db, callee);
  if (read === null) {
    return null;
  }
  const { object, member } = read;
  const builder = calleeOf(db, object) === null ? writtenFor(object) : object;
  const builtBy = builder === null ? null : calleeOf(db, builder);
  if (builder === null || builtBy === null) {
    return null;
  }
  for (const origin of originsOf(db, builtBy)) {
    const found = table.find(
      (one) =>
        one.module === origin.module &&
        one.name === origin.name &&
        one.method === member,
    );
    if (found === undefined) {
      continue;
    }
    const coded = found.argument.of === "method" ? call : builder;
    const value = argumentAt(db, coded, found.argument.at);
    return value === null
      ? null
      : { codec: found.codec, value, fills: filledAt(db, call, found.fills) };
  }
  return null;
}
