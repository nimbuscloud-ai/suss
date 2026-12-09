/**
 * Which exception classes a handler lists and which one a raise raises.
 *
 * suss has a status only for a raise of a class some pack lists, so those
 * are the classes a handler is matched with. A pack says everything each
 * of them inherits from. A class the project defines, or one from another
 * library, is therefore never one of theirs.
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

/** The exception classes Python defines without an import. */
const BUILTIN_EXCEPTIONS = new Set(
  `BaseException BaseExceptionGroup GeneratorExit KeyboardInterrupt SystemExit
  Exception ArithmeticError FloatingPointError OverflowError ZeroDivisionError
  AssertionError AttributeError BufferError EOFError ExceptionGroup ImportError
  ModuleNotFoundError LookupError IndexError KeyError MemoryError NameError
  UnboundLocalError OSError EnvironmentError IOError WindowsError
  BlockingIOError ChildProcessError ConnectionError BrokenPipeError
  ConnectionAbortedError ConnectionRefusedError ConnectionResetError
  FileExistsError FileNotFoundError InterruptedError IsADirectoryError
  NotADirectoryError PermissionError ProcessLookupError TimeoutError
  ReferenceError RuntimeError NotImplementedError PythonFinalizationError
  RecursionError StopAsyncIteration StopIteration SyntaxError IndentationError
  TabError SystemError TypeError ValueError UnicodeError UnicodeDecodeError
  UnicodeEncodeError UnicodeTranslateError Warning BytesWarning
  DeprecationWarning EncodingWarning FutureWarning ImportWarning
  PendingDeprecationWarning ResourceWarning RuntimeWarning SyntaxWarning
  UnicodeWarning UserWarning`.split(/\s+/),
);

/** A class some pack lists, with every class it inherits from. */
interface LibraryClass {
  readonly name: string;
  readonly ancestors: readonly string[];
  readonly status: number | undefined;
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
    const known = { name, ancestors: ancestorsOf(name), status };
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
    return BUILTIN_EXCEPTIONS.has(origin.name)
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
