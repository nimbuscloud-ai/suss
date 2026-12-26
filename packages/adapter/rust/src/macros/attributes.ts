/**
 * Reads each attribute written on an item as an expression: the path as
 * the callee and its token tree as an argument list, so
 * `#[serde(rename = "id")]` is the call `serde(rename = "id")`, and a bare
 * `#[tokio::main]` is the path. An attribute a `cfg_attr` adds is read the
 * same way, whatever its predicate, since suss reads code under any `cfg`
 * that could be true.
 */

import { outerAttributeItems } from "../attributes.js";
import { parseRustSync } from "../parser.js";
import { reparse, takenBetween } from "./reparse.js";
import { pathText, tokenGroups } from "./tokens.js";

import type { RustNode } from "../parser.js";
import type { TakenText } from "./reparse.js";

export type AttributeReading =
  | { readonly kind: "call"; readonly call: RustNode }
  /** A call that is missing the arguments that don't parse. A position in it counts only the ones that do. */
  | { readonly kind: "callInPart"; readonly call: RustNode }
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
  const taken = takenBetween(first, last);
  const whole = expressionIn(taken, written);
  if (whole?.type === "call_expression") {
    return { kind: "call", call: whole };
  }

  if (whole !== null && PATH_TYPES.has(whole.type)) {
    return { kind: "path", path: whole };
  }
  const parsed = parsedArguments(tokens, taken);
  const part = parsed === null ? null : expressionIn(parsed, written);
  return part?.type === "call_expression"
    ? { kind: "callInPart", call: part }
    : { kind: "opaque", reason: "its tokens don't parse as a call" };
}

/** The one expression the text is, or null when it doesn't parse as one. */
function expressionIn(taken: TakenText, written: RustNode): RustNode | null {
  const root = reparse(taken, { before: "", after: ";" }, written);
  const [statement, ...rest] = root.namedChildren;
  return root.hasError || rest.length > 0
    ? null
    : (statement?.namedChildren[0] ?? null);
}

/**
 * The attribute's text with the arguments that don't parse left blank, so
 * the others keep their place in the file, or null when none parses.
 * `path(get, responses((body = Vec<User>)))` has a type where Rust has a
 * value, and the method and the path beside it still read.
 */
function parsedArguments(
  tokens: readonly RustNode[],
  { text, at }: TakenText,
): TakenText | null {
  const { after } = split(tokens);
  const groups = after?.type === "token_tree" ? tokenGroups(after) : null;
  const start = tokens[0]?.startIndex ?? 0;
  const starts = (groups ?? []).map(
    ([first]) => (first?.startIndex ?? 0) - start,
  );
  const end = text.length - 1;
  const spans = starts.map((from, position) => ({
    from,
    to: starts[position + 1] ?? end,
  }));
  const unread = spans.filter(
    ({ from, to }) => !parsesAsArgument(text.slice(from, to)),
  );
  return unread.length === spans.length
    ? null
    : {
        at,
        text: unread.reduce(
          (left, { from, to }) =>
            left.slice(0, from) +
            left.slice(from, to).replace(/[^\n]/g, " ") +
            left.slice(to),
          text,
        ),
      };
}

/** Whether an argument is an expression by itself, with the comma after it. */
function parsesAsArgument(text: string): boolean {
  return !parseRustSync(`f(${text});`).rootNode.hasError;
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
