/**
 * helperReading.ts: what a project helper's body does, written in terms
 * of the helper's own parameters.
 *
 * A `.get` call inside a function whose parameters are `(app, name,
 * handlers)` comes back as a call on parameter 0 with the path
 * `"/{1}"` and the handler `{2}.list`. A pack reads that shape and
 * never touches an AST.
 *
 * Nothing here resolves a value through the store. A helper's body says
 * what it does with what it was handed, and following a name out of the
 * body would answer for one caller when the point is to answer for all
 * of them.
 */

import { Node } from "ts-morph";

import { entryNamed } from "../facts/localReads.js";
import { memberNameOf } from "../walk/propertyName.js";

import type { HelperSink, HelperValue } from "@suss/extractor";
import type { CallExpression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { LocalDeclaration } from "../facts/assignments.js";

const UNREAD: HelperValue = { as: "unread" };

/** One call in a helper's body, and what it does in the helper's own terms. */
export interface HelperCall {
  call: CallExpression;
  sink: HelperSink;
}

/** Every call `helper`'s body makes, read in the helper's own terms. */
export function readHelperCalls(helper: FunctionRoot): HelperCall[] {
  const positions = parameterPositions(helper);
  const calls: HelperCall[] = [];
  const body = helper.getBody();
  if (body === undefined) {
    return calls;
  }

  body.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) {
      return;
    }
    const callee = node.getExpression();
    const [method, receiver] = Node.isPropertyAccessExpression(callee)
      ? [callee.getName(), readValue(callee.getExpression(), positions)]
      : [null, UNREAD];
    calls.push({
      call: node,
      sink: {
        method,
        receiver,
        arguments: node.getArguments().map((arg) => readValue(arg, positions)),
      },
    });
  });

  return calls;
}

/** What a helper's parameters are called, in order. */
export function parameterNames(helper: FunctionRoot): string[] {
  return helper.getParameters().map((p) => p.getName());
}

/**
 * Where each parameter of the helper comes in its list. A callback in the
 * body can have a parameter of the same name, which no call site fills in.
 */
type Positions = ReadonlyMap<LocalDeclaration, number>;

function parameterPositions(helper: FunctionRoot): Positions {
  return new Map(
    helper
      .getParameters()
      .map((parameter, position) => [parameter, position] as const),
  );
}

/**
 * One value in the body. A name that is not a parameter reads as
 * unread rather than as its text, so a pack never mistakes a module
 * constant for something the call site fills in.
 */
function readValue(node: Node, positions: Positions): HelperValue {
  if (
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node)
  ) {
    return { as: "text", text: node.getLiteralValue() };
  }
  if (Node.isTemplateExpression(node)) {
    return templateText(node, positions);
  }
  if (Node.isIdentifier(node)) {
    const position = entryNamed(node, positions);
    return position === undefined ? UNREAD : { as: "parameter", position };
  }
  if (Node.isPropertyAccessExpression(node)) {
    const position = entryNamed(node.getExpression(), positions);
    return position === undefined
      ? UNREAD
      : { as: "parameter", position, property: node.getName() };
  }
  if (Node.isObjectLiteralExpression(node)) {
    return objectValue(node, positions);
  }
  if (Node.isCallExpression(node)) {
    return {
      as: "call",
      callee: node.getExpression().getText(),
      arguments: node.getArguments().map((arg) => readValue(arg, positions)),
    };
  }
  return UNREAD;
}

/**
 * A template literal as one string with `{N}` where parameter N was
 * interpolated. An interpolation of anything else leaves the whole
 * template unread: half a path is worse than none.
 */
function templateText(node: Node, positions: Positions): HelperValue {
  if (!Node.isTemplateExpression(node)) {
    return UNREAD;
  }
  let text = node.getHead().getLiteralText();
  for (const span of node.getTemplateSpans()) {
    const position = entryNamed(span.getExpression(), positions);
    if (position === undefined) {
      return UNREAD;
    }
    text += `{${position}}${span.getLiteral().getLiteralText()}`;
  }
  return { as: "text", text };
}

function objectValue(node: Node, positions: Positions): HelperValue {
  if (!Node.isObjectLiteralExpression(node)) {
    return UNREAD;
  }
  const properties: Record<string, HelperValue> = {};
  for (const property of node.getProperties()) {
    if (!Node.isPropertyAssignment(property)) {
      continue;
    }
    const initializer = property.getInitializer();
    if (initializer === undefined) {
      continue;
    }
    properties[memberNameOf(property)] = readValue(initializer, positions);
  }
  return { as: "object", properties };
}
