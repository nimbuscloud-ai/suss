// shared.ts: types shared between every terminal matcher.

import {
  type CallExpression,
  Node,
  type ObjectLiteralElementLike,
  type ParameterDeclaration,
} from "ts-morph";

import { passesValueThrough, peelValue } from "../walk/unwrap.js";

import type { RaisedClass } from "@suss/behavioral-ir";
import type { RawCondition, RawTerminal, TerminalMatch } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";

export interface FoundTerminal {
  node: Node;
  terminal: RawTerminal;
  /**
   * The return this terminal came from: a ReturnStatement, or the body
   * of an arrow that returns without writing `return`. Absent when the
   * terminal is not a return at all, as a throw is not.
   *
   * Only the matcher knows this, because `node` is wherever that
   * matcher stopped looking, which differs from matcher to matcher.
   * Anything downstream that tried to guess got it wrong.
   */
  source?: Node;
  /**
   * A test that also has to be true for this terminal to be the one that
   * fires, on top of whatever the path to it required.
   *
   * One call site produces more than one status when the status is
   * written as a choice, and nothing else tells the arms apart: they
   * share a node, so the path engine gives them the same conditions.
   */
  whenAlso?: RawCondition;
  /**
   * The terminal writes no status of its own and sends the first or the
   * last one set on its path, from the pack's `statusWrites` or the
   * pattern's `statusFrom`. Its `statusCode` is the pack's default, which
   * applies on a path that set none.
   */
  sendsWrittenStatus?: "first" | "last";
  /**
   * The class of what a call that throws throws, or of the exception
   * behind a response the framework throws for itself. An error handler
   * may catch either. A `throw` statement's class is read off the statement.
   */
  raised?: RaisedClass;
  /** Set for a call of a project function that always throws. What it throws is on that function's own summary. */
  raisedAtCalls?: true;
  /** Set when `whenAlso` failed, so this isn't what the function does when none of its tests matched. */
  notDefault?: true;
  /**
   * The response went out, or the process ended, when the call ran, so a
   * `finally` that returns something else doesn't take it back.
   */
  done?: true;
}

/**
 * Which of `func`'s parameters this identifier is bound to, or null when
 * it is bound to something else. A name shadowing a parameter resolves
 * to its own declaration, so it comes back null rather than passing for
 * the parameter it hides.
 */
export function parameterPositionOf(
  identifier: Node,
  func: FunctionRoot,
): number | null {
  if (!Node.isIdentifier(identifier)) {
    return null;
  }
  return positionOfParameter(
    identifier.getSymbol()?.getDeclarations()[0],
    func,
  );
}

function positionOfParameter(
  declaration: Node | undefined,
  func: FunctionRoot,
): number | null {
  if (declaration === undefined || !Node.isParameterDeclaration(declaration)) {
    return null;
  }
  const params = func.getParameters() as ParameterDeclaration[];
  const position = params.indexOf(declaration);
  return position === -1 ? null : position;
}

/** Where a pattern reads the response, once a role has become a position. */
export interface AddressAt {
  parameterPosition?: number | undefined;
  parameterProperty?: string | undefined;
}

/**
 * Whether `node` is the response at `address`: the parameter itself, or
 * the property of it the address gives, read off the parameter as
 * `reply.raw` is or taken out of it in the parameter list as `({ c })` is.
 */
export function isAddressed(
  node: Node,
  func: FunctionRoot,
  address: AddressAt,
): boolean {
  const { parameterPosition, parameterProperty } = address;
  if (parameterPosition === undefined) {
    return false;
  }
  if (Node.isIdentifier(node)) {
    return isDeclaredAt(node.getSymbol()?.getDeclarations()[0], func, address);
  }
  return (
    parameterProperty !== undefined &&
    Node.isPropertyAccessExpression(node) &&
    node.getName() === parameterProperty &&
    parameterPositionOf(peelValue(node.getExpression()), func) ===
      parameterPosition
  );
}

/** Whether a name declared at `declaration` is the response at `address`. */
function isDeclaredAt(
  declaration: Node | undefined,
  func: FunctionRoot,
  address: AddressAt,
): boolean {
  const { parameterPosition, parameterProperty } = address;
  if (parameterProperty === undefined) {
    return positionOfParameter(declaration, func) === parameterPosition;
  }
  if (
    declaration === undefined ||
    !Node.isBindingElement(declaration) ||
    !Node.isObjectBindingPattern(declaration.getParent()) ||
    declaration.getDotDotDotToken() !== undefined
  ) {
    return false;
  }
  const taken = declaration.getPropertyNameNode() ?? declaration.getNameNode();
  return (
    Node.isIdentifier(taken) &&
    taken.getText() === parameterProperty &&
    positionOfParameter(declaration.getParent().getParent(), func) ===
      parameterPosition
  );
}

/** The positions of the arguments at which `call` passes `func`'s parameter at `position`. */
export function argumentsPassing(
  call: CallExpression,
  func: FunctionRoot,
  position: number,
): number[] {
  return addressesPassed(call, func, { parameterPosition: position }).map(
    ({ parameterPosition }) => parameterPosition,
  );
}

/**
 * Where the response at `address` is in the function `call` calls: at
 * each argument that is the response, under each argument that is the
 * parameter the response is a property of, and under each property of
 * an object argument that is the response, as `c` is in `helper({ c })`.
 */
export function addressesPassed(
  call: CallExpression,
  func: FunctionRoot,
  address: AddressAt,
): { parameterPosition: number; parameterProperty?: string }[] {
  const { parameterPosition, parameterProperty } = address;
  return call.getArguments().flatMap((argument, at) => {
    const passed = peelValue(argument);
    if (isAddressed(passed, func, address)) {
      return [{ parameterPosition: at }];
    }
    if (
      parameterProperty !== undefined &&
      parameterPositionOf(passed, func) === parameterPosition
    ) {
      return [{ parameterPosition: at, parameterProperty }];
    }
    return propertiesPassing(passed, func, address).map((name) => ({
      parameterPosition: at,
      parameterProperty: name,
    }));
  });
}

/**
 * The properties of an object literal that are the response at `address`.
 * A spread written after a property can replace it, so that one is left out.
 */
function propertiesPassing(
  argument: Node,
  func: FunctionRoot,
  address: AddressAt,
): string[] {
  if (!Node.isObjectLiteralExpression(argument)) {
    return [];
  }
  const properties = argument.getProperties();
  return properties.flatMap((property, at) => {
    const replaceable = properties
      .slice(at + 1)
      .some((later) => Node.isSpreadAssignment(later));
    const name = replaceable
      ? null
      : responsePropertyName(property, func, address);
    return name === null ? [] : [name];
  });
}

function responsePropertyName(
  property: ObjectLiteralElementLike,
  func: FunctionRoot,
  address: AddressAt,
): string | null {
  if (Node.isShorthandPropertyAssignment(property)) {
    const declaration = property.getValueSymbol()?.getDeclarations()[0];
    return isDeclaredAt(declaration, func, address) ? property.getName() : null;
  }
  if (!Node.isPropertyAssignment(property)) {
    return null;
  }
  const name = property.getNameNode();
  const value = property.getInitializer();
  return Node.isIdentifier(name) &&
    value !== undefined &&
    isAddressed(peelValue(value), func, address)
    ? name.getText()
    : null;
}

/** A terminal match written on one of the unit's parameters, such as the response object. */
export type OnParameter = Extract<
  TerminalMatch,
  {
    type:
      | "parameterMethodCall"
      | "parameterArgumentCall"
      | "parameterPropertyWrite";
  }
>;

/** Whether a match says which parameter it reads, so moving that parameter moves the match. */
export function isOnParameter(match: TerminalMatch): match is OnParameter {
  return (
    match.type === "parameterMethodCall" ||
    match.type === "parameterArgumentCall" ||
    match.type === "parameterPropertyWrite"
  );
}

/** The name a parameter binds, or null when there is none there or it is taken apart. */
export function parameterNameAt(
  func: FunctionRoot,
  position: number | undefined,
): string | null {
  if (position === undefined) {
    return null;
  }
  const params = func.getParameters() as ParameterDeclaration[];
  const name = params[position]?.getNameNode();
  return name !== undefined && Node.isIdentifier(name) ? name.getText() : null;
}

/**
 * The value inside the wrappers that pass it along unchanged:
 * parentheses, an await, a cast. `await json(payload)` and
 * `json(payload)` produce the same response, so a matcher looking at the
 * call has to see through the await to find it.
 */
export function unwrapValue(node: Node): Node {
  return peelValue(node);
}

/**
 * The return a value leaves the function through, or null when it does
 * not leave. For a concise arrow this is the body, since that is what
 * the arrow returns without writing `return`.
 *
 * The walk passes through everything that hands a value along unchanged:
 * parentheses, casts, an await, either branch of a ternary. It stops at
 * anything else, so a value assigned to a variable or passed to a call
 * is not in return position.
 */
export function returnPositionOf(value: Node): Node | null {
  let current: Node = value;
  while (true) {
    const parent: Node | undefined = current.getParent();
    if (parent === undefined) {
      return null;
    }
    if (Node.isReturnStatement(parent)) {
      return parent;
    }
    if (Node.isArrowFunction(parent)) {
      return parent.getBody() === current ? current : null;
    }
    if (passesValueThrough(parent)) {
      current = parent;
      continue;
    }
    // Only the branches of a ternary are returned; its condition is not.
    if (
      Node.isConditionalExpression(parent) &&
      (parent.getWhenTrue() === current || parent.getWhenFalse() === current)
    ) {
      current = parent;
      continue;
    }
    return null;
  }
}
