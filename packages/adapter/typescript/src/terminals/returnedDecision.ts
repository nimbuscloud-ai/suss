/**
 * returnedDecision.ts: a return whose value decides whether the request
 * goes on, as in a NestJS guard's `return user?.role === "admin"`.
 *
 * NestJS runs the route's handler for a true value and sends a 403 for any
 * other. So the return becomes two terminals, each with the returned value
 * as its condition, or one when the value always comes out the same way.
 * Nothing declares this terminal in a pack. The adapter builds it from
 * `WrapperFunctionShape.returnDecides`.
 */

import { type Expression, Node } from "ts-morph";

import { refusalRaised } from "@suss/extractor";

import { endLineOf, startLineOf } from "../lines.js";
import { parseConditionExpression } from "../predicates.js";
import { truthsOf } from "../values/truths.js";
import { peelValue } from "../walk/unwrap.js";

import type {
  RawCondition,
  RawTerminal,
  TerminalPattern,
} from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { FoundTerminal } from "./shared.js";

type DecisionMatch = Extract<
  TerminalPattern["match"],
  { type: "returnedDecision" }
>;

/** What a reader calls the thing the request goes on to. */
const GOES_ON_TO = "the route";

export function tryMatchReturnedDecision(
  node: Node,
  func: FunctionRoot,
  match: DecisionMatch,
  resolution: ResolutionStore | undefined,
): FoundTerminal[] {
  const returned = returnedAt(node, func);
  if (returned === null || resolution === undefined) {
    return [];
  }

  const { value, source } = returned;
  const truths = truthsOf(value, func, resolution, match.valueGivenBy);
  const refuses = truths.canBeFalse || truths.unread;
  // A call that always throws gives back neither. The return still gets a
  // terminal, since the throw is recorded on the path to one.
  const goesOn = truths.canBeTrue || truths.unread || !refuses;
  const either = goesOn && refuses;
  const found: FoundTerminal[] = [];
  if (goesOn) {
    found.push({
      node,
      source,
      terminal: terminalAt(node, {
        kind: "delegate",
        delegateTarget: GOES_ON_TO,
      }),
      ...(either ? onlyWhen(value, "positive", func) : {}),
    });
  }

  if (refuses) {
    const doubt =
      truths.canBeFalse || value === undefined
        ? match.doubt
        : `suss couldn't tell whether \`${textOf(value)}\` can be false`;
    found.push({
      ...refusalAt(node, { ...match, doubt }),
      source,
      ...(either
        ? { ...onlyWhen(value, "negative", func), notDefault: true }
        : {}),
    });
  }
  return found;
}

/** The response the framework sends when the wrapper turns the request away at this node. */
export function refusalAt(
  node: Node,
  {
    refusal,
    doubt,
  }: Pick<DecisionMatch, "refusal"> & { doubt?: string | undefined },
  location: RawTerminal["location"] = linesOf(node),
): FoundTerminal {
  const raised = refusalRaised(refusal);
  return {
    node,
    terminal: terminalAt(node, {
      kind: "response",
      statusCode: { type: "literal", value: refusal.status },
      location,
      ...(doubt === undefined ? {} : { statusDoubt: doubt }),
    }),
    ...(raised === undefined ? {} : { raised }),
  };
}

/** What a return gives back, or an arrow that has no body block. Null for any other node. */
function returnedAt(
  node: Node,
  func: FunctionRoot,
): { value: Expression | undefined; source: Node } | null {
  if (Node.isReturnStatement(node)) {
    return { value: node.getExpression(), source: node };
  }
  const body =
    node === func && Node.isArrowFunction(node) ? node.getBody() : undefined;
  return Node.isExpression(body) ? { value: body, source: body } : null;
}

function onlyWhen(
  value: Expression | undefined,
  polarity: RawCondition["polarity"],
  func: FunctionRoot,
): Pick<FoundTerminal, "whenAlso"> {
  if (value === undefined) {
    return {};
  }
  return {
    whenAlso: {
      sourceText: textOf(value),
      structured: parseConditionExpression(peelValue(value), func),
      polarity,
      source: "explicit",
    },
  };
}

function textOf(value: Expression): string {
  return peelValue(value).getText();
}

function terminalAt(
  node: Node,
  said: Pick<RawTerminal, "kind"> & Partial<RawTerminal>,
): RawTerminal {
  return {
    statusCode: null,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    delegateTarget: null,
    emitEvent: null,
    renderTree: null,
    location: linesOf(node),
    ...said,
  };
}

function linesOf(node: Node): RawTerminal["location"] {
  return { start: startLineOf(node), end: endLineOf(node) };
}
