/**
 * Reads the tokens of a JSON body, as serde_json's `json!` writes one: an
 * object in braces, an array in brackets, `null`, or a Rust expression,
 * which every other value is, `true`, `1` and `"x"` included. An object's
 * key is the tokens before its first `:`. The structure comes back with
 * the tokens of each expression, for the facts to parse.
 */

import { delimiterOf, tokenGroups } from "./tokens.js";

import type { RustNode } from "../parser.js";

export type JsonValue =
  | {
      readonly kind: "object";
      readonly tree: RustNode;
      readonly entries: readonly JsonEntry[];
    }
  | {
      readonly kind: "array";
      readonly tree: RustNode;
      readonly items: readonly JsonValue[];
    }
  | { readonly kind: "null"; readonly token: RustNode }
  | { readonly kind: "expression"; readonly tokens: readonly RustNode[] };

export interface JsonEntry {
  /** The tokens before the `:`: one string literal, or an expression that gives the key. */
  readonly key: readonly RustNode[];
  readonly value: JsonValue;
}

function readEntry(group: readonly RustNode[]): JsonEntry | null {
  const colon = group.findIndex((token) => token.type === ":");
  const value = colon === -1 ? null : readJson(group.slice(colon + 1));
  return value === null || colon < 1
    ? null
    : { key: group.slice(0, colon), value };
}

/** The values, or null when one of them wasn't read. */
function everyRead<T>(values: readonly (T | null)[] | undefined): T[] | null {
  const read = values?.filter((value): value is T => value !== null) ?? [];
  return read.length === values?.length ? read : null;
}

type Nested = (tree: RustNode) => JsonValue | null;

const NESTED: Record<string, Nested> = {
  "{": (tree) => {
    const entries = everyRead(tokenGroups(tree)?.map(readEntry));
    return entries === null ? null : { kind: "object", tree, entries };
  },
  "[": (tree) => {
    const items = everyRead(tokenGroups(tree)?.map(readJson));
    return items === null ? null : { kind: "array", tree, items };
  },
};

/** The JSON value written as these tokens, or null when they aren't one. */
export function readJson(tokens: readonly RustNode[]): JsonValue | null {
  const [only, ...rest] = tokens;
  if (only === undefined) {
    return null;
  }

  if (rest.length > 0) {
    return { kind: "expression", tokens };
  }
  if (only.type === "identifier" && only.text === "null") {
    return { kind: "null", token: only };
  }
  const nested =
    only.type === "token_tree" ? NESTED[delimiterOf(only)] : undefined;
  return nested === undefined ? { kind: "expression", tokens } : nested(only);
}
