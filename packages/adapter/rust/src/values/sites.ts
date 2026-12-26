/**
 * Where a node is in its function, and what a function's parameters and
 * body are. A node's place is found by lowering its function from the
 * top and going into whichever statement covers it, so the path always
 * matches the statements the engine runs, made-up ones included. A node
 * in a macro's tokens is placed by where it is in the file. A node
 * outside every function, such as a `const`'s value, has no place, and
 * the engine reads it with nothing bound.
 *
 * A tuple struct or a tuple variant is a function too: calling it makes
 * a value with each argument in its field.
 */

import { listsOfTry } from "@suss/values";

import { fileEnd, fileStart, fileTreeOf } from "../facts/keys.js";
import { enclosingFunction, valuesIn } from "../facts/values.js";
import { variantField, writtenVariant } from "../facts/variants.js";
import { identifierName } from "../modules.js";
import { argumentName, armsOf } from "./expressions.js";
import {
  derived,
  isDerived,
  missing,
  requiredField,
  requiredValue,
} from "./nodes.js";
import { blockStatements, cfgArmsFrom } from "./statements.js";

import type { FunctionShape, Parameter, Site, Statement } from "@suss/values";
import type { RustNode } from "../parser.js";
import type { Derived, DerivedKind, RustValueNode } from "./nodes.js";

type Lower = (node: RustValueNode) => Statement<RustValueNode>;

function within(node: RustNode, outer: RustNode | null): boolean {
  return (
    outer !== null &&
    fileTreeOf(node) === fileTreeOf(outer) &&
    fileStart(outer) <= fileStart(node) &&
    fileEnd(node) <= fileEnd(outer)
  );
}

const COVERS_NOTHING = (): boolean => false;

/** What a made-up statement covers, so a node inside it is found through it. */
const COVERS: Partial<
  Record<DerivedKind, (statement: Derived, node: RustNode) => boolean>
> = {
  into: (statement, node) => within(node, statement.node),
  temp: (statement, node) => within(node, statement.node),
  arm: (statement, node) =>
    armsOf(statement.node)
      .slice(statement.index)
      .some((arm) => within(node, arm)),
  cfgArm: (statement, node) =>
    cfgArmsFrom(statement).some((arm) => within(node, arm.statement)),
  ifLet: (statement, node) =>
    within(node, requiredField(statement.node, "consequence")) ||
    within(node, statement.node.childForFieldName("alternative")),
  bind: COVERS_NOTHING,
  unset: COVERS_NOTHING,
};

function covers(statement: RustValueNode, node: RustNode): boolean {
  if (!isDerived(statement)) {
    return within(node, statement);
  }
  return COVERS[statement.derived]?.(statement, node) ?? false;
}

/** The lists of statements a statement runs, each searched in turn. */
const INNER: Record<
  Statement<RustValueNode>["kind"],
  (shape: Statement<RustValueNode>) => readonly (readonly RustValueNode[])[]
> = {
  block: (shape) => (shape.kind === "block" ? [shape.body] : []),
  loop: (shape) => (shape.kind === "loop" ? [shape.body] : []),
  branch: (shape) => (shape.kind === "branch" ? shape.arms : []),
  try: (shape) => (shape.kind === "try" ? listsOfTry(shape) : []),
  declare: () => [],
  assign: () => [],
  expression: () => [],
  return: () => [],
  throw: () => [],
  opaque: () => [],
};

function pathTo(
  node: RustNode,
  body: readonly RustValueNode[],
  lower: Lower,
): RustValueNode[] {
  const path: RustValueNode[] = [];
  let lists: readonly (readonly RustValueNode[])[] = [body];
  for (;;) {
    const next = lists
      .map((list) => list.find((statement) => covers(statement, node)))
      .find((statement) => statement !== undefined);
    if (next === undefined) {
      return path;
    }
    path.push(next);
    const shape = lower(next);
    lists = INNER[shape.kind](shape);
  }
}

/** `siteOf` over one lowering's statements, remembered by node. */
export function siteFinder(
  lower: Lower,
): (node: RustValueNode) => Site<RustValueNode> | null {
  const sites = new Map<unknown, Site<RustValueNode> | null>();
  const siteOf = (node: RustValueNode): Site<RustValueNode> | null => {
    if (isDerived(node)) {
      return siteOf(node.node);
    }
    const known = sites.get(node.id);
    if (known !== undefined) {
      return known;
    }
    const root = enclosingFunction(node);
    const site =
      root === null
        ? null
        : { root, path: pathTo(node, statementsOf(root), lower) };
    sites.set(node.id, site);
    return site;
  };
  return siteOf;
}

/** The statements a function runs, or none for a closure whose body is one expression. */
function statementsOf(fn: RustNode): readonly RustValueNode[] {
  const shape = functionOf(fn) ?? missing(`function shape for a ${fn.type}`);
  return "expression" in shape.body ? [] : shape.body;
}

/** The name a parameter's pattern binds, and the field it reads off the argument when it takes one apart, as `Path(id)` does. */
function parameterOf(
  pattern: RustNode,
  position: number,
): Parameter<RustValueNode> | null {
  if (pattern.type === "identifier") {
    return { name: identifierName(pattern.text), default: null, position };
  }
  const type = writtenVariant(pattern.childForFieldName("type"));
  const parts =
    pattern.type === "tuple_struct_pattern"
      ? valuesIn(pattern).filter((part) => part.fieldName !== "type")
      : [];
  const [only] = parts;
  return type !== null && parts.length === 1 && only?.type === "identifier"
    ? {
        name: identifierName(only.text),
        default: null,
        position,
        path: [variantField(type, "0")],
      }
    : null;
}

/** The parameters a call fills by position. A method's `self` is the first, since a method call passes its receiver first. */
function parametersOf(list: RustNode): Parameter<RustValueNode>[] {
  return valuesIn(list).flatMap((parameter, position) => {
    if (parameter.type === "self_parameter") {
      return [{ name: "self", default: null, position }];
    }
    const pattern =
      parameter.type === "parameter"
        ? requiredField(parameter, "pattern")
        : parameter;
    const found = parameterOf(pattern, position);
    return found === null ? [] : [found];
  });
}

/** The expressions that run statements to give their value. */
const RUNS_STATEMENTS: ReadonlySet<string> = new Set([
  "if_expression",
  "match_expression",
  "block",
  "unsafe_block",
]);

function closureShape(node: RustNode): FunctionShape<RustValueNode> {
  const body = requiredField(node, "body");
  const parameters = parametersOf(requiredField(node, "parameters"));
  if (body.type === "block") {
    return { parameters, body: blockStatements(body, "return", null) };
  }
  return RUNS_STATEMENTS.has(body.type)
    ? {
        parameters,
        body: [derived("into", body, { sink: "return" })],
      }
    : { parameters, body: { expression: body } };
}

/** A tuple struct or a tuple variant called to make one, with one parameter per field. */
function constructorShape(node: RustNode): FunctionShape<RustValueNode> | null {
  const body = node.childForFieldName("body");
  if (body?.type !== "ordered_field_declaration_list") {
    return null;
  }
  const count = body.childrenForFieldName("type").length;
  return {
    parameters: Array.from({ length: count }, (_, position) => ({
      name: argumentName(position),
      default: null,
      position,
    })),
    body: { expression: derived("construct", node) },
  };
}

const SHAPES: Readonly<
  Record<string, (node: RustNode) => FunctionShape<RustValueNode> | null>
> = {
  function_item: (node) => {
    const gives = node.childForFieldName("return_type") !== null;
    return {
      parameters: parametersOf(requiredField(node, "parameters")),
      body: blockStatements(
        requiredField(node, "body"),
        gives ? "return" : "discard",
        null,
      ),
    };
  },
  closure_expression: closureShape,
  async_block: (node) => ({
    parameters: [],
    body: blockStatements(requiredValue(node), "return", null),
  }),
  struct_item: constructorShape,
  enum_variant: constructorShape,
};

/** A function's parameters and body, or a constructor's. */
export function functionOf(
  node: RustValueNode,
): FunctionShape<RustValueNode> | null {
  return isDerived(node) ? null : (SHAPES[node.type]?.(node) ?? null);
}
