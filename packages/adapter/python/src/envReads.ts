/**
 * What the environment chain needs from this adapter beyond its facts:
 * the reads whose variable the program works out, with the expression
 * each takes its name from, and whether the program copes with a read
 * coming back empty. The chain declares the spellings, and the read
 * dispatch hands it each site.
 *
 * Each expression that hands `os.environ` or `os.getenv` somewhere is
 * recorded as `environmentObject`, the value facts record the read, and
 * one question keyed on those objects returns the reads. The seeds are
 * found by syntax, since they are stated before any facts exist.
 * DESIGN.md lists the spellings.
 */

import { walkDescendants } from "@suss/extractor";
import { EnvironmentReads, readSpellingsOf } from "@suss/recognize";
import { valueKeyOf } from "@suss/recognize/ops";
import { isObserved, noteLookup } from "@suss/resolution";

import {
  children,
  enclosingFunction,
  field,
  fields,
  stringLiteralValue,
} from "./ast.js";
import { fallbackOperandOf, isDefaultedAt } from "./defaulted.js";
import { callersIn, keysOffEnvironment } from "./facts/resolve.js";
import { callArguments, nodeId, readKey } from "./facts/values.js";
import { ENVIRONMENT } from "./stdlib/environment.js";
import { environmentReadAt } from "./stdlib/environmentRead.js";
import { STREAM_PATHS } from "./stdlib/streams.js";
import { spellsStdlibPath } from "./stdlibNames.js";
import {
  evaluatorFor,
  nodeOfResolutionKey,
  resolutionKeyOf,
} from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { Blank, GetterMeaning, SiteRead } from "@suss/recognize";
import type { PythonFactSource } from "./factSource.js";
import type { PyNode } from "./parser.js";
import type { ModuleBinding, Scope } from "./scope.js";

const SPELLINGS = readSpellingsOf(ENVIRONMENT.declared);

/**
 * Whether a read copes with its value coming back empty, and the key of
 * the value it falls back to, decided the way the environment chain
 * reads an environment read and by the plain rule for any other read.
 */
export function copingAt(
  node: PyNode,
  source: PythonFactSource,
): { defaulted: boolean; fallback: string | null } {
  const site = environmentReadAt(node, source);
  const fallback = fallbackKeyOf(node, site, source);
  if (site === null) {
    return { defaulted: isDefaultedAt(node), fallback };
  }
  return {
    defaulted: site.passesFallback || isDefaultedAt(node, { site, source }),
    fallback,
  };
}

/** What a getter call passes as its fallback, or else what an `or` around the read supplies. */
function fallbackKeyOf(
  node: PyNode,
  site: SiteRead | null,
  source: PythonFactSource,
): string | null {
  if (site !== null && site.fallback !== null) {
    return valueKeyOf(site.fallback);
  }
  const operand = fallbackOperandOf(node);
  return operand === null ? null : resolutionKeyOf(operand, source.db);
}

/**
 * A read through a function getter whose key the program works out,
 * `os.getenv(name)`. The value facts state a keyed read off a container,
 * and a function call has none, so this states one off the function.
 */
interface FunctionRead {
  site: string;
  /** The function getter the read goes through, which seeds the rules like the object does. */
  functionKey: string;
  /** The key of the expression the name comes from, which the rules join to a parameter. */
  nameKey: string;
}

/** What one file says about the environment, for the shared rules. */
export interface EnvFileFacts {
  /** Keys of the expressions that spell the environment and hand it on. */
  objects: string[];
  functionReads: FunctionRead[];
  /** Keys of the expressions that spell `sys.stdout` or `sys.stderr` and hand it on. */
  streams: string[];
}

/**
 * What a file does with the environment: every expression that passes
 * the object somewhere, and every function getter whose key it works
 * out. This walk goes into function bodies, where a unit's own reads
 * stop, because a helper's own read is written inside one.
 */
export function envFactsIn(
  filePath: string,
  root: PyNode,
  module: ModuleBinding,
): EnvFileFacts {
  const found: EnvFileFacts = { objects: [], functionReads: [], streams: [] };
  walkDescendants<PyNode, Scope>(root, module.moduleScope, children, {
    at: (node, scope) => {
      if (spellsObject(node, scope) && handsOnward(node)) {
        found.objects.push(keyOf(filePath, node));
      }
      if (spellsStream(node, scope) && !writtenThrough(node)) {
        found.streams.push(keyOf(filePath, node));
      }
      const read = functionReadAt(filePath, node, scope);
      if (read !== null) {
        found.functionReads.push(read);
      }
    },
    into: (node, scope) => module.scopeFor.get(node.id) ?? scope,
  });
  return found;
}

/** The key the value facts give an expression, so the rules join on one key. */
const keyOf = (filePath: string, node: PyNode): string =>
  readKey(filePath, node, enclosingFunction(node));

function spellsObject(node: PyNode, scope: Scope): boolean {
  return SPELLINGS.paths.some((path) => spellsStdlibPath(node, scope, path));
}

/** `os.getenv(name)`, a call of one of the chain's functions with a key the source doesn't write out. */
function functionReadAt(
  filePath: string,
  node: PyNode,
  scope: Scope,
): FunctionRead | null {
  const callee = node.type === "call" ? field(node, "function") : null;
  if (callee === null) {
    return null;
  }
  const getter = Object.entries(SPELLINGS.functions).find(([path]) =>
    spellsStdlibPath(callee, scope, path),
  )?.[1];
  const key = getter === undefined ? null : keyArgumentOf(node, getter);
  if (key === null || writesTheKey(key)) {
    return null;
  }
  return {
    site: nodeId(filePath, node),
    functionKey: keyOf(filePath, callee),
    nameKey: keyOf(filePath, key),
  };
}

/**
 * Whether anything but a read of one written-out variable is done with
 * the object. A file whose every read spells its own variable hands the
 * environment nowhere, so the rules have nothing to follow out of it.
 */
function handsOnward(node: PyNode): boolean {
  const parent = node.parent;
  if (parent === null) {
    return true;
  }
  if (parent.type === "subscript" && field(parent, "value")?.id === node.id) {
    return !writesTheKey(field(parent, "subscript"));
  }
  if (parent.type === "attribute" && field(parent, "object")?.id === node.id) {
    const call = parent.parent;
    const method = field(parent, "attribute")?.text ?? "";
    const getter = Object.hasOwn(SPELLINGS.getters, method)
      ? SPELLINGS.getters[method]
      : undefined;
    return (
      getter !== undefined &&
      call !== null &&
      call.type === "call" &&
      !writesTheKey(keyArgumentOf(call, getter))
    );
  }
  return true;
}

/** `sys.stdout` as the source spells it, under any name. The `stdout` inside that spelling is only its name. */
function spellsStream(node: PyNode, scope: Scope): boolean {
  const parent = node.parent;
  const attributeName =
    parent?.type === "attribute" && field(parent, "attribute")?.id === node.id;
  return (
    !attributeName &&
    STREAM_PATHS.some((path) => spellsStdlibPath(node, scope, path))
  );
}

/** `sys.stdout.write(x)` writes to the stream it spells, and hands the stream to nobody. */
function writtenThrough(node: PyNode): boolean {
  const parent = node.parent;
  return (
    parent?.type === "attribute" && field(parent, "object")?.id === node.id
  );
}

/** Whether the source spells the variable at this read rather than working it out. */
const writesTheKey = (key: PyNode | null): boolean =>
  key !== null && stringLiteralValue(key) !== null;

/** The argument a getter call passes its key at. */
function keyArgumentOf(call: PyNode, getter: GetterMeaning): PyNode | null {
  const key = callArguments(call).find(
    (argument) =>
      argument.kind === "positional" && argument.position === getter.key.at,
  );
  return key?.node ?? null;
}

/** Adds the files' environment facts to the database. */
export function bindEnvFacts(
  db: Database,
  found: readonly EnvFileFacts[],
): void {
  for (const { objects, functionReads, streams } of found) {
    for (const stream of streams) {
      db.add("streamObject", [stream]);
    }
    for (const object of objects) {
      db.add("environmentObject", [object]);
    }
    for (const { site, functionKey, nameKey } of functionReads) {
      db.add("environmentObject", [functionKey]);
      db.add("readsKeyed", [site, functionKey, nameKey]);
    }
  }
}

const readsByDb = new WeakMap<Database, EnvironmentReads<PyNode>>();

/** The environment reads of a run whose variable the callers of a helper decide. */
export function environmentReadsOf(
  source: PythonFactSource,
): EnvironmentReads<PyNode> {
  const { db } = source;
  let reads = readsByDb.get(db);
  if (reads === undefined) {
    const nodeOf = (key: string): PyNode | null => nodeOfResolutionKey(key, db);
    reads = new EnvironmentReads({
      nodeOf,
      keyOf: (fn) => resolutionKeyOf(fn, db),
      evaluatorFor: (node) => evaluatorFor(node, db),
      ...callersIn(db),
      keys: () => writtenKeys(db),
      copes: (site) => {
        const node = nodeOf(site);
        return node !== null && copingAt(node, source).defaulted;
      },
      noteLookup: (id, found) => {
        if (isObserved(db)) {
          noteLookup(db, id, found());
        }
      },
    });
    readsByDb.set(db, reads);
  }
  return reads;
}

/** Each read whose key the program works out, with the key as the source writes it. */
function writtenKeys(db: Database): Blank<PyNode>[] {
  return keysOffEnvironment(db).flatMap(({ site, key }) => {
    const node = nodeOfResolutionKey(site, db);
    const expression = keysAt(node).find(
      (one) => resolutionKeyOf(one, db) === key,
    );
    return expression === undefined ? [] : [{ site, expression }];
  });
}

/** The expressions a read may take its key from: the subscript, or what the call is passed. */
function keysAt(site: PyNode | null): PyNode[] {
  if (site === null) {
    return [];
  }
  return site.type === "subscript"
    ? fields(site, "subscript")
    : callArguments(site).map((argument) => argument.node);
}
