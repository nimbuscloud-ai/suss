/**
 * A pattern as the value engine reads it: a test of whether a value
 * matches, and the names it binds. `AppError::Database(e)` tests that the
 * value is the variant `Database` and binds e to its field `Database::0`.
 * A `match` arm's test is true, false or unknown, so a value settled to
 * one variant keeps that one arm and drops the others.
 *
 * A path with a CamelCase last name is a variant or a struct, one in
 * capitals is a constant compared with `==`, and a lowercase name is a
 * binding, which matches anything. Rust's own naming lints keep code to
 * that. A range or a slice pattern is a test nobody knows.
 */

import { valuesIn } from "../facts/values.js";
import { patternPositions, variantField } from "../facts/variants.js";
import { identifierName } from "../modules.js";
import {
  derived,
  missing,
  readsOf,
  requiredField,
  requiredValue,
} from "./nodes.js";
import { variantName } from "./variants.js";

import type { Declaration, Expression } from "@suss/values";
import type { RustNode } from "../parser.js";
import type { Derived, RustValueNode } from "./nodes.js";

type Lowered = Expression<RustValueNode>;

/** The operator a test of a value's variant is written with. */
export const VARIANT_IS = "(variant is)";

export const ALWAYS: Lowered = { kind: "literal", value: true };

const UNREAD: Lowered = { kind: "opaque" };

/** The name a temp the lowering keeps a value under is given, apart from every name Rust can write. */
export function tempName(node: RustNode): string {
  return `\u0001${node.id}`;
}

type NameKind = "binding" | "variant" | "constant";

/** What a name in a pattern is, by how Rust code writes each kind. */
function nameKindOf(name: string): NameKind {
  const first = identifierName(name).charAt(0);
  if (first === "_" || first.toLowerCase() === first) {
    return "binding";
  }
  return /[a-z]/.test(name) ? "variant" : "constant";
}

/** The pattern a match arm's pattern wraps, or null for `_`, and its guard. */
function armPattern(pattern: RustNode): {
  inner: RustNode | null;
  guard: RustNode | null;
} {
  const inner =
    pattern.namedChildren.find((child) => child.fieldName !== "condition") ??
    null;
  return { inner, guard: pattern.childForFieldName("condition") };
}

/** Whether a pattern matches every value of its type, so its test is always true. */
export function matchesAnything(pattern: RustNode): boolean {
  return MATCHES_ANYTHING[pattern.type]?.(pattern) ?? false;
}

const ALWAYS_MATCHES = (): boolean => true;

const MATCHES_ANYTHING: Readonly<
  Record<string, (pattern: RustNode) => boolean>
> = {
  _: ALWAYS_MATCHES,
  remaining_field_pattern: ALWAYS_MATCHES,
  shorthand_field_identifier: ALWAYS_MATCHES,
  ref_pattern: ALWAYS_MATCHES,
  mut_pattern: ALWAYS_MATCHES,
  identifier: (pattern) => nameKindOf(pattern.text) === "binding",
  tuple_pattern: (pattern) => patternPositions(pattern).every(matchesAnything),
  reference_pattern: (pattern) =>
    valuesIn(pattern).every((inner) => matchesAnything(inner)),
  captured_pattern: (pattern) => matchesAnything(requiredValue(pattern, -1)),
  // Asks every child, since `_` is a token and not among the pattern's values.
  or_pattern: (pattern) => pattern.children.some(matchesAnything),
  match_pattern: (pattern) => {
    const { inner, guard } = armPattern(pattern);
    return guard === null && (inner === null || matchesAnything(inner));
  },
};

/** The parts of a pattern each tested on the value inside it at their place. */
function partsOf(pattern: RustNode): RustNode[] {
  if (pattern.type === "struct_pattern") {
    return valuesIn(pattern).flatMap((field) =>
      field.type === "field_pattern"
        ? [field.childForFieldName("pattern") ?? requiredField(field, "name")]
        : [],
    );
  }
  return patternPositions(pattern);
}

/** The tests a value has to pass to match a pattern with parts: its variant, then each part that can fail. */
function conjunctsOf(pattern: RustNode, value: RustValueNode): Derived[] {
  const tests: Derived[] =
    pattern.type === "tuple_pattern"
      ? []
      : [derived("variantIs", pattern, { reads: value })];
  for (const part of partsOf(pattern)) {
    if (!matchesAnything(part)) {
      tests.push(
        derived("test", part, {
          reads: derived("part", part, { reads: value }),
        }),
      );
    }
  }
  return tests;
}

type Test = (pattern: RustNode, value: RustValueNode) => Lowered;

const EQUALS: Test = (pattern, value) => ({
  kind: "operator",
  operator: "==",
  operands: [value, pattern],
});

const EVERY_PART: Test = (pattern, value) =>
  lowerAll(derived("all", pattern, { reads: value }));

const VARIANT_TEST: Test = (pattern, value) => ({
  kind: "operator",
  operator: VARIANT_IS,
  operands: [value, derived("variant", pattern)],
});

/**
 * A name that can fail to match: a variant is tested by name, and anything
 * else is a constant to compare. A path never binds, so a lowercase one is
 * a constant too.
 */
function nameTest(name: string): Test {
  return nameKindOf(name) === "variant" ? VARIANT_TEST : EQUALS;
}

const INNER: Test = (pattern, value) =>
  lowerTest(requiredValue(pattern, -1), value);

const TESTS: Readonly<Record<string, Test>> = {
  identifier: (pattern, value) => nameTest(pattern.text)(pattern, value),
  scoped_identifier: (pattern, value) =>
    nameTest(variantName(pattern))(pattern, value),
  tuple_struct_pattern: EVERY_PART,
  struct_pattern: EVERY_PART,
  tuple_pattern: EVERY_PART,
  reference_pattern: INNER,
  captured_pattern: INNER,
  or_pattern: (pattern, value) =>
    lowerAny(derived("any", pattern, { reads: value })),
  match_pattern: (pattern, value) => {
    const { inner, guard } = armPattern(pattern);
    if (guard === null) {
      return inner === null ? ALWAYS : lowerTest(inner, value);
    }
    return {
      kind: "operator",
      operator: "&&",
      operands: [
        inner === null
          ? derived("always", pattern)
          : derived("test", inner, { reads: value }),
        guard,
      ],
    };
  },
  string_literal: EQUALS,
  raw_string_literal: EQUALS,
  char_literal: EQUALS,
  integer_literal: EQUALS,
  float_literal: EQUALS,
  boolean_literal: EQUALS,
  negative_literal: EQUALS,
};

/** Whether `value` matches `pattern`: true, false, or a value nobody knows. */
export function lowerTest(pattern: RustNode, value: RustValueNode): Lowered {
  if (matchesAnything(pattern)) {
    return ALWAYS;
  }
  return TESTS[pattern.type]?.(pattern, value) ?? UNREAD;
}

/** One of the tests `conjunctsOf` gives. */
function lowerConjunct(test: Derived): Lowered {
  if (test.derived === "variantIs") {
    return lowerVariantIs(test);
  }
  return lowerTest(test.node, readsOf(test));
}

/** `all` from part `index` on: the first test and the rest, or the last test alone. A pattern only reaches here with a test that can fail. */
export function lowerAll(node: Derived): Lowered {
  const tests = conjunctsOf(node.node, readsOf(node));
  const first =
    tests[node.index] ??
    missing(`test at ${node.index} of a ${node.node.type}`);
  if (node.index === tests.length - 1) {
    return lowerConjunct(first);
  }
  return {
    kind: "operator",
    operator: "&&",
    operands: [
      first,
      derived("all", node.node, {
        index: node.index + 1,
        reads: node.reads,
      }),
    ],
  };
}

/** `any` from alternative `index` on. */
export function lowerAny(node: Derived): Lowered {
  const reads = readsOf(node);
  const first = requiredValue(node.node, node.index);
  if (node.index === valuesIn(node.node).length - 1) {
    return lowerTest(first, reads);
  }
  return {
    kind: "operator",
    operator: "||",
    operands: [
      derived("test", first, { reads }),
      derived("any", node.node, { index: node.index + 1, reads }),
    ],
  };
}

/** Whether the value is the variant a pattern with a path is written with. */
export function lowerVariantIs(node: Derived): Lowered {
  return {
    kind: "operator",
    operator: VARIANT_IS,
    operands: [
      readsOf(node),
      derived("variant", requiredField(node.node, "type")),
    ],
  };
}

/** The field a part of a pattern reads off the value the whole pattern matches. */
function partField(part: RustNode): string {
  const parent = part.parent ?? missing(`pattern around a ${part.type}`);
  if (parent.type === "field_pattern") {
    const struct = parent.parent ?? missing("struct pattern around a field");
    return variantField(
      variantName(requiredField(struct, "type")),
      identifierName(requiredField(parent, "name").text),
    );
  }
  const position = String(
    patternPositions(parent).findIndex((one) => one.id === part.id),
  );
  return parent.type === "tuple_pattern"
    ? position
    : variantField(variantName(requiredField(parent, "type")), position);
}

/** The value inside the matched value that a part of its pattern takes apart. */
export function lowerPart(node: Derived): Lowered {
  return {
    kind: "member",
    object: readsOf(node),
    name: partField(node.node),
  };
}

const BIND_INNER = (
  pattern: RustNode,
  value: RustValueNode,
): Declaration<RustValueNode>[] =>
  valuesIn(pattern).flatMap((inner) => bindingsOf(inner, value));

const BINDINGS: Readonly<
  Record<
    string,
    (pattern: RustNode, value: RustValueNode) => Declaration<RustValueNode>[]
  >
> = {
  identifier: (pattern, value) =>
    nameKindOf(pattern.text) === "binding"
      ? [{ name: identifierName(pattern.text), value }]
      : [],
  shorthand_field_identifier: (pattern, value) => [
    { name: identifierName(pattern.text), value },
  ],
  ref_pattern: BIND_INNER,
  mut_pattern: BIND_INNER,
  reference_pattern: BIND_INNER,
  match_pattern: (pattern, value) => {
    const { inner } = armPattern(pattern);
    return inner === null ? [] : bindingsOf(inner, value);
  },
  captured_pattern: BIND_INNER,
  tuple_pattern: (pattern, value) => partBindings(pattern, value),
  tuple_struct_pattern: (pattern, value) => partBindings(pattern, value),
  struct_pattern: (pattern, value) => partBindings(pattern, value),
  // Each alternative binds the same names from a different place, so none of them is known.
  or_pattern: (pattern) =>
    valuesIn(pattern)
      .slice(0, 1)
      .flatMap((first) => bindingsOf(first, derived("unknown", pattern)))
      .map(({ name }) => ({ name, value: null })),
};

function partBindings(
  pattern: RustNode,
  value: RustValueNode,
): Declaration<RustValueNode>[] {
  return partsOf(pattern).flatMap((part) =>
    bindingsOf(part, derived("part", part, { reads: value })),
  );
}

/** The names a pattern binds, each to what it takes from `value`. */
export function bindingsOf(
  pattern: RustNode,
  value: RustValueNode,
): Declaration<RustValueNode>[] {
  return BINDINGS[pattern.type]?.(pattern, value) ?? [];
}
