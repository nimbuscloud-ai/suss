/**
 * Writes a condition, or a value in one, as one line of text.
 *
 * `suss inspect`, a drafted intent doc and the text of a finding all
 * print conditions this way, so a reader can search for one of them in
 * another. The text is for people, and changes between releases.
 */

import { type DispatchTable, dispatchByType } from "@suss/ir-core";

import type { Derivation, Predicate, ValueRef } from "./index.js";

/**
 * Source text copied from the program, such as an opaque predicate or a
 * call that spans several lines, with every run of whitespace as one
 * space.
 */
export function onOneLine(sourceText: string): string {
  return sourceText.replace(/\s+/g, " ").trim();
}

/** `x != null` for a check that matches either empty value, `x !== undefined` for a strict one. */
function formatNullCheck(p: Extract<Predicate, { type: "nullCheck" }>): string {
  const equals = p.strictly === undefined ? "=" : "==";
  return `${formatRef(p.subject)} ${p.negated ? "!" : "="}${equals} ${p.strictly ?? "null"}`;
}

const CONDITION_FORMATTERS: DispatchTable<Predicate, string> = {
  comparison: (p) =>
    `${formatRef(p.left)} ${formatOp(p.op)} ${formatRef(p.right)}`,
  truthinessCheck: (p) =>
    p.negated ? `!${formatRef(p.subject)}` : formatRef(p.subject),
  nullCheck: formatNullCheck,
  typeCheck: (p) => `typeof ${formatRef(p.subject)} === "${p.expectedType}"`,
  negation: (p) => {
    // Print `!(!x)` as `x`, and fold the negation into a check that
    // already has a negated form.
    if (p.operand.type === "negation") {
      return formatCondition(p.operand.operand);
    }
    if (p.operand.type === "truthinessCheck") {
      return formatCondition({ ...p.operand, negated: !p.operand.negated });
    }
    if (p.operand.type === "nullCheck") {
      return formatCondition({ ...p.operand, negated: !p.operand.negated });
    }
    return `!(${formatCondition(p.operand)})`;
  },
  compound: (p) =>
    p.operands
      .map((o) => formatCondition(o))
      .join(p.op === "and" ? " && " : " || "),
  call: (p) => `${p.callee}(${p.args.map(formatRef).join(", ")})`,
  propertyExists: (p) =>
    `${p.negated ? "!" : ""}${formatRef(p.subject)}.has("${p.property}")`,
  opaque: (p) => onOneLine(p.sourceText),
};

/** A condition as `suss inspect` prints it. */
export function formatCondition(p: Predicate): string {
  return dispatchByType(CONDITION_FORMATTERS, p);
}

/** Conditions that all have to be true, as one condition. */
export function formatConditions(conditions: readonly Predicate[]): string {
  const [only] = conditions;
  return conditions.length === 1 && only !== undefined
    ? formatCondition(only)
    : conditions.map(asOperand).join(" && ");
}

/** An `or` gets parentheses, since `&&` would otherwise take only its last part. */
function asOperand(p: Predicate): string {
  const text = formatCondition(p);
  return p.type === "compound" && p.op === "or" ? `(${text})` : text;
}

function formatOp(op: string): string {
  const ops: Record<string, string> = {
    eq: "===",
    neq: "!==",
    gt: ">",
    gte: ">=",
    lt: "<",
    lte: "<=",
  };
  return ops[op] ?? op;
}

const REF_FORMATTERS: DispatchTable<ValueRef, string> = {
  literal: (v) => JSON.stringify(v.value),
  input: (v) =>
    v.path.length > 0 ? `${v.inputRef}.${v.path.join(".")}` : v.inputRef,
  dependency: (v) => {
    const name = onOneLine(v.name);
    return v.accessChain.length > 0
      ? `${name}().${v.accessChain.join(".")}`
      : `${name}()`;
  },
  derived: (v) => {
    const deriv = formatDerivation(v.derivation);
    // An index prints as `foo[0]`, so it gets no dot in front.
    const sep = v.derivation.type === "indexAccess" ? "" : ".";
    return `${formatRef(v.from)}${sep}${deriv}`;
  },
  state: (v) => `state.${v.name}`,
  unresolved: (v) => onOneLine(v.sourceText),
};

/** A value as `suss inspect` prints it. */
export function formatRef(v: ValueRef): string {
  return dispatchByType(REF_FORMATTERS, v);
}

const DERIVATION_FORMATTERS: DispatchTable<Derivation, string> = {
  propertyAccess: (d) => d.property,
  indexAccess: (d) => `[${d.index}]`,
  destructured: (d) => d.field,
  methodCall: (d) => `${d.method}()`,
  awaited: () => "await",
};

function formatDerivation(d: Derivation): string {
  return dispatchByType(DERIVATION_FORMATTERS, d);
}
