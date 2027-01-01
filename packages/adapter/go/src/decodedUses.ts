/**
 * What a Go function does with the values it decodes into.
 *
 *   var reply Reply
 *   err := json.NewDecoder(res.Body).Decode(&reply)
 *   data := reply.Data          // uses Data
 *   log.Println(data.Name)      // uses Data.Name
 *   reply.Title = "none"        // writes Title
 *   return &reply, err          // uses all of it
 *
 * The walk in `@suss/resolution` says which value each expression comes
 * from and the fields on the way, so a pointer and another name for the
 * value need nothing of their own here. An expression that can have one
 * of several values has no place, and is left out.
 */

import { askSources, resolutionProgram } from "@suss/resolution";

import { isNameRead, parameterNamesIn, valueKeyOf } from "./facts/names.js";
import { ownNodesOfType } from "./paths/syntax.js";
import { lastWrittenTo } from "./valuesBefore.js";

import type { Database } from "@suss/datalog";
import type { SourceLeaf } from "@suss/resolution";
import type { GoFileNames } from "./facts/names.js";
import type { GoNode } from "./parser.js";

/** Part of a value: the key the walk to it ends at, and the members read off that by their Go names. */
export interface Place {
  readonly from: string;
  readonly members: readonly string[];
}

interface Use {
  readonly key: string;
  /** Where it's used: for a name a function literal captures, the literal, and for a write, the whole statement. */
  readonly node: GoNode;
  /**
   * `named` only gives the value another name, whose own uses are listed
   * as well. An `operand` is one side of `reply.Data == nil`, which gives
   * the value to nobody. `captured` is a use in a function literal, which
   * runs at a time suss can't tell.
   */
  readonly is: "used" | "named" | "written" | "operand" | "captured";
}

/** An expression at a place in one of the values asked about. */
export interface PlacedUse extends Omit<Use, "key"> {
  readonly place: Place;
}

const QUESTION = "wantedInputRead";

/** The place of each key a decode fills. */
export function decodedPlaces(
  db: Database,
  keys: readonly string[],
): Map<string, Place> {
  const leaves = askSources(
    db,
    [...new Set(keys)],
    resolutionProgram(),
    QUESTION,
  );
  return new Map(
    keys.map((key) => [
      key,
      // A key with several values is a place of its own to end the walk at.
      onlyPlace(leaves.get(key) ?? []) ?? { from: key, members: [] },
    ]),
  );
}

/** Each use in the function's own body of a value at one of the places, or of what it's a part of. */
export function usesOfPlaces(
  fn: GoNode,
  names: GoFileNames,
  db: Database,
  places: Iterable<Place>,
): PlacedUse[] {
  const ends = new Set([...places].map(({ from }) => from));
  const uses = ownNodesOfType(fn, USED_TYPES).flatMap(
    (node) => USES[node.type]?.(node, names, fn) ?? [],
  );
  // The walk takes a name for everything that is ever written to it, and
  // the value it has at one use may be known.
  const keysOf = ({ key, node }: Use): string[] => {
    const last = lastWrittenTo(node);
    return last === null ? [key] : [key, valueKeyOf(names, last)];
  };
  const leaves = askSources(
    db,
    [...new Set(uses.flatMap(keysOf))],
    resolutionProgram(),
    QUESTION,
    (member) => ends.has(member),
  );
  return uses.flatMap((use) => {
    const place = keysOf(use)
      .map((key) => onlyPlace(leaves.get(key) ?? []))
      .find((one) => one !== null && ends.has(one.from));
    return place === null || place === undefined
      ? []
      : [{ node: use.node, is: use.is, place }];
  });
}

/** Whether `inner` is the place `outer` or something read off it. */
export function isWithin(inner: Place, outer: Place): boolean {
  return (
    inner.from === outer.from &&
    outer.members.every((member, step) => inner.members[step] === member)
  );
}

/**
 * The one place a walk ended. An entry of a list ends both at its index
 * and at any entry, so the members are the ones every end starts with.
 */
function onlyPlace(leaves: readonly SourceLeaf[]): Place | null {
  const [first, ...others] = leaves;
  if (first === undefined || others.some(({ key }) => key !== first.key)) {
    return null;
  }
  const differs = first.path.findIndex((member, step) =>
    others.some(({ path }) => path[step] !== member),
  );
  return differs === 0
    ? null
    : {
        from: first.key,
        members: differs === -1 ? first.path : first.path.slice(0, differs),
      };
}

type ReadUses = (node: GoNode, names: GoFileNames, fn: GoNode) => Use[];

const VALUE_USES: Record<string, ReadUses> = {
  identifier: (name, names) => useAt(name, names),
  selector_expression: (selector, names) => [
    ...useAt(selector, names),
    ...useAsReceiver(selector, names),
  ],
};

const USES: Record<string, ReadUses> = {
  ...VALUE_USES,
  func_literal: (literal, names, fn) =>
    literal
      .descendantsOfType(new Set(Object.keys(VALUE_USES)))
      .flatMap((node) => VALUE_USES[node.type]?.(node, names, fn) ?? [])
      .filter(({ is }) => is !== "written" && is !== "named")
      .map(({ key }) => ({ key, node: literal, is: "captured" })),
  // A bare return gives back the results the signature names.
  return_statement: (statement, names, fn) => {
    const results = fn.childForFieldName("result");
    return statement.namedChildren.length > 0 ||
      results?.type !== "parameter_list"
      ? []
      : parameterNamesIn(results).map((name) => ({
          key: valueKeyOf(names, name),
          node: statement,
          is: "used",
        }));
  },
};

const USED_TYPES: ReadonlySet<string> = new Set(Object.keys(USES));

/** The use of a whole name or selector, or none when a selector reads a field off it, since that one is listed itself. */
function useAt(node: GoNode, names: GoFileNames): Use[] {
  const whole = withWrappers(node);
  const isOperand =
    whole.parent?.type === "selector_expression" &&
    whole.fieldName === "operand";
  if (isOperand) {
    return [];
  }
  const key = valueKeyOf(names, node);
  const is = roleOf(whole);
  const statement = whole.parent?.parent ?? null;
  if (is === "written" && statement !== null) {
    return [{ key, node: statement, is }];
  }
  return node.type === "identifier" && !isNameRead(node)
    ? []
    : [{ key, node, is }];
}

/** The `reply` of `reply.Validate()`, whose method can use all of it. */
function useAsReceiver(selector: GoNode, names: GoFileNames): Use[] {
  const operand = selector.childForFieldName("operand");
  return operand !== null &&
    selector.parent?.type === "call_expression" &&
    selector.fieldName === "function"
    ? [{ key: valueKeyOf(names, operand), node: selector, is: "used" }]
    : [];
}

/** The node with each `&`, `*` and pair of parentheses around it, which all stand for the same value. */
function withWrappers(node: GoNode): GoNode {
  const { parent } = node;
  const operator = parent?.childForFieldName("operator")?.text;
  const wraps =
    parent?.type === "parenthesized_expression" ||
    (parent?.type === "unary_expression" &&
      (operator === "&" || operator === "*"));
  return parent !== null && wraps ? withWrappers(parent) : node;
}

/** What the statement around an expression does with it. */
function roleOf(expression: GoNode): Use["is"] {
  const list = expression.parent;
  const statement = list?.parent ?? null;
  if (list?.type === "binary_expression") {
    return "operand";
  }

  if (list?.type !== "expression_list" || statement === null) {
    return "used";
  }

  if (list.fieldName === "left") {
    // `reply.Count += 1` reads the count before it writes it.
    return (statement.childForFieldName("operator")?.text ?? "=") === "="
      ? "written"
      : "used";
  }
  const at = list.namedChildren.findIndex(({ id }) => id === expression.id);
  const targets =
    statement.type === "var_spec"
      ? statement.childrenForFieldName("name")
      : statement.childForFieldName("left")?.namedChildren;
  return targets?.[at]?.type === "identifier" ? "named" : "used";
}
