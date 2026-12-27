/**
 * Moves each function a scope declares to the first statement that can
 * run it. A function called by its name runs no sooner than the first
 * statement that mentions the name, and one nothing mentions is run by
 * other code once the scope is done. What a name had before that point
 * is gone by the time the function reads it.
 */

import { isIdle, leavesPast, partsOf, type Statement } from "./statements.js";

/** The statements of one scope, with each function that waits for its name put where the name is first mentioned. */
export function placeAtMention(statements: Statement[]): Statement[] {
  const waiting = new Map<string, Statement[]>();
  const others: Statement[] = [];
  for (const statement of statements) {
    const calledBy = callerNameOf(statement);
    if (calledBy === null) {
      others.push(statement);
      continue;
    }
    waiting.set(calledBy, [...(waiting.get(calledBy) ?? []), statement]);
  }
  if (waiting.size === 0) {
    return statements;
  }

  const placed: Statement[] = [];
  // A statement that mentions `a` may run what `a` mentions as well, so
  // those functions exist before it too.
  const placeMentionedIn = (statement: Statement): void => {
    for (const name of mentionsIn(statement)) {
      const functions = waiting.get(name) ?? [];
      waiting.delete(name);
      for (const one of functions) {
        placeMentionedIn(one);
        placed.push(one);
      }
    }
  };
  for (const statement of others) {
    placeMentionedIn(statement);
    placed.push(statement);
  }
  // No path gets past a `return`, so a function nothing mentions goes before it.
  const last = placed.filter((one) => !isIdle([one])).at(-1);
  const end =
    last !== undefined && leaves(last)
      ? placed.lastIndexOf(last)
      : placed.length;
  return [
    ...placed.slice(0, end),
    ...[...waiting.values()].flat(),
    ...placed.slice(end),
  ];
}

const leaves = (statement: Statement): boolean => leavesPast([statement], []);

function callerNameOf(statement: Statement): string | null {
  return statement.kind === "line" && statement.line.kind === "function"
    ? statement.line.calledBy
    : null;
}

const NONE: ReadonlySet<string> = new Set();

/** Asked again by every scope around a statement, so each answer is kept. */
const known = new WeakMap<Statement, ReadonlySet<string>>();

function mentionsIn(statement: Statement): ReadonlySet<string> {
  const before = known.get(statement);
  if (before !== undefined) {
    return before;
  }
  const found = mentionsFoundIn(statement);
  known.set(statement, found);
  return found;
}

function mentionsFoundIn(statement: Statement): ReadonlySet<string> {
  if (statement.kind === "line") {
    const { line } = statement;
    if (line.kind === "mention") {
      return new Set([line.name]);
    }
    return line.kind === "function"
      ? mentionsInAll(line.body.statements)
      : NONE;
  }
  return mentionsInAll(partsOf(statement).flat());
}

function mentionsInAll(statements: readonly Statement[]): ReadonlySet<string> {
  let found = NONE;
  for (const statement of statements) {
    const more = mentionsIn(statement);
    if (more.size > 0) {
      found = found.size === 0 ? more : new Set([...found, ...more]);
    }
  }
  return found;
}
