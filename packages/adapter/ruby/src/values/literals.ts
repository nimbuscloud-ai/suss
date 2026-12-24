/**
 * Reads the lists a Ruby expression writes out, for callers that need the
 * names in one or the elements a loop runs over.
 *
 * Everything goes through the shared value evaluator. So `only: ACTIONS`
 * with the array in a constant reads the same as `only: %i[show]` written
 * at the call, and a symbol, a string and a `%i[...]` element all come
 * down to the same string.
 */

import { force, literalOf, sequence, text } from "@suss/values";

import { children, field } from "../ast.js";
import { KEEPS_ELEMENTS } from "../facts/languageWords.js";
import {
  evaluatedValue,
  type ParameterBindings,
  writtenNodeOf,
} from "./evaluator.js";

import type { Database } from "@suss/datalog";
import type { Value } from "@suss/values";
import type { RbNode } from "../parser.js";

/** The names a list has for certain, and whether they are all of them. */
export interface ListedNames {
  readonly names: ReadonlySet<string>;
  readonly complete: boolean;
}

const NO_NAMES: ListedNames = { names: new Set(), complete: true };

/** A list that may have any names in it. */
export const UNREAD_LIST: ListedNames = { names: new Set(), complete: false };

/**
 * The names in the list written at `node`, whose value has been read
 * already. Where part of the list can't be read, the names written beside
 * it are in it all the same: `[:show, *ADDED].flatten` has `show`, and so
 * does `ADDED + [:show]`. `within` lists the lists it is reading, since
 * `PAGES = PAGES + [:show]` leads back to itself.
 */
export function listedNames(
  node: RbNode,
  value: Value,
  db: Database | undefined,
  within: readonly number[] = [],
): ListedNames {
  if (value.kind === "sequence") {
    return namesAmong(value, false);
  }
  const source = writtenNodeOf(node, db) ?? node;
  return within.includes(source.id)
    ? UNREAD_LIST
    : listedIn(source, db, [...within, source.id]);
}

/** The names in a list whose value as a whole isn't known, from the parts it is put together from. */
function listedIn(
  node: RbNode,
  db: Database | undefined,
  within: readonly number[],
): ListedNames {
  const partOf = (part: RbNode) =>
    listedNames(part, evaluatedValue(part, db), db, within);

  if (node.type === "binary") {
    const operator = field(node, "operator")?.text;
    const sides = [field(node, "left"), field(node, "right")];
    return operator === "+" || operator === "|"
      ? sides
          .map((side) => (side === null ? UNREAD_LIST : partOf(side)))
          .reduce(joined)
      : UNREAD_LIST;
  }

  if (node.type === "array") {
    return elementsWritten(node)
      .map((element) => {
        const spread =
          element.type === "splat_argument" ? children(element)[0] : undefined;
        return spread === undefined
          ? nameIn(evaluatedValue(element, db))
          : partOf(spread);
      })
      .reduce(joined, NO_NAMES);
  }

  const receiver = node.type === "call" ? field(node, "receiver") : null;
  const method = field(node, "method")?.text ?? "";
  if (receiver === null || !KEEPS_ELEMENTS.has(method)) {
    return UNREAD_LIST;
  }
  const value = evaluatedValue(receiver, db);
  return value.kind === "sequence"
    ? namesAmong(value, method === "flatten")
    : partOf(receiver);
}

function elementsWritten(list: RbNode): RbNode[] {
  return children(list).filter((child) => child.type !== "comment");
}

function nameIn(value: Value): ListedNames {
  const name = literalOf(value);
  return name === null
    ? UNREAD_LIST
    : { names: new Set([name]), complete: true };
}

function joined(one: ListedNames, other: ListedNames): ListedNames {
  return {
    names: new Set([...one.names, ...other.names]),
    complete: one.complete && other.complete,
  };
}

/** The names among a list's elements, and with `flat`, among the lists inside it. */
function namesAmong(
  list: Extract<Value, { kind: "sequence" }>,
  flat: boolean,
): ListedNames {
  return list.items
    .map((item): ListedNames => {
      const element = force(item.value);
      if (item.presence !== "one") {
        return UNREAD_LIST;
      }
      if (flat && element.kind === "sequence") {
        return namesAmong(element, flat);
      }
      return nameIn(element);
    })
    .reduce(joined, NO_NAMES);
}

/** One element a loop runs over, and the parts a block that takes it apart is given, in order. */
export interface LoopElement {
  readonly whole: Value;
  readonly parts: readonly Value[];
}

/**
 * The elements a loop over the expression at `node` runs through, or
 * null when it does not come down to a list or a hash the source writes
 * out. A hash gives its key and value pairs. An element that is not a
 * list is its own first part, since Ruby gives it whole to the first
 * variable of a block that takes elements apart.
 */
export function loopElementsOf(
  node: RbNode,
  db?: Database,
  bindings?: ParameterBindings,
): LoopElement[] | null {
  const value = evaluatedValue(node, db, bindings);
  if (value.kind === "sequence") {
    return value.items.map((item) => elementOfList(force(item.value)));
  }
  if (value.kind === "record" && !value.open) {
    return [...value.fields].map(([key, item]) => {
      const parts = [text(key), force(item.value)];
      return { whole: sequence(parts), parts };
    });
  }
  return null;
}

function elementOfList(whole: Value): LoopElement {
  return {
    whole,
    parts:
      whole.kind === "sequence"
        ? whole.items.map((item) => force(item.value))
        : [whole],
  };
}
