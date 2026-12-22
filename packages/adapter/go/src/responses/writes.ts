/**
 * What a Go statement writes: each name or field on its left side, with
 * the value it gets. The facts key a pointer, a copy and the struct
 * itself alike, so `c := *b` and `c := b` look the same there. The
 * response reader has to tell them apart, and reads the statement.
 */

import { enclosingFunction } from "../facts/names.js";
import { bindingNameOf, localDeclarationFor } from "../values/bindings.js";
import { writesIn } from "../values/writes.js";

import type { GoNode } from "../parser.js";
import type { VariableWrites } from "../values/writes.js";

/** One name or field a statement writes, with the value it gets. */
export interface Write {
  readonly statement: GoNode;
  readonly target: GoNode;
  /** The expression on the right, or null for a name declared without one. */
  readonly value: GoNode | null;
  /** How the target's value comes from `value`, when it isn't `value` itself. */
  readonly taken: Taken | null;
}

/**
 * One of a call's results, an element of what a `range`, a receive or a
 * type switch reads, or a value worked out from the old one, as `x += 1`
 * does.
 */
export type Taken =
  | { readonly from: "results"; readonly position: number }
  | { readonly from: "element" | "itself" };

const WRITTEN_BY: Record<string, (statement: GoNode) => Write[]> = {
  assignment_statement: (statement) =>
    statement.childForFieldName("operator")?.text === "="
      ? listed(statement, "left", "right")
      : changed(statement, statement.childForFieldName("left")),
  short_var_declaration: (statement) => listed(statement, "left", "right"),
  var_spec: (statement) => listed(statement, "name", "value"),
  inc_statement: (statement) => changed(statement, statement),
  dec_statement: (statement) => changed(statement, statement),
  range_clause: (statement) => elements(statement, "right"),
  receive_statement: (statement) => elements(statement, "right"),
  type_switch_statement: (statement) => elements(statement, "value"),
};

export const WRITING: ReadonlySet<string> = new Set(Object.keys(WRITTEN_BY));

export function writesOf(statement: GoNode): Write[] {
  return WRITTEN_BY[statement.type]?.(statement) ?? [];
}

function targetsIn(statement: GoNode, field: string): readonly GoNode[] {
  const written = statement.childrenForFieldName(field);
  const [only] = written;
  return only?.type === "expression_list" ? only.namedChildren : written;
}

function listed(statement: GoNode, left: string, right: string): Write[] {
  const targets = targetsIn(statement, left);
  const values = statement.childForFieldName(right)?.namedChildren ?? [];
  const [only = null] = values;
  const each = targets.length === values.length;
  return targets.map((target, position) => ({
    statement,
    target,
    value: each ? (values[position] ?? null) : only,
    taken: each || only === null ? null : { from: "results", position },
  }));
}

function changed(statement: GoNode, list: GoNode | null): Write[] {
  return (list?.namedChildren ?? []).map((target) => ({
    statement,
    target,
    value: null,
    taken: { from: "itself" },
  }));
}

function elements(statement: GoNode, from: string): Write[] {
  const field = statement.type === "type_switch_statement" ? "alias" : "left";
  const value = statement.childForFieldName(from);
  return targetsIn(statement, field).map((target) => ({
    statement,
    target,
    value,
    taken: { from: "element" },
  }));
}

/** How a function writes the variable declared at `declaration`, or null when it declares none there. */
export function variableAt(declaration: GoNode): VariableWrites | null {
  const root = enclosingFunction(declaration);
  return root === null
    ? null
    : (writesIn(root).get(bindingNameOf(declaration)) ?? null);
}

/** The writes a function makes, by the declaration of the name each one starts at. */
interface WritesByName {
  /** The ones to the name itself, by the declaration's node id. */
  readonly toName: ReadonlyMap<number, Write[]>;
  /** The ones to a field of it, as `s.w = w` is. */
  readonly toField: ReadonlyMap<number, Write[]>;
}

const writesByFunction = new WeakMap<GoNode, WritesByName>();

function writesByName(fn: GoNode): WritesByName {
  const known = writesByFunction.get(fn);
  if (known !== undefined) {
    return known;
  }
  const toName = new Map<number, Write[]>();
  const toField = new Map<number, Write[]>();
  for (const statement of fn.descendantsOfType([...WRITING])) {
    for (const write of writesOf(statement)) {
      const { target } = write;
      const isField = target.type === "selector_expression";
      const name = isField ? target.childForFieldName("operand") : target;
      const declared =
        name?.type === "identifier" ? localDeclarationFor(name) : null;
      if (declared !== null) {
        const by = isField ? toField : toName;
        const { id } = declared.name;
        by.set(id, [...(by.get(id) ?? []), write]);
      }
    }
  }
  const found = { toName, toField };
  writesByFunction.set(fn, found);
  return found;
}

/** Every write to the variable declared at `declaration`, in function literals too. A parameter's own declaration isn't one. */
export function writesToName(declaration: GoNode): readonly Write[] {
  const fn = enclosingFunction(declaration);
  return fn === null ? [] : (writesByName(fn).toName.get(declaration.id) ?? []);
}

/** Every write to a field through the variable, `s.w = w` for `s`. */
export function writesToFieldsOf(declaration: GoNode): readonly Write[] {
  const fn = enclosingFunction(declaration);
  return fn === null
    ? []
    : (writesByName(fn).toField.get(declaration.id) ?? []);
}

/** Whether an expression reads the variable declared at `declaration`. */
export function readsVariable(node: GoNode, declaration: GoNode): boolean {
  return node
    .descendantsOfType(["identifier"])
    .some(
      (name) =>
        name.text === declaration.text &&
        localDeclarationFor(name)?.name.id === declaration.id,
    );
}
