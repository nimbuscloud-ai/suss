/**
 * The branches of a unit on a Rust handler: one for each response on
 * each path through its body. A `return` or the value at the end sends
 * its value, a `?` sends the error it returns, a function that ends with
 * no value sends an empty response, and a `panic!` sends nothing.
 *
 * A handler is often a closure around an `async` block, and then the
 * block is the function whose paths these are.
 */

import { onlyValueOf } from "../blockSteps.js";
import { peeledValue } from "../facts/keys.js";
import { valuesIn } from "../facts/values.js";
import { bodyReadingIn, rustBodyPaths } from "../paths/bodyPaths.js";
import { returnsValue } from "../paths/lowering.js";
import { NO_NAMES } from "../paths/nameReading.js";
import { bodyOf, firstLineOf, lastLineOf } from "../paths/syntax.js";
import { resultSidesOf } from "./types.js";

import type {
  ConditionInfo,
  RawBranch,
  RawCondition,
  RawTerminal,
} from "@suss/extractor";
import type { RustNode } from "../parser.js";
import type { RustExitPaths, RustRun } from "../paths/bodyPaths.js";
import type { ResponsesSent, StatusesSent } from "./sent.js";
import type { ResultSides } from "./types.js";

type Conditions = readonly ConditionInfo<RustNode>[];

/** One response a path can end with. */
interface Ending {
  readonly statuses: StatusesSent;
  readonly body: RawTerminal["body"];
  /** The expression the response comes from, as a reader sees it. */
  readonly text: string;
  /** What has to be true for the path to end with this response, when the body doesn't test it itself. */
  readonly when?: string;
  /** Set when the handler fails with it, so the status is the one its error is sent with. */
  readonly isError?: true;
}

/** A place where the handler fails, for an error whose status suss couldn't read. */
interface UnreadError {
  readonly text: string;
  readonly location: { start: number; end: number };
  /** The conditions of each path that ends there. */
  readonly paths: readonly (readonly RawCondition[])[];
}

/** The function whose statements run when a handler is called: the `async` block a closure gives, or the handler itself. */
export function runningFunction(fn: RustNode): RustNode {
  const body = fn.type === "closure_expression" ? bodyOf(fn) : null;
  const given = body?.type === "block" ? onlyValueOf(body) : body;
  return given?.type === "async_block" ? given : fn;
}

/** A piece of source on one line, cut short when it is long. */
function shortText(node: RustNode): string {
  const text = node.text.replace(/\s+/g, " ").trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text;
}

const MAX_TEXT = 80;

/** What is inside a written `Ok(x)` or `Err(x)`. */
function insideVariant(value: RustNode): RustNode {
  const [inside] = valuesIn(peeledValue(value).childForFieldName("arguments"));
  return inside ?? value;
}

interface Reading {
  readonly sent: ResponsesSent;
  readonly declared: RustNode | null;
  readonly sides: ResultSides | null;
}

/** The responses a path that ends at an exit can send. */
function endingsAt(
  { exit, outcome }: RustExitPaths,
  { sent, declared, sides }: Reading,
): readonly Ending[] {
  const { value } = exit;
  if (value === null) {
    return [{ statuses: sent.nothing, body: null, text: "()" }];
  }
  const text = shortText(value);
  const failure = (): Ending => ({
    statuses: sent.ofFailure(value, sides?.err ?? null),
    body: null,
    text,
    isError: true,
  });
  if (exit.kind === "try") {
    return [failure()];
  }

  const ending = (given: RustNode, type: RustNode | null): Ending => ({
    statuses: sent.ofValue(given, type),
    body: sent.bodyOf(given, type),
    text,
  });
  if (sides === null) {
    return [ending(value, declared)];
  }

  if (outcome === "succeeds") {
    return [ending(insideVariant(value), sides.ok)];
  }

  if (outcome === "fails") {
    return [{ ...ending(insideVariant(value), sides.err), isError: true }];
  }
  return [
    {
      statuses: sent.ofSuccess(value, sides.ok),
      body: sent.bodyOf(value, sides.ok),
      text,
      when: `${text} succeeds`,
    },
    { ...failure(), when: `${text} fails` },
  ];
}

function rawCondition({
  sourceText,
  polarity,
  source,
}: ConditionInfo<RustNode>): RawCondition {
  return { sourceText, structured: null, polarity, source };
}

const untested = (sourceText: string): RawCondition => ({
  sourceText,
  structured: null,
  polarity: "positive",
  source: "explicit",
});

function terminalOf(
  kind: RawTerminal["kind"],
  location: { start: number; end: number },
  parts: Partial<RawTerminal> = {},
): RawTerminal {
  return {
    kind,
    statusCode: null,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location,
    ...parts,
  };
}

function branchOf(
  terminal: RawTerminal,
  conditions: readonly RawCondition[],
): RawBranch {
  return {
    conditions: [...conditions],
    terminal,
    effects: [],
    location: terminal.location,
    isDefault: conditions.length === 0,
  };
}

/** A branch for each status an ending can have. With several, suss can't tell which one a request gets. */
function branchesFor(
  ending: Ending,
  conditions: readonly RawCondition[],
  location: { start: number; end: number },
): RawBranch[] {
  const { statuses, body, text } = ending;
  const tested = testedBy(ending, conditions);
  if (statuses === null) {
    const statusCode = { type: "dynamic" as const, sourceText: text };
    return [
      branchOf(terminalOf("response", location, { statusCode, body }), tested),
    ];
  }
  const [only] = statuses;
  return statuses.map((value) =>
    branchOf(
      terminalOf("response", location, {
        statusCode: { type: "literal", value },
        body,
        ...(value === only && statuses.length === 1
          ? {}
          : {
              statusDoubt: `\`${text}\` can give ${statuses.join(", ")}, and suss can't tell when it gives which`,
            }),
      }),
      tested,
    ),
  );
}

function testedBy(
  { when }: Ending,
  conditions: readonly RawCondition[],
): RawCondition[] {
  return [...conditions, ...(when === undefined ? [] : [untested(when)])];
}

/**
 * One branch for every error whose status suss couldn't read. A handler
 * that asks a database ten questions has ten of them, and a branch for
 * each would say ten times that the status isn't known.
 */
function unreadErrorsBranch(errors: readonly UnreadError[]): RawBranch[] {
  const [first] = errors;
  if (first === undefined) {
    return [];
  }

  const { text, location, paths } = first;
  const [conditions, ...morePaths] = paths;
  const isOne = errors.length === 1 && morePaths.length === 0;
  const places = [...new Set(errors.map((error) => error.text))];
  const left = places.length - MAX_PLACES_SHOWN;
  const named = places.slice(0, MAX_PLACES_SHOWN).map((one) => `\`${one}\``);
  const shown = `${named.join(", ")}${left > 0 ? ` and ${left} more` : ""}`;
  const fails =
    places.length === 1
      ? `the handler fails at ${text}`
      : `the handler fails at one of ${places.length} places`;
  return [
    branchOf(
      terminalOf("response", location, {
        statusCode: { type: "dynamic", sourceText: text },
        statusDoubt: `suss couldn't read which status the handler sends when it fails at ${shown}`,
      }),
      isOne && conditions !== undefined ? conditions : [untested(fails)],
    ),
  ];
}

const MAX_PLACES_SHOWN = 3;

function isUnreadError({ isError, statuses }: Ending): boolean {
  return isError === true && statuses === null;
}

/** The branches of the unit on `fn`, a function in `file` that a web library calls for a request. */
export function rustResponseBranches(
  fn: RustNode,
  file: string,
  run: RustRun,
  sent: ResponsesSent,
): RawBranch[] {
  const running = runningFunction(fn);
  const paths = rustBodyPaths(running, bodyReadingIn(run, file) ?? NO_NAMES);
  const declared =
    fn.childForFieldName("return_type") ??
    running.childForFieldName("return_type");
  const sides = declared === null ? null : resultSidesOf(declared, run.db);
  const conditionsOf = (each: Conditions): RawCondition[] =>
    each.map(rawCondition);
  const exits = paths.exits.map((at) => {
    const location = {
      start: firstLineOf(at.exit.node),
      end: lastLineOf(at.exit.node),
    };
    const endings =
      at.exit.kind === "panic" ? [] : endingsAt(at, { sent, declared, sides });
    const errors = endings.filter(isUnreadError).map(
      (one): UnreadError => ({
        text: one.text,
        location,
        paths: at.paths.map((path) => testedBy(one, conditionsOf(path))),
      }),
    );
    return { at, location, endings, errors };
  });
  const unread = exits.flatMap(({ errors }) => errors);
  const ending = exits.flatMap(({ at, location, endings, errors }) => {
    if (at.exit.kind === "panic") {
      const terminal = terminalOf("throw", location, {
        exceptionType: "panic",
      });
      return at.paths.map((path) => branchOf(terminal, conditionsOf(path)));
    }

    const read = endings.filter((one) => !isUnreadError(one));
    const isFirstUnread = errors[0] !== undefined && errors[0] === unread[0];
    return [
      ...at.paths.flatMap((path) =>
        read.flatMap((one) => branchesFor(one, conditionsOf(path), location)),
      ),
      ...(isFirstUnread ? unreadErrorsBranch(unread) : []),
    ];
  });
  const line = lastLineOf(running);
  const offTheEnd =
    running.type === "function_item" && returnsValue(running)
      ? []
      : paths.fallthrough.flatMap((path) =>
          branchesFor(
            { statuses: sent.nothing, body: null, text: "()" },
            conditionsOf(path),
            { start: line, end: line },
          ),
        );
  return [...ending, ...offTheEnd];
}
