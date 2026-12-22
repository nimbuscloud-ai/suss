/**
 * Where a function makes a builder, writes its fields, or uses it in a
 * way the reader doesn't follow. The reader plays these steps along each
 * path, so the status a `Write` method sends is the one that path put in
 * the field.
 */

import {
  entriesOf,
  fieldNamesOf,
  heldAt,
  heldUnder,
  isNew,
  localKeyOf,
  ownerOf,
  resultAt,
  sameHeld,
} from "../builders.js";
import { BLANK, isNameRead, peeledValue } from "../facts/names.js";
import { ownNodesOfType } from "../paths/syntax.js";
import { OWN_VALUE, parameterWritten, valueAt } from "./values.js";
import { WRITING, writesOf } from "./writes.js";

import type { Builder, Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoResponseScope } from "../terminals.js";
import type { SentValue } from "./values.js";
import type { Write } from "./writes.js";

/** What one place in a function does to a builder, played in the order a path passes it. */
export type BuilderStep =
  | {
      readonly kind: "made";
      readonly id: string;
      readonly fields: ReadonlyMap<string, SentValue>;
      /** What a field no entry fills has. */
      readonly rest: "zero" | "unsettled";
    }
  | { readonly kind: "copied"; readonly from: string; readonly to: string }
  /** The builder's fields may have any value from here on. */
  | { readonly kind: "lost"; readonly id: string }
  | {
      readonly kind: "set";
      readonly id: string;
      readonly field: string;
      readonly value: SentValue;
    }
  | { readonly kind: "unread"; readonly call: GoNode };

export interface PlacedStep<Step = BuilderStep> {
  readonly node: GoNode;
  readonly step: Step;
}

/** What the function's own body writes to its parameters. A handler has none, since nothing in the run calls it. */
export function parameterStepsIn(scope: GoResponseScope): PlacedStep[] {
  if (scope.passed.size === 0 && scope.outer === undefined) {
    return [];
  }
  return ownNodesOfType(scope.fn, WRITING)
    .flatMap(writesOf)
    .flatMap((write): PlacedStep[] => {
      const id = parameterWritten(write, scope);
      if (id === null) {
        return [];
      }
      const value = valueWritten(write, scope);
      return [
        {
          node: write.statement,
          step: { kind: "set", id, field: OWN_VALUE, value },
        },
      ];
    });
}

function heldByWrite(write: Write, scope: GoResponseScope): Held | null {
  if (write.value === null) {
    return null;
  }
  return write.result === null
    ? heldAt(write.value, scope)
    : resultAt(write.value, write.result, scope);
}

/** What the function's own body does to the builders it makes or was given, in no particular order. */
export function builderStepsIn(scope: GoResponseScope): PlacedStep[] {
  const written = ownNodesOfType(scope.fn, WRITING)
    .flatMap(writesOf)
    .flatMap((write) => stepsOfWrite(write, scope));
  const literals = ownNodesOfType(scope.fn, LITERALS).flatMap((literal) =>
    stepsOfLiteral(literal, scope),
  );
  const steps = [...written, ...literals];
  return steps.length > 0 || keepsBuilder(scope)
    ? [...steps, ...unfollowedUses(scope)]
    : steps;
}

const LITERALS: ReadonlySet<string> = new Set(["composite_literal"]);

const CALLS: ReadonlySet<string> = new Set(["call_expression"]);

/** Whether a name the function can read, or a call it makes, has a builder. */
function keepsBuilder(scope: GoResponseScope): boolean {
  const results = ownNodesOfType(scope.fn, CALLS).flatMap(
    (call) => scope.resultsOf?.(call) ?? [],
  );
  return results.some(isBuilder) || namesBuilder(scope);
}

function namesBuilder(scope: GoResponseScope): boolean {
  return (
    [...scope.given.values(), ...scope.kept.found.values()].some(isBuilder) ||
    (scope.outer !== undefined && namesBuilder(scope.outer))
  );
}

/** Whether a value is a builder, or lost, which may be one. */
function isBuilder(held: Held | null): boolean {
  return held !== null && held.kind !== "response";
}

function stepsOfWrite(write: Write, scope: GoResponseScope): PlacedStep[] {
  const { statement, target } = write;
  const steps =
    target.type === "identifier"
      ? stepsOfName(write, scope)
      : stepsOfPlace(write, scope);
  return steps.map((step) => ({
    node: step.kind === "unread" ? step.call : statement,
    step,
  }));
}

/**
 * A write to a name. A pointer that moves to another builder is unread,
 * since a second name can still point to the first one.
 */
function stepsOfName(write: Write, scope: GoResponseScope): BuilderStep[] {
  const { statement, target, value } = write;
  const unread: BuilderStep = { kind: "unread", call: statement };
  const held = heldByWrite(write, scope);
  if (target.text === BLANK) {
    return [];
  }
  const key = localKeyOf(target, scope);
  const named = key === null ? null : heldUnder(key, scope);
  if (named?.kind !== "builder") {
    return held !== null && named === null ? [unread] : [];
  }

  if (held?.kind !== "builder") {
    return named.id === key ? [madeInPlace(named.id, value, scope)] : [];
  }

  if (held.id === named.id) {
    return [];
  }
  return named.pointer
    ? [unread, { kind: "lost", id: named.id }]
    : [{ kind: "copied", from: held.id, to: named.id }];
}

/** A name declared with a struct that only later gets the response stored in a field. */
function madeInPlace(
  id: string,
  value: GoNode | null,
  scope: GoResponseScope,
): BuilderStep {
  const written = value === null ? null : peeledValue(scope.names, value);
  const known =
    written === null || isNew(written) || written.type === "composite_literal";
  return {
    kind: "made",
    id,
    fields:
      written?.type === "composite_literal"
        ? literalValues(written, scope)
        : new Map(),
    rest: known ? "zero" : "unsettled",
  };
}

/** A write to a field, an element, or what a pointer points to. */
function stepsOfPlace(write: Write, scope: GoResponseScope): BuilderStep[] {
  const { statement, target } = write;
  const unread: BuilderStep = { kind: "unread", call: statement };
  const held = heldByWrite(write, scope);
  const operand = target.childForFieldName("operand");
  const from = operand === null ? null : heldAt(operand, scope);
  if (target.type !== "selector_expression" || from?.kind !== "builder") {
    return held !== null ||
      (target.type === "unary_expression" && from?.kind === "builder")
      ? [unread]
      : [];
  }
  const field = target.childForFieldName("field")?.text ?? "";
  const owner = ownerOf(from, field);
  const kept = owner?.keeps.get(field) ?? null;
  if (held !== null || kept !== null) {
    return kept !== null && sameHeld(held, kept) ? [] : [unread];
  }
  return owner === null
    ? []
    : [
        {
          kind: "set",
          id: owner.id,
          field,
          value: valueWritten(write, scope),
        },
      ];
}

/** The value a write leaves in its target, unsettled for `+=` and for one result of a call. */
function valueWritten(
  { target, value, result, replaces }: Write,
  scope: GoResponseScope,
): SentValue {
  return replaces && result === null && value !== null
    ? valueAt(value, scope)
    : { kind: "unsettled", text: target.text };
}

/** The value a struct literal gives each field that doesn't keep the response. */
function literalValues(
  literal: GoNode,
  scope: GoResponseScope,
): ReadonlyMap<string, SentValue> {
  const type = literal.childForFieldName("type");
  const declares =
    type === null ? null : fieldNamesOf(type, scope.source.resolveType);
  return new Map(
    entriesOf(literal, declares ?? []).flatMap(({ field, value }) => {
      const written =
        value.type === "literal_element" ? value.namedChildren[0] : value;
      return field === null || written === undefined
        ? []
        : [[field, valueAt(written, scope)] as const];
    }),
  );
}

function stepsOfLiteral(literal: GoNode, scope: GoResponseScope): PlacedStep[] {
  const held = heldAt(literal, scope);
  if (held?.kind === "builder") {
    const fields = literalValues(literal, scope);
    return [
      {
        node: literal,
        step: { kind: "made", id: held.id, fields, rest: "zero" },
      },
    ];
  }
  return held?.kind === "lost"
    ? [{ node: literal, step: { kind: "unread", call: literal } }]
    : [];
}

const USES: ReadonlySet<string> = new Set([
  "identifier",
  "call_expression",
  "composite_literal",
  "selector_expression",
  "func_literal",
]);

/** The places a builder is used in a way the reader doesn't follow, which count as handing the response to code it didn't read. */
function unfollowedUses(scope: GoResponseScope): PlacedStep[] {
  return ownNodesOfType(scope.fn, USES)
    .filter((node) =>
      node.type === "func_literal"
        ? !isPassedOn(node, scope) && capturesBuilder(node, scope)
        : isUnfollowed(node, scope),
    )
    .map((node) => ({ node, step: { kind: "unread", call: node } }));
}

/** Whether a function literal is an argument of a call the reader follows, where it is read when that function calls it. */
function isPassedOn(literal: GoNode, scope: GoResponseScope): boolean {
  const { parent } = literal;
  const call = parent?.type === "argument_list" ? parent.parent : null;
  return call !== null && (scope.resultsOf?.(call) ?? null) !== null;
}

/** Whether a function literal reads a builder of the function around it. */
function capturesBuilder(literal: GoNode, scope: GoResponseScope): boolean {
  return literal
    .descendantsOfType(["identifier"])
    .some((name) => isNameRead(name) && isBuilder(heldAt(name, scope)));
}

function isUnfollowed(node: GoNode, scope: GoResponseScope): boolean {
  if (node.type === "identifier" && !isNameRead(node)) {
    return false;
  }
  const held = heldAt(node, scope);
  if (held === null || held.kind === "response") {
    return false;
  }
  return held.kind === "lost"
    ? node.type !== "composite_literal"
    : !isFollowed(node, held);
}

/** The places a builder can be written that the reader reads, by what the expression is written in. */
const FOLLOWED_IN: Record<string, (node: GoNode, held: Builder) => boolean> = {
  parenthesized_expression: isFollowedAround,
  unary_expression: isFollowedAround,
  literal_element: () => true,
  argument_list: () => true,
  expression_statement: () => true,
  binary_expression: () => true,
  expression_list: (node) => LISTS.has(node.parent?.parent?.type ?? ""),
  selector_expression: (node, held) =>
    node.parent?.parent?.type === "call_expression" &&
    node.parent.fieldName === "function"
      ? true
      : ownerOf(held, node.parent?.childForFieldName("field")?.text ?? "") !==
        null,
};

/** The statements that write or return the values they list. */
const LISTS: ReadonlySet<string> = new Set([
  "assignment_statement",
  "short_var_declaration",
  "var_spec",
  "return_statement",
]);

function isFollowed(node: GoNode, held: Builder): boolean {
  return FOLLOWED_IN[node.parent?.type ?? ""]?.(node, held) ?? false;
}

function isFollowedAround(node: GoNode, held: Builder): boolean {
  return node.parent !== null && isFollowed(node.parent, held);
}
