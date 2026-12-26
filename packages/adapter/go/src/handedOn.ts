/**
 * What a handler's own body hands requests on to. In
 * `func(w, r) { log(r); router.ServeHTTP(w, r) }` the routes of `router`
 * are served behind that function, at a path the function may change
 * first, so a router found here has no path suss can give its routes.
 */

import { nodeKey } from "./facts/names.js";
import { fileOfKey, functionAt, handlersOf } from "./handlerReads.js";
import { parametersWritten, SERVE_HTTP } from "./handlerTypes.js";
import { readAt } from "./namesSetAgain.js";
import { calleeKeyOf, functionRun } from "./routerTypes.js";
import { askTogether } from "./values/resolve.js";

import type { Database } from "@suss/datalog";
import type {
  AroundHandler,
  HandlerRead,
  HandlerReading,
} from "./handlerReads.js";
import type { GoNode } from "./parser.js";

/** A handler a function hands requests on to, and the expression that writes it. */
export interface HandedOn {
  readonly read: HandlerRead;
  /** The key of the expression `ServeHTTP` is called on. */
  readonly on: string;
  /** The routers the program puts there, when it may have changed since the handler was read. Null when it hasn't. */
  readonly mayRun: ReadonlySet<string> | null;
}

/** net/http's name for what a handler writes its response to. */
const RESPONSE_WRITER = /\bResponseWriter$/;

/** Each handler the function in a read hands requests on to, with that function around it. */
export function handedOnTo(
  read: HandlerRead,
  asked: HandlerReading,
): HandedOn[] {
  const { fn } = read;
  const at = fn === null ? null : functionAt(fn, asked.db);
  if (fn === null || at === null) {
    return [];
  }
  // A handler's body is the same whichever route runs it.
  const reading = { ...asked, handedAt: undefined, through: undefined };
  const outer: AroundHandler = {
    fn: null,
    written: at.name ?? "func",
    site: fn.site?.() ?? null,
  };
  return servedIn(at.node, at.file, reading).flatMap(({ node, file }) => {
    const mayRun = routersPutAt(node, file, reading);
    return handlersOf(readAt(node, file, reading.db), reading).map((inner) => ({
      on: nodeKey(file, node),
      mayRun,
      read: {
        ...inner,
        around: [...read.around, outer, ...inner.around],
        stripped: [...read.stripped, ...inner.stripped],
      },
    }));
  });
}

function routersPutAt(
  node: GoNode,
  file: string,
  reading: HandlerReading,
): ReadonlySet<string> | null {
  const { whenUsed } = reading;
  if (whenUsed?.mayHaveChanged(node, file) !== true) {
    return null;
  }
  const reads = whenUsed
    .fieldValues(node, file)
    .flatMap((value) => handlersOf(value, reading));
  return new Set(reads.flatMap(({ router }) => router ?? []));
}

/**
 * Asks what every call in these handlers runs, and in the functions they
 * hand their response writer to, in one round of the rules for each level
 * of calls. `handedOnTo` would otherwise take a round for each call.
 */
export function askWhatHandlersCall(
  reads: readonly HandlerRead[],
  db: Database,
): void {
  const seen = new Set<string>();
  let level: { node: GoNode; file: string }[] = reads.flatMap(({ fn }) =>
    fn === null ? [] : (functionAt(fn, db) ?? []),
  );
  while (level.length > 0) {
    const calls = level.flatMap(({ node, file }) => {
      const key = nodeKey(file, node);
      if (seen.has(key)) {
        return [];
      }
      seen.add(key);
      return node
        .descendantsOfType("call_expression")
        .flatMap((call) => (call === null ? [] : [nodeKey(file, call)]));
    });
    askTogether(db, {
      callees: calls.flatMap((call) => calleeKeyOf(call, db) ?? []),
      values: [],
    });
    level = calls.flatMap((call) => {
      const run = functionRun(call, db);
      return run !== null && takesWriter(run.node)
        ? [{ node: run.node, file: fileOfKey(run.site) }]
        : [];
    });
  }
}

/** Each expression a function calls `ServeHTTP` on, in its body or in a project function it hands its response writer to. */
function servedIn(
  fn: GoNode,
  file: string,
  { db }: HandlerReading,
): { node: GoNode; file: string }[] {
  const seen = new Set<string>();
  const pending = [{ node: fn, file }];
  const found: { node: GoNode; file: string }[] = [];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    const key = nodeKey(at.file, at.node);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    for (const call of at.node.descendantsOfType("call_expression")) {
      const callee = call?.childForFieldName("function");
      const operand = callee?.childForFieldName("operand") ?? null;
      if (call === null || callee === null || callee === undefined) {
        continue;
      }

      if (
        operand !== null &&
        callee.childForFieldName("field")?.text === SERVE_HTTP
      ) {
        found.push({ node: operand, file: at.file });
        continue;
      }

      const run = functionRun(nodeKey(at.file, call), db);
      if (run !== null && takesWriter(run.node)) {
        pending.push({ node: run.node, file: fileOfKey(run.site) });
      }
    }
  }
  return found;
}

function takesWriter(fn: GoNode): boolean {
  return parametersWritten(fn).some(
    ({ type }) => type !== null && RESPONSE_WRITER.test(type.text),
  );
}
