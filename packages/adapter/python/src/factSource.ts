/**
 * What this adapter hands the ops in `@suss/recognize/ops`, so a pack
 * declared with `@suss/recognize` runs over Python the way it runs over
 * TypeScript. Python states every fact before discovery, so nothing is
 * read on demand. A bare name is keyed by its scope and has no node of its
 * own, so a name is read through what it was written as.
 */

import { referenceName } from "@suss/behavioral-ir";
import {
  answersFor,
  classBodyCalls,
  fileOfKey,
  givenBackFunction,
  hasNoSource,
  nameOfKey,
  partsOfKey,
  staysInItsFunction,
} from "@suss/resolution";
import {
  fieldReadingOf,
  literalOf as literalOfValue,
  requestUrlOf,
  scalarOf,
  UNREAD_FIELD,
} from "@suss/values";

import {
  field,
  numberLiteralValue,
  rangeOf,
  stringLiteralValue,
} from "./ast.js";
import { copingAt, environmentReadsOf } from "./envReads.js";
import { decoderCalled, encoderCalled } from "./facts/languageWords.js";
import {
  anchorCallsOf,
  builtEarlier,
  callConstructionOrigins,
  callersIn,
  containedValues,
  environmentsAt,
  handedNamesAt,
  objectReturnedBy,
  originsOf,
  pythonProgram,
  resolveCalls,
  resolveStreamObjects,
  usesOf,
  writtenValueOf,
  writtenValuesOf,
} from "./facts/resolve.js";
import {
  callArguments,
  callSplats,
  localsGiven,
  readKey,
} from "./facts/values.js";
import { type CallTime, callTimesOf, isSettled } from "./folderTimes.js";
import {
  isClassName,
  modelNamed,
  returnTypeName,
  settledCallee,
  topPackage,
} from "./modelNames.js";
import { argOf } from "./paths/effects.js";
import { writtenShapeOf } from "./paths/returnedShape.js";
import { receiverTypeOrigins } from "./receiverTypes.js";
import { scopeAt } from "./scope.js";
import { isBuiltin } from "./stdlibNames.js";
import {
  constructionSitesOf,
  evaluatedValue,
  forksAt,
  localWithKey,
  moduleOf,
  nodeOfResolutionKey,
} from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type {
  ArgumentRead,
  EffectArg,
  FactSource,
  Typed,
  ValueForm,
} from "@suss/extractor";
import type { Value } from "@suss/values";
import type { SubjectOrigin } from "./facts/resolve.js";
import type { CallArgument } from "./facts/values.js";
import type { PyNode } from "./parser.js";

/** A fact source with the run's whole database, which the rules this adapter asks read. */
export type PythonFactSource = FactSource & { readonly db: Database };

const sources = new WeakMap<Database, PythonFactSource>();

/** The one fact source for a run's database, for a reader that asks at every site of every body. */
export function factSourceOf(db: Database): PythonFactSource {
  let source = sources.get(db);
  if (source === undefined) {
    source = pythonFactSource(db);
    sources.set(db, source);
  }
  return source;
}

/**
 * The fact source for one run's database. With arms, every value it
 * evaluates takes them, as `CallOps.takingArms` reads a call. With a time,
 * the arguments of that call are what `CallOps.eachTime` says they are then.
 */
export function pythonFactSource(
  db: Database,
  arms?: ReadonlyMap<string, number>,
  time?: CallTime,
): PythonFactSource {
  const nodeAt = (key: string | null): PyNode | null =>
    key === null ? null : nodeOfResolutionKey(key, db);
  const localOf = (key: string): string | null => localWithKey(key, db);
  const exportThen = (key: string): string | null => {
    const part = time?.partAt(key) ?? null;
    return part === null ? null : (time?.exportRead(part) ?? null);
  };
  const writtenThen = (key: string): string | null => {
    const exported = exportThen(key);
    return writtenValueOf(db, exported ?? key) ?? exported;
  };
  const eachWrittenThen = (key: string): readonly string[] => {
    const exported = exportThen(key);
    const written = writtenValuesOf(db, exported ?? key);
    return written.length > 0 || exported === null ? written : [exported];
  };
  const evaluatedThen = (argument: PyNode, then: CallTime): Value | null => {
    const value = then.valueOf(argument);
    if (isSettled(value)) {
      return value;
    }

    const exported = then.exportRead(argument);
    const node =
      exported === null
        ? null
        : (nodeAt(writtenValueOf(db, exported)) ?? nodeAt(exported));
    return node === null ? null : evaluatedValue(node, db);
  };
  const evaluated = (node: PyNode, site?: string): Value =>
    (time?.isArgument(node) === true ? evaluatedThen(node, time) : null) ??
    evaluatedValue(node, db, site, arms);
  // A name has no node, so its value is what it was written as.
  const valueNode = (key: string): PyNode | null =>
    time?.partAt(key) ?? nodeAt(key) ?? nodeAt(writtenValueOf(db, key));
  // The argument as the call writes it, so a name is read at the
  // assignment that reaches the call.
  const argumentNode = (at: ArgumentRead | undefined): PyNode | null => {
    const call = at === undefined ? null : nodeAt(at.call);
    return call === null || at === undefined
      ? null
      : (callArguments(call).find((argument) => writtenAt(argument, at))
          ?.node ?? null);
  };
  /** The one class of the run that a key comes to, or null. */
  const classBehind = (key: string): string | null => {
    resolveCalls(db, [key]);
    const classes = new Set(
      answersFor(db, "wantedComesTo", key).filter(
        (answer) => nodeAt(answer)?.type === "class_definition",
      ),
    );
    const [only] = classes;
    return classes.size === 1 && only !== undefined ? only : null;
  };
  const classNameOf = (key: string, notFrom: readonly string[]) => {
    // A name is keyed by its scope, so it is read off a mention of it.
    const node = nodeAt(key) ?? mentionOf(db, key);
    if (node === null) {
      // A module's own name is keyed by the file. No function declares
      // it, so only its spelling can say it is a class.
      const name = nameOfKey(key);
      return isClassName(name) ? name : null;
    }
    return modelNamed(node, node, {
      facts: db,
      filePath: fileOfKey(key),
      libraries: new Set(notFrom.map(topPackage)),
    });
  };

  return {
    db,
    read: () => undefined,
    writtenAs: writtenThen,
    writtenAsEach: eachWrittenThen,
    builtEarlier: (key) => builtEarlier(db, exportThen(key) ?? key),
    returnedItemsOf: (call) => {
      resolveCalls(db, [call]);
      const returned = objectReturnedBy(db, call);
      return returned === null ? null : containedValues(db, returned);
    },
    anchorCalls: (key) => anchorCallsOf(db, key),
    importedFrom: (key, module) =>
      originsOf(db, key).some(
        (origin) => importedNameIn(origin, module).length > 0,
      ),
    importedAs: (key, module) =>
      originsOf(db, key).flatMap((origin) => importedNameIn(origin, module)),
    shapeOf: (key) => shapeOf(nodeAt(key)),
    textOf: (key) => nodeAt(key)?.text ?? nameOfKey(key),
    localOf,
    lineOf: (key) => {
      const node = nodeAt(key);
      return node === null ? null : rangeOf(node).start;
    },
    writtenItemsOf: (key) => writtenItemsOf(nodeAt(key)),
    formOf: (key) => formOf(nodeAt(key)),
    extendValue: (key, ops) => {
      const node = nodeAt(key);
      return node === null ? ops : Object.assign(ops, { ast: () => node });
    },
    literalOf: (key) => literalOf(nodeAt(key)),
    writesNothing: (key) => nodeAt(key)?.type === "none",
    dropped: (call, owned) =>
      droppedInItsFunction(db, call, nodeAt(call), owned),
    nameOf: (key, unsettled) => {
      const node = valueNode(key);
      const settled = node === null ? null : literalOfValue(evaluated(node));
      if (settled !== null || unsettled !== "reference") {
        return settled;
      }
      const root = nodeAt(key) === null ? nameOfKey(key) : localOf(key);
      return root === null ? null : referenceName({ root, fields: [] });
    },
    argOf: (key): EffectArg => {
      const node = valueNode(key);
      const arg: EffectArg =
        node === null
          ? { kind: "identifier", name: nameOfKey(key) }
          : argOf(node, db);
      const local = arg?.kind === "identifier" ? localOf(key) : null;
      return local === null ? arg : { kind: "identifier", name: local };
    },
    encodedOf: (key) => encodedBy(db, key),
    decodedOf: (key) => decodedBy(db, key),
    valueTypedAs: (key, origin) => valueTyped(db, key, origin),
    typeShapeOf: (key) => {
      const node = nodeAt(key);
      return node === null ? { type: "unknown" } : writtenShapeOf(node);
    },
    spellsGlobal: (key, path) => importPathOf(db, key) === path,
    callsGlobal: (call, path) => {
      const node = nodeAt(call);
      const callee = node?.type === "call" ? field(node, "function") : null;
      return (
        callee !== null &&
        (isBuiltin(callee, scopeAt(callee, moduleOf(callee)), path) ||
          calleePathOf(db, call) === path)
      );
    },
    // `callArgCount` counts every argument the call writes, keywords too.
    positionalCount: (call) => {
      const node = nodeAt(call);
      return node === null
        ? 0
        : callArguments(node).filter(
            (argument) => argument.kind === "positional",
          ).length;
    },
    globalsReaching: (key) => streamsReaching(db, key),
    handedReaching: (key) => handedNamesAt(db, key),
    evaluatedOf: (key) => {
      const node = valueNode(key);
      return node === null ? null : scalarOf(evaluated(node));
    },
    urlOf: (key, site, at) => {
      const node = argumentNode(at) ?? valueNode(key);
      if (node === null) {
        return null;
      }
      const value = evaluated(node, site);
      return requestUrlOf(value);
    },
    fieldReadingOf: (key, name, at) => {
      const node = argumentNode(at) ?? valueNode(key);
      return node === null
        ? UNREAD_FIELD
        : fieldReadingOf(evaluated(node), name);
    },
    constructionSitesOf: (call) => {
      const node = nodeAt(call);
      return node === null ? [] : constructionSitesOf(node, db);
    },
    forksOf: (call) => {
      const node = nodeAt(call);
      return node?.type === "call"
        ? forksAt(
            callArguments(node).map((argument) => argument.node),
            db,
            arms ?? new Map(),
          )
        : null;
    },
    takingArms: (taken) => pythonFactSource(db, taken, time),
    eachTimeOf: (call) => {
      // A source for one of the times has no more times in it.
      const node = time === undefined ? nodeAt(call) : null;
      const times =
        node?.type === "call" ? callTimesOf(db, node, fileOfKey(call)) : null;
      return times?.map((one) => pythonFactSource(db, arms, one)) ?? null;
    },
    splatsOf: (call) => {
      const node = nodeAt(call);
      return node?.type === "call"
        ? callSplats(node)
        : { positionalFrom: null, keywords: false };
    },
    partsOf: (key) => {
      const node = valueNode(key);
      return node === null ? null : literalParts(evaluated(node));
    },
    classNameOf,
    classKeyOf: (key, notFrom) => {
      const name = classNameOf(key, notFrom);
      if (name !== null) {
        // The class the name reaches where the file binds it.
        return classBehind(`${fileOfKey(key)}#${name}`);
      }
      // Nobody writes a name where paths meet, so the facts alone say what it is.
      return hasNoSource(key) ? classBehind(key) : null;
    },
    comesTo: (key) => {
      const from = exportThen(key) ?? key;
      resolveCalls(db, [from]);
      return answersFor(db, "wantedComesTo", from);
    },
    classBodyCalls: (key) =>
      classBodyCalls(db, [key], pythonProgram(db)).get(key) ?? [],
    givesBack: (key) => {
      resolveCalls(db, [key]);
      return givenBackFunction(db, key);
    },
    callers: callersIn(db),
    importSpecifierOf: (key) => moduleImportedAs(db, key),
    declares: (call, module) =>
      receiverClassesOf(call, db).some((origin) => origin.module === module),
    typedAs: (call, origin) =>
      receiverClassesOf(call, db).some((found) =>
        originAccepts(origin, found),
      ) || receiverCallReturns(call, db, origin),
    defaultedAt: (key) => {
      const node = nodeAt(key);
      return node !== null && copingAt(node, factSourceOf(db)).defaulted;
    },
    fallbackOf: (key) => {
      const node = nodeAt(key);
      return node === null ? null : copingAt(node, factSourceOf(db)).fallback;
    },
    readsFilledIn: (call) =>
      environmentReadsOf(factSourceOf(db)).decidedAt(call),
    unreadCallersOf: (site) =>
      environmentReadsOf(factSourceOf(db)).unreadCallersOf(site),
    runtimePathOf: (key, object) => {
      if (object.origin !== "global") {
        return undefined;
      }
      const spelled = importPathOf(db, key);
      if (spelled !== null && object.paths.includes(spelled)) {
        return spelled;
      }
      // A parameter's default states no facts of its own, so the text of
      // the environment written there says which object it is.
      const listed = (value: string): boolean =>
        object.paths.includes(
          importPathOf(db, value) ?? nodeAt(value)?.text ?? "",
        );
      return environmentsAt(db, key).some(listed) ? object.paths[0] : undefined;
    },
  };
}

/**
 * The dotted path the callee of the call at the key is spelled as through
 * the file's imports: `os.getenv` for `os.getenv(...)`, and for
 * `getenv(...)` after `from os import getenv`.
 */
function calleePathOf(db: Database, call: string): string | null {
  const [row, ...more] = db.lookup("call", 0, call);
  return row === undefined || more.length > 0
    ? null
    : importPathOf(db, String(row[1]));
}

/**
 * Where the class of the call's receiver came from, as its annotation or
 * the call that built it says. A receiver that is itself a call, as in
 * `Session().add(x)`, is the class that call makes.
 */
function receiverClassesOf(
  call: string,
  db: Database,
): readonly SubjectOrigin[] {
  const node = nodeOfResolutionKey(call, db);
  const made = receiverCallOf(node);
  if (made !== null) {
    return callConstructionOrigins(db, readKey(fileOfKey(call), made, null));
  }
  const receiver = receiverNamed(node);
  return receiver === null
    ? []
    : receiverTypeOrigins(receiver, { facts: db, filePath: fileOfKey(call) });
}

/** The call a method is called on, `Session()` in `Session().add(x)`, or null. */
function receiverCallOf(call: PyNode | null): PyNode | null {
  const callee = call?.type === "call" ? field(call, "function") : null;
  const receiver =
    callee?.type === "attribute" ? field(callee, "object") : null;
  return receiver?.type === "call" ? receiver : null;
}

/**
 * Whether the call's receiver is a call to a project function that says
 * it returns one of the origin's types, in a file that imports one of
 * its modules: `Orders.query()` in `Orders.query().first()`, when
 * `query` is declared `-> Query` beside `from sqlalchemy.orm import
 * Query`. Python states no return types for a library's methods, so only
 * a function the project wrote can say.
 */
function receiverCallReturns(
  call: string,
  db: Database,
  origin: Typed,
): boolean {
  const node = nodeOfResolutionKey(call, db);
  const callee = node === null ? null : field(node, "function");
  const receiver =
    callee?.type === "attribute" ? field(callee, "object") : null;
  const made = receiver?.type === "call" ? field(receiver, "function") : null;
  if (made === null) {
    return false;
  }
  const settled = settledCallee({ facts: db, filePath: fileOfKey(call) }, made);
  const returned = settled === undefined ? null : returnTypeName(db, settled);
  if (settled === undefined || returned === null) {
    return false;
  }
  return (
    (origin.named === undefined || origin.named.includes(returned)) &&
    db
      .lookup("importsModule", 0, fileOfKey(settled))
      .some((row) =>
        origin.importedFrom.some((module) => inModule(String(row[1]), module)),
      )
  );
}

/**
 * The name a method call is made on, `client` in `client.query(...)`, or
 * the one a member read is read off, `client` in `client.users`.
 * Python declares no method types, so the class behind that name, from
 * its annotation or the call that built it, is what declares the method.
 */
function receiverNamed(call: PyNode | null): PyNode | null {
  const callee =
    call === null || call.type === "attribute" ? call : field(call, "function");
  const receiver =
    callee?.type === "attribute" ? field(callee, "object") : null;
  return receiver?.type === "identifier" ? receiver : null;
}

/** Whether the call writes this argument where the read says. */
function writtenAt(argument: CallArgument, at: ArgumentRead): boolean {
  return typeof at.at === "number"
    ? argument.kind === "positional" && argument.position === at.at
    : argument.kind === "keyword" && argument.name === at.at.keyword;
}

/**
 * The dotted path a value is spelled as through the file's imports:
 * `sys.stdout` for `sys.stdout` after `import sys`, and for `stdout`
 * after `from sys import stdout`. Null for a value no import spells, such
 * as a parameter that happens to be called `sys`.
 */
function importPathOf(db: Database, key: string): string | null {
  const imported = new Set(
    db
      .lookup("imports", 0, key)
      .filter((row) => db.lookup("importsModule", 1, String(row[1])).length > 0)
      .map((row) =>
        row[2] === "*" ? String(row[1]) : `${String(row[1])}.${String(row[2])}`,
      ),
  );
  const [one] = imported;
  if (imported.size > 0) {
    return imported.size === 1 && one !== undefined ? one : null;
  }
  const [read, ...more] = db.lookup("readsProperty", 0, key);
  if (read === undefined || more.length > 0) {
    return null;
  }
  const object = importPathOf(db, String(read[1]));
  return object === null ? null : `${object}.${String(read[2])}`;
}

/** The output streams the rules followed into a value, each as the path that spells it. */
function streamsReaching(db: Database, key: string): string[] {
  resolveStreamObjects(
    db,
    db.facts("streamObject").map((row) => String(row[0])),
  );
  return db.lookup("wantedStreamValue", 0, key).flatMap((row) => {
    const path = importPathOf(db, String(row[1]));
    return path === null ? [] : [path];
  });
}

/**
 * The argument a call of one of the standard library's encoders encodes,
 * read off the call's facts: `json.dumps(report)` is `report` under
 * `json` when `json` is the module the file imported.
 */
function encodedBy(
  db: Database,
  call: string,
): { codec: string; value: string } | null {
  return handedTo(encoderCalled, db, call);
}

/** The argument a call of one of the decoders decodes, `body` in `json.loads(body)`, read the same way. */
function decodedBy(
  db: Database,
  call: string,
): { codec: string; value: string } | null {
  return handedTo(decoderCalled, db, call);
}

function handedTo(
  called: typeof encoderCalled,
  db: Database,
  call: string,
): { codec: string; value: string } | null {
  for (const [, callee] of db.lookup("call", 0, call)) {
    for (const [, object, name] of db.lookup(
      "readsProperty",
      0,
      String(callee),
    )) {
      const codec = called(String(name), (module) =>
        originsOf(db, String(object)).some((origin) =>
          importedNameIn(origin, module).includes("*"),
        ),
      );
      if (codec === null) {
        continue;
      }
      const value = db
        .lookup("callArg", 0, call)
        .find((row) => String(row[1]) === String(codec.argument));
      return value === undefined
        ? null
        : { codec: codec.codec, value: String(value[2]) };
    }
  }
  return null;
}

/**
 * Whether the value at the key is a name annotated as one of the origin's
 * types: `record` in `def read(record: SQSRecord)`. A name is keyed by its
 * scope, so its annotation is read off a mention of it in that scope.
 */
function valueTyped(db: Database, key: string, origin: Typed): boolean {
  const named = mentionOf(db, key);
  return (
    named !== null &&
    receiverTypeOrigins(named, { facts: db, filePath: fileOfKey(key) }).some(
      (found) => originAccepts(origin, found),
    )
  );
}

/** Whether a class the origin lists is the one found, by name and by the module it came from. */
function originAccepts(origin: Typed, found: SubjectOrigin): boolean {
  return (
    (origin.named === undefined || origin.named.includes(found.name)) &&
    origin.importedFrom.some((module) => inModule(found.module, module))
  );
}

/**
 * An identifier that spells the name at a name key, inside the scope the
 * key gives: the node itself for a key that is one, and otherwise the
 * first mention in the function the key is scoped to.
 */
function mentionOf(db: Database, key: string): PyNode | null {
  const node = nodeOfResolutionKey(key, db);
  if (node !== null) {
    return node.type === "identifier" ? node : null;
  }
  const { scope, name } = partsOfKey(key);
  const within = name === null ? null : nodeOfResolutionKey(scope, db);
  return (
    within?.descendantsOfType("identifier").find((one) => one?.text === name) ??
    null
  );
}

/**
 * The name an import brought in from the module or a module inside it,
 * as the module exports it: `*` for `import ledger` or `from acme import
 * ledger` when the pack asks for `acme.ledger` itself.
 */
function importedNameIn(origin: SubjectOrigin, module: string): string[] {
  if (`${origin.module}.${origin.name}` === module) {
    return ["*"];
  }
  return inModule(origin.module, module) ? [origin.name] : [];
}

/**
 * The module a name was imported from, as the import statement spells
 * it, `.things` for `from .things import Thing`. A resolved import has a
 * second `imports` row under the file it resolved to, and no file imports
 * a module spelled as a path, so the row kept is the one whose module a
 * file states it imports.
 */
function moduleImportedAs(db: Database, key: string): string | null {
  const modules = new Set(
    db
      .lookup("imports", 0, key)
      .map((row) => String(row[1]))
      .filter((module) => db.lookup("importsModule", 1, module).length > 0),
  );
  const [one] = modules;
  return modules.size === 1 && one !== undefined ? one : null;
}

/** Whether a module is the one asked for or one inside it. */
export function inModule(found: string, module: string): boolean {
  return found === module || found.startsWith(`${module}.`);
}

const SHAPES: Record<string, "object" | "list"> = {
  dictionary: "object",
  list: "list",
  tuple: "list",
  set: "list",
};

function shapeOf(node: PyNode | null): "object" | "list" | null {
  return node === null ? null : (SHAPES[node.type] ?? null);
}

/** Each item of a list, tuple or set written out at this node, as written. */
function writtenItemsOf(node: PyNode | null): string[] | null {
  if (node === null || SHAPES[node.type] !== "list") {
    return null;
  }
  return node.namedChildren
    .filter((child) => child.type !== "comment")
    .map((child) => child.text);
}

const FORMS: Record<string, ValueForm> = {
  lambda: "function",
  dictionary: "object",
};

/** A key with no node of its own is a name, since only a name is keyed by its scope. */
function formOf(node: PyNode | null): ValueForm {
  return node === null ? "name" : (FORMS[node.type] ?? "other");
}

/**
 * Whether the call's value is written to one local of a function, once,
 * and stays there: nothing passes it on, and every method called on it
 * is one of `owned`. A name at the top of a module is no such local,
 * since whoever imports the module may serve it.
 */
function droppedInItsFunction(
  db: Database,
  call: string,
  node: PyNode | null,
  owned: ReadonlySet<string>,
): boolean {
  const [local, ...others] =
    node === null ? [] : localsGiven(fileOfKey(call), node);
  return (
    local !== undefined &&
    others.length === 0 &&
    staysInItsFunction(usesOf(db, local), owned)
  );
}

/** A string, number or boolean the source writes out at this node, read as written. */
function literalOf(node: PyNode | null): string | number | boolean | null {
  if (node === null) {
    return null;
  }
  if (node.type === "true" || node.type === "false") {
    return node.type === "true";
  }
  return stringLiteralValue(node) ?? numberLiteralValue(node);
}

/**
 * The literal text on either side of each piece of a string the
 * evaluator did not settle, which is the form the SQL reader takes. Null
 * for a value that is not a string, so a call passed an unknown name
 * stays unread instead of becoming a statement made only of parameters.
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
