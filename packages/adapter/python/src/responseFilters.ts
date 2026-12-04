/**
 * The attributes a route or a field lists to send or to leave out, as
 * `{"note", "courier"}` or as `{"courier": {"phone"}}`, which says it of
 * the attributes of one field's value. The evaluator has no set, so the
 * container is taken apart here and each name in it goes through the
 * evaluator.
 */

import { literalOf, takenOverUnread, truthOf } from "@suss/values";

import { children, field } from "./ast.js";
import { evaluatedValue, writtenNodeOf } from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { PyNode } from "./parser.js";

/** Each attribute listed, with the attributes of its value, or `whole` for the attribute itself. */
export type KeyFilter = ReadonlyMap<string, KeyFilter | "whole">;

/** The attributes a value lists. Null when it doesn't list any, and `unread` when suss can't tell which. */
export function filterFrom(
  node: PyNode | null,
  facts: Database | undefined,
): { filter: KeyFilter | null } | "unread" {
  if (node === null) {
    return { filter: null };
  }
  const written =
    node.type === "identifier" ? (writtenNodeOf(node, facts) ?? node) : node;
  const form = FILTER_FORMS[written.type];
  return form === undefined ? "unread" : form(written, facts);
}

type FilterForm = (
  node: PyNode,
  facts: Database | undefined,
) => { filter: KeyFilter | null } | "unread";

const FILTER_FORMS: Record<string, FilterForm> = {
  none: () => ({ filter: null }),
  set: namesIn,
  list: namesIn,
  tuple: namesIn,
  dictionary: partsIn,
};

function namesIn(
  node: PyNode,
  facts: Database | undefined,
): { filter: KeyFilter } | "unread" {
  const names = children(node).map((each) => nameAt(each, facts));
  return names.includes(null)
    ? "unread"
    : {
        filter: new Map(
          names.map((name) => [name as string, "whole" as const]),
        ),
      };
}

function partsIn(
  node: PyNode,
  facts: Database | undefined,
): { filter: KeyFilter } | "unread" {
  const filter = new Map<string, KeyFilter | "whole">();
  for (const pair of children(node)) {
    const key = field(pair, "key");
    const value = field(pair, "value");
    const name = key === null ? null : nameAt(key, facts);
    const inside = value === null ? "unread" : partOf(value, facts);
    if (name === null || inside === "unread") {
      return "unread";
    }
    filter.set(name, inside);
  }
  return { filter };
}

/** What a dictionary says of one attribute: `True` or `...` for the whole of it, or what it lists of its value. */
function partOf(
  node: PyNode,
  facts: Database | undefined,
): KeyFilter | "whole" | "unread" {
  if (node.type === "ellipsis" || truthAt(node, facts) === true) {
    return "whole";
  }
  const inside = filterFrom(node, facts);
  return inside === "unread" || inside.filter === null
    ? "unread"
    : inside.filter;
}

function nameAt(node: PyNode, facts: Database | undefined): string | null {
  const value = evaluatedValue(node, facts);
  return takenOverUnread(value) ? null : literalOf(value);
}

/** Whether a value is true, or null when the evaluator doesn't settle it. */
export function truthAt(
  node: PyNode,
  facts: Database | undefined,
): boolean | null {
  const value = evaluatedValue(node, facts);
  return takenOverUnread(value) ? null : truthOf(value);
}
