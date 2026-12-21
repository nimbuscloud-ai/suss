/**
 * Reads each attribute written on an item as an expression: the path as
 * the callee and its token tree as an argument list, so
 * `#[serde(rename = "id")]` is the call `serde(rename = "id")`, and a bare
 * `#[tokio::main]` is the path. An attribute a `cfg_attr` adds is read the
 * same way, whatever its predicate, since suss reads code under any `cfg`
 * that could be true.
 */

import { outerAttributeItems } from "../attributes.js";
import { reparse, takenBetween } from "./reparse.js";
import { pathText, tokenGroups } from "./tokens.js";

import type { RustNode } from "../parser.js";

export type AttributeReading =
  | { readonly kind: "call"; readonly call: RustNode }
  | { readonly kind: "path"; readonly path: RustNode }
  /** `#[doc = ".."]` or `#[path = ".."]`, which sets a value rather than calling anything. */
  | { readonly kind: "assigned" }
  | { readonly kind: "opaque"; readonly reason: string };

export interface WrittenAttribute {
  /** Its path as written, such as `serde` or `utoipa::path`. */
  readonly path: string;
  /** The `attribute_item` it is written in. */
  readonly written: RustNode;
  readonly reading: AttributeReading;
}

/** The node types an attribute's path is parsed as. */
const PATH_TYPES: ReadonlySet<string> = new Set([
  "identifier",
  "scoped_identifier",
]);

/** The attribute's tokens up to its token tree or its `=`, and what comes there. */
function split(tokens: readonly RustNode[]): {
  path: readonly RustNode[];
  after: RustNode | undefined;
} {
  const end = tokens.findIndex(
    (token) => token.type === "token_tree" || token.type === "=",
  );
  return {
    path: end === -1 ? tokens : tokens.slice(0, end),
    after: end === -1 ? undefined : tokens[end],
  };
}

/** The tokens of each attribute written as these, with each `cfg_attr` opened into the attributes it adds. */
function openOut(tokens: readonly RustNode[]): (readonly RustNode[])[] {
  const { path, after } = split(tokens);
  if (pathText(path) !== "cfg_attr") {
    return [tokens];
  }
  const groups = after?.type === "token_tree" ? tokenGroups(after) : null;
  return (groups ?? []).slice(1).flatMap(openOut);
}

function readAttribute(
  tokens: readonly RustNode[],
  written: RustNode,
): AttributeReading {
  const first = tokens[0];
  const last = tokens.at(-1);
  if (split(tokens).after?.type === "=") {
    return { kind: "assigned" };
  }

  if (first === undefined || last === undefined) {
    return { kind: "opaque", reason: "it has no path" };
  }
  const root = reparse(
    takenBetween(first, last),
    { before: "", after: ";" },
    written,
  );
  const [statement, ...rest] = root.namedChildren;
  const expression = statement?.namedChildren[0];
  if (root.hasError || rest.length > 0 || expression === undefined) {
    return { kind: "opaque", reason: "its tokens don't parse as a call" };
  }

  if (expression.type === "call_expression") {
    return { kind: "call", call: expression };
  }
  return PATH_TYPES.has(expression.type)
    ? { kind: "path", path: expression }
    : { kind: "opaque", reason: "its tokens don't parse as a call" };
}

/** The attributes an `attribute_item` writes. */
export function attributesIn(written: RustNode): WrittenAttribute[] {
  const attribute = written.namedChildren.find(
    (child) => child.type === "attribute",
  );
  return openOut(attribute?.children ?? []).map((tokens) => ({
    path: pathText(split(tokens).path),
    written,
    reading: readAttribute(tokens, written),
  }));
}

/** The attributes written on an item, in source order. */
export function attributesOn(item: RustNode): WrittenAttribute[] {
  return outerAttributeItems(item).flatMap(attributesIn);
}

/** The item an `attribute_item` is written on: the next sibling that isn't a comment or another attribute. */
export function attributedItem(written: RustNode): RustNode | null {
  const siblings = written.parent?.namedChildren ?? [];
  for (let at = siblings.indexOf(written) + 1; at < siblings.length; at += 1) {
    const sibling = siblings[at];
    if (
      sibling !== undefined &&
      sibling.type !== "attribute_item" &&
      !sibling.type.endsWith("_comment")
    ) {
      return sibling;
    }
  }
  return null;
}
