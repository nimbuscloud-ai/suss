/**
 * What the code does when a field it reads off a response isn't there.
 * The shared rule works it out from the fallbacks and the tests around
 * the read. JavaScript gives `undefined` for a missing property and goes
 * on, so a read that only gives the value a name leaves the answer to
 * the uses of that name:
 *
 *   const message = body.message;
 *   throw new Error(message ?? body.error);
 */

import { Node, SyntaxKind } from "ts-morph";

import { whenMissingAt } from "@suss/extractor";

import { stringValueOf } from "../discovery/resolveValue.js";
import { nodeId } from "../facts/extract.js";
import { throwsWithout } from "../walk/absentPath.js";
import { isFallback } from "../walk/fallback.js";
import {
  conditionOf,
  isShownBy,
  type Tested,
  testAround,
  testsBefore,
} from "../walk/presence.js";
import { climbSyntax, peelSyntax } from "../walk/unwrap.js";

import type {
  FallbackReading,
  PresenceReading,
  RuledOut,
  TestedValue,
  WhenMissing,
} from "@suss/extractor";

/** Null for a read that needs the value. */
export function withoutValue(read: Node): WhenMissing | null {
  const parent = climbSyntax(read).getParent();
  if (
    Node.isVariableDeclaration(parent) &&
    Node.isIdentifier(parent.getNameNode())
  ) {
    return { is: "named" };
  }
  return whenMissingAt(read, READING);
}

const READING: FallbackReading<Node> = {
  idOf: nodeId,
  around: (node) => {
    const parent = node.getParent();
    return Node.isExpression(parent) || Node.isTemplateSpan(parent)
      ? parent
      : null;
  },
  peeled: peelSyntax,
  fallbackAt: (node) =>
    isFallback(node)
      ? { first: node.getLeft(), otherwise: node.getRight() }
      : null,
  testedBy,
  throwsWhenMissing: () => false,
};

/** What a ternary or an `&&` tests before it goes on. */
function testedBy(node: Node): Node | null {
  if (Node.isConditionalExpression(node)) {
    return node.getCondition();
  }
  return Node.isBinaryExpression(node) &&
    node.getOperatorToken().getKind() === SyntaxKind.AmpersandAmpersandToken
    ? node.getLeft()
    : null;
}

/** What the tests in front of a read of the body say about the field it reads. */
export const PRESENCE: PresenceReading<Node> = {
  testsBefore,
  rulesOut: ({ test, outcome }, value, what) =>
    isShownBy(test, outcome, testedAs(value, what)),
  isAbout: (test, value, what) =>
    [true, false].some((outcome) =>
      isShownBy(test, outcome, {
        ...testedAs(value, what),
        leavesOut: "valueTests",
      }),
    ),
  askedBy: (read) => {
    const asked = testAround(read, { followsNames: true });
    return asked !== null &&
      (asked.compared || conditionOf(asked.parent) === asked.child)
      ? asked.child
      : null;
  },
  throwsWithout: (test, value) =>
    throwsWithout(test, testedAs(value, "missing")),
  isInside: (node, other) =>
    node.getStart() >= other.getStart() && node.getEnd() <= other.getEnd(),
};

function testedAs(value: TestedValue<Node>, what: RuledOut): Tested {
  return {
    is: (expression, members) => value.matches(expression, members),
    isKeyOf: (key, container, members) => {
      const written = stringValueOf(key, undefined);
      return written !== null && value.isKeyOf(written, container, members);
    },
    what,
    followsNames: true,
  };
}
