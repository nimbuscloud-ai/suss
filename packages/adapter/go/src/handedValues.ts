/**
 * What a handler kept in a parameter or in a struct's field was written
 * as. In `func run(h http.Handler) { http.ListenAndServe(":80", h) }`
 * called as `run(auth(mux))`, the facts settle `h` to the function
 * `auth` returns and pass over the call, so `mux` and `auth` are both
 * lost. Here `h` is each argument a caller writes for it.
 *
 * Only production code hands a value on to production code.
 */

import { factValueOps } from "@suss/recognize/ops";
import { fileOfKey } from "@suss/resolution";

import { factSourceOf, goNodeAt } from "./factSource.js";
import { parametersWritten } from "./handlerTypes.js";
import { variableValues } from "./namesSetAgain.js";
import { argumentNodeAt, withSpreadRead } from "./spreadArguments.js";
import { peelParens } from "./values/nodes.js";

import type { Database } from "@suss/datalog";
import type { CallOps, ValueOps } from "@suss/extractor";
import type { ReadAt } from "./handlerReads.js";
import type { PackageVariables } from "./namesSetAgain.js";
import type { GoPackFile } from "./pack.js";
import type { GoNode } from "./parser.js";

/** Each value a parameter or a field was given, or none for anything else and for one nothing in sight gives a value. */
export type HandedValues = (value: ValueOps) => readonly ReadAt[];

const FUNCTIONS: ReadonlySet<string> = new Set([
  "function_declaration",
  "method_declaration",
  "func_literal",
]);

export function handedValues(
  files: readonly GoPackFile[],
  db: Database,
  variables: () => PackageVariables,
): HandedValues {
  const argumentsFor = (key: string): ReadAt[] => {
    const split = key.lastIndexOf("#");
    const scope = split < 0 ? "" : key.slice(0, split);
    const fn = goNodeAt(db, scope);
    if (fn === null || !FUNCTIONS.has(fn.type)) {
      return [];
    }
    const at = parametersWritten(fn).findIndex(
      ({ name, variadic }) => name === key.slice(split + 1) && !variadic,
    );
    return at < 0
      ? []
      : callersOf(scope, db).flatMap(
          (call) => writtenArgument(call, at, db) ?? [],
        );
  };

  const fieldValues = (key: string): ReadAt[] => {
    const [, on, field] = db.lookup("readsProperty", 0, key)[0] ?? [];
    if (on === undefined) {
      return [];
    }
    const source = factSourceOf(db);
    const each = source.writtenAsEach?.(String(on)) ?? [];
    const objects = new Set([String(on), ...each]);
    const set = fieldsSet(String(field), files, db);
    const onObject = set.filter((one) => objects.has(one.on));
    const type = structOf(String(on), db);
    const sameField =
      onObject.length > 0 || type === null
        ? onObject
        : set.filter((one) => structOf(one.on, db) === type);
    const isOfSeveral =
      onObject.length > 0
        ? each.length > 1
        : new Set(sameField.map((one) => one.on)).size > 1;
    return sameField.map(({ given }) => ({
      ...given,
      isInField: true,
      ...(isOfSeveral ? { isOfSeveral } : {}),
    }));
  };

  return (value) => {
    const key = value.site?.() ?? null;
    if (key === null) {
      return [];
    }
    const handed = argumentsFor(key);
    if (handed.length > 0) {
      return handed.length === 1
        ? handed
        : handed.map((one) => ({ ...one, isOfSeveral: true }));
    }
    return variableValues(key, variables(), db) ?? fieldValues(key);
  };
}

/** The value a key is for, with its expression when the key is for one. */
export function valueAtKey(key: string, db: Database): ReadAt {
  const node = goNodeAt(db, key);
  return {
    value: factValueOps(key, factSourceOf(db)),
    node: node === null ? null : peelParens(node),
  };
}

/** The project function a call runs, or null for a library's and for one suss can't follow. */
export function functionCalled(call: CallOps, db: Database): ValueOps | null {
  const callee = db.lookup("call", 0, call.site?.() ?? "")[0]?.[1];
  return callee === undefined
    ? null
    : (factValueOps(String(callee), factSourceOf(db)).function?.() ?? null);
}

/** An argument as the call writes it, with its expression. */
export function writtenArgument(
  call: CallOps,
  at: number,
  db: Database,
): ReadAt | null {
  const value = call.valueAt(at);
  const site = call.site?.() ?? null;
  const written = site === null ? null : goNodeAt(db, site);
  const node = written === null ? null : argumentNodeAt(written, at);
  return value === null
    ? null
    : { value, node: node === null ? null : peelParens(node) };
}

/** The calls in production code that run a function, in the order they are written. None when one of them passes its arguments in other positions. */
function callersOf(fn: string, db: Database): readonly CallOps[] {
  const calls = factValueOps(fn, factSourceOf(db)).callers?.() ?? [];
  return calls
    .flatMap((ops) => {
      const site = ops.site?.() ?? "";
      const node = goNodeAt(db, site);
      return node === null ? [] : [{ ops, node, file: fileOfKey(site) }];
    })
    .sort(
      (a, b) =>
        a.file.localeCompare(b.file) || a.node.startIndex - b.node.startIndex,
    )
    .map(({ ops, node, file }) => withSpreadRead(ops, node, file, db));
}

/** The struct a value is one of, by where its type is written, or null when nothing declares its type. */
function structOf(key: string, db: Database): string | null {
  const source = factSourceOf(db);
  const literal = goNodeAt(db, key)?.childForFieldName("type") ?? null;
  const type: GoNode | null =
    source.declaredTypeOf(key) ??
    (literal === null ? null : source.resolveType(literal));
  return type?.type === "struct_type"
    ? `${type.tree.rootNode.id}:${type.startIndex}`
    : null;
}

/** A field and what sets it. */
export interface FieldSet {
  /** The value the field is on. */
  readonly on: string;
  readonly given: ReadAt;
}

/** What sets a field of this name in production code. */
export function fieldsSet(
  field: string,
  files: readonly GoPackFile[],
  db: Database,
): FieldSet[] {
  const production = files.filter((file) => file.parsed.testCode === null);
  // A key is in a file, except a package-level name's, which is in its directory.
  const places = new Set(
    production.flatMap(({ parsed }) => [parsed.path, parsed.packageDir]),
  );
  const isProduction = (key: string): boolean => {
    const [scope = ""] = key.split("#");
    return places.has(scope) || places.has(fileOfKey(scope));
  };
  return ["holdsProperty", "storesProperty"]
    .flatMap((relation) => db.lookup(relation, 1, field))
    .map(([on, , given]) => ({ on: String(on), given: String(given) }))
    .filter(({ on, given }) => isProduction(on) && isProduction(given))
    .map(({ on, given }) => {
      const { value, node } = valueAtKey(given, db);
      return {
        on,
        given: { value, node: node ?? nameGiven(on, field, given, db) },
      };
    });
}

/** Where a name is written as a field's value, so it is read as what it was set to by then. Null when it is written there more than once. */
function nameGiven(
  on: string,
  field: string,
  given: string,
  db: Database,
): GoNode | null {
  const name = given.slice(given.lastIndexOf("#") + 1);
  const literal = goNodeAt(db, on);
  const scope = literal ?? goNodeAt(db, on.split("#")[0] ?? "");
  const written = (scope?.descendantsOfType(SETTERS) ?? []).flatMap(
    (setter) => {
      const [at, value] =
        setter.type === "keyed_element"
          ? setter.namedChildren.map((side) => side.namedChildren[0])
          : [
              setter.childForFieldName("left")?.namedChildren[0],
              setter.childForFieldName("right")?.namedChildren[0],
            ];
      const set = at?.childForFieldName("field") ?? at;
      return set?.text === field && value?.text === name ? [value] : [];
    },
  );
  const [only = null] = written;
  return written.length > 1 ? null : only;
}

/** What writes a field: `Handler: h` in a literal, and `srv.Handler = h`. */
const SETTERS = ["keyed_element", "assignment_statement"];
