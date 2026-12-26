/**
 * The environment variable a value comes from, so a route under
 * `os.Getenv("BASE_PATH")` is listed at `{BASE_PATH}/items`. The
 * evaluator labels a call's result `value`, which no deployment can set
 * and which two bases would share.
 *
 * A value is followed through the names, fields, parameters and project
 * functions it goes through on the way. It keeps a variable's name only
 * when every way to it reads that one variable. Text the source writes
 * out, as the default of `getenvOr("BASE_PATH", "/")` is, reads none.
 */

import { patternHole } from "@suss/behavioral-ir";

import { factSourceOf, goNodeAt } from "./factSource.js";
import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import { isFallback } from "./fieldSets.js";
import { fileOfKey } from "./handlerReads.js";
import { parametersWritten } from "./handlerTypes.js";
import { readAt } from "./namesSetAgain.js";
import { importsOf } from "./nameUses.js";
import { functionRun, valueGiven } from "./routerTypes.js";
import { environmentReadAt } from "./stdlib/environmentRead.js";
import { stringValueOf } from "./values/evaluator.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { isParameter, valuesBefore } from "./valuesBefore.js";

import type { Database } from "@suss/datalog";
import type { UrlTarget, ValueOps } from "@suss/extractor";
import type { HandedValues } from "./handedValues.js";
import type { ReadAt } from "./handlerReads.js";
import type { GoNode } from "./parser.js";

/** The one environment variable an expression's value comes from, or null. */
export type VariableBehind = (node: GoNode, file: string) => string | null;

/** An expression, where it is written, and what the call being read passes for the parameters in it. */
interface Written {
  readonly node: GoNode;
  readonly file: string;
  readonly passed: ReadonlyMap<string, Written>;
}

/** A variable's name, or null for a value that may come from anywhere. */
type Source = string | null;

/** How many names, fields and calls one value is followed through. */
const DEPTH = 8;

const NOTHING_PASSED: ReadonlyMap<string, Written> = new Map();

export function variableBehind(
  fieldValues: (read: GoNode, file: string) => readonly ReadAt[],
  handed: HandedValues,
  db: Database,
): VariableBehind {
  const sourcesOf = (written: Written, depth: number): readonly Source[] => {
    const node = peelParens(written.node);
    const read = depth > DEPTH ? undefined : READERS[node.type];
    if (read !== undefined) {
      return read({ ...written, node }, depth + 1);
    }
    return stringValueOf(node, db) === null ? [null] : [];
  };
  const eachOf = (
    values: readonly Written[],
    depth: number,
  ): readonly Source[] =>
    values.length === 0
      ? [null]
      : values.flatMap((value) => sourcesOf(value, depth));
  const givenAs = (values: readonly ReadAt[], file: string): Written[] =>
    values.flatMap(({ node, value }) =>
      node === null
        ? []
        : [
            {
              node,
              file: fileWritten(value, file),
              passed: NOTHING_PASSED,
            },
          ],
    );

  const READERS: Readonly<
    Record<string, (written: Written, depth: number) => readonly Source[]>
  > = {
    identifier: (written, depth) => {
      const { node, file, passed } = written;
      const declared = localDeclarationOf(node)?.declaration.name;
      const given = passed.get(node.text);
      if (declared !== undefined && isParameter(declared) && given) {
        return sourcesOf(given, depth);
      }
      if (declared === undefined || isParameter(declared)) {
        const values = handed(readAt(node, file, db).value);
        return values.length === 0 && stringValueOf(node, db) !== null
          ? []
          : eachOf(givenAs(values, file), depth);
      }
      const { value } = valueGiven(declared);
      const values = valuesBefore(node) ?? (value === null ? [] : [value]);
      return eachOf(
        values.map((one) => ({ ...written, node: one })),
        depth,
      );
    },
    selector_expression: ({ node, file }, depth) => {
      const field = node.childForFieldName("field")?.text ?? "";
      if (importsOf(node.childForFieldName("operand"), file, db).length > 0) {
        return eachOf(writtenElsewhere(nodeKey(file, node), db), depth);
      }
      const own = givenAs(fieldValues(node, file), file).filter(
        (one) =>
          !isFallback(one.node, field) && !isTrimmedField(one.node, field),
      );
      return eachOf(own, depth);
    },
    binary_expression: (written, depth) => {
      const left = written.node.childForFieldName("left");
      const right = written.node.childForFieldName("right");
      const text = left === null ? null : stringValueOf(left, db);
      const isSlash = text !== null && /^\/*$/.test(text);
      const front = isSlash ? right : left;
      return front === null
        ? [null]
        : sourcesOf({ ...written, node: front }, depth);
    },
    call_expression: (written, depth) => {
      const { node, file, passed } = written;
      const read = environmentReadAt(node, file, factSourceOf(db));
      if (read !== null) {
        const [key] = argumentsOf(node);
        const from = key === undefined ? undefined : passed.get(key.text);
        return [
          read.entry ??
            (from === undefined ? null : stringValueOf(from.node, db)),
        ];
      }
      const front = trimmedValue(node) ?? formattedFirst(node);
      if (front !== null) {
        return sourcesOf({ ...written, node: front }, depth);
      }
      return eachOf(returnedBy(written, db), depth);
    },
  };

  return (node, file) => {
    const found = sourcesOf({ node, file, passed: NOTHING_PASSED }, 0);
    const [only = null, ...others] = new Set(found);
    return others.length === 0 ? only : null;
  };
}

/** The value with the hole its path starts with labelled by the variable it comes from, when it comes from one. */
export function withVariableNamed(
  value: ValueOps,
  variable: () => string | null,
): ValueOps {
  const read = value.url?.bind(value);
  const url = (): UrlTarget | null => {
    const target = read?.() ?? null;
    const isBase =
      target !== null &&
      (target.unreadName !== undefined || ONE_HOLE.test(target.path ?? ""));
    const name = isBase ? variable() : null;
    if (target === null || name === null) {
      return target;
    }
    return {
      ...target,
      path: target.path?.replace(/\{[^{}]+\}/, () => patternHole(name)),
      ...(target.unreadName === undefined ? {} : { unreadName: name }),
    };
  };
  return Object.assign(value, { url });
}

/** A path that starts with a hole and has no other. */
const ONE_HOLE = /^\/?\{[^{}]+\}[^{}]*$/;

/** What `strings.TrimSuffix(base, "/")` trims, when all it takes off is slashes or spaces, or null for any other expression. */
export function trimmedValue(value: GoNode): GoNode | null {
  const callee =
    value.type === "call_expression"
      ? value.childForFieldName("function")
      : null;
  const [from = null, cut] = callee === null ? [] : argumentsOf(value);
  const isTrim =
    callee?.childForFieldName("operand")?.text === "strings" &&
    callee.childForFieldName("field")?.text.startsWith("Trim") === true &&
    (cut === undefined || /^["`][/ ]*["`]$/.test(cut.text));
  return isTrim ? from : null;
}

/** What `fmt.Sprintf("%s/items", base)` starts with, or null for any other expression. */
function formattedFirst(value: GoNode): GoNode | null {
  const callee = value.childForFieldName("function");
  const [format, first = null] = argumentsOf(value);
  const isFront =
    callee?.childForFieldName("operand")?.text === "fmt" &&
    callee.childForFieldName("field")?.text === "Sprintf" &&
    /^["`]\/?%[sv]/.test(format?.text ?? "");
  return isFront ? first : null;
}

/** What one slash is put in front of, as in `"/" + strings.Trim(base, "/")`, or null for any other expression. */
export function afterSlash(value: GoNode): GoNode | null {
  const isJoined =
    value.type === "binary_expression" &&
    value.childForFieldName("operator")?.text === "+" &&
    /^["`]\/["`]$/.test(value.childForFieldName("left")?.text ?? "");
  return isJoined ? value.childForFieldName("right") : null;
}

/** Whether a value is a field again with slashes or spaces taken off its ends, and maybe one slash put back in front. */
export function isTrimmedField(value: GoNode, field: string): boolean {
  const from = trimmedValue(peelParens(afterSlash(value) ?? value));
  return (
    from?.type === "selector_expression" &&
    from.childForFieldName("field")?.text === field
  );
}

/** What a project function returns first, with what the call passes it. */
function returnedBy({ node, file, passed }: Written, db: Database): Written[] {
  const run = functionRun(nodeKey(file, node), db);
  if (run === null) {
    return [];
  }
  const written = argumentsOf(node);
  const inside = new Map(
    parametersWritten(run.node).flatMap(({ name }, at) => {
      const argument = written[at];
      return name === null || argument === undefined
        ? []
        : [[name, { node: argument, file, passed }] as const];
    }),
  );
  return run.node.descendantsOfType("return_statement").flatMap((statement) => {
    const first = statement?.namedChildren[0]?.namedChildren[0];
    return statement === null ||
      first === undefined ||
      enclosingFunction(statement)?.id !== run.node.id
      ? []
      : [{ node: first, file: fileOfKey(run.site), passed: inside }];
  });
}

/** What another package's variable is written as, by the key of a read of it. */
function writtenElsewhere(key: string, db: Database): Written[] {
  return (factSourceOf(db).writtenAsEach?.(key) ?? []).flatMap((one) => {
    const node = goNodeAt(db, one);
    return node === null
      ? []
      : [{ node, file: fileOfKey(one), passed: NOTHING_PASSED }];
  });
}

/** The file a value is written in, going by its key, or the one that reads it when the key is a package's name. */
export function fileWritten(value: ValueOps, file: string): string {
  const [scope = ""] = (value.site?.() ?? "").split("#");
  return scope.includes(":") ? fileOfKey(scope) : file;
}
