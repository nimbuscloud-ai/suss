/**
 * Which exception classes a handler lists and which one a raise raises.
 *
 * A class some pack lists goes by its path in the pack, and the pack says
 * everything it inherits from. One of Python's own goes by `builtins` and
 * its name. A class the project defines goes by its own name, and what it
 * inherits from is read off its `class` statement. A class from a library
 * no pack lists is one whose parents the run did not read.
 */

import { children, field } from "./ast.js";
import { statusCallsOfRun } from "./paths/raisedResponses.js";
import {
  importOriginsOf,
  moduleOf,
  writtenNodeOf,
} from "./values/evaluator.js";
import { originOf } from "./values/origin.js";

import type { CaughtClasses, RaisedClass } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  PyStatusCall,
  PythonDiscoveryPattern,
  PythonPack,
} from "./pack.js";
import type { PyNode } from "./parser.js";
import type { StatusCallsOfRun } from "./paths/raisedResponses.js";

/** Where `originOf` says a name nothing in the file declares comes from. */
const BUILTINS = "builtins";

/** The class every exception a library raises inherits from, and the one above it. */
const ORDINARY = [`${BUILTINS}.Exception`, `${BUILTINS}.BaseException`];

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
  const listed = Object.assign(
    {},
    ...patterns.map((pattern) => pattern.libraryExceptions ?? {}),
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
  runs.set(db, { calls: statusCallsOfRun(patterns), byPath });
}

function exceptionsOf(db: Database | undefined): RunExceptions {
  return (db === undefined ? undefined : runs.get(db)) ?? NO_EXCEPTIONS;
}

/** The calls that end a request with a status, as every pack of the run lists them. */
export function statusCallsOf(db: Database | undefined): StatusCallsOfRun {
  return exceptionsOf(db).calls;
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
  return {
    exceptionType: known?.name ?? call.callee,
    exceptionAncestors: [...(known?.ancestors ?? ORDINARY)],
    ...(known === undefined || !exact ? { ancestryIncomplete: true } : {}),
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
 * the project defines, one of Python's own, or one a pack lists. Null for
 * a class the run cannot place, such as one from a library no pack lists.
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
    return BUILTIN_PARENTS.has(origin.name)
      ? {
          exceptionType: `${BUILTINS}.${origin.name}`,
          exceptionAncestors: builtinAncestors(origin.name),
        }
      : null;
  }
  const { byPath } = exceptionsOf(db);
  const paths = [
    ...(origin === null ? [] : [origin]),
    ...importOriginsOf(node, db),
  ].map(({ module, name }) => `${module}.${name}`);
  const known = paths
    .map((path) => byPath.get(path))
    .find((one) => one !== undefined);
  if (known !== undefined) {
    return {
      exceptionType: known.name,
      exceptionAncestors: [...known.ancestors],
    };
  }
  const written = writtenNodeOf(node, db);
  if (written?.type !== "class_definition" || seen.has(written.id)) {
    return null;
  }
  return projectClass(written, db, new Set([...seen, written.id]));
}

/** A class the project defines, by its own name, as an `except` that lists it writes it. */
function projectClass(
  definition: PyNode,
  db: Database | undefined,
  seen: ReadonlySet<number>,
): RaisedClass {
  const parents = children(field(definition, "superclasses"))
    .filter((base) => base.type !== "keyword_argument")
    .map((base) => classAt(base, db, seen));
  const ancestors = parents.flatMap((parent) =>
    parent === null
      ? []
      : [parent.exceptionType, ...(parent.exceptionAncestors ?? [])],
  );
  const incomplete = parents.some(
    (parent) => parent === null || parent.ancestryIncomplete === true,
  );
  return {
    exceptionType: field(definition, "name")?.text ?? "",
    exceptionAncestors: [...new Set(ancestors)],
    ...(incomplete ? { ancestryIncomplete: true } : {}),
  };
}

/** The classes an `except` clause, `isinstance` or `suppress` lists, however they are written. */
export function classesListed(
  nodes: readonly PyNode[],
  db: Database | undefined,
): CaughtClasses {
  const listed = nodes.flatMap((node) => listedIn(node, db));
  const classes = listed.flatMap((one) => (one === "unread" ? [] : [one]));
  return {
    catches: classes.map(({ name }) => name),
    ...(classes.some(({ outside }) => outside)
      ? { mayCatchUnreadClasses: true }
      : {}),
    ...(classes.length < listed.length ? { mayCatchAny: true } : {}),
  };
}

/** A class a handler lists. One from outside the project may be above a class the run did not read. */
type Listed = { name: string; outside: boolean } | "unread";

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
    return [{ name: field(written, "name")?.text ?? "", outside: false }];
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
  const path = `${origin.module}.${origin.name}`;
  if (origin.module === BUILTINS) {
    // Any other name that nothing in the file declares may be a class it imports with `*`.
    return BUILTIN_PARENTS.has(origin.name)
      ? { name: path, outside: false }
      : null;
  }
  const known = exceptionsOf(db).byPath.get(path);
  return known === undefined ? null : { name: known.name, outside: true };
}

/** A class imported some other way: through a project module, or from a library whose exceptions no pack lists. */
function classElsewhere(node: PyNode, db: Database | undefined): Listed {
  const { byPath } = exceptionsOf(db);
  const origins = importOriginsOf(node, db);
  for (const { module, name } of origins) {
    const known = byPath.get(`${module}.${name}`);
    if (known !== undefined) {
      return { name: known.name, outside: true };
    }
  }
  const origin = originOf(node, moduleOf(node));
  return origin === null ||
    origin.module === BUILTINS ||
    origins.some((one) => one.inProject)
    ? "unread"
    : { name: `${origin.module}.${origin.name}`, outside: true };
}
