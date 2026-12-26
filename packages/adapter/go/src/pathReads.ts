/**
 * The local names a route's path is written from, with what each may be.
 * In `r.Group("/" + v)` inside `for _, v := range []string{"v1", "v2"}`
 * the one call registers under two paths, and the evaluator reads neither
 * because `v` has two values.
 *
 * Each item of a list the source writes out is a value the path takes in
 * turn. A name a branch may have set either way, or a parameter that
 * callers pass different things to, has no one value to list.
 */

import { patternHole } from "@suss/behavioral-ir";

import { goNodeAt } from "./factSource.js";
import { localDeclarationOf, nodeKey } from "./facts/names.js";
import { isFallback } from "./fieldSets.js";
import { fileOfKey } from "./handlerReads.js";
import { asReadHere, readAt } from "./namesSetAgain.js";
import { importsOf } from "./nameUses.js";
import { textPassed } from "./optionsPassed.js";
import { stringValueOf } from "./values/evaluator.js";
import { argumentsOf } from "./values/expressions.js";
import { joinPathLiterals } from "./values/library.js";
import { peelParens } from "./values/nodes.js";
import { declaredValueOf } from "./values/writes.js";
import { isParameter, lastWrittenTo, mayBeSetAgain } from "./valuesBefore.js";
import { isTrimmedField } from "./variableBehind.js";

import type { Database } from "@suss/datalog";
import type {
  CallOps,
  NameInPath,
  PathAt,
  RouterFlow,
  ValueOps,
} from "@suss/extractor";
import type { ValuesElsewhere } from "./handlerReads.js";
import type { GoNode } from "./parser.js";

/** How many names a path is read back through, `p` to `"/" + v` to `v`. */
const DEPTH = 8;

/** What reading a path asks the rest of the program. */
type PathsElsewhere = Pick<Required<ValuesElsewhere>, "handed" | "whenUsed">;

/** What a path is written from, by the call and the argument's position. */
export type PathReaders = Pick<RouterFlow, "namesAt" | "pathAt">;

export function goPathReaders(
  db: Database,
  elsewhere: PathsElsewhere,
): PathReaders {
  const { handed, whenUsed } = elsewhere;
  /** What a name is in one way, or null when it may be several. */
  const eachOf = (name: GoNode, file: string): readonly ValueOps[] | null => {
    const declared = localDeclarationOf(name)?.declaration.name;
    const range = declared?.parent?.parent;
    if (declared !== undefined && range?.type === "range_clause") {
      const over = range.childForFieldName("right");
      const isElement = declared.parent?.namedChildren[1]?.id === declared.id;
      const items =
        over === null || !isElement ? null : whenUsed.itemsAt(over, file);
      return items === null || items.length === 0
        ? null
        : items.map((item) => item.value);
    }
    if (whenUsed.isUnsettled(name, file) || mayBeSetAgain(name)) {
      return null;
    }
    const { value } = asReadHere(readAt(name, file, db), file, whenUsed, db);
    // Several calls may pass the same path in a field, which is read by itself.
    const field = fieldReadOff(name);
    const isField = field !== null && whenUsed.optionsPassed(field, file);
    return !isField && handed(value).length > 1 ? null : [value];
  };

  const namesIn = (written: GoNode, file: string, depth = 0): NameInPath[] => {
    const names =
      written.type === "identifier"
        ? [written]
        : written
            .descendantsOfType("identifier")
            .filter((name): name is GoNode => name !== null);
    return names.flatMap((name) => {
      const declared = localDeclarationOf(name)?.declaration.name;
      if (declared === undefined) {
        return [];
      }
      const last = depth > DEPTH ? null : lastWrittenTo(name);
      if (last !== null) {
        return namesIn(last, file, depth + 1);
      }
      const each = eachOf(name, file);
      const from =
        each === null || each.length > 1
          ? undefined
          : declaredValueOf(declared);
      const through =
        from === undefined || from === null || depth > DEPTH
          ? []
          : namesIn(from, file, depth + 1);
      const { value } = asReadHere(readAt(name, file, db), file, whenUsed, db);
      return [{ declared: nodeKey(file, declared), value, each }, ...through];
    });
  };

  const argumentOf = (call: CallOps, at: number): GoNode | undefined => {
    const node = goNodeAt(db, call.site?.() ?? "");
    return node === null ? undefined : argumentsOf(node)[at];
  };
  return {
    namesAt: (call, at) => {
      const written = argumentOf(call, at);
      return written === undefined
        ? []
        : namesIn(written, fileOfKey(call.site?.() ?? ""));
    },
    pathAt: (call, at, bindings) => {
      const written = argumentOf(call, at);
      const file = fileOfKey(call.site?.() ?? "");
      const boundTo = (declared: GoNode): PathAt | undefined =>
        bindings.get(nodeKey(file, declared));
      if (written === undefined) {
        return null;
      }
      const under = { ...elsewhere, boundTo, file, db };
      const path = pathUnder(written, under);
      return path === null && isSeveral(written, under) ? "several" : path;
    },
  };
}

/** What a path is read under: the names bound for one of its values, and where it is written. */
interface Bound extends PathsElsewhere {
  readonly boundTo: (declared: GoNode) => PathAt | undefined;
  readonly file: string;
  readonly db: Database;
}

/** The path an expression is with some of its names bound, through `+`, `path.Join` and the names set from one of them. */
function pathUnder(written: GoNode, under: Bound, depth = 0): PathAt | null {
  const { boundTo, whenUsed, file, db } = under;
  const node = peelParens(written);
  const part = (one: GoNode | null | undefined): PathAt | null =>
    one === null || one === undefined || depth > DEPTH
      ? null
      : pathUnder(one, under, depth + 1);
  const last = lastWrittenTo(node);
  if (last !== null) {
    return part(last);
  }
  if (mayBeSetAgain(node)) {
    return null;
  }
  const declared =
    node.type === "identifier"
      ? localDeclarationOf(node)?.declaration.name
      : undefined;
  const bound = declared === undefined ? undefined : boundTo(declared);
  if (bound !== undefined) {
    return bound;
  }
  const passed = textPassed(whenUsed.optionsPassed(node, file), db);
  if (passed !== null) {
    return passed === "several" ? null : passed;
  }
  const whole = whenUsed.mayHaveChanged(node, file)
    ? null
    : stringValueOf(node, db);
  if (whole !== null) {
    return { text: whole };
  }
  if (isConcat(node)) {
    return concatenated(
      part(node.childForFieldName("left")),
      part(node.childForFieldName("right")),
    );
  }
  if (isPathJoin(node, file, db)) {
    return joinedParts(argumentsOf(node).map(part));
  }
  const from = declared === undefined ? undefined : declaredValueOf(declared);
  return part(from) ?? baseRead(node, under);
}

function isConcat(node: GoNode): boolean {
  return (
    node.type === "binary_expression" &&
    node.childForFieldName("operator")?.text === "+"
  );
}

function isPathJoin(node: GoNode, file: string, db: Database): boolean {
  const callee =
    node.type === "call_expression" ? node.childForFieldName("function") : null;
  return (
    callee?.childForFieldName("field")?.text === "Join" &&
    importsOf(callee.childForFieldName("operand"), file, db).includes("path")
  );
}

/** One path after another. A base in the second has to be the front of the whole path. */
function concatenated(
  left: PathAt | null,
  right: PathAt | null,
): PathAt | null {
  if (left === null || right === null) {
    return null;
  }
  if (right.base === undefined) {
    return { ...left, text: `${left.text}${right.text}` };
  }
  return left.base === undefined && isOnlySlashes(left.text) ? right : null;
}

/** What `path.Join` gives, which can take back part of a base when an element has a `..`. */
function joinedParts(parts: readonly (PathAt | null)[]): PathAt | null {
  const read = parts.filter((part) => part !== null);
  if (read.length < parts.length) {
    return null;
  }
  const texts = read.map(({ text }) => text);
  const based = read.findIndex(({ base }) => base !== undefined);
  const { base } = read[based] ?? {};
  if (base === undefined) {
    return { text: joinPathLiterals(texts) };
  }
  const isAtFront =
    texts.slice(0, based).every(isOnlySlashes) &&
    read.slice(based + 1).every((part) => part.base === undefined);
  const isBacked = texts.some((text) => text.split("/").includes(".."));
  const below = joinPathLiterals(["/", ...texts]);
  return isAtFront && !isBacked
    ? { base, text: below === "/" ? "" : below }
    : null;
}

function isOnlySlashes(text: string): boolean {
  return /^\/*$/.test(text);
}

/** The base an expression is, for one value that didn't read and is the same for every caller. */
function baseRead(node: GoNode, under: Bound): PathAt | null {
  const { file, whenUsed, db } = under;
  const { value } = asReadHere(readAt(node, file, db), file, whenUsed, db);
  const url = isSeveral(node, under) ? null : (value.url?.() ?? null);
  if (url?.path !== undefined) {
    // `"/" + strings.Trim(base, "/")` is the same base with a slash in front.
    const [, base] = /^\/(\{[^{}]+\})$/.exec(url.path) ?? [];
    return base === undefined ? null : { text: "", base };
  }
  return url?.unreadName === undefined
    ? null
    : { text: "", base: patternHole(url.unreadName) };
}

/** Whether a value that didn't read depends on one that may have changed, on one bound to a path, on a parameter that callers pass different things to, or on a field the source writes paths to. */
function isSeveral(written: GoNode, under: Bound, depth = 0): boolean {
  if (depth === 0 && under.whenUsed.isUnsettled(written, under.file)) {
    return true;
  }
  const names =
    written.type === "identifier"
      ? [written]
      : written.descendantsOfType("identifier").filter((name) => name !== null);
  return names.some((name) => {
    const declared = localDeclarationOf(name)?.declaration.name;
    if (declared === undefined) {
      return false;
    }
    const field = fieldReadOff(name);
    if (field !== null) {
      return isWrittenPaths(field, under);
    }
    const bound = under.boundTo(declared);
    if (bound !== undefined && bound.base === undefined) {
      return true;
    }
    if (isParameter(declared)) {
      return under.handed(readAt(name, under.file, under.db).value).length > 1;
    }
    const from = lastWrittenTo(name) ?? declaredValueOf(declared) ?? null;
    return from !== null && depth < DEPTH && isSeveral(from, under, depth + 1);
  });
}

/** The whole `cfg.http.BasePath` that a name starts, or null for a name nothing is read off. */
function fieldReadOff(name: GoNode): GoNode | null {
  const reads = (at: GoNode): GoNode | null =>
    at.parent?.type === "selector_expression" ? at.parent : null;
  let field = reads(name);
  for (let next = field; next !== null; next = reads(next)) {
    field = next;
  }
  return field;
}

/** Whether the source gives a field a path of its own, or more than one value. A base may have a default as well: `""`, `/`, or what it falls back to when nothing set it. */
function isWrittenPaths(field: GoNode, under: Bound): boolean {
  const { handed, whenUsed, file, db } = under;
  if (textPassed(whenUsed.optionsPassed(field, file), db) === "several") {
    return true;
  }
  const name = field.childForFieldName("field")?.text ?? "";
  const isAssigned = whenUsed
    .fieldValues(field, file)
    .some(({ node, value }) => {
      const text = value.text();
      const isDefault =
        node !== null && (isFallback(node, name) || isTrimmedField(node, name));
      return text !== null && !isOnlySlashes(text) && !isDefault;
    });
  if (isAssigned) {
    return true;
  }
  const given = handed(readAt(field, file, db).value).filter(({ value }) => {
    const text = value.text();
    return text === null || !isOnlySlashes(text);
  });
  const own = given.filter(
    ({ node }) =>
      node === null || !(isFallback(node, name) || isTrimmedField(node, name)),
  );
  const [only = given[0]] = own;
  return own.length > 1 || (only?.value.text() ?? null) !== null;
}
