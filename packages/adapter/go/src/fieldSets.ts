/**
 * Every statement in the program that gives a struct's field a value.
 * Every value of one struct is read as one, so a field two constructors
 * set has two values, whichever of the two a given expression reads.
 */

import { localDeclarationOf, nodeKey } from "./facts/names.js";
import { importsOf, isKey } from "./nameUses.js";
import {
  fieldsOf,
  functionRun,
  goRouterTypes,
  valueGiven,
} from "./routerTypes.js";
import { peelParens } from "./values/nodes.js";

import type { Database } from "@suss/datalog";
import type { GoParsedFile } from "./facts/modules.js";
import type { PackageVariables } from "./namesSetAgain.js";
import type { NameUses, Written } from "./nameUses.js";
import type { GoRoutePattern } from "./pack.js";
import type { GoNode } from "./parser.js";
import type { GoRouterTypes } from "./routerTypes.js";

/** What gives a field a value. */
export interface FieldSets {
  /** The value in each literal that writes one. */
  readonly inLiterals: readonly Written[];
  /** The value of each assignment, or null for one written some way this doesn't read, as `&a.router` is. */
  readonly assigned: readonly (Written | null)[];
  /** Whether a literal that leaves its type out, as in `[]API{{Handler: a}}`, sets a field of this name on some struct. */
  readonly isUntyped: boolean;
}

export interface StructFields {
  /** Types with every table's routers counted, since a struct on one library's router may keep another's. */
  readonly types: GoRouterTypes;
  /** What sets a struct's field. */
  readonly setsOf: (struct: GoNode, field: string) => FieldSets;
  /** What sets a field on a value whose type suss can't tell, going by how the value is written. */
  readonly setsOn: (operand: GoNode, field: string) => FieldSets;
  /** Whether a statement sets a field of this name on any value, which costs no types to tell. */
  readonly isAssigned: (field: string) => boolean;
}

/** How many structs one inside another are looked into. */
export const STRUCT_DEPTH = 8;

export function structFields(
  files: readonly GoParsedFile[],
  patterns: readonly GoRoutePattern[],
  db: Database,
  uses: () => NameUses,
  variables: () => PackageVariables,
): StructFields {
  const types = typesOfEvery(files, patterns, db, variables);
  const known = new Map<string, FieldSets>();
  let positional: readonly Written[] | null = null;
  const literalsOf = (struct: GoNode, field: string): readonly Written[] => {
    positional ??= uses().literals.filter(({ node }) => isPositional(node));
    const keyed = (uses().names.get(field) ?? []).flatMap(({ node, file }) => {
      const literal = isKey(node) ? literalWith(node) : null;
      return literal === null ? [] : [{ node: literal, file }];
    });
    // Working out the type costs far more than the syntax, so only a literal that sets the field gets that far.
    const count = fieldsOf(struct).length;
    const whole = positional.filter(
      ({ node }) => elementsOf(node).length === count,
    );
    return [...keyed, ...whole].filter(({ node }) => {
      const type = node.childForFieldName("type");
      const built = type === null ? null : types.structOf(type);
      return built !== null && idOf(built) === idOf(struct);
    });
  };
  return {
    types,
    isAssigned: (field) =>
      (uses().members.get(field) ?? []).some(
        ({ node }) => valueAssigned(node) !== undefined,
      ),
    setsOn: (operand, field) => ({
      inLiterals: [],
      assigned: assignedOn(operand, field, uses()),
      isUntyped: false,
    }),
    setsOf: (struct, field) => {
      const key = `${idOf(struct)}.${field}`;
      const sets = known.get(key) ?? {
        inLiterals: setInLiterals(struct, field, literalsOf),
        assigned: assignedTo(struct, field, types, uses(), db),
        isUntyped: (uses().names.get(field) ?? []).some(
          ({ node }) => isKey(node) && literalWith(node) === null,
        ),
      };
      known.set(key, sets);
      return sets;
    },
  };
}

function typesOfEvery(
  files: readonly GoParsedFile[],
  patterns: readonly GoRoutePattern[],
  db: Database,
  variables: () => PackageVariables,
): GoRouterTypes {
  const tables = patterns.map(({ table }) => table);
  const written = patterns.flatMap(({ handlerType }) => handlerType ?? []);
  const kinds = Object.assign({}, ...tables.map(({ roots }) => roots.kinds));
  return goRouterTypes(
    files,
    db,
    {
      roots: { kinds },
      from: tables.flatMap(({ from }) => from ?? []),
      roles: Object.assign({}, ...tables.map(({ roles }) => roles)),
    },
    {
      importedFrom: written.flatMap((one) => one.importedFrom),
      named: written.flatMap((one) => one.named),
      takes: written.flatMap((one) => one.takes),
    },
    variables,
  );
}

/** Whether a literal may be a struct's with its fields given by position, as `config{"/a"}` is. */
function isPositional(literal: GoNode): boolean {
  const type = literal.childForFieldName("type")?.type ?? "";
  const [first] = elementsOf(literal);
  return (
    !/^(slice|array|implicit_length_array|map)_type$/.test(type) &&
    first?.type === "literal_element"
  );
}

function setInLiterals(
  struct: GoNode,
  field: string,
  literalsOf: (struct: GoNode, field: string) => readonly Written[],
): Written[] {
  const at = fieldsOf(struct).findIndex(({ name }) => name === field);
  return literalsOf(struct, field).flatMap(({ node, file }) => {
    const value = valueInLiteral(node, field, at);
    return value === null ? [] : [{ node: value, file }];
  });
}

/** The assignments to a struct's field. One on a value of a type suss can't tell may be on any struct, unless a library makes the value. */
function assignedTo(
  struct: GoNode,
  field: string,
  types: GoRouterTypes,
  { members }: NameUses,
  db: Database,
): (Written | null)[] {
  return (members.get(field) ?? []).flatMap(
    ({ node, file }): (Written | null)[] => {
      const set = valueAssigned(node);
      const operand = node.childForFieldName("operand");
      if (set === undefined || operand === null) {
        return [];
      }
      const type = types.typeOf(operand, file.path);
      if (type === null) {
        return isFromLibrary(operand, file.path, types, db) ? [] : [null];
      }
      const on = types.structOf(type);
      const owner = on === null ? null : ownerOf(on, field, types);
      const isSame = owner !== null && idOf(owner) === idOf(struct);
      return isSame ? [set === null ? null : { node: set, file }] : [];
    },
  );
}

/** The assignments to a field on values of a type suss can't tell, which are the same value when they are written the same. */
function assignedOn(
  on: GoNode,
  field: string,
  { members }: NameUses,
): (Written | null)[] {
  const isSame = (operand: GoNode | null): boolean =>
    operand?.text === on.text && localOf(operand)?.id === localOf(on)?.id;
  return (members.get(field) ?? [])
    .filter(({ node }) => isSame(node.childForFieldName("operand")))
    .flatMap(({ node, file }) => {
      const set = valueAssigned(node);
      const value = set === null || set === undefined ? null : set;
      return set === undefined
        ? []
        : [value === null ? null : { node: value, file }];
    });
}

/** Where the local name an expression starts with is declared, or undefined when it starts with a package's. */
function localOf(expression: GoNode): GoNode | undefined {
  let at = expression;
  for (
    let on = at.childForFieldName("operand");
    on !== null;
    on = at.childForFieldName("operand")
  ) {
    at = on;
  }
  return localDeclarationOf(at)?.declaration.name;
}

/** Whether a value comes out of a library, as `r.URL` does for an `*http.Request` and `u` does after `u, _ := url.Parse(base)`. */
function isFromLibrary(
  written: GoNode,
  file: string,
  types: GoRouterTypes,
  db: Database,
  depth = 0,
): boolean {
  const node = peelParens(written);
  const type = types.typeOf(node, file);
  if (type !== null || depth > STRUCT_DEPTH) {
    return type !== null && types.structOf(type) === null;
  }
  const inside = (one: GoNode | null | undefined): boolean =>
    one !== null &&
    one !== undefined &&
    isFromLibrary(one, file, types, db, depth + 1);
  if (node.type === "call_expression") {
    const callee = node.childForFieldName("function");
    const on = callee?.childForFieldName("operand") ?? null;
    const runs = functionRun(nodeKey(file, node), db);
    return runs === null && (importsOf(on, file, db).length > 0 || inside(on));
  }
  if (node.type === "identifier") {
    const declared = localDeclarationOf(node)?.declaration.name;
    return declared !== undefined && inside(valueGiven(declared).value);
  }
  return inside(node.childForFieldName("operand"));
}

/** The literal a key is written in, or null when that one leaves its type out. */
function literalWith(key: GoNode): GoNode | null {
  const literal = key.parent?.parent?.parent?.parent;
  return literal?.type === "composite_literal" ? literal : null;
}

function elementsOf(literal: GoNode): GoNode[] {
  const inside = literal.childForFieldName("body")?.namedChildren ?? [];
  return inside.filter((one) => one.type !== "comment");
}

/** What a struct literal gives a field, by the field's name or by its position. */
export function valueInLiteral(
  literal: GoNode,
  field: string,
  at: number,
): GoNode | null {
  const elements = elementsOf(literal);
  const keyed = elements.find(
    (one) =>
      one.type === "keyed_element" && one.namedChildren[0]?.text === field,
  );
  const element =
    keyed?.namedChildren[1] ??
    (elements[at]?.type === "literal_element" ? elements[at] : undefined);
  return element?.namedChildren[0] ?? null;
}

/** What a statement sets a member to: null when that can't be told, as after `&a.router` or `a.base += "/v2"`, and undefined when it only reads the member. */
export function valueAssigned(member: GoNode): GoNode | null | undefined {
  const list = member.parent;
  if (list?.type === "unary_expression" && list.text.startsWith("&")) {
    return null;
  }
  const statement = list?.parent;
  const left = statement?.childForFieldName("left") ?? null;
  if (
    statement?.type !== "assignment_statement" ||
    left === null ||
    left.id !== list?.id
  ) {
    return undefined;
  }
  const values = statement.childForFieldName("right")?.namedChildren ?? [];
  const at = left.namedChildren.findIndex((one) => one.id === member.id);
  const isWhole = statement.childForFieldName("operator")?.text === "=";
  return isWhole && values.length === left.namedChildren.length
    ? (values[at] ?? null)
    : null;
}

/** Whether a value is what a field falls back to, as in `if cfg.Base == "" { cfg.Base = "/api" }`. */
export function isFallback(value: GoNode, field: string): boolean {
  const statement = value.parent?.parent;
  for (let at = value.parent ?? null; at !== null; at = at.parent) {
    const test =
      at.type === "if_statement" ? at.childForFieldName("condition") : null;
    if (test !== null) {
      const tested = test.childForFieldName("left");
      const then = at.childForFieldName("consequence");
      return (
        statement?.type === "assignment_statement" &&
        (then?.endIndex ?? 0) >= value.endIndex &&
        test.childForFieldName("operator")?.text === "==" &&
        test.childForFieldName("right")?.text === '""' &&
        tested?.childForFieldName("field")?.text === field
      );
    }
  }
  return false;
}

/** The struct that declares a field read off a struct, which may be one it embeds. */
export function ownerOf(
  struct: GoNode,
  field: string,
  types: GoRouterTypes,
  depth = 0,
): GoNode | null {
  const fields = fieldsOf(struct);
  if (fields.some(({ name }) => name === field)) {
    return struct;
  }
  for (const { type, embedded } of fields) {
    const inner =
      embedded && depth < STRUCT_DEPTH ? types.structOf(type) : null;
    const owner =
      inner === null ? null : ownerOf(inner, field, types, depth + 1);
    if (owner !== null) {
      return owner;
    }
  }
  return null;
}

function idOf(node: GoNode): string {
  return `${node.tree.rootNode.id}:${node.startIndex}`;
}
