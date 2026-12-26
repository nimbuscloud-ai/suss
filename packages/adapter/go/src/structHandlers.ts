/**
 * The handler behind a struct that serves requests through one of its
 * fields. A `type API struct{ http.Handler }` serves whatever its
 * `Handler` was set to, and so does one whose `ServeHTTP` is only
 * `a.router.ServeHTTP(w, r)`.
 *
 * Every `API` of the program is read as one. So the field gives a
 * handler when one statement in the program sets it. With more than one,
 * suss can't say which value a given `API` has, and each router it was
 * set to may be the one that serves.
 */

import { factSourceOf, goNodeAt } from "./factSource.js";
import { STRUCT_DEPTH } from "./fieldSets.js";
import { fileOfKey, nodeOf } from "./handlerReads.js";
import { parametersWritten } from "./handlerTypes.js";
import { readAt } from "./namesSetAgain.js";
import { fieldsOf } from "./routerTypes.js";
import { argumentsOf } from "./values/expressions.js";

import type { Database } from "@suss/datalog";
import type { ValueOps } from "@suss/extractor";
import type { StructFields } from "./fieldSets.js";
import type { ReadAt } from "./handlerReads.js";
import type { GoNode } from "./parser.js";
import type { ExpressionType, GoRouterTypes } from "./routerTypes.js";

/** A field that may be what a struct serves requests through. */
export interface HandlerField {
  /** What the field is set to, or null unless one statement sets it. */
  readonly given: ReadAt | null;
  /** Each value a statement sets it to, when more than one does. */
  readonly mayBe: readonly ReadAt[];
  /** Whether the field's type serves requests, whatever it is set to. */
  readonly serves: boolean;
}

/** The fields a value serves through, given the method it serves with when it has its own. None when it doesn't serve through a field. */
export type HandlersBehind = (
  value: ValueOps,
  method: ValueOps | null,
) => readonly HandlerField[];

export function handlersBehind(
  { types, setsOf }: StructFields,
  db: Database,
): HandlersBehind {
  const fieldOf = (struct: GoNode, name: string): HandlerField => {
    const type = fieldsOf(struct).find((field) => field.name === name)?.type;
    const { inLiterals, assigned, isUntyped } = setsOf(struct, name);
    const known = assigned.filter((one) => one !== null);
    const sets = [...inLiterals, ...known].map(({ node, file }) =>
      readAt(node, file.path, db),
    );
    const isOne =
      sets.length === 1 && !isUntyped && known.length === assigned.length;
    return {
      given: isOne ? (sets[0] ?? null) : null,
      mayBe: isOne ? [] : sets,
      serves: type !== undefined && types.serves(type),
    };
  };

  const embeddedIn = (struct: GoNode, depth = 0): HandlerField[] =>
    fieldsOf(struct)
      .filter(({ embedded }) => embedded)
      .flatMap(({ name, type }) => {
        const field = fieldOf(struct, name);
        const inner = field.given === null ? types.structOf(type) : null;
        return inner === null || depth > STRUCT_DEPTH
          ? [field]
          : embeddedIn(inner, depth + 1);
      });

  return (value, method) => {
    const struct = structOfValue(value, types, db);
    if (struct === null) {
      return [];
    }
    if (method === null) {
      return embeddedIn(struct);
    }
    const node = nodeOf(method, db);
    const name = node === null ? null : fieldForwardedTo(node);
    const isOwn = fieldsOf(struct).some((field) => field.name === name);
    return name === null || !isOwn ? [] : [fieldOf(struct, name)];
  };
}

function structOfValue(
  value: ValueOps,
  types: GoRouterTypes,
  db: Database,
): GoNode | null {
  const key = value.site?.() ?? "";
  const node = goNodeAt(db, key);
  const type: ExpressionType | null =
    node === null
      ? factSourceOf(db).declaredTypeOf(key)
      : types.typeOf(node, fileOfKey(key));
  return type === null ? null : types.structOf(type);
}

/** The field of its receiver a method hands every request to, when that is all it does, as `router` in `a.router.ServeHTTP(w, r)`. */
function fieldForwardedTo(method: GoNode): string | null {
  const receiver = method
    .childForFieldName("receiver")
    ?.namedChildren[0]?.childForFieldName("name")?.text;
  const statements = statementsOf(method);
  const [only] = statements;
  const call =
    only?.type === "expression_statement" ? only.namedChildren[0] : undefined;
  const callee = call?.childForFieldName("function");
  const served = callee?.childForFieldName("operand");
  const isServed =
    statements.length === 1 &&
    call?.type === "call_expression" &&
    callee?.childForFieldName("field")?.text ===
      method.childForFieldName("name")?.text &&
    served?.type === "selector_expression" &&
    served.childForFieldName("operand")?.text === receiver;
  if (!isServed || call === undefined) {
    return null;
  }
  const passed = argumentsOf(call).map((one) => one.text);
  const taken = parametersWritten(method).map(({ name }) => name);
  return passed.join() === taken.join()
    ? (served?.childForFieldName("field")?.text ?? null)
    : null;
}

/** The statements of a function's body, less its comments. */
function statementsOf(fn: GoNode): GoNode[] {
  const children = fn.childForFieldName("body")?.namedChildren ?? [];
  return children
    .flatMap((one) =>
      one.type === "statement_list" ? one.namedChildren : [one],
    )
    .filter((one) => one.type !== "comment");
}
