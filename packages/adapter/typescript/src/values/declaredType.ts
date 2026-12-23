/**
 * What a declared type says a value can be, for a read nothing in the
 * source writes a value for. A parameter typed `"INSERT" | "UPDATE"`, a
 * field typed with a string enum, and either one through a type alias
 * in another file all come back as the set of literals the type allows.
 * The checker has already followed the alias and the enum, so nothing
 * here walks a declaration.
 *
 * A numeric enum member gives its number, and any other type gives
 * null. That includes a union with one member
 * that is not a string literal, such as an optional field that may be
 * `undefined`, since the value there can be something outside the set.
 */

import { Node, SyntaxKind, ts } from "ts-morph";

import { constant, SET_CAP, string, textPiece, type Value } from "@suss/values";

import { referencedSymbol } from "../facts/extract.js";
import { typeOf } from "../resolve/typeOrigins.js";

import type { Type } from "ts-morph";

/** The literals a node's type allows, as a value, or null. */
export function declaredValueOf(node: Node): Value | null {
  if (mayBeLeftOut(node)) {
    return null;
  }
  const type = typeOf(node, "all");
  // A numeric enum member, `HttpStatus.NO_CONTENT`, has one number as
  // its type. A union of numbers is left out, since nothing read
  // through one has needed it.
  if (type.isNumberLiteral()) {
    const number = type.getLiteralValue();
    return typeof number === "number" ? constant(number) : null;
  }
  const literals = stringLiteralsOf(type);
  // Past the cap the set would turn into a hole named "value", and
  // null leaves the hole named after the read instead.
  if (literals === null || literals.length > SET_CAP) {
    return null;
  }
  return string([textPiece(literals)]);
}

/**
 * Whether the read's declaration lets it be `undefined` or `null`, as
 * `method?: "DELETE"` does. Without strict null checks the checker drops
 * those from the type, which then looks like it allows the literals only.
 */
function mayBeLeftOut(node: Node): boolean {
  const name = Node.isPropertyAccessExpression(node)
    ? node.getNameNode()
    : node;
  const symbol = referencedSymbol(name);
  if (symbol === undefined) {
    return false;
  }
  return (
    symbol.isOptional() ||
    symbol.getDeclarations().some((declaration) => {
      if (
        !Node.isParameterDeclaration(declaration) &&
        !Node.isPropertySignature(declaration) &&
        !Node.isPropertyDeclaration(declaration)
      ) {
        return false;
      }
      return (
        declaration.hasQuestionToken() ||
        allowsNothing(declaration.getTypeNode())
      );
    })
  );
}

/** Whether a written type is a union with `undefined` or `null` in it. */
function allowsNothing(typeNode: Node | undefined): boolean {
  return (
    Node.isUnionTypeNode(typeNode) &&
    typeNode
      .getTypeNodes()
      .some(
        (member) =>
          member.getKind() === SyntaxKind.UndefinedKeyword ||
          (Node.isLiteralTypeNode(member) &&
            member.getLiteral().getKind() === SyntaxKind.NullKeyword),
      )
  );
}

/**
 * The fields a spread of `node` may set, from its declared type, or null
 * when the type lets the value have any field. That covers `any`, a type
 * parameter, a type with an index signature, and a type with no
 * properties, such as `{}` or a mapped type over a type parameter.
 */
export function fieldsSpreadMaySet(node: Node): ReadonlySet<string> | null {
  const names = fieldsOfType(typeOf(spreadSource(node), "source"));
  return names === null ? null : new Set(names);
}

/**
 * What a spread of `node` copies fields from. A spread of `a && b` copies
 * them from `b` or from nothing, since spreading a falsy value adds no
 * field in JavaScript.
 */
function spreadSource(node: Node): Node {
  if (Node.isParenthesizedExpression(node)) {
    return spreadSource(node.getExpression());
  }
  if (
    Node.isBinaryExpression(node) &&
    node.getOperatorToken().getKind() === SyntaxKind.AmpersandAmpersandToken
  ) {
    return spreadSource(node.getRight());
  }
  return node;
}

function fieldsOfType(type: Type): string[] | null {
  if (type.isUndefined() || type.isNull() || type.isVoid()) {
    return [];
  }
  const members = unionOrIntersectionMembers(type);
  if (members !== null) {
    const names: string[] = [];
    for (const member of members) {
      const fields = fieldsOfType(member);
      if (fields === null) {
        return null;
      }
      names.push(...fields);
    }
    return names;
  }
  if (
    !type.isObject() ||
    type.getStringIndexType() !== undefined ||
    type.getNumberIndexType() !== undefined
  ) {
    return null;
  }
  const properties = type.getProperties();
  return properties.length === 0
    ? null
    : properties.map((property) => property.getName());
}

/**
 * Whether the declared type of `node` says it has no field `name`: a
 * string, a number, a URL. A type that may be anything, such as `any`,
 * `{}` or one with an index signature, may have it.
 */
export function declaredTypeLacks(node: Node, name: string): boolean {
  return !typeMayHave(typeOf(node, "source"), name);
}

function typeMayHave(type: Type, name: string): boolean {
  const members = unionOrIntersectionMembers(type);
  if (members !== null) {
    return members.some((member) => typeMayHave(member, name));
  }
  if (isPrimitive(type)) {
    return false;
  }
  if (
    !type.isObject() ||
    type.getStringIndexType() !== undefined ||
    type.getProperties().length === 0
  ) {
    return true;
  }
  return type.getProperty(name) !== undefined;
}

/**
 * Whether the declared type of `node` says its value is a primitive,
 * which no code it is handed to can change. Every member of a union has
 * to be one. A member of an intersection is enough, as in a branded
 * `string & { brand: "id" }`, since no value is both.
 */
export function declaredPrimitive(node: Node): boolean {
  return holdsPrimitive(typeOf(node, "source"));
}

function holdsPrimitive(type: Type): boolean {
  if (type.isUnion()) {
    return type.getUnionTypes().every(holdsPrimitive);
  }

  if (type.isIntersection()) {
    return type.getIntersectionTypes().some(holdsPrimitive);
  }

  return isPrimitive(type);
}

const PRIMITIVE_FLAGS =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.EnumLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void;

function isPrimitive(type: Type): boolean {
  return (type.getFlags() & PRIMITIVE_FLAGS) !== 0;
}

function unionOrIntersectionMembers(type: Type): Type[] | null {
  if (type.isUnion()) {
    return type.getUnionTypes();
  }
  if (type.isIntersection()) {
    return type.getIntersectionTypes();
  }
  return null;
}

function stringLiteralsOf(type: Type): string[] | null {
  const members = type.isUnion() ? type.getUnionTypes() : [type];
  const literals: string[] = [];
  for (const member of members) {
    const literal = member.isStringLiteral() ? member.getLiteralValue() : null;
    if (typeof literal !== "string") {
      return null;
    }
    literals.push(literal);
  }
  return literals;
}
