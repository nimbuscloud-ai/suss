/**
 * What a function that registers a route takes from its caller. In
 * `func (s *Server) Add(at string, h http.HandlerFunc)`, the call
 * `s.router.Get(at, h)` is on a router that was there before the call,
 * with a path and a handler that each caller passes. Such a function is
 * read once for each call to it.
 *
 * A value kept in a field or an entry between the parameter and the
 * route isn't followed, and the route is then listed with no path.
 */

import { goNodeAt } from "./factSource.js";
import { enclosingFunction } from "./facts/names.js";
import { fileOfKey } from "./handlerReads.js";
import { importsOf } from "./nameUses.js";
import { valueGiven } from "./routerTypes.js";
import { localDeclarationFor } from "./values/bindings.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { contains, everyValueOf, isParameter } from "./valuesBefore.js";

import type { Database } from "@suss/datalog";
import type { RouterFlow } from "@suss/extractor";
import type { GoNode } from "./parser.js";
import type { WhenUsed } from "./whenUsed.js";

type IsSettled = (node: GoNode, file: string) => boolean;

/** What a function reads that its caller gave it, by the call a router is used in. */
export type CallerReads = Pick<RouterFlow, "isFromOutside" | "readsParameters">;

export function goCallerReads(
  db: Database,
  { optionsPassed, builtWith }: Pick<WhenUsed, "optionsPassed" | "builtWith">,
): CallerReads {
  /** Whether the only call that may run passes this router in its options, so reading the function once is enough. */
  const isPassedByOne: IsSettled = (node, file) =>
    optionsPassed(node, file)?.length === 1 && builtWith(node, file) !== null;
  return {
    isFromOutside: (router) => {
      if ("built" in router) {
        return false;
      }
      const call = "on" in router ? router.on : router.passedTo;
      const site = call.site?.() ?? "";
      const node = goNodeAt(db, site);
      if (node === null) {
        return false;
      }
      if ("at" in router) {
        const passed = argumentsOf(node)[router.at];
        return (
          passed !== undefined &&
          isOutside(passed, fileOfKey(site), db, isPassedByOne)
        );
      }
      const operand = node
        .childForFieldName("function")
        ?.childForFieldName("operand");
      // `Add("/a", list)` is made on nothing, and `Add` reaches the router through a package's variable.
      return operand === null || operand === undefined
        ? true
        : isOutside(operand, fileOfKey(site), db, isPassedByOne);
    },
    readsParameters: (router) => {
      if ("built" in router) {
        return false;
      }
      const call = "on" in router ? router.on : router.passedTo;
      const node = goNodeAt(db, call.site?.() ?? "");
      const fn = node === null ? null : functionRunning(node);
      const handed = "at" in router ? router.at : null;
      return (
        node !== null &&
        fn !== null &&
        argumentsOf(node).some(
          (argument, at) => at !== handed && readsParameterOf(fn, argument),
        )
      );
    },
  };
}

/** The function a node runs in, past each literal around it that is handed to a call in place. */
export function functionRunning(node: GoNode): GoNode | null {
  let fn = enclosingFunction(node);
  while (fn?.type === "func_literal" && fn.parent?.type === "argument_list") {
    fn = enclosingFunction(fn);
  }
  return fn;
}

/** Whether an expression gives something that was there before the function it is in was called. */
function isOutside(
  written: GoNode,
  file: string,
  db: Database,
  isSettled: IsSettled,
  passed: ReadonlySet<number> = new Set(),
): boolean {
  const node = peelParens(written);
  if (isSettled(node, file)) {
    return false;
  }
  if (node.type !== "identifier") {
    const operand =
      node.type === "call_expression"
        ? node.childForFieldName("function")?.childForFieldName("operand")
        : node.childForFieldName("operand");
    // `chi.NewRouter()` builds a router at each call, though `chi` itself was there before.
    const isLibraryCall =
      node.type === "call_expression" &&
      importsOf(operand ?? null, file, db).length > 0;
    return (
      operand !== null &&
      operand !== undefined &&
      !isLibraryCall &&
      isOutside(operand, file, db, isSettled, passed)
    );
  }
  const declared = localDeclarationFor(node)?.name;
  const running = functionRunning(node);
  if (declared === undefined || running === null) {
    return true;
  }
  const declaredIn = enclosingFunction(declared);
  if (declaredIn === null || !contains(running, declaredIn)) {
    return true;
  }
  if (isParameter(declared)) {
    return declaredIn.id === running.id;
  }
  const { value } = valueGiven(declared);
  return (
    value !== null &&
    !passed.has(declared.id) &&
    isOutside(value, file, db, isSettled, new Set([...passed, declared.id]))
  );
}

/** Whether an expression, or a function written in it, reads one of a function's parameters, straight or through local names. */
function readsParameterOf(
  fn: GoNode,
  written: GoNode,
  passed: Set<number> = new Set(),
): boolean {
  const names =
    written.type === "identifier"
      ? [written]
      : written.descendantsOfType("identifier").filter((name) => name !== null);
  return names.some((name) => {
    const declared = localDeclarationFor(name)?.name;
    if (declared === undefined || passed.has(declared.id)) {
      return false;
    }
    passed.add(declared.id);
    if (isParameter(declared)) {
      return enclosingFunction(declared)?.id === fn.id && !isReceiver(declared);
    }
    return valuesWritten(name, declared).some((value) =>
      readsParameterOf(fn, value, passed),
    );
  });
}

/** Everything a local name is set from: each value written to it, and the list or the call it is one result of. */
function valuesWritten(name: GoNode, declared: GoNode): GoNode[] {
  const statement = declared.parent?.parent;
  const list =
    statement?.type === "range_clause"
      ? statement.childForFieldName("right")
      : valueGiven(declared).value;
  return [...everyValueOf(name), ...(list === null ? [] : [list])];
}

/** Whether a parameter is the receiver a method is called on. */
function isReceiver(declared: GoNode): boolean {
  return declared.parent?.parent?.fieldName === "receiver";
}
