/**
 * The places a Rust function's own body ends, and whether each one
 * fails. A `return` and a tail expression hand a value back. A `?`
 * returns the failure it was given, so it always fails. A call of
 * `panic!`, `unreachable!`, `todo!` or `unimplemented!` unwinds the
 * stack, which the lowering reads as a throw.
 *
 * Every return succeeds in a function that returns neither a `Result`
 * nor an `Option`. In one that does, or whose return type the facts
 * cannot place, `Err(..)` and `None` fail, `Ok(..)` and `Some(..)`
 * succeed, and any other value is unsettled. The README says how the
 * names are read.
 */

import { selfTypeOf } from "../facts/names.js";
import { ownNodesOfType } from "./syntax.js";

import type { RustNode } from "../parser.js";

export type RustExitKind = "return" | "try" | "panic";

export interface RustExit {
  readonly kind: RustExitKind;
  /** Where the exit is written: a `return`, the tail expression returned, a `?`, or the panicking macro call. */
  readonly node: RustNode;
  /** A return's value, or the operand of a `?`. Null for a bare `return` and for a panic. */
  readonly value: RustNode | null;
}

/** Whether a return hands back a failure: it fails, it does not, or the reading cannot tell. */
export type ReturnOutcome = "succeeds" | "fails" | "unsettled";

/** What a function's declared return type is, as far as failing goes. */
export type ReturnFamily = "result" | "option" | "unit" | "other" | "unknown";

/** A module and a name in it that a name in the source comes from. */
export interface NameOrigin {
  readonly module: string;
  readonly name: string;
}

/** What the exit reader asks the run's name facts. */
export interface NameReading {
  /** The modules and names a name written in the source comes from, through `use` declarations and type aliases. */
  readonly originsOf: (name: RustNode) => readonly NameOrigin[];
  /** Whether a name refers to something the project declares. */
  readonly isDeclared: (name: RustNode) => boolean;
}

/** A reading with no facts behind it: every name is unknown. */
export const NO_NAMES: NameReading = {
  originsOf: () => [],
  isDeclared: () => false,
};

interface Variant {
  readonly outcome: ReturnOutcome;
  /** Whether the variant is written as a call, as `Err(e)` is and `None` is not. */
  readonly called: boolean;
}

const OK: Variant = { outcome: "succeeds", called: true };
const ERR: Variant = { outcome: "fails", called: true };
const SOME: Variant = { outcome: "succeeds", called: true };
const NONE: Variant = { outcome: "fails", called: false };

/** The variants of the standard library's `Result` and `Option`, by the module and name the facts give for them. */
const VARIANTS: Record<string, Variant> = {
  "std::result::Result Ok": OK,
  "std::result::Result Err": ERR,
  "std::option::Option Some": SOME,
  "std::option::Option None": NONE,
  "core::result::Result Ok": OK,
  "core::result::Result Err": ERR,
  "core::option::Option Some": SOME,
  "core::option::Option None": NONE,
};

/** The types whose name says nothing about failing, and that no alias can be. */
const OTHER_TYPES: ReadonlySet<string> = new Set([
  "primitive_type",
  "reference_type",
  "pointer_type",
  "tuple_type",
  "array_type",
  "function_type",
]);

const NAMED_TYPES: ReadonlySet<string> = new Set([
  "type_identifier",
  "scoped_type_identifier",
]);

/** The path a type is written with: `Result` in `Result<T, E>`, and `std::result::Result` in `std::result::Result<T, E>`. */
export function typeNameOf(type: RustNode | null): RustNode | null {
  if (type === null) {
    return null;
  }

  if (type.type === "generic_type") {
    return typeNameOf(type.childForFieldName("type"));
  }
  return NAMED_TYPES.has(type.type) ? type : null;
}

/**
 * The name a return type is read through. `Self` is the type of the impl
 * block around it, so `-> Self` in an impl for `Option<T>` is an
 * `Option`. In a trait only each implementor knows, so it is null there.
 */
export function returnTypeNameOf(type: RustNode | null): RustNode | null {
  const name = typeNameOf(type);
  if (name === null || name.text !== "Self") {
    return name;
  }
  const implemented = selfTypeOf(name);
  return implemented === null || implemented.type === "trait_item"
    ? null
    : typeNameOf(implemented);
}

function lastSegment(name: RustNode): string {
  return name.text.split("::").at(-1)?.trim() ?? "";
}

/** What a declared return type is, read through the name facts so an alias of `Result` is a `Result`. */
export function familyOfType(
  type: RustNode,
  reading: NameReading,
): ReturnFamily {
  if (type.type === "unit_type" || type.type === "never_type") {
    return "unit";
  }

  if (OTHER_TYPES.has(type.type)) {
    return "other";
  }
  const name = returnTypeNameOf(type);
  if (name === null) {
    return "unknown";
  }
  const origins = reading.originsOf(name).map((origin) => origin.name);
  const written = [...origins, lastSegment(name)];
  if (written.includes("Result")) {
    return "result";
  }

  if (written.includes("Option")) {
    return "option";
  }
  return origins.length > 0 || reading.isDeclared(name) ? "other" : "unknown";
}

/**
 * The family of what a function returns. A `fn` with no return type
 * returns `()`. A closure or an `async` block with none returns whatever
 * its body gives, which only the compiler knows.
 */
export function returnFamilyOf(
  fn: RustNode,
  reading: NameReading,
): ReturnFamily {
  const declared = fn.childForFieldName("return_type");
  if (declared === null) {
    return fn.type === "function_item" ? "unit" : "unknown";
  }
  return familyOfType(declared, reading);
}

function peeled(value: RustNode): RustNode {
  const inner =
    value.type === "parenthesized_expression"
      ? value.namedChildren.find((child) => child.type !== "line_comment")
      : undefined;
  return inner === undefined ? value : peeled(inner);
}

/** The outcome a value written as a `Result` or `Option` variant settles, or null for any other value. */
export function variantOutcome(
  value: RustNode,
  reading: NameReading,
): ReturnOutcome | null {
  const written = peeled(value);
  const called = written.type === "call_expression";
  const name = called ? written.childForFieldName("function") : written;
  if (
    name === null ||
    (name.type !== "identifier" && name.type !== "scoped_identifier")
  ) {
    return null;
  }

  for (const origin of reading.originsOf(name)) {
    const variant = VARIANTS[`${origin.module} ${origin.name}`];
    if (variant !== undefined && variant.called === called) {
      return variant.outcome;
    }
  }
  return null;
}

const CALLS: ReadonlySet<string> = new Set(["call_expression"]);

const UNWRAPS: ReadonlySet<string> = new Set(["unwrap", "expect"]);

/**
 * The `.unwrap()` and `.expect(..)` calls in `fn`'s own body. Each one
 * panics when its value failed, but nearly every one is written where
 * the author knows it cannot, so the lowering does not branch on them.
 */
export function unwrapsIn(fn: RustNode): RustNode[] {
  return ownNodesOfType(fn, CALLS).filter((call) => {
    const callee = call.childForFieldName("function");
    return (
      callee?.type === "field_expression" &&
      UNWRAPS.has(callee.childForFieldName("field")?.text ?? "")
    );
  });
}

/** Whether an exit fails. Null for a panic, which is a throw rather than a return. */
export function exitOutcome(
  exit: RustExit,
  family: ReturnFamily,
  reading: NameReading,
): ReturnOutcome | null {
  if (exit.kind === "panic") {
    return null;
  }

  if (exit.kind === "try") {
    return "fails";
  }

  // A function that returns neither a `Result` nor an `Option` cannot
  // return their variants, whatever a variant's name was read as.
  if (exit.value === null || family === "unit" || family === "other") {
    return "succeeds";
  }
  return variantOutcome(exit.value, reading) ?? "unsettled";
}
