/**
 * The path of each rule in the lists a config function returns, such as
 * the `source` of a rewrite.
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
import { evaluatedValue } from "./values/evaluator.js";
import { pickedValues } from "./walk/pickedValues.js";
import { propertyNameOf } from "./walk/propertyName.js";
import { peelValue } from "./walk/unwrap.js";

import type { Value } from "@suss/values";
import type { CallExpression, ObjectLiteralExpression } from "ts-morph";
import type { ResolutionStore } from "./facts/store.js";
import type { Syntax } from "./servedPatterns.js";

export interface RulePaths {
  /** The path of each rule, in the framework's own syntax, or null for one suss can't read. */
  readonly paths: readonly (string | null)[];
  /** Whether the lists can't have any other rule. */
  readonly complete: boolean;
}

/** The key that has a rule's path. */
const SOURCE = "source";

const NO_RULES: RulePaths = { paths: [], complete: true };
const UNREAD: RulePaths = { paths: [], complete: false };

/** How many paths one `source` may be before it counts as unread. */
const PATHS_CAP = 16;

/** The rules in every value a function may return. */
export function rulePathsIn(
  returned: readonly Node[],
  store: ResolutionStore,
  syntax: Syntax,
): RulePaths {
  const seen = new Set<Node>();
  const rulesAt = (value: Node): RulePaths => {
    if (seen.has(value)) {
      return NO_RULES;
    }
    seen.add(value);
    return (
      rulesOf(evaluatedValue(value, store), syntax) ??
      allOf(partsOf(value, store).map((part) => rulesAtPart(part)))
    );
  };
  const rulesAtPart = (part: Part): RulePaths => {
    if (part === null) {
      return UNREAD;
    }
    return part.is === "source"
      ? ruleAt(evaluatedValue(part.written, store), syntax)
      : rulesAt(part.written);
  };
  return allOf(returned.map(rulesAt));
}

function ruleAt(source: Value, syntax: Syntax): RulePaths {
  return { paths: pathsWritten(source, syntax), complete: true };
}

function allOf(found: readonly RulePaths[]): RulePaths {
  return {
    paths: found.flatMap((one) => one.paths),
    complete: found.every((one) => one.complete),
  };
}

type RulesOf = {
  [K in Value["kind"]]: (
    value: Extract<Value, { kind: K }>,
    syntax: Syntax,
  ) => RulePaths | null;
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
      return ruleAt(source, syntax);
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
      ? NO_RULES
      : null,
  // Neither a rule nor a list of them, such as a rule's `destination`.
  string: () => NO_RULES,
  hole: unread,
  ref: unread,
  deferred: unread,
};

/** The rules a value is known to be, or null when the engine couldn't follow all of it. */
function rulesOf(value: Value, syntax: Syntax): RulePaths | null {
  const read = force(value);
  return takenOverUnread(read)
    ? null
    : (RULES_OF[read.kind] as (one: Value, syntax: Syntax) => RulePaths | null)(
        read,
        syntax,
      );
}

function everyOf(values: readonly Value[], syntax: Syntax): RulePaths | null {
  const found: RulePaths[] = [];
  for (const value of values) {
    const rules = rulesOf(value, syntax);
    if (rules === null) {
      return null;
    }
    found.push(rules);
  }
  return allOf(found);
}

/** Every path a `source` may be. A part of it that suss can't read may be any text. */
function pathsWritten(
  value: Value,
  syntax: Syntax,
): readonly (string | null)[] {
  const source = force(value);
  const readable =
    source.kind === "string" &&
    !takenOverUnread(source) &&
    !mayBeReplaced(source) &&
    source.pieces.some((piece) => piece.kind === "text") &&
    (syntax === "pathToRegexp" ||
      source.pieces.every((piece) => piece.kind === "text"));
  if (!readable) {
    return [null];
  }
  let paths = [""];
  for (const piece of source.pieces) {
    paths = paths.flatMap((path) =>
      piece.kind === "text"
        ? piece.options.map((option) => `${path}${option}`)
        : [`${path}${anyTextAfter(path)}`],
    );
    if (paths.length > PATHS_CAP) {
      return [null];
    }
  }
  return paths;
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

/** An expression that a list of rules is written with, or a rule's `source`. Null for a part no expression gives, or where the file may change it. */
type Part = {
  readonly is: "rules" | "source";
  readonly written: Node;
} | null;

function rulesPart(written: Node | null): Part {
  return written === null ? null : { is: "rules", written };
}

function partsOf(value: Node, store: ResolutionStore): Part[] {
  return (store.sourcesOf([value]).get(value) ?? []).flatMap(
    ({ leaf, node, parameterOf }) => {
      if (node === null || parameterOf !== null) {
        return [null];
      }
      const written = peelValue(node);
      const parts =
        leaf.path.length > 0
          ? [rulesPart(valueWrittenAt(written, leaf.path))]
          : partsWritten(written, value);
      return changesInItsFile(changeToList(written, value))
        ? [...parts, null]
        : parts;
    },
  );
}

function partsWritten(written: Node, asked: Node): Part[] {
  const items = arrayElementsOf(written, undefined);
  if (items !== null) {
    return items.map((item) =>
      rulesPart(Node.isSpreadElement(item) ? item.getExpression() : item),
    );
  }
  if (Node.isObjectLiteralExpression(written)) {
    return partsOfObject(written);
  }
  if (Node.isCallExpression(written)) {
    return listsPassed(written);
  }
  // A name leads to what it's given, which hasn't been asked about yet.
  const next = pickedValues(written) ?? (written === asked ? [] : [written]);
  return next.length === 0 ? [null] : next.map(rulesPart);
}

/** The path of the rule an object is, or the lists in an object of them. Either may also be in an object it spreads. */
function partsOfObject(object: ObjectLiteralExpression): Part[] {
  const { spreads, properties } = writtenInObject(object);
  const source = properties.find((one) => propertyNameOf(one) === SOURCE);
  const path = source === undefined ? null : propertyValueOf(source);
  return path === null
    ? [...spreads, ...properties.map(propertyValueOf)].map(rulesPart)
    : [...spreads.map(rulesPart), { is: "source", written: path }];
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
  return [callee.getExpression(), ...added].map(rulesPart);
}
