/**
 * The status and the body a web library sends for a value a Rust handler
 * returns, or for the error a `?` returns early.
 *
 * The value engine reads the value first, through helpers, names and the
 * arms of a `match`. A value of the project's own type goes through the
 * `into_response` its impl writes, with `self` as the value. When the
 * value says nothing, its declared type can: a `Json<Order>` is a 200
 * whatever it was built from.
 *
 * A status is left unread when neither says, and when all that is known
 * about an error is that its type has several.
 */

import { spanOfKey } from "@suss/resolution";
import { hole } from "@suss/values";

import { factSourceOf } from "../factSource.js";
import { peeledValue, valueKeyOf } from "../facts/keys.js";
import { isWrappingVariant, valuesIn } from "../facts/values.js";
import {
  calledDefinition,
  evaluatedValue,
  functionValueOf,
  valueOfApplying,
  writtenNodeOf,
} from "../values/evaluator.js";
import { isDerived } from "../values/nodes.js";
import {
  insideVariant,
  responseOf,
  statusesOf,
  variantsOfValue,
} from "../values/responses.js";
import {
  constructorsOf,
  importedPathsOf,
  projectConversions,
} from "./conversions.js";
import {
  isText,
  libraryTypeOf,
  resultSidesOf,
  sentInside,
  sentPartOf,
  statusOfType,
} from "./types.js";

import type { Database } from "@suss/datalog";
import type { RawTerminal } from "@suss/extractor";
import type { Value } from "@suss/values";
import type { RustNode } from "../parser.js";
import type { ResponseMaker, RustResponseWords } from "../values/responses.js";
import type { ProjectConversions } from "./conversions.js";

export type StatusesSent = readonly number[] | null;

/** How many times one value is turned into another before its status is left unread. */
const MAX_CONVERSIONS = 6;

const UNKNOWN = hole("value");

/** The methods of a `Result` or an `Option` whose argument gives the error side. */
const ERROR_SIDES: ReadonlySet<string> = new Set([
  "map_err",
  "ok_or",
  "ok_or_else",
]);

const SIDES = [
  ["Ok", "ok"],
  ["Err", "err"],
] as const;

export class ResponsesSent {
  private readonly conversions: ProjectConversions;

  constructor(
    private readonly db: Database,
    private readonly words: RustResponseWords,
  ) {
    this.conversions = projectConversions(db, words);
  }

  /** The statuses an expression is sent with, when `type` is its declared type or null. */
  ofValue(node: RustNode, type: RustNode | null): StatusesSent {
    return this.statuses(evaluatedValue(node, this.db), type);
  }

  /** The status of a handler that gives nothing. */
  get nothing(): StatusesSent {
    return [this.words.unstated];
  }

  /** The statuses of what is inside a `Result` when it succeeds, whose success type is `type`. */
  ofSuccess(operand: RustNode, type: RustNode | null): StatusesSent {
    const value = evaluatedValue(operand, this.db);
    return this.statuses(insideVariant(value, "Ok"), type);
  }

  /** The statuses of the error a `?` on `operand` returns from a function whose error type is `target`. */
  ofFailure(operand: RustNode, target: RustNode | null): StatusesSent {
    const { value, type } = this.errorOf(peeledValue(operand));
    const item = target === null ? null : this.itemOf(target);
    if (item === null || this.isOneOf(value, item)) {
      return this.statuses(value, target);
    }
    const source = type === null ? null : this.itemOf(type);
    if (source !== null && this.isSameItem(source, item)) {
      return this.statuses(value, target);
    }
    const made = type === null ? null : this.conversions.fromError(item, type);
    return this.statuses(
      made === null ? UNKNOWN : valueOfApplying(made, value, this.db),
      target,
    );
  }

  /** The body of a response a handler returns, or null when nothing says what is sent. */
  bodyOf(node: RustNode, type: RustNode | null): RawTerminal["body"] {
    return (
      this.writtenBody(this.sentPart(node)) ??
      (type === null ? null : this.bodyOfType(type))
    );
  }

  /** The type a value is declared as when a call of a project function gives it. */
  private declaredFor(node: RustNode): RustNode | null {
    const bare = peeledValue(node);
    const called =
      bare.type === "call_expression" ? calledDefinition(bare, this.db) : null;
    return called?.type === "function_item"
      ? called.childForFieldName("return_type")
      : null;
  }

  private statuses(
    value: Value,
    type: RustNode | null,
    hops = 0,
  ): StatusesSent {
    const stated = statusesOf(responseOf(value, this.words.unstated));
    if (stated !== null || hops >= MAX_CONVERSIONS) {
      return stated;
    }
    const variants = variantsOfValue(value);
    if (variants?.some((name) => name === "Ok" || name === "Err") === true) {
      return this.eitherSide(value, variants, type, hops);
    }
    const declared = type === null ? null : this.itemOf(type);
    const item =
      declared ??
      (variants === null ? null : this.conversions.typeWith(variants));
    return item === null
      ? this.ofType(type)
      : this.converted(value, item, hops);
  }

  private eitherSide(
    value: Value,
    variants: readonly string[],
    type: RustNode | null,
    hops: number,
  ): StatusesSent {
    const sides = type === null ? null : resultSidesOf(type, this.db);
    const each = SIDES.filter(([name]) => variants.includes(name)).map(
      ([name, side]) =>
        this.statuses(insideVariant(value, name), sides?.[side] ?? null, hops),
    );
    return each.includes(null)
      ? null
      : [...new Set(each.flatMap((one) => one ?? []))];
  }

  /**
   * What the project's own `into_response` sends for a value of its type.
   * When nothing says which of the type's values it is, only a type that
   * sends one status for all of them has an answer.
   */
  private converted(value: Value, item: RustNode, hops: number): StatusesSent {
    const convert = this.conversions.toResponse(item);
    if (convert === null) {
      return null;
    }
    const sent = this.statuses(
      valueOfApplying(convert, value, this.db),
      convert.childForFieldName("return_type"),
      hops + 1,
    );
    return this.isOneOf(value, item) || sent?.length === 1 ? sent : null;
  }

  private ofType(type: RustNode | null): StatusesSent {
    const status =
      type === null ? null : statusOfType(type, this.words, this.db);
    return status === null ? null : [status];
  }

  private itemOf(type: RustNode): RustNode | null {
    return factSourceOf(this.db).itemOfType(type);
  }

  private isSameItem(one: RustNode, other: RustNode): boolean {
    return one.id === other.id && one.tree === other.tree;
  }

  /** Whether a value says which of a type's variants it is. */
  private isOneOf(value: Value, item: RustNode): boolean {
    const variants = variantsOfValue(value);
    const own = constructorsOf(item);
    return variants?.every((name) => own.has(name)) === true;
  }

  /** The error inside a failed value, with the type it is declared as when a project function says. */
  private errorOf(operand: RustNode): {
    value: Value;
    type: RustNode | null;
  } {
    const callee = operand.childForFieldName("function");
    const method =
      callee?.type === "field_expression"
        ? (callee.childForFieldName("field")?.text ?? "")
        : "";
    const [given] = valuesIn(operand.childForFieldName("arguments"));
    if (ERROR_SIDES.has(method) && given !== undefined) {
      return { value: this.errorGiven(method, given), type: null };
    }
    const declared = this.declaredFor(operand);
    return {
      value: insideVariant(evaluatedValue(operand, this.db), "Err"),
      type:
        declared === null
          ? null
          : (resultSidesOf(declared, this.db)?.err ?? null),
    };
  }

  /** What `.map_err(f)`, `.ok_or(e)` or `.ok_or_else(f)` gives as the error. */
  private errorGiven(method: string, given: RustNode): Value {
    if (method === "ok_or") {
      return evaluatedValue(given, this.db);
    }
    const fn =
      given.type === "closure_expression"
        ? given
        : functionValueOf(given, this.db);
    return fn === null ? UNKNOWN : valueOfApplying(fn, UNKNOWN, this.db);
  }

  /** The part of a returned expression that is sent: `Json(x)` in `Ok((StatusCode::CREATED, Json(x)).into_response())`. */
  private sentPart(node: RustNode, hops = 0): RustNode {
    const bare = peeledValue(node);
    if (bare.type === "tuple_expression") {
      const last = valuesIn(bare).at(-1);
      return last === undefined ? bare : this.sentPart(last, hops);
    }
    const callee = bare.childForFieldName("function");
    if (bare.type === "call_expression" && callee !== null) {
      const [inside] = valuesIn(bare.childForFieldName("arguments"));
      if (isWrappingVariant(peeledValue(callee)) && inside !== undefined) {
        return this.sentPart(inside, hops);
      }
      const receiver = callee.childForFieldName("value");
      return callee.type === "field_expression" &&
        callee.childForFieldName("field")?.text ===
          this.words.converts.method &&
        receiver !== null
        ? this.sentPart(receiver, hops)
        : bare;
    }
    const written =
      bare.type === "identifier" && hops < MAX_CONVERSIONS
        ? writtenNodeOf(bare, this.db)
        : null;
    return written === null || isDerived(written)
      ? bare
      : this.sentPart(written, hops + 1);
  }

  /** The body of `Json(order)` or of a string, as the source writes it. */
  private writtenBody(sent: RustNode): RawTerminal["body"] {
    const source = factSourceOf(this.db);
    const callee = sent.childForFieldName("function");
    const maker =
      sent.type === "call_expression" && callee !== null
        ? this.makerCalled(peeledValue(callee))
        : null;
    const body = maker?.body;
    if (body?.as === "text") {
      return { typeText: null, shape: { type: "text" } };
    }
    const argument =
      body === undefined
        ? undefined
        : valuesIn(sent.childForFieldName("arguments"))[body.at];
    if (argument !== undefined) {
      const key = source.keyOf(argument);
      const file = key === null ? undefined : spanOfKey(key)?.file;
      const shape =
        file === undefined
          ? null
          : (source.typeShapeOf?.(valueKeyOf(file, argument)) ?? null);
      return shape === null ? null : { typeText: null, shape };
    }
    return evaluatedValue(sent, this.db).kind === "string"
      ? { typeText: null, shape: { type: "text" } }
      : null;
  }

  /** The library function or tuple struct a callee is, when the pack says what it sends. */
  private makerCalled(callee: RustNode): ResponseMaker | null {
    const paths = importedPathsOf(callee, this.db);
    return (
      [...this.words.types, ...this.words.makers].find((one) =>
        one.paths.some((path) => paths.includes(path)),
      ) ?? null
    );
  }

  /** The body every value of a type is sent as, such as an `Order` as JSON for `Json<Order>`. */
  private bodyOfType(type: RustNode): RawTerminal["body"] {
    const sides = resultSidesOf(type, this.db);
    const sent = sentPartOf(sides === null ? type : (sides.ok ?? type));
    if (isText(sent)) {
      return { typeText: sent.text, shape: { type: "text" } };
    }
    const library = libraryTypeOf(sent, this.words, this.db);
    const inside = library === null ? null : sentInside(sent, library);
    if (library?.body?.as === "text") {
      return { typeText: sent.text, shape: { type: "text" } };
    }
    return inside === null
      ? null
      : {
          typeText: inside.text,
          shape: factSourceOf(this.db).jsonShapeOf(inside),
        };
  }
}
