/**
 * Where a written type leads, one step at a time, for `typeOrigins.ts`.
 *
 *     status: OrderStatus | null;                              // cart.ts
 *     export type OrderStatus = (typeof STATUSES)[number];     // status.ts
 *
 * The checker keeps the strings and forgets both names, so the files that
 * wrote them can only be found in the syntax. A type's own members are
 * left to whoever reads its shape, which visits each of them. An operator
 * such as `Order["status"]` or `Extract` can use up a member and leave no
 * trace of it, so those lead to the members of what they are given.
 */

import { Node, SyntaxKind } from "ts-morph";

import { isOutsideProject } from "../shapes/outsideProject.js";
import { declarationsBehind } from "./unfollowedCall.js";

import type {
  ExpressionWithTypeArguments,
  IndexedAccessTypeNode,
  InterfaceDeclaration,
  KindToNodeMappings,
  QualifiedName,
  Symbol as TsSymbol,
  Type,
  TypeLiteralNode,
  TypeNode,
  TypeReferenceNode,
} from "ts-morph";

/**
 * What matters of the next node.
 *
 * - `same`: whatever was asked of this one.
 * - `content`: this one is made of it, which is left out when the question
 *   is where a thing comes from.
 * - `printed`: as `content`, and it matters only to a type written out.
 * - `source`: a member was found on it. Only where it comes from matters,
 *   since the member says what it is itself.
 * - `whole`: everything, since each member of a mapped type is made from it.
 */
export type LeadKind = "same" | "content" | "printed" | "source" | "whole";

/** A next node, with how it matters unless that is `same`. */
export type Step = readonly (Node | Lead | undefined)[];

export type Lead = readonly [LeadKind, Node | undefined];

/** For each kind of node, the nodes that say what it is, one step on. */
export type StepsByKind = {
  readonly [Kind in SyntaxKind]?: (node: KindToNodeMappings[Kind]) => Step;
};

export const eachPart = (node: Node): Step => node.forEachChildAsArray();

export const madeOf = (nodes: readonly (Node | undefined)[]): Lead[] =>
  nodes.map((node) => ["content", node]);

/**
 * The objects a member is looked up on. When the project declares the
 * member, the rest of them doesn't matter: `api.orders` in a client leads
 * to the orders router, and not to every router beside it.
 */
export const readOff = (
  objects: readonly Node[],
  found: readonly Node[],
): Step =>
  isAllOutside(found) ? objects : objects.map((one) => ["source", one]);

/** Whether the project declares none of these. */
export const isAllOutside = (declarations: readonly Node[]): boolean =>
  declarations.every((one) => isOutsideProject(one.getSourceFile()));

export const WRITTEN_TYPE_STEPS: StepsByKind = {
  [SyntaxKind.TypeReference]: (node) => appliedType(node.getTypeName(), node),
  [SyntaxKind.ExpressionWithTypeArguments]: (node) =>
    appliedType(node.getExpression(), node),
  [SyntaxKind.QualifiedName]: qualifiedNameLeadsTo,
  [SyntaxKind.ImportType]: (node) => [
    node.getQualifier(),
    ...declarationsOfType(node.getType()),
    ...node.getTypeArguments(),
  ],
  [SyntaxKind.TypeQuery]: (node) => [
    node.getExprName(),
    ...node.getTypeArguments(),
    ...parametersOf(node.getType()),
  ],
  [SyntaxKind.IndexedAccessType]: indexedAccessLeadsTo,
  [SyntaxKind.ConditionalType]: (node) => [
    ...eachPart(node),
    ...madeOf(membersOfType(node.getCheckType().getType())),
  ],
  [SyntaxKind.MappedType]: (node) => [
    node.getTypeParameter(),
    node.getNameTypeNode(),
    ["whole", node.getTypeNode()],
  ],
  [SyntaxKind.TypeParameter]: eachPart,
  [SyntaxKind.TypeOperator]: eachPart,
  [SyntaxKind.UnionType]: eachPart,
  [SyntaxKind.IntersectionType]: eachPart,
  [SyntaxKind.ArrayType]: eachPart,
  [SyntaxKind.TupleType]: eachPart,
  [SyntaxKind.NamedTupleMember]: eachPart,
  [SyntaxKind.OptionalType]: eachPart,
  [SyntaxKind.RestType]: eachPart,
  [SyntaxKind.ParenthesizedType]: eachPart,
  [SyntaxKind.TemplateLiteralType]: eachPart,
  [SyntaxKind.TemplateLiteralTypeSpan]: eachPart,
  [SyntaxKind.FunctionType]: eachPart,
  [SyntaxKind.ConstructorType]: eachPart,
  [SyntaxKind.CallSignature]: eachPart,
  [SyntaxKind.IndexSignature]: eachPart,
  [SyntaxKind.MethodSignature]: eachPart,
  [SyntaxKind.PropertySignature]: (node) => [node.getTypeNode()],
  [SyntaxKind.TypeLiteral]: (node) => [
    ...unnamedMembersOf(node),
    ...(isNamed(node) ? [] : node.getProperties()).map(
      (one): Lead => ["printed", one],
    ),
  ],

  [SyntaxKind.TypeAliasDeclaration]: (node) => [
    node.getTypeNode(),
    ...node.getTypeParameters(),
  ],
  [SyntaxKind.InterfaceDeclaration]: (node) => [
    ...node.getExtends(),
    ...node.getTypeParameters(),
    ...unnamedMembersOf(node),
  ],
  [SyntaxKind.EnumDeclaration]: (node) => node.getMembers(),
  [SyntaxKind.EnumMember]: (node) => [node.getInitializer()],
};

/** A name with what is written in its angle brackets. An alias such as `Extract` is an operator on those. */
function appliedType(
  name: Node,
  written: TypeReferenceNode | ExpressionWithTypeArguments,
): Step {
  const declarations = declarationsBehind(name.getSymbol());
  if (declarations.length === 0) {
    // The checker takes it for `any`, whatever is in the brackets.
    return [name];
  }

  const given = written.getTypeArguments();
  const isAlias =
    given.length > 0 && declarations.some(Node.isTypeAliasDeclaration);
  const used = isAlias
    ? given.flatMap((one) => membersOfType(one.getType()))
    : [];
  return [name, ...given, ...madeOf(used)];
}

/** `orders.$inferSelect` is declared by the library, and `orders` is what decides it. */
function qualifiedNameLeadsTo(name: QualifiedName): Step {
  const found = declarationsBehind(name.getRight().getSymbol());
  return [...found, ...readOff([name.getLeft()], found)];
}

function indexedAccessLeadsTo(node: IndexedAccessTypeNode): Step {
  const object = node.getObjectTypeNode();
  const index = node.getIndexTypeNode();
  const key = index.getType().getLiteralValue();
  if (typeof key !== "string") {
    return [object, index, ...madeOf(membersOfType(object.getType()))];
  }
  const found = declarationsIn([object.getType().getProperty(key)]);
  return [index, ...found, ...readOff([object], found)];
}

/** Whether an alias names it, which is then printed in place of its members. */
const isNamed = (node: TypeLiteralNode): boolean =>
  Node.isTypeAliasDeclaration(node.getParent());

/** The members a shape has no property for: `[key: string]: Status`, and a call. */
function unnamedMembersOf(node: InterfaceDeclaration | TypeLiteralNode): Step {
  return [...node.getIndexSignatures(), ...node.getCallSignatures()];
}

/** The declaration of each member of a type, and of each type in a union. */
function membersOfType(type: Type): Node[] {
  const parts = type.isUnion() ? type.getUnionTypes() : [type];
  return parts.flatMap((part) => declarationsIn(part.getProperties()));
}

/** The declaration of each parameter of a function's type. */
export function parametersOf(type: Type): Node[] {
  return type
    .getCallSignatures()
    .flatMap((signature) => declarationsIn(signature.getParameters()));
}

/** Where a type is declared, which is where a member it doesn't have would be written. */
export function declarationsOfType(type: Type): Node[] {
  const parts = type.isIntersection()
    ? type.getIntersectionTypes()
    : type.getUnionTypes();
  const constraint = type.isTypeParameter() ? type.getConstraint() : undefined;
  return [
    ...declarationsIn([type.getAliasSymbol(), type.getSymbol()]),
    ...[...parts, ...(constraint === undefined ? [] : [constraint])].flatMap(
      declarationsOfType,
    ),
  ];
}

function declarationsIn(symbols: readonly (TsSymbol | undefined)[]): Node[] {
  return symbols.flatMap((symbol) => symbol?.getDeclarations() ?? []);
}

/** The type written on a declaration, or null where the checker works it out. */
export function annotationOf(declaration: {
  getTypeNode(): TypeNode | undefined;
}): Step | null {
  const written = declaration.getTypeNode();
  return written === undefined ? null : [written];
}
