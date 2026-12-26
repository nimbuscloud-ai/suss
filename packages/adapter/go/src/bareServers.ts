/**
 * Whether a server has no handler of its own, and so serves net/http's
 * default ServeMux with nothing around it. Another server may put
 * middleware around the same ServeMux, so a route on it runs that
 * middleware for one server and not for the other. When every server has
 * a handler of its own, nothing may serve the ServeMux at all.
 */

import { factSourceOf, goNodeAt } from "./factSource.js";
import {
  enclosingFunction,
  enclosingScope,
  localDeclarationOf,
  localNameKey,
  nameKey,
  nodeKey,
  statementListOf,
} from "./facts/names.js";
import { STRUCT_DEPTH } from "./fieldSets.js";
import { fileOfKey, handlersOf } from "./handlerReads.js";
import { namesDeclared, nodesOf } from "./libraryRouters.js";
import { importsOf } from "./nameUses.js";
import { functionRun, valueGiven } from "./routerTypes.js";
import { mayGiveNil } from "./values/resolve.js";
import { fileWritten } from "./variableBehind.js";

import type { Database } from "@suss/datalog";
import type { GoParsedFile } from "./facts/modules.js";
import type { HandlerReading, ReadAt } from "./handlerReads.js";
import type { GoPackFile } from "./pack.js";
import type { GoNode } from "./parser.js";

/**
 * Whether a server is bare. "maybe" is for one the source gives a handler
 * in some runs, or somewhere suss can't place, and "givenElsewhere" for
 * one another function always gives a handler when it is called.
 */
export type Bareness = "yes" | "maybe" | "givenElsewhere" | "no";

/** A server written without a handler in it. */
export interface HandlerlessServer {
  readonly file: string;
  /** The node that makes it. */
  readonly site: string;
  readonly bare: Bareness;
}

const HANDLER = "Handler";

/** Each server production code makes without writing a handler in it. */
export function handlerlessServers(
  files: readonly GoPackFile[],
  reading: HandlerReading,
): HandlerlessServer[] {
  const given = handlerGiven(files, reading);
  return files.flatMap(({ parsed }) =>
    serversWithout(parsed, reading).map(({ key, site }) => ({
      file: parsed.path,
      site,
      bare: given.get(key) ?? "yes",
    })),
  );
}

/** Whether a handler is nil: "yes" when nil is written there, and "maybe" when suss reads nothing in it that a library's call doesn't account for. */
export function nothingIn(handler: ReadAt, reading: HandlerReading): Bareness {
  const { db } = reading;
  const site = handler.value.site?.() ?? "";
  const keys = [...(factSourceOf(db).writtenAsEach?.(site) ?? [])];
  const written = [handler.node, ...keys.map((key) => goNodeAt(db, key))];
  if (written.some((node) => node?.type === "nil")) {
    return "yes";
  }
  if (handler.node !== null && mayHaveNoValue(handler.node)) {
    return "maybe";
  }
  const calls = [site, ...keys].filter(
    (key) => goNodeAt(db, key)?.type === "call_expression",
  );
  if (calls.some((call) => givesNil(call, db))) {
    return "maybe";
  }
  const isRead = handlersOf(handler, reading).every(
    ({ fn, router, around }) =>
      fn !== null || router !== null || around.length > 0,
  );
  const isLibraryCall = calls.some((call) => isLibrarys(call, db));
  return isRead || isLibraryCall ? "no" : "maybe";
}

/** Whether a project function gives nil on some path. One that gives an error with it stops the program from serving. */
function givesNil(call: string, db: Database): boolean {
  const results = functionRun(call, db)?.node.childForFieldName("result");
  const isOne =
    results?.type !== "parameter_list" || results.namedChildren.length === 1;
  return results !== undefined && isOne && mayGiveNil(db, call);
}

/** Whether a call runs a library's code, as `cors.New().Handler(mux)` does. An interface's method or a function in a variable may be the project's. */
function isLibrarys(call: string, db: Database, depth = 0): boolean {
  const on =
    goNodeAt(db, call)
      ?.childForFieldName("function")
      ?.childForFieldName("operand") ?? null;
  const file = fileOfKey(call);
  const isTooDeep = depth > STRUCT_DEPTH;
  if (on === null || isTooDeep || functionRun(call, db) !== null) {
    return false;
  }
  if (importsOf(on, file, db).length > 0) {
    return true;
  }
  const declared = localDeclarationOf(on)?.declaration.name;
  const built = declared === undefined ? on : valueGiven(declared).value;
  return (
    built?.type === "call_expression" &&
    isLibrarys(nodeKey(file, built), db, depth + 1)
  );
}

/** Whether a local `var h http.Handler` may still be nil at a read, since only a branch sets it. */
function mayHaveNoValue(read: GoNode): boolean {
  const declared = localDeclarationOf(read)?.declaration.name;
  const spec = declared?.parent;
  if (spec?.type !== "var_spec" || spec.childForFieldName("value") !== null) {
    return false;
  }
  const list = statementAround(spec)?.parent;
  return !(list?.namedChildren ?? []).some(
    (statement) =>
      statement.type === "assignment_statement" &&
      statement.endIndex <= read.startIndex &&
      statement
        .childForFieldName("left")
        ?.namedChildren.some((target) => target.text === read.text),
  );
}

function statementAround(node: GoNode): GoNode | null {
  for (let at: GoNode | null = node; at !== null; at = at.parent) {
    if (at.parent?.type === "statement_list") {
      return at;
    }
  }
  return null;
}

/** How sure each way of giving a server a handler is, the surest last. */
const SURENESS: readonly Bareness[] = ["maybe", "givenElsewhere", "no"];

/** The keys of what a name or a field was given, as `app{srv: &http.Server{}}` gives `a.srv`. */
function keysBehind(
  key: string,
  { db, whenUsed }: HandlerReading,
): readonly string[] {
  const settled = factSourceOf(db).writtenAsEach?.(key) ?? [];
  const node = goNodeAt(db, key);
  if (settled.length > 0 || node?.type !== "selector_expression") {
    return settled;
  }
  const file = fileOfKey(key);
  const given = whenUsed?.fieldValues(node, file) ?? [];
  return given.flatMap(({ node: written, value }) => {
    const literal = written?.childForFieldName("operand") ?? written;
    return literal === null ? [] : [nodeKey(fileWritten(value, file), literal)];
  });
}

/** Each server an assignment gives a handler, by the keys it is written under. */
function handlerGiven(
  files: readonly GoPackFile[],
  reading: HandlerReading,
): Map<string, Bareness> {
  const { db } = reading;
  const always = new Map(
    files.flatMap(({ parsed }) => handlersAlwaysGiven(parsed)),
  );
  const given = new Map<string, Bareness>();
  for (const [on] of db.lookup("storesProperty", 1, HANDLER)) {
    const key = String(on);
    const how = always.get(key) ?? "maybe";
    for (const server of [key, ...keysBehind(key, reading)]) {
      const known = given.get(server);
      if (
        known === undefined ||
        SURENESS.indexOf(how) > SURENESS.indexOf(known)
      ) {
        given.set(server, how);
      }
    }
  }
  return given;
}

/** What `srv.Handler = h` gives a handler every time it is reached, by key: "no" in the block that declares `srv`, and "givenElsewhere" for a field, a parameter or a package's variable a function sets outside any branch. */
function handlersAlwaysGiven(file: GoParsedFile): [string, Bareness][] {
  const assignments = nodesOf(file, "assignment_statement", [HANDLER]);
  return assignments.flatMap((statement) => {
    const targets = statement.childForFieldName("left")?.namedChildren ?? [];
    return targets
      .filter((target) => target.childForFieldName("field")?.text === HANDLER)
      .flatMap((target): [string, Bareness][] => {
        const on = target.childForFieldName("operand");
        const key = on === null ? null : keyOf(on, statement, file);
        const how = on === null ? "maybe" : whenGiven(on, statement);
        return key === null ? [] : [[key, how]];
      });
  });
}

function keyOf(on: GoNode, statement: GoNode, file: GoParsedFile): string {
  return on.type === "identifier"
    ? (localNameKey(file.path, statement, on.text) ??
        nameKey(file.packageDir, on.text))
    : nodeKey(file.path, on);
}

function whenGiven(on: GoNode, statement: GoNode): Bareness {
  const declared = localDeclarationOf(on);
  if (
    declared !== null &&
    declared.scope.id === enclosingScope(statement)?.id
  ) {
    return "no";
  }
  const fn = enclosingFunction(statement);
  const isOutsideBranches =
    fn !== null && statement.parent?.id === statementListOf(fn)?.id;
  return isOutsideBranches ? "givenElsewhere" : "maybe";
}

/** The servers a file makes without writing a handler in them: literals, `new(http.Server)`, and variables with no value. */
function serversWithout(
  file: GoParsedFile,
  { types }: HandlerReading,
): { key: string; site: string }[] {
  const isServer = (type: GoNode | null | undefined): boolean =>
    type !== null && type !== undefined && types.isServer(type);
  const names = types.serverNames();
  const literals = nodesOf(file, "composite_literal", names).filter(
    (literal) =>
      isServer(literal.childForFieldName("type")) &&
      !(literal.childForFieldName("body")?.namedChildren ?? []).some(
        (field) => field.namedChildren[0]?.text === HANDLER,
      ),
  );
  const made = nodesOf(file, "call_expression", names).filter(
    (call) =>
      call.childForFieldName("function")?.text === "new" &&
      isServer(call.childForFieldName("arguments")?.namedChildren[0]),
  );
  const variables = nodesOf(file, "var_spec", names)
    .filter(
      (spec) =>
        spec.childForFieldName("value") === null &&
        isServer(spec.childForFieldName("type")),
    )
    .flatMap((spec) => namesDeclared(spec, file));
  return [
    ...[...literals, ...made].map((node) => {
      const site = nodeKey(file.path, node);
      return { key: site, site };
    }),
    ...variables,
  ];
}
