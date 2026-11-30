/**
 * What a parameter's annotation says a name can be, for a read of a
 * parameter no call site filled. `kind: Literal["a", "b"]` comes back
 * as the two strings, and so does `kind: Kind` where the facts follow
 * `Kind` to a `Literal[...]` written elsewhere.
 *
 * Only a parameter's annotation is read. A field annotated on a class,
 * read as `event.kind`, and an `Enum` member are not read. They give
 * null here the same as any other annotation.
 */

import { SET_CAP, string, textPiece, type Value } from "@suss/values";

import {
  children,
  enclosingFunction,
  field,
  parameterNameAndType,
} from "../ast.js";
import { literalArguments } from "./literalType.js";

import type { PyNode } from "../parser.js";

const ALIAS_HOPS = 2;

/** Follows a name to the expression it was written as, or null. */
type WrittenTo = (node: PyNode) => PyNode | null;

/**
 * The literals a parameter's annotation allows, as a value, or null. An
 * annotation that is a name is followed to what it was written as, up
 * to `ALIAS_HOPS` times.
 */
export function declaredValueOf(
  node: PyNode,
  writtenTo: WrittenTo,
): Value | null {
  if (node.type !== "identifier") {
    return null;
  }
  let annotation = typeExpression(parameterAnnotation(node));
  for (let hop = 0; annotation !== null; hop++) {
    const literals = literalStrings(annotation);
    if (literals !== null) {
      return literals.length > SET_CAP ? null : string([textPiece(literals)]);
    }
    annotation =
      hop < ALIAS_HOPS ? typeExpression(writtenTo(annotation)) : null;
  }
  return null;
}

/** The expression an annotation writes, with the grammar's `type` wrapper taken off. */
function typeExpression(written: PyNode | null): PyNode | null {
  if (written === null) {
    return null;
  }
  return written.type === "type" ? (children(written)[0] ?? null) : written;
}

/** The annotation on the parameter a name reads, from the nearest function that takes one by that name. */
function parameterAnnotation(name: PyNode): PyNode | null {
  let fn = enclosingFunction(name);
  while (fn !== null) {
    const params = field(fn, "parameters");
    for (const param of params === null ? [] : children(params)) {
      const declared = parameterNameAndType(param);
      if (declared?.name === name.text) {
        return declared.typeNode;
      }
    }
    fn = enclosingFunction(fn);
  }
  return null;
}

/** The strings a `Literal[...]` lists, or null when it lists anything but strings. */
function literalStrings(node: PyNode): string[] | null {
  const listed = literalArguments(node);
  if (listed === null) {
    return null;
  }
  const strings: string[] = [];
  for (const each of listed) {
    if (each.kind !== "written" || typeof each.value !== "string") {
      return null;
    }
    strings.push(each.value);
  }
  return strings;
}
