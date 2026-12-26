/**
 * Where suss lost the router a route is registered on, for the reason
 * the route has no path. In
 *
 *     api := s.router.Group("/api")
 *     api.GET("/users", list)
 *
 * it is `s.router`, so whoever reads the reason knows which line to look
 * at. A name is followed back to what it was set to, a parameter to its
 * only caller, and a call on a router to the router.
 */

import { goNodeAt } from "./factSource.js";
import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import { fileOfKey } from "./handlerReads.js";
import { readAt } from "./namesSetAgain.js";
import { importsOf } from "./nameUses.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { calledFunctionKey } from "./values/resolve.js";
import { declaredValueOf } from "./values/writes.js";
import { isParameter, lastWrittenTo, mayBeSetAgain } from "./valuesBefore.js";

import type { Database } from "@suss/datalog";
import type { CallOps } from "@suss/extractor";
import type { HandedValues } from "./handedValues.js";
import type { GoNode } from "./parser.js";
import type { RegisteredAt } from "./wrappers.js";

/** What a reason points at, and how many places it is one of. */
export interface LostAt {
  readonly what: string;
  readonly at: RegisteredAt;
  readonly among?: number;
  /** Set when the call there builds more than one router. */
  readonly isOneOfSeveral?: true;
}

/** How many names and calls a router is followed back through. */
const DEPTH = 16;

/** The expression a call's receiver comes from that suss couldn't follow any further. */
export function receiverLostAt(
  call: CallOps,
  handed: HandedValues | undefined,
  db: Database,
): LostAt | null {
  const site = call.site?.() ?? "";
  const node = goNodeAt(db, site);
  const on = node === null ? null : receiverOf(node);
  return on === null ? null : lostFrom(on, fileOfKey(site), handed, db, 0);
}

/**
 * The project's call that a router is given back through, `lower(r)` in
 * `return lower(r)`, for a router whose mount suss couldn't find. The
 * function there gives back a handler suss lost the router in.
 */
export function wrappedAt(router: string, db: Database): LostAt | null {
  const built = goNodeAt(db, router);
  const fn = built === null ? null : enclosingFunction(built);
  const file = fileOfKey(router);
  const isRouter = (node: GoNode): boolean => {
    const written = peelParens(node);
    const name = localDeclarationOf(written)?.declaration.name;
    const value =
      written.type === "identifier" && name !== undefined
        ? declaredValueOf(name)
        : written;
    return value != null && peelParens(value).id === built?.id;
  };
  const [only, ...others] = (
    fn?.descendantsOfType("return_statement") ?? []
  ).flatMap((statement) =>
    statement
      .descendantsOfType("call_expression")
      .filter(
        (call) =>
          argumentsOf(call).some(isRouter) && callsProject(call, file, db),
      ),
  );
  return only === undefined || others.length > 0
    ? null
    : {
        what: descriptionOf(only),
        at: { file, line: only.startPosition.row + 1 },
      };
}

/** The name a loop sets that the first of these calls to take one is passed, as `path` is in `for _, path := range paths { r.Get(path, list) }`. */
export function setByLoop(
  calls: readonly CallOps[],
  db: Database,
): LostAt | null {
  for (const call of calls) {
    const site = call.site?.() ?? "";
    const node = goNodeAt(db, site);
    const looped = (node === null ? [] : argumentsOf(node))
      .flatMap((one) => [one, ...one.descendantsOfType("identifier")])
      .find((one) => one.type === "identifier" && isLoopVariable(one));
    if (looped !== undefined) {
      const at = localDeclarationOf(looped)?.declaration.name ?? looped;
      return {
        what: loopedOver(looped.text),
        at: { file: fileOfKey(site), line: at.startPosition.row + 1 },
      };
    }
  }
  return null;
}

function isLoopVariable(name: GoNode): boolean {
  const declared = localDeclarationOf(name)?.declaration.name;
  return declared?.parent?.parent?.type === "range_clause";
}

function loopedOver(name: string): string {
  return `\`${name}\`, set by a loop over a list`;
}

function lostFrom(
  written: GoNode,
  file: string,
  handed: HandedValues | undefined,
  db: Database,
  depth: number,
): LostAt {
  const node = peelParens(written);
  const lost = (what: string): LostAt => ({
    what,
    at: { file, line: node.startPosition.row + 1 },
  });
  const from = (next: GoNode, inFile = file): LostAt =>
    lostFrom(next, inFile, handed, db, depth + 1);
  if (depth > DEPTH) {
    return lost(`\`${node.text}\``);
  }
  const receiver = receiverOf(node);
  if (
    receiver !== null &&
    importsOf(receiver, file, db).length === 0 &&
    !callsProject(node, file, db)
  ) {
    return from(receiver);
  }
  if (node.type !== "identifier") {
    return lost(descriptionOf(node));
  }
  const declared = localDeclarationOf(node)?.declaration.name;
  if (declared === undefined) {
    return lost(`the package variable \`${node.text}\``);
  }
  if (isLoopVariable(node)) {
    return lost(loopedOver(node.text));
  }
  const value = lastWrittenTo(node) ?? declaredValueOf(declared) ?? null;
  if (mayBeSetAgain(node) && lastWrittenTo(node) === null) {
    return lost(`\`${node.text}\`, which is set more than once`);
  }
  if (value !== null) {
    return from(value);
  }
  if (!isParameter(declared)) {
    return lost(`\`${node.text}\``);
  }
  const outer = calledWith(enclosingFunction(declared));
  if (outer !== null) {
    return from(outer);
  }
  const passed = handed?.(readAt(node, file, db).value) ?? [];
  const [only] = passed;
  if (passed.length === 1 && only?.node != null) {
    const [scope = ""] = (only.value.site?.() ?? "").split("#");
    return from(only.node, scope.includes(":") ? fileOfKey(scope) : file);
  }
  return lost(`the parameter \`${node.text}\``);
}

/** Whether a call goes to a function the project writes, as `app.build()` does and `r.Group("/v1")` doesn't. */
function callsProject(call: GoNode, file: string, db: Database): boolean {
  const callee = db.lookup("call", 0, nodeKey(file, call))[0]?.[1];
  return callee !== undefined && calledFunctionKey(db, String(callee)) !== null;
}

/** What a call is made on, as `r` in `r.Group("/v1")`, or null for anything else. */
function receiverOf(node: GoNode): GoNode | null {
  const callee =
    node.type === "call_expression" ? node.childForFieldName("function") : null;
  return callee?.type === "selector_expression"
    ? callee.childForFieldName("operand")
    : null;
}

/** For a function written in a call's arguments, as chi's `r.Route("/v1", func(r chi.Router) {})` takes one, what the call is made on. */
function calledWith(fn: GoNode | null): GoNode | null {
  const call = fn?.type === "func_literal" ? fn.parent?.parent : null;
  return call === null || call === undefined ? null : receiverOf(call);
}

const DESCRIPTIONS: Readonly<Record<string, (text: string) => string>> = {
  selector_expression: (text) => `the field \`${text}\``,
  index_expression: (text) => `the element \`${text}\``,
};

function descriptionOf(node: GoNode): string {
  if (node.type === "call_expression") {
    const callee = node.childForFieldName("function")?.text ?? "";
    return `what \`${firstLine(callee)}\` returns`;
  }
  const text = firstLine(node.text);
  return DESCRIPTIONS[node.type]?.(text) ?? `\`${text}\``;
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}
