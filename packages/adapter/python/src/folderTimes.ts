/**
 * A call in a loop over the modules of a package, taken module by module:
 *
 *     for found in pkgutil.iter_modules(routers.__path__):
 *         module = importlib.import_module(f"app.routers.{found.name}")
 *         app.include_router(module.router, prefix=f"/{found.name}")
 *
 * is one mount per module, each with that module's router and the prefix
 * its name gives. The facts say which modules `module` may be, and not which
 * of them goes with which prefix.
 */

import { constantOf, literalOf } from "@suss/values";

import { enclosingFunction, field } from "./ast.js";
import { type FolderLoads, folderLoadsOf } from "./facts/folderLoads.js";
import { ATTRIBUTE_GETTER } from "./facts/languageWords.js";
import { readerThatGoesOn, unlessItThrows } from "./facts/loopsUnread.js";
import { callArguments, readKey } from "./facts/values.js";
import { evaluationContextOf } from "./values/evaluator.js";
import { folderReaderFor } from "./values/folderEvaluator.js";
import { moduleOf } from "./values/folderRows.js";
import { valuesGiven } from "./values/loopScopes.js";
import { peelValue } from "./values/lowering.js";

import type { Database } from "@suss/datalog";
import type { GivenValues, Value } from "@suss/values";
import type { PyNode } from "./parser.js";
import type { ValueReader } from "./values/folderEvaluator.js";

/** What a call's arguments are, and what it calls, one of the times it runs. */
export interface CallTime {
  /** The argument or the callee that a key was made from, or null for any other key. */
  partAt(key: string): PyNode | null;
  isArgument(node: PyNode): boolean;
  valueOf(argument: PyNode): Value;
  /** The key of what the loaded module has under the name this part reads off it, or null. */
  exportRead(part: PyNode): string | null;
}

/** Something a loaded module has: the module itself, or a name in it. */
interface ModuleRead {
  readonly file: string;
  readonly name: string | null;
}

/**
 * Each time a call runs, or null when neither its arguments nor its callee
 * come from a module that a loop loads. A time whose module doesn't have
 * the name is left out, since Python would stop there.
 */
export function callTimesOf(
  db: Database,
  call: PyNode,
  file: string,
): readonly CallTime[] | null {
  const loads = folderLoadsOf(db, file);
  return loads === null
    ? null
    : unlessItThrows({ db, file, node: call }, null, () =>
        timesRead(db, call, loads),
      );
}

function timesRead(
  db: Database,
  call: PyNode,
  loads: FolderLoads,
): readonly CallTime[] | null {
  const read = readerThatGoesOn(
    folderReaderFor(loads.code, loads.folders, evaluationContextOf(db)),
    { db, file: loads.code.file },
  );
  const args = callArguments(call).map((one) => one.node);
  const callee = field(call, "function");
  const parts = callee === null ? args : [...args, callee];
  const times = loads.times.of(call).map((given) => ({
    given,
    reads: parts.map((part) => moduleReads(part, { given, read, loads })),
  }));
  if (!times.some(({ reads }) => reads.some((all) => all.length > 0))) {
    return null;
  }

  return times
    .filter(({ reads }) =>
      reads.every(
        (all) =>
          all.length === 0 || all.some((one) => exportKey(db, one) !== null),
      ),
    )
    .map(({ given }) => timeOf(db, { args, parts }, { given, read, loads }));
}

interface Reading {
  readonly given: GivenValues<PyNode>;
  readonly read: ValueReader;
  readonly loads: FolderLoads;
}

/** `parts` has the arguments, and what the call calls. */
function timeOf(
  db: Database,
  { args, parts }: Readonly<Record<"args" | "parts", readonly PyNode[]>>,
  reading: Reading,
): CallTime {
  const { file } = reading.loads.code;
  const byKey = new Map(
    parts.map((one) => [readKey(file, one, enclosingFunction(one)), one]),
  );
  return {
    partAt: (key) => byKey.get(key) ?? null,
    isArgument: (node) =>
      args.some((one) => one.id === node.id && one.tree === node.tree),
    valueOf: (argument) => reading.read(argument, reading.given),
    exportRead: (part) =>
      moduleReads(part, reading)
        .map((one) => exportKey(db, one))
        .find((key) => key !== null) ?? null,
  };
}

/** What a module has a name for, by the facts, or null when it doesn't have the name. */
function exportKey(db: Database, { file, name }: ModuleRead): string | null {
  const row = db
    .lookup("exportsAs", 0, file)
    .find((one) => name !== null && String(one[1]) === name);
  return row === undefined ? null : String(row[2]);
}

/** What an expression may be of the modules a loop loads, the one to try first in front. */
function moduleReads(node: PyNode, reading: Reading): ModuleRead[] {
  const value = peelValue(node);
  const module = moduleOf(reading.read(value, reading.given));
  if (module !== null) {
    return module.file === null ? [] : [{ file: module.file, name: null }];
  }

  return READS[value.type]?.(value, reading) ?? [];
}

type Reads = (value: PyNode, reading: Reading) => ModuleRead[];

const READS: Readonly<Record<string, Reads>> = {
  attribute: (value, reading) =>
    memberOf(
      field(value, "object"),
      field(value, "attribute")?.text ?? null,
      reading,
    ),
  call: attributeGot,
  boolean_operator: (value, reading) =>
    [field(value, "left"), field(value, "right")].flatMap((one) =>
      one === null ? [] : moduleReads(one, reading),
    ),
  identifier: (value, reading) =>
    valuesGiven(value).flatMap((given) => moduleReads(given, reading)),
};

/** `getattr(module, "router")` reads the same as `module.router`. */
function attributeGot(call: PyNode, reading: Reading): ModuleRead[] {
  const [object, name] = callArguments(call);
  if (
    field(call, "function")?.text !== ATTRIBUTE_GETTER ||
    object === undefined ||
    name === undefined
  ) {
    return [];
  }
  return memberOf(
    object.node,
    literalOf(reading.read(name.node, reading.given)),
    reading,
  );
}

function memberOf(
  object: PyNode | null,
  name: string | null,
  reading: Reading,
): ModuleRead[] {
  return object === null || name === null
    ? []
    : moduleReads(object, reading)
        .filter((one) => one.name === null)
        .map(({ file }) => ({ file, name }));
}

/** Whether what a time gives an argument is known, and isn't a module. */
export function isSettled(value: Value): boolean {
  return (
    (literalOf(value) !== null || constantOf(value) !== undefined) &&
    moduleOf(value) === null
  );
}
