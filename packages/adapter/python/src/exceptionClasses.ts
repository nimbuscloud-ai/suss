/**
 * Which exception classes a handler lists and which one a raise raises.
 *
 * A class some pack lists goes by its path in the pack, and the pack says
 * everything it inherits from. One of Python's own goes by `builtins` and
 * its name. A class the project defines goes by its own name, and what it
 * inherits from is read off its `class` statement. A class from a library
 * no pack lists is one whose parents the run did not read.
 */

import { catchMatch, classLibrariesOf } from "@suss/extractor";

import { children, field } from "./ast.js";
import {
  bodyOf,
  clauseBinding,
  errorOf,
  exceptParts,
  isExceptClause,
  rebinds,
} from "./handlers.js";
import { statusCallsOfRun } from "./paths/raisedResponses.js";
import {
  importOriginsOf,
  moduleOf,
  writtenNodeOf,
  writtenNodesOf,
} from "./values/evaluator.js";
import { originOf } from "./values/origin.js";

import type {
  CaughtClasses,
  RaisedClass,
  UnreadSubclasses,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { FrameworkCatches } from "@suss/extractor";
import type { Catching, Origin } from "@suss/values";
import type {
  PyStatusCall,
  PyStatusHandlers,
  PythonDiscoveryPattern,
  PythonPack,
} from "./pack.js";
import type { PyNode } from "./parser.js";
import type { StatusCallsOfRun } from "./paths/raisedResponses.js";
import type { ImportOrigin } from "./values/evaluator.js";

/** Where `originOf` says a name nothing in the file declares comes from. */
const BUILTINS = "builtins";

/** The class every exception a library raises inherits from, and the one above it. */
const ORDINARY = [
  `${BUILTINS}.Exception`,
  `${BUILTINS}.BaseException`,
] as const;

/** Each group of Python's own exception classes, under the classes they inherit from directly. */
const BUILTIN_BASES: ReadonlyArray<readonly [string, string]> = [
  ["", "BaseException"],
  [
    "BaseException",
    "BaseExceptionGroup GeneratorExit KeyboardInterrupt SystemExit Exception",
  ],
  [
    "Exception",
    `ArithmeticError AssertionError AttributeError BufferError EOFError
    ImportError LookupError MemoryError NameError OSError ReferenceError
    RuntimeError StopAsyncIteration StopIteration SyntaxError SystemError
    TypeError ValueError Warning`,
  ],
  ["BaseExceptionGroup Exception", "ExceptionGroup"],
  ["ArithmeticError", "FloatingPointError OverflowError ZeroDivisionError"],
  ["ImportError", "ModuleNotFoundError"],
  ["LookupError", "IndexError KeyError"],
  ["NameError", "UnboundLocalError"],
  [
    "OSError",
    `EnvironmentError IOError WindowsError BlockingIOError ChildProcessError
    ConnectionError FileExistsError FileNotFoundError InterruptedError
    IsADirectoryError NotADirectoryError PermissionError ProcessLookupError
    TimeoutError`,
  ],
  [
    "ConnectionError",
    "BrokenPipeError ConnectionAbortedError ConnectionRefusedError ConnectionResetError",
  ],
  [
    "RuntimeError",
    "NotImplementedError PythonFinalizationError RecursionError",
  ],
  ["SyntaxError", "IndentationError"],
  ["IndentationError", "TabError"],
  ["ValueError", "UnicodeError"],
  [
    "UnicodeError",
    "UnicodeDecodeError UnicodeEncodeError UnicodeTranslateError",
  ],
  [
    "Warning",
    `BytesWarning DeprecationWarning EncodingWarning FutureWarning
    ImportWarning PendingDeprecationWarning ResourceWarning RuntimeWarning
    SyntaxWarning UnicodeWarning UserWarning`,
  ],
];

const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** The classes each of Python's own exception classes inherits from directly. */
const BUILTIN_PARENTS: ReadonlyMap<string, readonly string[]> = new Map(
  BUILTIN_BASES.flatMap(([bases, classes]) =>
    words(classes).map((name) => [name, words(bases)] as const),
  ),
);

/** Everything one of Python's own exception classes inherits from, nearest first. */
function builtinAncestors(name: string): string[] {
  const found: string[] = [];
  const visit = (one: string): void => {
    for (const parent of BUILTIN_PARENTS.get(one) ?? []) {
      const path = `${BUILTINS}.${parent}`;
      if (!found.includes(path)) {
        found.push(path);
        visit(parent);
      }
    }
  };
  visit(name);
  return found;
}

/** A class some pack lists, with every class it inherits from. */
interface LibraryClass {
  readonly name: string;
  readonly ancestors: readonly string[];
  readonly status: number | undefined;
  /** The attribute it keeps its status in, its own or the nearest class above it that says. */
  readonly statusAttribute: string | undefined;
}

/** What the packs of a run say about the exceptions their libraries raise. */
interface RunExceptions {
  readonly calls: StatusCallsOfRun;
  /** Each class by every path a file can import it by. */
  readonly byPath: ReadonlyMap<string, LibraryClass>;
}

const NO_EXCEPTIONS: RunExceptions = {
  calls: { calls: [], constants: {} },
  byPath: new Map(),
};

const runs = new WeakMap<Database, RunExceptions>();

/** Registers what the packs of a run say, so a reader can match a handler through `db`. */
export function bindExceptions(
  db: Database,
  packs: readonly PythonPack[],
): void {
  const patterns = packs.flatMap((pack) => pack.discovery);
  runs.set(db, {
    calls: statusCallsOfRun(patterns),
    byPath: libraryClassesOf(packs),
  });
}

/** Every exception class the packs list, by each path a file can import it by. */
function libraryClassesOf(
  packs: readonly PythonPack[],
): Map<string, LibraryClass> {
  const listed = Object.assign(
    {},
    ...packs
      .flatMap((pack) => [pack, ...pack.discovery])
      .map((one) => one.libraryExceptions ?? {}),
  ) as NonNullable<PythonDiscoveryPattern["libraryExceptions"]>;
  const ancestorsOf = (name: string): string[] => {
    const above = listed[name]?.extends;
    return above === undefined ? [...ORDINARY] : [above, ...ancestorsOf(above)];
  };
  const byPath = new Map<string, LibraryClass>();
  for (const [name, { alsoAt = [], status }] of Object.entries(listed)) {
    const ancestors = ancestorsOf(name);
    const statusAttribute = [name, ...ancestors]
      .map((one) => listed[one]?.statusAttribute)
      .find((attribute) => attribute !== undefined);
    const known = { name, ancestors, status, statusAttribute };
    for (const path of [name, ...alsoAt]) {
      byPath.set(path, known);
    }
  }
  return byPath;
}

/**
 * By pack, the exceptions its library responds to by itself, as
 * composition reads them beside the project's own error handlers.
 */
export function handledByLibraries(
  packs: readonly PythonPack[],
): Record<string, FrameworkCatches> {
  const byPath = libraryClassesOf(packs);
  return Object.fromEntries(
    packs.flatMap((pack) =>
      pack.discovery.flatMap(({ handledByLibrary }) =>
        handledByLibrary === undefined
          ? []
          : [
              [
                pack.name,
                {
                  ...caughtClassesOf(
                    handledByLibrary.classes.map((name) =>
                      classNamedInPack(name, byPath),
                    ),
                  ),
                  turn: handledByLibrary.turn,
                  everyExceptionIs: ORDINARY[0],
                },
              ],
            ],
      ),
    ),
  );
}

function exceptionsOf(db: Database | undefined): RunExceptions {
  return (db === undefined ? undefined : runs.get(db)) ?? NO_EXCEPTIONS;
}

/** The calls that end a request with a status, as every pack of the run lists them. */
export function statusCallsOf(db: Database | undefined): StatusCallsOfRun {
  return exceptionsOf(db).calls;
}

/** The class a pack says a library method raises, by its path in `libraryExceptions`. */
export function libraryClassRaised(
  name: string,
  db: Database | undefined,
): RaisedClass {
  return classRaisedBy({ callee: name }, null, db);
}

/** The class a status call raises. One no pack lists is an exception whose parents the run did not read. */
export function classRaisedBy(
  call: PyStatusCall,
  status: number | null,
  db: Database | undefined,
): RaisedClass {
  const { byPath } = exceptionsOf(db);
  const raised = byPath.get(call.raisedClass ?? call.callee);
  const below =
    raised === undefined || call.raisedClass === undefined
      ? undefined
      : [...byPath.values()].find(
          (one) => one.status === status && one.ancestors.includes(raised.name),
        );
  const known = below ?? raised;
  const exact = below !== undefined || call.raisedClass === undefined;
  if (!exact && raised !== undefined && call.raisesOnlyListed !== undefined) {
    return oneOfListed(raised, call.raisesOnlyListed.besides ?? [], byPath);
  }
  const exceptionType = known?.name ?? call.callee;
  return {
    exceptionType,
    exceptionAncestors: [...(known?.ancestors ?? ORDINARY)],
    ...(known === undefined || !exact
      ? { ancestryIncomplete: true, unreadFrom: [libraryOf(exceptionType)] }
      : {}),
  };
}

/** What a call that raises only the classes its pack lists raises when suss can't tell which: its `raisedClass`, a listed class below it, or one of `besides`. */
function oneOfListed(
  raised: LibraryClass,
  besides: readonly string[],
  byPath: ReadonlyMap<string, LibraryClass>,
): RaisedClass {
  const below = [...new Set(byPath.values())].filter((one) =>
    one.ancestors.includes(raised.name),
  );
  return {
    exceptionType: raised.name,
    exceptionAncestors: [...raised.ancestors],
    orClasses: [
      ...below.map(libraryClassRead),
      ...besides.map((name) => classNamedInPack(name, byPath)),
    ],
  };
}

/** A class a pack gives by its path in `libraryExceptions` or by the name of one of Python's own. Any other is one whose parents the run did not read. */
function classNamedInPack(
  name: string,
  byPath: ReadonlyMap<string, LibraryClass>,
): RaisedClass {
  const known = byPath.get(name);
  if (known !== undefined) {
    return libraryClassRead(known);
  }

  if (BUILTIN_PARENTS.has(name)) {
    return builtinRead(name);
  }

  return {
    exceptionType: name,
    exceptionAncestors: [...ORDINARY],
    ancestryIncomplete: true,
    unreadFrom: [libraryOf(name)],
  };
}

const ANY_LIBRARY: UnreadSubclasses = { from: "anyLibrary" };

/** The library a class comes from: the top module of its path, as `werkzeug` for `werkzeug.exceptions.BadRequest`. */
function libraryOf(path: string): string {
  return path.split(".")[0] ?? path;
}

function builtinRead(name: string): RaisedClass {
  return {
    exceptionType: `${BUILTINS}.${name}`,
    exceptionAncestors: builtinAncestors(name),
    subclassesFrom: ANY_LIBRARY,
  };
}

function libraryClassRead(known: LibraryClass): RaisedClass {
  return {
    exceptionType: known.name,
    exceptionAncestors: [...known.ancestors],
    subclassesFrom: { from: "library", library: libraryOf(known.name) },
  };
}

/**
 * The class raised, with the status it ends the request with kept in the
 * attribute the library class it is or inherits from keeps it in. One
 * whose status the run didn't settle comes back as it was.
 */
export function withStatusAttribute(
  raised: RaisedClass,
  status: number | null,
  db: Database | undefined,
): RaisedClass {
  const { byPath } = exceptionsOf(db);
  const attribute = [raised.exceptionType, ...(raised.exceptionAncestors ?? [])]
    .map((name) => byPath.get(name)?.statusAttribute)
    .find((one) => one !== undefined);
  return status === null || attribute === undefined
    ? raised
    : { ...raised, statusFields: { [attribute]: status } };
}

/**
 * The class a node is written as, with everything it inherits from: one
 * the project defines, one of Python's own, one a pack lists, or one from
 * a library no pack lists, whose parents the run did not read. Null for a
 * class the run cannot place.
 */
export function classWrittenAs(
  node: PyNode,
  db: Database | undefined,
): RaisedClass | null {
  return classAt(node, db, new Set());
}

/** The class a `raise` raises: the one it calls, the class written bare, or the one a variable was built from. */
export function classRaisedAt(
  raised: PyNode,
  db: Database | undefined,
): RaisedClass | null {
  if (raised.type === "call") {
    const callee = field(raised, "function");
    return callee === null ? null : classWrittenAs(callee, db);
  }
  const written = writtenNodeOf(raised, db);
  if (written?.type === "call") {
    const callee = field(written, "function");
    return callee === null ? null : classWrittenAs(callee, db);
  }
  return classWrittenAs(raised, db);
}

function classAt(
  node: PyNode,
  db: Database | undefined,
  seen: ReadonlySet<number>,
): RaisedClass | null {
  const origin = originOf(node, moduleOf(node));
  if (origin?.module === BUILTINS) {
    return BUILTIN_PARENTS.has(origin.name) ? builtinRead(origin.name) : null;
  }
  const { byPath } = exceptionsOf(db);
  const imported = importOriginsOf(node, db);
  const paths = [...(origin === null ? [] : [origin]), ...imported].map(
    ({ module, name }) => `${module}.${name}`,
  );
  const known = paths
    .map((path) => byPath.get(path))
    .find((one) => one !== undefined);
  if (known !== undefined) {
    return libraryClassRead(known);
  }
  const written = writtenNodeOf(node, db);
  if (written === null) {
    const outside = originOutside(node, imported);
    return outside !== null && CLASS_NAME.test(outside.name)
      ? unlistedClass(outside)
      : null;
  }
  if (written.type !== "class_definition" || seen.has(written.id)) {
    return null;
  }
  return projectClass(written, db, new Set([...seen, written.id]));
}

/** How a class is named, which tells `raise errors.NotFound()` from `raise errors.not_found()`, a function that returns an error. */
const CLASS_NAME = /^_*[A-Z]/;

/** A class from a library no pack lists. */
function unlistedClass({ module, name }: Origin): RaisedClass {
  const library = libraryOf(module);
  return {
    exceptionType: `${module}.${name}`,
    exceptionAncestors: [...ORDINARY],
    ancestryIncomplete: true,
    subclassesFrom: { from: "library", library },
    unreadFrom: [library],
  };
}

/** A class the project defines, by its own name, as an `except` that lists it writes it. */
function projectClass(
  definition: PyNode,
  db: Database | undefined,
  seen: ReadonlySet<number>,
): RaisedClass {
  const bases = children(field(definition, "superclasses")).filter(
    (base) => base.type !== "keyword_argument",
  );
  const parents = bases.map((base) => classAt(base, db, seen));
  const ancestors = parents.flatMap((parent) =>
    parent === null
      ? []
      : [parent.exceptionType, ...(parent.exceptionAncestors ?? [])],
  );
  const incomplete = parents.some(
    (parent) => parent === null || parent.ancestryIncomplete === true,
  );
  const unreadFrom = knownLibraries(
    bases.flatMap((base, at) => unreadFromBase(base, parents[at] ?? null, db)),
  );
  return {
    exceptionType: field(definition, "name")?.text ?? "",
    exceptionAncestors: [...new Set(ancestors)],
    ...(incomplete ? { ancestryIncomplete: true } : {}),
    ...(incomplete && unreadFrom !== null ? { unreadFrom } : {}),
  };
}

/** The libraries of the unread classes one base brings into a class's ancestry, with a null for one the run can't place. */
function unreadFromBase(
  base: PyNode,
  read: RaisedClass | null,
  db: Database | undefined,
): Array<string | null> {
  if (read === null) {
    const origin = originOutside(base, importOriginsOf(base, db));
    return [origin === null ? null : libraryOf(origin.module)];
  }
  if (read.ancestryIncomplete !== true) {
    return [];
  }
  return read.unreadFrom ?? [null];
}

/** Each library once, or null when the run couldn't tell one of them. */
function knownLibraries(libraries: Array<string | null>): string[] | null {
  const known = libraries.filter((one): one is string => one !== null);
  return known.length === libraries.length ? [...new Set(known)] : null;
}

/** Where a name comes from when that is a library outside the project and Python's own classes. */
function originOutside(
  node: PyNode,
  origins: readonly ImportOrigin[],
): Origin | null {
  const origin = originOf(node, moduleOf(node));
  return origin === null ||
    origin.module === BUILTINS ||
    origins.some((one) => one.inProject)
    ? null
    : origin;
}

/** The classes an `except` clause, `isinstance` or `suppress` lists, however they are written. */
export function classesListed(
  nodes: readonly PyNode[],
  db: Database | undefined,
): CaughtClasses {
  const listed = nodes.flatMap((node) => listedIn(node, db));
  const classes = classesRead(listed);
  return {
    ...caughtClassesOf(classes),
    ...(classes.length < listed.length ? { mayCatchAny: true } : {}),
  };
}

/**
 * Whether an `except` for these classes takes what `raise` raises, or
 * any error a call may give when it's null. A bare `raise` raises again
 * an error whose class this doesn't know.
 */
export function exceptTakes(
  raise: PyNode | null,
  classes: readonly PyNode[],
  db: Database,
): Catching {
  const listed = classesListed(classes, db);
  const raised = raise?.namedChild(0) ?? null;
  const exception = raised === null ? null : classRaisedAt(raised, db);
  if (exception !== null) {
    return catchMatch(listed, exception);
  }
  return listed.catches?.some((name) => ORDINARY.some((one) => one === name))
    ? "yes"
    : catchMatch(listed, { exceptionType: null });
}

/** What an error handler's registration says it is for: the classes, and the status when it was registered for one. */
export type RegisteredFor = CaughtClasses &
  Pick<WrapperReference, "catchesStatus">;

/**
 * What an error handler registered for a status catches: the errors of
 * one class that have it, or the classes the library takes that status to
 * mean. Undefined where it means whatever no other handler takes.
 */
export function caughtByStatus(
  status: number,
  { errorsOf, forClasses }: PyStatusHandlers,
  db: Database | undefined,
): RegisteredFor | undefined {
  const { byPath } = exceptionsOf(db);
  const read = (names: readonly string[]): CaughtClasses =>
    caughtClassesOf(names.map((name) => classNamedInPack(name, byPath)));
  const instead = forClasses?.[status];
  if (instead !== undefined) {
    return instead.length === 0 ? undefined : read(instead);
  }
  const field = byPath.get(errorsOf)?.statusAttribute;
  return field === undefined
    ? { catches: [], mayCatchAny: true }
    : { ...read([errorsOf]), catchesStatus: { status, field } };
}

/** The paths that classes a pack gives go by in a summary, `builtins.Exception` for `Exception`. */
export function classPathsInPack(
  names: readonly string[],
  db: Database | undefined,
): string[] {
  const { byPath } = exceptionsOf(db);
  return names.map((name) => classNamedInPack(name, byPath).exceptionType);
}

/** What a handler for these classes catches, as composition matches a raise against it. */
function caughtClassesOf(classes: readonly RaisedClass[]): CaughtClasses {
  return {
    catches: classes.map((read) => read.exceptionType),
    ...(classes.some((read) => read.subclassesFrom !== undefined)
      ? { mayCatchUnreadClasses: true }
      : {}),
    ...(classes.length === 0
      ? {}
      : {
          catchesAncestry: Object.fromEntries(
            classes.map((read) => [
              read.exceptionType,
              {
                ancestors: read.exceptionAncestors ?? [],
                ...(read.ancestryIncomplete ? { incomplete: true } : {}),
                ...classLibrariesOf(read),
              },
            ]),
          ),
        }),
  };
}

/**
 * The classes a raise raises when it raises again what an `except`
 * caught: `raise e`, `raise e from cause` and `raise e.with_traceback(tb)`
 * after `except (A, B) as e`, and the same after the clause through
 * `error = e`. The error may be of any class under one of these. A class
 * the run couldn't read gives a null in the list. Null for a raise of
 * anything else.
 */
export function classesRaisedAgain(
  raised: PyNode,
  db: Database | undefined,
): Array<RaisedClass | null> | null {
  const error = errorOf(raised);
  if (error?.type !== "identifier") {
    return null;
  }
  // The facts mix every clause that catches into a name, but in a clause's own body the name is that clause's error.
  const binding = clauseBinding(error, error.text);
  if (binding !== null) {
    return rebindsCaught(binding)
      ? null
      : classesCaughtBy([binding], false, db);
  }
  const written = writtenNodesOf(error, db);
  // The facts don't know `e = wrap(e)` replaces what the clause caught, so a clause that writes its own name is left out.
  const clauses = written.filter(
    (one): one is PyNode =>
      one !== null && isExceptClause(one) && !rebindsCaught(one),
  );
  if (clauses.length === 0) {
    return null;
  }
  const ids = new Set(clauses.map((clause) => clause.id));
  const other = written.some(
    (one) => one?.type !== "none" && !ids.has(one?.id ?? -1),
  );
  return classesCaughtBy(clauses, other, db);
}

/** Whether a clause writes the name it binds the caught error to. */
function rebindsCaught(clause: PyNode): boolean {
  const { name } = exceptParts(clause);
  const body = bodyOf(clause);
  return name !== null && body !== null && rebinds(body, name);
}

/** Each class these clauses list once, as one the error may be under, and a null for a class the run couldn't read or a value that isn't the caught error. */
function classesCaughtBy(
  clauses: readonly PyNode[],
  other: boolean,
  db: Database | undefined,
): Array<RaisedClass | null> {
  const listed = clauses.flatMap((clause) =>
    exceptParts(clause).listed.flatMap((node) => listedIn(node, db)),
  );
  const byName = new Map(
    classesRead(listed).map((read): [string, RaisedClass] => [
      read.exceptionType,
      {
        ...read,
        mayBeSubclass: read.subclassesFrom === undefined ? "read" : "any",
      },
    ]),
  );
  const unread = other || listed.includes("unread") || byName.size === 0;
  return [...byName.values(), ...(unread ? [null] : [])];
}

/** A class a handler lists, with everything it inherits from, or a class the run can't place. */
type Listed = RaisedClass | "unread";

function classesRead(listed: readonly Listed[]): RaisedClass[] {
  return listed.flatMap((one) => (one === "unread" ? [] : [one]));
}

const SEQUENCES = new Set(["tuple", "list", "set"]);

const WRAPPERS = new Set(["parenthesized_expression", "list_splat"]);

function listedIn(node: PyNode, db: Database | undefined): Listed[] {
  if (SEQUENCES.has(node.type)) {
    return children(node).flatMap((one) => listedIn(one, db));
  }
  const inner = WRAPPERS.has(node.type) ? children(node)[0] : undefined;
  if (inner !== undefined) {
    return listedIn(inner, db);
  }
  const known = classOutside(node, db);
  if (known !== null) {
    return [known];
  }
  const written = writtenNodeOf(node, db);
  if (written?.type === "class_definition") {
    // Every other class here has a module in front of its name.
    return [projectClass(written, db, new Set([written.id]))];
  }
  return written !== null && SEQUENCES.has(written.type)
    ? listedIn(written, db)
    : [classElsewhere(node, db)];
}

/** One of Python's own classes, or one a pack lists that the file imports from its library. */
function classOutside(node: PyNode, db: Database | undefined): Listed | null {
  const origin = originOf(node, moduleOf(node));
  if (origin === null) {
    return null;
  }
  if (origin.module === BUILTINS) {
    // Any other name that nothing in the file declares may be a class it imports with `*`.
    return BUILTIN_PARENTS.has(origin.name) ? builtinRead(origin.name) : null;
  }
  const known = exceptionsOf(db).byPath.get(`${origin.module}.${origin.name}`);
  return known === undefined ? null : libraryClassRead(known);
}

/** A class imported some other way: through a project module, or from a library whose exceptions no pack lists. */
function classElsewhere(node: PyNode, db: Database | undefined): Listed {
  const { byPath } = exceptionsOf(db);
  const origins = importOriginsOf(node, db);
  for (const { module, name } of origins) {
    const known = byPath.get(`${module}.${name}`);
    if (known !== undefined) {
      return libraryClassRead(known);
    }
  }
  const origin = originOutside(node, origins);
  return origin === null ? "unread" : unlistedClass(origin);
}
