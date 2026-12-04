/**
 * What a route with a response model sends for the value a handler
 * returns. The library validates the value against the model and sends
 * what the model serializes to, unless the value is one of the library's
 * responses, which it sends as it is. A value the model can't accept
 * keeps the reading of what the handler wrote, with the reason.
 */

import {
  children,
  enclosingFunction,
  field,
  parameterNameAndType,
} from "./ast.js";
import { returnStatements } from "./paths/bodyBranches.js";
import { resolveName, scopeAt } from "./scope.js";
import {
  calledDefinition,
  moduleOf,
  writtenNodeOf,
} from "./values/evaluator.js";
import { originOf } from "./values/origin.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { PyNode } from "./parser.js";

/** A route whose response model the library sends every returned value through. */
export interface RouteModel {
  /** What the model validates a returned value against, with the definitions it refers to. */
  validates(): { shape: TypeShape; definitions: Record<string, TypeShape> };
  /** The classes whose instance is sent as it is. */
  sentAsWritten: readonly string[];
  facts: Database | undefined;
  /** Called with why a body isn't the model's, when suss can't settle that it is. */
  unsettled(reason: string): void;
}

type Sure = "yes" | "no" | "maybe";

/** How far a name, or a function that builds a response, is followed. */
const MAX_FOLLOWED = 4;

/** Whether the library sends what this returns through the route's response model. */
export function isSentThroughModel(
  statement: PyNode,
  written: TypeShape,
  route: RouteModel,
): boolean {
  const value = statement.namedChild(0);
  const response =
    value === null ? "no" : isResponse(value, route, MAX_FOLLOWED);
  if (response === "yes") {
    return false;
  }
  if (response === "maybe") {
    route.unsettled(
      "a handler returns what may be a response of the library's own, which is sent as it is, or a value sent through the route's response model",
    );
    return false;
  }
  // A name may be anything, so its shape can't rule the model out.
  if (written.type === "ref") {
    return true;
  }
  const { shape, definitions } = route.validates();
  if (accepts(shape, written, definitions, 0)) {
    return true;
  }
  route.unsettled(
    "a handler returns a value the route's response model doesn't accept, and the body is what the handler wrote",
  );
  return false;
}

function isResponse(value: PyNode, route: RouteModel, left: number): Sure {
  if (left === 0) {
    return "no";
  }
  if (value.type === "call") {
    return callsResponse(value, route, left);
  }
  if (value.type === "await" || value.type === "parenthesized_expression") {
    const inner = value.namedChild(0);
    return inner === null ? "no" : isResponse(inner, route, left);
  }
  if (value.type !== "identifier") {
    return "no";
  }
  const annotated = parameterAnnotation(value);
  if (annotated !== null) {
    return isResponseClass(annotated, route) ? "yes" : "no";
  }
  const behind = valueBehind(value, route);
  return behind === null ? "no" : isResponse(behind, route, left - 1);
}

/** What a local is assigned when that is a call, and otherwise what the facts follow the name to. */
function valueBehind(name: PyNode, route: RouteModel): PyNode | null {
  const binding = resolveName(scopeAt(name, moduleOf(name)), name.text);
  const assigned = binding?.kind === "assignment" ? binding.value : null;
  const followed =
    assigned !== null && CALLS.has(assigned.type)
      ? assigned
      : writtenNodeOf(name, route.facts);
  return followed === null || followed.id === name.id ? null : followed;
}

/** The expressions `isResponse` takes apart without asking what they were written as. */
const CALLS = new Set(["call", "await", "parenthesized_expression"]);

/** Whether a call builds a response itself, or runs a project function that returns one. */
function callsResponse(call: PyNode, route: RouteModel, left: number): Sure {
  const callee = field(call, "function");
  if (callee !== null && isResponseClass(callee, route)) {
    return "yes";
  }
  // A method's result reads as the model, as it does where a handler
  // returns the call itself. Asking costs the rules a round per call.
  const definition =
    callee?.type === "identifier" ? calledDefinition(call, route.facts) : null;
  if (definition === null) {
    return "no";
  }
  const annotation = field(definition, "return_type");
  if (annotation !== null) {
    return isResponseClass(annotation, route) ? "yes" : "no";
  }
  const returned = returnStatements(field(definition, "body")).map(
    (statement) => {
      const value = statement.namedChild(0);
      return value === null ? "no" : isResponse(value, route, left - 1);
    },
  );
  if (!returned.some((each) => each !== "no")) {
    return "no";
  }
  return returned.every((each) => each === "yes") ? "yes" : "maybe";
}

function isResponseClass(node: PyNode, route: RouteModel): boolean {
  const written = node.type === "type" ? node.namedChild(0) : node;
  const origin = written === null ? null : originOf(written, moduleOf(written));
  return (
    origin !== null &&
    route.sentAsWritten.includes(`${origin.module}.${origin.name}`)
  );
}

/** The annotation of the parameter a name is, when it is one. */
function parameterAnnotation(name: PyNode): PyNode | null {
  const binding = resolveName(scopeAt(name, moduleOf(name)), name.text);
  const fn = enclosingFunction(name);
  if (binding?.kind !== "parameter" || fn === null) {
    return null;
  }
  const parameter = children(field(fn, "parameters"))
    .map(parameterNameAndType)
    .find((each) => each?.name === name.text);
  return parameter?.typeNode ?? null;
}

const MAX_DEPTH = 6;

/** Whether a value written this way may validate against a type. Anything suss didn't read may. */
function accepts(
  declared: TypeShape,
  written: TypeShape,
  definitions: Record<string, TypeShape>,
  depth: number,
): boolean {
  if (
    depth > MAX_DEPTH ||
    written.type === "ref" ||
    written.type === "unknown" ||
    declared.type === "unknown"
  ) {
    return true;
  }
  const compare = ACCEPTS[declared.type];
  return compare === undefined
    ? !STRUCTURED.has(written.type) && written.type !== "null"
    : compare(
        declared,
        written,
        (inner, value) => accepts(inner, value, definitions, depth + 1),
        definitions,
      );
}

const STRUCTURED = new Set(["record", "dictionary", "array"]);

type Accepts = (
  declared: TypeShape,
  written: TypeShape,
  each: (declared: TypeShape, written: TypeShape) => boolean,
  definitions: Record<string, TypeShape>,
) => boolean;

/** Any type left out is a scalar, which the library may convert another scalar to. */
const ACCEPTS: Partial<Record<TypeShape["type"], Accepts>> = {
  ref: (declared, written, each, definitions) => {
    const found =
      declared.type === "ref" && declared.def !== undefined
        ? definitions[declared.def]
        : undefined;
    return found === undefined || each(found, written);
  },
  union: (declared, written, each) =>
    declared.type === "union" &&
    declared.variants.some((variant) => each(variant, written)),
  record: (declared, written, each) =>
    declared.type === "record" && recordAccepts(declared, written, each),
  array: (declared, written, each) =>
    declared.type === "array" &&
    written.type === "array" &&
    each(declared.items, written.items),
  dictionary: (_declared, written) =>
    written.type === "dictionary" || written.type === "record",
  null: (_declared, written) => written.type === "null",
};

function recordAccepts(
  declared: Extract<TypeShape, { type: "record" }>,
  written: TypeShape,
  each: (declared: TypeShape, written: TypeShape) => boolean,
): boolean {
  if (written.type !== "record") {
    return written.type === "dictionary";
  }
  return Object.entries(declared.properties).every(([key, property]) => {
    const given = written.properties[key];
    return given === undefined ? isOptional(property) : each(property, given);
  });
}

function isOptional(shape: TypeShape): boolean {
  return (
    shape.type === "union" &&
    shape.variants.some((variant) => variant.type === "undefined")
  );
}
