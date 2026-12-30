/**
 * What the shared reader of paths asks about a body, for TypeScript.
 *
 * A step only says where it's written. The syntax it's from is found by
 * that place, since a summary prints a test the way the source has it, and
 * the readers of conditions take a node.
 *
 * A callback keeps its errors and its returns to itself, whichever call
 * gets it, as if every call ran it later.
 */

import { type Expression, Node, ts } from "ts-morph";

import { type DescentBarriers, isInlineCallback } from "../walk/descent.js";
import { spanOf } from "../walk/nodeKeys.js";
import { runsNothing, wrapperOf } from "../walk/rawDescent.js";
import { climbValue, VALUE_WRAPPER_KINDS } from "../walk/unwrap.js";
import { caseArmOf, caseArmText } from "./caseArms.js";

import type {
  CallEnding,
  ConditionHandle,
  KeepsArms,
  PathQuestions,
  Span,
} from "@suss/extractor";
import type { If, Return, Test } from "@suss/resolution/body";
import type { ConditionNode } from "../conditions.js";

const Kind = ts.SyntaxKind;

/** The calls a path goes no further than, and how each one ends it. */
export type Endings = ReadonlyMap<Node, CallEnding<ConditionNode>["exit"]>;

/** What is known about a function besides its body. */
export interface AroundBody {
  /** Functions that a pack reads as units of their own. */
  readonly barriers: DescentBarriers;
  readonly endings: Endings;
  /**
   * The tests to list both ways through, although no path ends in either,
   * for a test that a `?`, an `&&` or an `||` is written with. A client
   * wants that for its tests on a status.
   */
  readonly keepsArms?: KeepsArms<ConditionNode> | undefined;
}

/** The questions about the steps that are written in `root`. */
export function questionsAbout(
  root: Node,
  { barriers, endings, keepsArms }: AroundBody,
): PathQuestions<ConditionNode> {
  const source = root.getSourceFile().compilerNode;
  const nodes = new NodesByPlace(root);
  const textAt = ({ start, end }: Span) => source.text.slice(start, end);
  const exits = new Map(
    [...endings]
      .filter(([node, exit]) => exit !== "return" || isWholeStatement(node))
      .map(([node, exit]) => [placeKey(spanOf(node)), { exit }]),
  );
  const conditionOf = (test: ts.Expression): ConditionHandle<ConditionNode> => {
    const expression = wrapperOf(root, test) as Expression;
    return { sourceText: expression.getText(), expression };
  };

  return {
    testOf: (step) => {
      if (isEndOfLoop(step)) {
        return { condition: onlyText(textAt(step)), holdsInSteps: false };
      }
      const node = nodes.at(step);
      const decides = node === null ? null : decidedBy(node);
      return decides === null
        ? {
            condition: onlyText(
              `${textAt(step.test)}${COMPARED[step.test.kind] ?? ""}`,
            ),
            holdsInSteps: true,
          }
        : {
            condition: conditionOf(decides.test),
            holdsInSteps: decides.holdsInSteps,
          };
    },
    isBranch: (step) => nodes.at(step)?.kind === Kind.IfStatement,
    // Left out when nothing is split, because the reader asks it about every step.
    ...(keepsArms === undefined
      ? {}
      : {
          splitsOn: (step: If | Return) => {
            const node = step.kind === "if" ? nodes.at(step) : null;
            const decides = node === null ? null : decidedBy(node);
            if (node === null || decides === null || isInTest(node)) {
              return null;
            }
            const condition = conditionOf(decides.test);
            return condition.expression !== null &&
              keepsArms(condition.expression)
              ? condition
              : null;
          },
        }),
    armTest: (arm) => {
      const clause = nodes.wrappedAt(arm);
      if (clause === null || !Node.isCaseClause(clause)) {
        return onlyText(textAt(arm));
      }
      const tests = caseArmOf(clause);
      return tests === null
        ? onlyText(textAt(arm))
        : { sourceText: caseArmText(tests), expression: clause };
    },
    headerOf: (loop) => {
      const text = textAt(loop);
      const brace = text.indexOf("{");
      return onlyText((brace === -1 ? text : text.slice(0, brace)).trim());
    },
    endingOf: (call) => exits.get(placeKey(call)) ?? null,
    runsOf: (value) => {
      const node = nodes.wrappedAt(value);
      return node !== null && isInlineCallback(node, root, barriers)
        ? { how: "aside" }
        : null;
    },
    // A `catch` takes every error, so nobody asks.
    catches: () => "surely",
    siteOf: (tried) => nodes.wrappedAt(tried),
    lineOf: (offset) => source.getLineAndCharacterOfPosition(offset).line + 1,
  };
}

/**
 * Whether a call is all that its statement does. A send that ends the path
 * is, in `res.json(body);`. For `missing && res.json(body);` the caller
 * works out the paths that send nothing, up to a limit it has for them.
 */
function isWholeStatement(call: Node): boolean {
  const statement = climbValue(call).getParent();
  return (
    Node.isExpressionStatement(statement) || Node.isReturnStatement(statement)
  );
}

const onlyText = (sourceText: string): ConditionHandle<ConditionNode> => ({
  sourceText,
  expression: null,
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

interface Decides {
  readonly test: ts.Expression;
  readonly holdsInSteps: boolean;
}

/** The test a branch is written with, or null when the syntax has none, as for `found ?? none`. */
function decidedBy(node: ts.Node): Decides | null {
  if (ts.isIfStatement(node)) {
    return { test: node.expression, holdsInSteps: true };
  }

  if (ts.isConditionalExpression(node)) {
    return { test: node.condition, holdsInSteps: true };
  }

  if (!ts.isBinaryExpression(node)) {
    return null;
  }
  const holdsInSteps = RIGHT_SIDE_RUNS_ON.get(node.operatorToken.kind);
  return holdsInSteps === undefined ? null : { test: node.left, holdsInSteps };
}

const RIGHT_SIDE_RUNS_ON: ReadonlyMap<ts.SyntaxKind, boolean> = new Map([
  [Kind.AmpersandAmpersandToken, true],
  [Kind.AmpersandAmpersandEqualsToken, true],
  [Kind.BarBarToken, false],
  [Kind.BarBarEqualsToken, false],
]);

/**
 * Whether this is a part of what another branch or a loop tests. That test
 * is one condition on a path, and `res.ok && fresh` split in two as well
 * would list a path where `res.ok` is false and the whole test is true.
 */
function isInTest(node: ts.Node): boolean {
  for (let part = node; part.parent !== undefined; part = part.parent) {
    const around = part.parent;
    if (testedBy(around) === part) {
      return true;
    }
    if (!keepsTruth(around)) {
      return false;
    }
  }
  return false;
}

function testedBy(node: ts.Node): ts.Expression | undefined {
  if (ts.isWhileStatement(node) || ts.isDoStatement(node)) {
    return node.expression;
  }
  return ts.isForStatement(node) ? node.condition : decidedBy(node)?.test;
}

/** Whether a test can be written in this and still decide the same branch. */
const keepsTruth = (node: ts.Node): boolean =>
  VALUE_WRAPPER_KINDS.has(node.kind) ||
  (ts.isPrefixUnaryExpression(node) &&
    node.operator === Kind.ExclamationToken) ||
  (ts.isBinaryExpression(node) &&
    RIGHT_SIDE_RUNS_ON.has(node.operatorToken.kind));

/** What `??`, `?.` and a default compare, which the source doesn't write out. */
const COMPARED: Partial<Record<Test["kind"], string>> = {
  isNothing: " == null",
  not: " != null",
  isLeftOut: " === undefined",
  isEqual: " === undefined",
};

/** `while (await next())` needs steps for its test, and then it's a branch that leaves the loop. */
function isEndOfLoop({ isWritten, steps }: If): boolean {
  const [only] = steps;
  return (
    !isWritten &&
    steps.length === 1 &&
    only?.kind === "leave" &&
    !only.isWritten
  );
}

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

/** One number for two offsets, exact for any file under 64 MB. */
const placeKey = ({ start, end }: Span): number => start * 2 ** 26 + end;

/** The syntax that the questions are about. No two of these kinds have the same place. */
const READ_BACK: ReadonlySet<ts.SyntaxKind> = new Set([
  Kind.IfStatement,
  Kind.ConditionalExpression,
  Kind.BinaryExpression,
  Kind.CaseClause,
  Kind.TryStatement,
  Kind.ArrowFunction,
  Kind.FunctionExpression,
]);

class NodesByPlace {
  private known: ReadonlyMap<number, ts.Node> | null = null;

  constructor(private readonly root: Node) {}

  at(place: Span): ts.Node | null {
    this.known ??= this.read();
    return this.known.get(placeKey(place)) ?? null;
  }

  /** The object every other pass has for the node. */
  wrappedAt(place: Span): Node | null {
    const node = this.at(place);
    return node === null ? null : wrapperOf(this.root, node);
  }

  private read(): ReadonlyMap<number, ts.Node> {
    const source = this.root.getSourceFile().compilerNode;
    const known = new Map<number, ts.Node>();
    const visit = (node: ts.Node): void => {
      if (runsNothing(node)) {
        return;
      }

      if (READ_BACK.has(node.kind)) {
        const place = { start: node.getStart(source), end: node.end };
        known.set(placeKey(place), node);
      }
      ts.forEachChild(node, visit);
    };
    visit(this.root.compilerNode);
    return known;
  }
}
