// extract.ts: status-code and body extraction helpers used by every
// terminal matcher. Each matcher constructs an ExtractionContext from
// the source material it has (returned object, throw call args, method
// chain) and asks extractStatusCode / extractBody to produce the
// terminal's status / body fields.

import {
  type CallExpression,
  type Expression,
  Node,
  type ObjectLiteralExpression,
} from "ts-morph";

import { settledConstantOf } from "@suss/values";

import { libraryConstantOf } from "../discovery/resolveValue.js";
import { passedFor } from "../helperArguments.js";
import { extractShape, extractShapeWithArguments } from "../shapes/shapes.js";
import { encodedIn } from "../values/encoded.js";
import { evaluatedValue } from "../values/evaluator.js";
import { propertyNameOf, propertyWrittenAs } from "../walk/propertyName.js";
import { peelSyntax } from "../walk/unwrap.js";
import { statusFromError } from "./errorStatus.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type {
  LibraryStatusConstants,
  RawTerminal,
  TerminalExtraction,
  TerminalPattern,
} from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";
import type { Substitutions } from "../helperArguments.js";
import type { ErrorParameter } from "./errorStatus.js";
import type { FoundTerminal } from "./shared.js";

/** Unwrap `expr as const` / `expr as Type` to the inner expression. */
export function unwrapAs(node: Expression): Expression {
  return peelSyntax(node) as Expression;
}

/**
 * Peel a `JSON.stringify(x)` call down to `x`. A Lambda handler
 * serializes its payload into the `body` string, so the shape worth
 * comparing across the boundary is the argument, not the string.
 * Returns the node unchanged when it is anything else.
 */
export function unwrapJsonStringify(node: Expression): Expression {
  const encoded = encodedIn(node);
  return encoded?.codec === "json" ? (encoded.value as Expression) : node;
}

// ---------------------------------------------------------------------------
// Extraction context
//
// All three matcher types feed extractStatusCode / extractBody, but each
// supplies a different subset of source material. A single context object
// keeps call sites self-documenting (see docs/style.md: 4+ params → object).
// ---------------------------------------------------------------------------

export interface ExtractionContext {
  extraction: TerminalExtraction;
  /** Object literal: supplied by returnShape. */
  returnedObj?: ObjectLiteralExpression;
  /** Filled in by throwExpression / functionCall, never by the caller. */
  throwCallArgs?: Expression[];
  /** Method-chain calls (innermost → outermost): supplied by parameterMethodCall. */
  calls?: CallExpression[];
  /** The value assigned: supplied by parameterPropertyWrite. */
  assigned?: Expression;
  /** Text of the thrown constructor: supplied by throwExpression only. */
  exceptionType?: string;
  /**
   * Parameter name to call argument, when `returnedObj` came from a
   * helper rather than from the return site. `return json(200, payload)`
   * against `json(statusCode, body)` binds `statusCode` to `200`, so the
   * same property extraction reads the caller's values.
   */
  substitutions?: Substitutions;
  /**
   * The store the evaluator reads names through. Status extraction uses
   * it so a named constant resolves to its number, through however many
   * bindings and files it was passed along, instead of falling out as
   * dynamic (#123).
   */
  resolution?: ResolutionStore;
  /** In an error handler, the parameter the framework hands the error in. */
  errorParameter?: ErrorParameter;
}

/**
 * The expression a property's value stands for. Identical to the value
 * itself, except inside a resolved helper, where an identifier naming
 * one of its parameters stands for whatever the caller passed.
 */
export function substituted(
  value: Expression,
  ctx: Pick<ExtractionContext, "substitutions">,
): Expression {
  return passedFor(value, ctx.substitutions) ?? value;
}

function withoutSubstitutions(ctx: ExtractionContext): ExtractionContext {
  return {
    extraction: ctx.extraction,
    ...(ctx.resolution === undefined ? {} : { resolution: ctx.resolution }),
  };
}

/**
 * The shape of an expression, reading a helper's parameters as the
 * arguments this caller passed. `{ error: payload }` inside a helper is
 * `{ error: "boom" }` when the caller passed "boom", at any depth.
 */
function shapeOf(node: Expression, ctx: ExtractionContext): TypeShape | null {
  return ctx.substitutions === undefined
    ? extractShape(node)
    : extractShapeWithArguments(node, ctx.substitutions);
}

// ---------------------------------------------------------------------------
// Status-code extraction
// ---------------------------------------------------------------------------

export function extractStatusCode(
  ctx: ExtractionContext,
): RawTerminal["statusCode"] {
  const result = extractStatusCodeFromRule(ctx);
  if (result !== null) {
    return result;
  }
  return declaredStatusCode(ctx.extraction);
}

/**
 * Which status set earlier on its path the terminal sends in place of
 * its default, when its pattern says it sends one and it writes none
 * itself.
 */
export function writtenStatusSent(
  pattern: Pick<TerminalPattern, "statusFrom">,
  ctx: ExtractionContext,
): Pick<FoundTerminal, "sendsWrittenStatus"> {
  if (
    ctx.extraction.sendsWrittenStatus !== true ||
    extractStatusCodeFromRule(ctx) !== null
  ) {
    return {};
  }
  return { sendsWrittenStatus: keptWrite(pattern) };
}

/** Which of the statuses a path writes the library sends, when it writes more than one. */
export function keptWrite(
  pattern: Pick<TerminalPattern, "statusFrom">,
): "first" | "last" {
  return pattern.statusFrom?.earlier.keeps ?? "last";
}

/**
 * The status a pack declares for a terminal that spells none of its
 * own, as Express does for `res.json()` and Nest does for a handler
 * that returns nothing. A pack whose terminal is `kind: "return"`
 * declares no default, and this comes back null for it.
 */
export function declaredStatusCode(
  extraction: TerminalExtraction,
): RawTerminal["statusCode"] {
  if (extraction.unreadSend !== undefined) {
    return { type: "dynamic", sourceText: extraction.unreadSend.statusText };
  }
  if (extraction.unreadStatus !== undefined) {
    return { type: "dynamic", sourceText: extraction.unreadStatus };
  }
  return extraction.defaultStatusCode !== undefined
    ? { type: "literal", value: extraction.defaultStatusCode }
    : null;
}

/** The mark on a terminal whose response code suss didn't read sends. */
export function unreadSendMark(
  extraction: TerminalExtraction,
): Pick<RawTerminal, "unreadSend"> {
  return extraction.unreadSend === undefined ? {} : { unreadSend: true };
}

/**
 * Resolve a constructor's text (e.g. `HttpError.NotFound`) against a pack
 * codes map, trying the full text first and falling back to the last
 * dot-segment so bare `NotFound` also resolves. Returns null on no match
 * rather than guessing.
 */
function matchConstructorCode(
  ctorText: string,
  codes: Record<string, number>,
): RawTerminal["statusCode"] {
  const value = entryForClass(ctorText, codes);
  return value === undefined ? null : { type: "literal", value };
}

function entryForClass(
  ctorText: string,
  table: Readonly<Record<string, number>>,
): number | undefined {
  return table[ctorText] ?? table[ctorText.split(".").pop() ?? ctorText];
}

/**
 * The status a written value comes to. A value the evaluator settles to
 * one number is the status, whether it was written out or reached
 * through a chain of names, and anything else is reported as source
 * text, so a reader can see where the value comes from. In an error
 * handler, a field of the error is whatever the thrown error set.
 */
export function statusWrittenAs(
  value: Expression,
  ctx: Pick<ExtractionContext, "resolution" | "errorParameter">,
): RawTerminal["statusCode"] {
  const fromError =
    ctx.errorParameter === undefined
      ? null
      : statusFromError(value, ctx.errorParameter, ctx.resolution);
  if (fromError !== null) {
    return {
      type: "dynamic",
      sourceText: unwrapAs(value).getText(),
      fromError,
    };
  }
  const status = settledConstantOf(evaluatedValue(value, ctx.resolution));
  if (typeof status === "number") {
    return { type: "literal", value: status };
  }
  return { type: "dynamic", sourceText: unwrapAs(value).getText() };
}

/** The status an error is made with, written out or as one of the library's own constants. */
function statusGivenTo(
  value: Expression,
  ctx: ExtractionContext,
  constants: readonly LibraryStatusConstants[] = [],
): RawTerminal["statusCode"] {
  const written = statusWrittenAs(value, ctx);
  if (written?.type === "literal") {
    return written;
  }
  const constant = constants
    .map((one) => libraryConstantOf(value, one, ctx.resolution))
    .find((status) => status !== null);
  return constant === undefined
    ? written
    : { type: "literal", value: constant };
}

/** The status under a named property of an object literal. */
function statusFromProperty(
  obj: ObjectLiteralExpression,
  name: string,
  ctx: ExtractionContext,
): RawTerminal["statusCode"] {
  const prop = propertyWrittenAs(obj, name);
  if (prop === undefined) {
    return null;
  }
  // `{ status }` refers to a variable with the status in it. Reporting
  // the pack default instead would put a number on the summary that the
  // handler never sends, so it stays dynamic unless a caller passed it.
  if (Node.isShorthandPropertyAssignment(prop)) {
    const passed = passedFor(prop, ctx.substitutions);
    return passed === undefined
      ? { type: "dynamic", sourceText: prop.getName() }
      : statusWrittenAs(passed, ctx);
  }
  if (!Node.isPropertyAssignment(prop)) {
    return null;
  }
  const value = prop.getInitializer();
  if (value === undefined) {
    return null;
  }
  return statusWrittenAs(substituted(value, ctx), ctx);
}

function extractStatusCodeFromRule(
  ctx: ExtractionContext,
): RawTerminal["statusCode"] {
  const sc = ctx.extraction.statusCode;
  if (sc === undefined) {
    return null;
  }

  if (sc.from === "constructor") {
    // The map says which classes imply a status. A class that is not in
    // it gives null, whatever its arguments are.
    if (ctx.exceptionType === undefined) {
      return null;
    }
    const position = entryForClass(ctx.exceptionType, sc.statusArgument ?? {});
    const given =
      position === undefined ? undefined : ctx.throwCallArgs?.[position];
    if (given !== undefined) {
      return statusGivenTo(substituted(given, ctx), ctx, sc.statusConstants);
    }
    const mapped = matchConstructorCode(ctx.exceptionType, sc.codes);
    if (mapped === null) {
      return null;
    }

    // A status literal in first position beats the class default:
    // `new HTTPException(404)` is a 404.
    const first = ctx.throwCallArgs?.[0];
    if (first !== undefined && Node.isNumericLiteral(first)) {
      const value = first.getLiteralValue();
      if (value >= 100 && value <= 599) {
        return { type: "literal", value };
      }
    }
    return mapped;
  }

  if (sc.from === "argumentConstructor") {
    // Wrapper pattern: `throw wrap(new NotFound(...))`. The arg at the
    // configured position implies the status through its class name. Only
    // throwCallArgs is relevant: this source doesn't make sense for
    // parameterMethodCall terminals (no thrown-value wrapping there).
    if (ctx.throwCallArgs === undefined) {
      return null;
    }
    const arg = ctx.throwCallArgs[sc.position];
    if (arg === undefined || !Node.isNewExpression(arg)) {
      return null;
    }
    const ctorText = arg.getExpression().getText();
    return matchConstructorCode(ctorText, sc.codes);
  }

  if (sc.from === "argumentProperty") {
    // `NextResponse.json(body, { status: 404 })`. The init object is an
    // argument, so a call whose arguments this context does not have
    // gives nothing to read.
    const args = ctx.throwCallArgs ?? ctx.calls?.[0]?.getArguments();
    const arg = args?.[sc.position] as Expression | undefined;
    const init = arg === undefined ? undefined : substituted(arg, ctx);
    if (init === undefined || !Node.isObjectLiteralExpression(init)) {
      return null;
    }
    // The caller wrote this init object, so its variables are the caller's.
    return statusFromProperty(
      init,
      sc.name,
      init === arg ? ctx : withoutSubstitutions(ctx),
    );
  }

  if (sc.from === "property") {
    if (ctx.returnedObj === undefined) {
      return null;
    }

    for (const prop of ctx.returnedObj.getProperties()) {
      if (!Node.isPropertyAssignment(prop)) {
        if (Node.isShorthandPropertyAssignment(prop)) {
          if (prop.getName() === sc.name) {
            // `{ statusCode }` inside a helper refers to one of its
            // parameters, so the caller's argument is the status.
            const resolved = passedFor(prop, ctx.substitutions);
            if (resolved !== undefined) {
              return statusWrittenAs(resolved, ctx);
            }
            return { type: "dynamic", sourceText: prop.getName() };
          }
        }
        continue;
      }

      if (propertyNameOf(prop) !== sc.name) {
        continue;
      }

      const raw = prop.getInitializer();
      if (raw === undefined) {
        return null;
      }

      return statusWrittenAs(substituted(raw, ctx), ctx);
    }

    return null;
  }

  // from: "argument"
  const pos = sc.position;
  const minArgs = sc.minArgs;

  if (ctx.calls !== undefined) {
    // parameterMethodCall: statusCode comes from innermost call (calls[0])
    const innerCall = ctx.calls[0];
    const args = innerCall.getArguments();
    // minArgs guard: skip extraction when arg at `position` is ambiguous in
    // short-form overloads (e.g. res.redirect(url) vs res.redirect(301, url))
    if (minArgs !== undefined && args.length < minArgs) {
      return null;
    }
    const rawArg = args[pos] as Expression | undefined;
    if (rawArg === undefined) {
      return null;
    }

    return statusWrittenAs(substituted(rawArg, ctx), ctx);
  }

  if (ctx.throwCallArgs !== undefined) {
    // minArgs guard (see above)
    if (minArgs !== undefined && ctx.throwCallArgs.length < minArgs) {
      return null;
    }
    const rawArg = ctx.throwCallArgs[pos] as Expression | undefined;
    if (rawArg === undefined) {
      return null;
    }

    return statusWrittenAs(substituted(rawArg, ctx), ctx);
  }

  return null;
}

// ---------------------------------------------------------------------------
// Body extraction
// ---------------------------------------------------------------------------

export function extractBody(ctx: ExtractionContext): RawTerminal["body"] {
  const b = ctx.extraction.body;
  if (b === undefined) {
    return null;
  }

  if (b.from === "assigned") {
    return ctx.assigned === undefined ? null : argumentBody(ctx.assigned, ctx);
  }

  if (b.from === "property") {
    if (ctx.returnedObj === undefined) {
      return null;
    }

    for (const prop of ctx.returnedObj.getProperties()) {
      if (!Node.isPropertyAssignment(prop)) {
        if (Node.isShorthandPropertyAssignment(prop)) {
          if (prop.getName() === b.name) {
            // `{ body }` inside a helper refers to one of its parameters, so
            // the caller's argument is the payload.
            const resolved = passedFor(prop, ctx.substitutions);
            if (resolved !== undefined) {
              const target =
                b.unwrapJsonStringify === true
                  ? unwrapJsonStringify(resolved)
                  : resolved;
              return {
                typeText: target.getText(),
                shape: shapeOf(target, ctx),
              };
            }
            return { typeText: prop.getName(), shape: null };
          }
        }
        continue;
      }

      if (propertyNameOf(prop) !== b.name) {
        continue;
      }

      const val = prop.getInitializer();
      if (val === undefined) {
        return null;
      }

      // Unwrap the serialization first: the payload the caller passed is
      // what pairs with a declared body, not the string the helper wraps
      // it in.
      const target =
        b.unwrapJsonStringify === true ? unwrapJsonStringify(val) : val;
      return { typeText: target.getText(), shape: shapeOf(target, ctx) };
    }

    return null;
  }

  // from: "argument"
  const pos = b.position;
  const minArgs = b.minArgs;

  if (ctx.calls !== undefined) {
    // parameterMethodCall: body comes from outermost call (calls[N-1])
    const outerCall = ctx.calls[ctx.calls.length - 1];
    const args = outerCall.getArguments();
    // minArgs guard: skip when overload makes this position ambiguous
    if (minArgs !== undefined && args.length < minArgs) {
      return null;
    }
    const arg = args[pos] as Expression | undefined;
    if (arg === undefined) {
      return null;
    }

    return argumentBody(arg, ctx);
  }

  if (ctx.throwCallArgs !== undefined) {
    // minArgs guard (see above)
    if (minArgs !== undefined && ctx.throwCallArgs.length < minArgs) {
      return null;
    }
    const arg = ctx.throwCallArgs[pos] as Expression | undefined;
    if (arg === undefined) {
      return null;
    }

    return argumentBody(arg, ctx);
  }

  return null;
}

/**
 * The body written as an argument. Inside a helper, a parameter passed
 * there is the caller's value, and the caller's value is read as the
 * caller wrote it.
 */
function argumentBody(
  arg: Expression,
  ctx: ExtractionContext,
): RawTerminal["body"] {
  const written = substituted(arg, ctx);
  return {
    typeText: written.getText(),
    shape: written === arg ? shapeOf(arg, ctx) : extractShape(written),
  };
}
