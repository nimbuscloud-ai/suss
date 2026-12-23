/**
 * The rules in the lists a config function returns, such as a rewrite
 * with its `source`.
 *
 * The value engine reads a list as the function builds it, with the rules
 * it pushes and the ones only one branch adds. It gives up on the whole
 * list when it can't follow one part, so this then asks it about each
 * part the list is written with. A list the file may change in a way the
 * engine didn't follow isn't complete.
 */

import { Node } from "ts-morph";

import { force, mayBeReplaced, takenOverUnread } from "@suss/values";

import { changesInItsFile, changeToList } from "./discovery/listChanges.js";
import {
  arrayElementsOf,
  propertyValueOf,
  valueWrittenAt,
  writtenInObject,
} from "./discovery/resolveValue.js";
import { firstLine } from "./servedPatterns.js";
import { evaluatedValue } from "./values/evaluator.js";
import { pickedValues } from "./walk/pickedValues.js";
import { propertyNameOf } from "./walk/propertyName.js";
import { peelValue } from "./walk/unwrap.js";

import type { Value } from "@suss/values";
import type {
  CallExpression,
  ObjectLiteralElementLike,
  ObjectLiteralExpression,
} from "ts-morph";
import type { ResolutionStore } from "./facts/store.js";
import type { Syntax } from "./servedPatterns.js";

/** A path a `source` may be, in the framework's own syntax. */
interface PathRead {
  /** Null when suss can't read it. */
  readonly path: string | null;
  /** Whether suss read some of the path and not the rest, which may be any text. */
  readonly partUnread: boolean;
}

/** What the value engine says about one rule. It doesn't say where the rule is written. */
interface RuleRead extends PathRead {
  /** Whether a request also has to meet conditions besides the path, as with `has` and `missing`. */
  readonly asksMore: boolean;
}

export interface Rule extends RuleRead {
  /** What the source has for the path. */
  readonly written: string;
  /** Where that is, or the list the rule is in when only the list is known. */
  readonly at: Node;
}

export interface RulesFound {
  readonly rules: readonly Rule[];
  /** Whether the lists can't have any other rule. */
  readonly complete: boolean;
}

/** The key that has a rule's path. */
const SOURCE = "source";

/** The keys with the conditions a request has to meet besides the path. */
const CONDITIONS = ["has", "missing"];

const NO_RULES: RulesFound = { rules: [], complete: true };
const UNREAD: RulesFound = { rules: [], complete: false };

/** How many paths one `source` may be before it counts as unread. */
const PATHS_CAP = 16;

/** The rules in every value a function may return. */
export function rulesIn(
  returned: readonly Node[],
  store: ResolutionStore,
  syntax: Syntax,
): RulesFound {
  const seen = new Set<Node>();
  const rulesAt = (value: Node): RulesFound => {
    if (seen.has(value)) {
      return NO_RULES;
    }
    seen.add(value);
    const whole = rulesOf(evaluatedValue(value, store), syntax);
    if (whole?.length === 0) {
      return NO_RULES;
    }
    const parts = allOf(partsOf(value, store).map((part) => rulesAtPart(part)));
    return whole === null
      ? parts
      : { rules: placed(whole, parts.rules, value), complete: true };
  };
  const rulesAtPart = (part: Part): RulesFound => {
    if (part === null) {
      return UNREAD;
    }
    const { written, asksMore } = part;
    if (part.is === "source") {
      const paths = pathsRead(evaluatedValue(written, store), syntax);
      const rules = paths.map((one) => ({
        ...one,
        asksMore,
        written: textOf(one, written),
        at: written,
      }));
      return { rules, complete: true };
    }
    const found = rulesAt(written);
    return asksMore
      ? { ...found, rules: found.rules.map((one) => ({ ...one, asksMore })) }
      : found;
  };
  return allOf(returned.map(rulesAt));
}

/** What the source has for a path, without its quotes. */
function textOf({ path, partUnread }: PathRead, written: Node): string {
  if (path !== null && !partUnread) {
    return path;
  }
  const value = peelValue(written);
  const text = value.getText();
  return firstLine(Node.isTemplateExpression(value) ? text.slice(1, -1) : text);
}

/**
 * The rules the engine read in a list, each with where the source writes
 * its path. Two rules with the same path take their places in order.
 */
function placed(
  rules: readonly RuleRead[],
  written: readonly Rule[],
  list: Node,
): Rule[] {
  const left = new Set(written);
  return rules.map((rule) => {
    const samePath = [...left].filter((one) => one.path === rule.path);
    // An object with one `source` is that rule, also when a spread after
    // the key may replace the path.
    const place =
      samePath.find((one) => one.asksMore === rule.asksMore) ??
      samePath[0] ??
      (written.length === 1 ? written[0] : undefined);
    if (place !== undefined) {
      left.delete(place);
    }
    return {
      ...rule,
      written: place?.written ?? rule.path ?? firstLine(list.getText()),
      at: place?.at ?? list,
    };
  });
}

function allOf(found: readonly RulesFound[]): RulesFound {
  return {
    rules: found.flatMap((one) => one.rules),
    complete: found.every((one) => one.complete),
  };
}

type RulesOf = {
  [K in Value["kind"]]: (
    value: Extract<Value, { kind: K }>,
    syntax: Syntax,
  ) => readonly RuleRead[] | null;
};

const unread = (): null => null;

const RULES_OF: RulesOf = {
  sequence: ({ items }, syntax) =>
    everyOf(
      items.map((item) => item.value),
      syntax,
    ),
  unbounded: ({ element }, syntax) => rulesOf(element, syntax),
  record: ({ fields, open }, syntax) => {
    const source = fields.get(SOURCE)?.value;
    if (source !== undefined) {
      const asksMore = CONDITIONS.some((key) => {
        const condition = fields.get(key)?.value;
        return condition !== undefined && !metByAnyRequest(condition);
      });
      return pathsRead(source, syntax).map((one) => ({ ...one, asksMore }));
    }
    // Next.js also takes an object of lists, `beforeFiles` and the like.
    return open
      ? null
      : everyOf(
          [...fields.values()].map((field) => field.value),
          syntax,
        );
  },
  // `preview && rule` leaves `false` in a list when there is no rule.
  constant: ({ options }) =>
    options.every((one) => one === false || one === null || one === undefined)
      ? []
      : null,
  // Neither a rule nor a list of them, such as a rule's `destination`.
  string: () => [],
  hole: unread,
  ref: unread,
  deferred: unread,
};

/** The rules a value is known to be, or null when the engine couldn't follow all of it. */
function rulesOf(value: Value, syntax: Syntax): readonly RuleRead[] | null {
  const read = force(value);
  return takenOverUnread(read)
    ? null
    : (
        RULES_OF[read.kind] as (
          one: Value,
          syntax: Syntax,
        ) => readonly RuleRead[] | null
      )(read, syntax);
}

function everyOf(
  values: readonly Value[],
  syntax: Syntax,
): readonly RuleRead[] | null {
  const found: RuleRead[] = [];
  for (const value of values) {
    const rules = rulesOf(value, syntax);
    if (rules === null) {
      return null;
    }
    found.push(...rules);
  }
  return found;
}

/** Whether a rule's `has` or `missing` is known to be left out or empty. */
function metByAnyRequest(condition: Value): boolean {
  const read = force(condition);
  if (takenOverUnread(read) || mayBeReplaced(read)) {
    return false;
  }
  return read.kind === "sequence"
    ? read.items.length === 0
    : read.kind === "constant" &&
        read.options.every((one) => one === null || one === undefined);
}

const PATH_UNREAD: PathRead = { path: null, partUnread: false };

/** Every path a `source` may be. A part of it that suss can't read may be any text. */
function pathsRead(value: Value, syntax: Syntax): readonly PathRead[] {
  const source = force(value);
  if (
    source.kind !== "string" ||
    takenOverUnread(source) ||
    mayBeReplaced(source) ||
    !source.pieces.some((piece) => piece.kind === "text")
  ) {
    return [PATH_UNREAD];
  }
  const partUnread = source.pieces.some((piece) => piece.kind !== "text");
  if (partUnread && syntax !== "pathToRegexp") {
    return [PATH_UNREAD];
  }
  let paths = [""];
  for (const piece of source.pieces) {
    paths = paths.flatMap((path) =>
      piece.kind === "text"
        ? piece.options.map((option) => `${path}${option}`)
        : [`${path}${anyTextAfter(path)}`],
    );
    if (paths.length > PATHS_CAP) {
      return [PATH_UNREAD];
    }
  }
  return paths.map((path) => ({ path, partUnread }));
}

/** A group that takes any text, or what goes in the group that `path` leaves open, as in `/:locale(${locales})`. */
function anyTextAfter(path: string): string {
  const parentheses = path.replace(/\\./g, "");
  const opened = parentheses.split("(").length;
  return opened > parentheses.split(")").length ? ".*" : "(.*)";
}

/** Array methods whose result has only items of the list they're called on, and of the lists they're passed. */
const KEEPS_ITEMS: ReadonlySet<string> = new Set([
  "concat",
  "filter",
  "flat",
  "reverse",
  "slice",
  "sort",
  "toReversed",
  "toSorted",
]);

/** An expression that a list of rules is written with, or a rule's `source`, with whether the object around it sets conditions. Null for a part no expression gives, or where the file may change it. */
type Part = {
  readonly is: "rules" | "source";
  readonly written: Node;
  readonly asksMore: boolean;
} | null;

function rulesPart(written: Node | null, asksMore = false): Part {
  return written === null ? null : { is: "rules", written, asksMore };
}

function partsOf(value: Node, store: ResolutionStore): Part[] {
  // Nothing can change a literal that's written where it's read.
  const literal = peelValue(value);
  if (
    Node.isObjectLiteralExpression(literal) ||
    Node.isArrayLiteralExpression(literal)
  ) {
    return partsWritten(literal, value, store);
  }
  return (store.sourcesOf([value]).get(value) ?? []).flatMap(
    ({ leaf, node, parameterOf }) => {
      if (node === null || parameterOf !== null) {
        return [null];
      }
      const written = peelValue(node);
      const parts =
        leaf.path.length > 0
          ? [rulesPart(valueWrittenAt(written, leaf.path))]
          : partsWritten(written, value, store);
      return changesInItsFile(changeToList(written, value))
        ? [...parts, null]
        : parts;
    },
  );
}

function partsWritten(
  written: Node,
  asked: Node,
  store: ResolutionStore,
): Part[] {
  const items = arrayElementsOf(written, undefined);
  if (items !== null) {
    return items.map((item) =>
      rulesPart(Node.isSpreadElement(item) ? item.getExpression() : item),
    );
  }
  if (Node.isObjectLiteralExpression(written)) {
    return partsOfObject(written, store);
  }
  if (Node.isCallExpression(written)) {
    return listsPassed(written);
  }
  // A name leads to what it's given, which hasn't been asked about yet.
  const next = pickedValues(written) ?? (written === asked ? [] : [written]);
  return next.length === 0 ? [null] : next.map((one) => rulesPart(one));
}

/** The path of the rule an object is, or the lists in an object of them. Either may also be in an object it spreads. */
function partsOfObject(
  object: ObjectLiteralExpression,
  store: ResolutionStore,
): Part[] {
  const { spreads, properties } = writtenInObject(object);
  const asksMore = CONDITIONS.some((key) =>
    setsCondition(properties, key, store),
  );
  const path = valueOfKey(properties, SOURCE);
  const lists = path === null ? properties.map(propertyValueOf) : [];
  return [
    ...[...spreads, ...lists].map((one) => rulesPart(one, asksMore)),
    ...(path === null
      ? []
      : [{ is: "source" as const, written: path, asksMore }]),
  ];
}

function setsCondition(
  properties: readonly ObjectLiteralElementLike[],
  key: string,
  store: ResolutionStore,
): boolean {
  const condition = valueOfKey(properties, key);
  return (
    condition !== null && !metByAnyRequest(evaluatedValue(condition, store))
  );
}

function valueOfKey(
  properties: readonly ObjectLiteralElementLike[],
  key: string,
): Node | null {
  const written = properties.find((one) => propertyNameOf(one) === key);
  return written === undefined ? null : propertyValueOf(written);
}

function listsPassed(call: CallExpression): Part[] {
  const callee = peelValue(call.getExpression());
  if (
    !Node.isPropertyAccessExpression(callee) ||
    !KEEPS_ITEMS.has(callee.getName())
  ) {
    return [null];
  }
  const added = callee.getName() === "concat" ? call.getArguments() : [];
  return [callee.getExpression(), ...added].map((one) => rulesPart(one));
}
