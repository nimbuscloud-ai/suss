/**
 * Whether what a function returns can count as true, as false, or as
 * either, for a caller that goes by that alone. A NestJS guard's caller
 * does: the request goes on for a true value and gets a 403 for any other.
 *
 * The store says where the value comes from, through names, properties and
 * the project's own functions. A test can come out either way, and so can
 * anything read off the request the function was given. What code suss
 * didn't read hands back is `unread`, since that one may always be true.
 */

import { Node, SyntaxKind } from "ts-morph";

import { globalNameOf } from "../facts/extract.js";
import {
  GLOBAL_TESTS,
  PROMISE_OF,
  TEST_METHODS,
} from "../facts/languageWords.js";
import { computePathConditions } from "../paths/pathConditions.js";
import { hasBody, isInExternalCode } from "../resolve/unfollowedCall.js";
import { peelValue } from "../walk/unwrap.js";
import { soundValueOf } from "./evaluator.js";
import { javascriptTruthiness } from "./truthiness.js";

import type { BinaryExpression, CallExpression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore, SourceFound } from "../facts/store.js";

/** What a value can count as. `unread` is set when suss can't tell all of it. */
export interface Truths {
  readonly canBeTrue: boolean;
  readonly canBeFalse: boolean;
  readonly unread: boolean;
}

const NEITHER: Truths = { canBeTrue: false, canBeFalse: false, unread: false };
const ALWAYS_TRUE: Truths = { ...NEITHER, canBeTrue: true };
const ALWAYS_FALSE: Truths = { ...NEITHER, canBeFalse: true };
const EITHER: Truths = { ...NEITHER, canBeTrue: true, canBeFalse: true };
const UNREAD: Truths = { ...NEITHER, unread: true };

/** A library function that hands its last argument on as the value, rxjs's `of`. */
export interface ValueGiver {
  module: string;
  name: string;
}

/** What the value a function returns can count as. A bare `return` gives undefined, which counts as false. */
export function truthsOf(
  value: Node | undefined,
  resolution: ResolutionStore,
  givers: readonly ValueGiver[] = [],
): Truths {
  return value === undefined
    ? ALWAYS_FALSE
    : new TruthReader(resolution, givers).read(value);
}

const COMPARISONS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.InKeyword,
]);

class TruthReader {
  /** The functions being read, so one that calls itself adds nothing the second time. */
  private readonly reading = new Set<Node>();
  /** What a function returns, once all of it was read. */
  private readonly known = new Map<Node, Truths>();
  /** The functions still being read that the current one asked again. */
  private askedAgain = new Set<Node>();

  constructor(
    private readonly resolution: ResolutionStore,
    private readonly givers: readonly ValueGiver[],
  ) {}

  read(value: Node): Truths {
    const settled = javascriptTruthiness(soundValueOf(value, this.resolution));
    if (settled !== null) {
      return settled ? ALWAYS_TRUE : ALWAYS_FALSE;
    }
    const node = peelValue(value);
    return this.ofOperator(node) ?? this.ofSources(node);
  }

  /** What an expression made of other values comes to, or null for any other expression. */
  private ofOperator(node: Node): Truths | null {
    if (Node.isConditionalExpression(node)) {
      return either(
        this.read(node.getWhenTrue()),
        this.read(node.getWhenFalse()),
      );
    }

    if (Node.isPrefixUnaryExpression(node)) {
      return node.getOperatorToken() === SyntaxKind.ExclamationToken
        ? asTest(negated(this.read(node.getOperand())))
        : null;
    }
    return Node.isBinaryExpression(node) ? this.ofBinary(node) : null;
  }

  private ofBinary(node: BinaryExpression): Truths | null {
    const operator = node.getOperatorToken().getKind();
    if (COMPARISONS.has(operator)) {
      return EITHER;
    }
    const combined = COMBINED[operator];
    return combined === undefined
      ? null
      : combined(this.read(node.getLeft()), this.read(node.getRight()));
  }

  private ofSources(node: Node): Truths {
    const sources = this.sourcesOf(node);
    return sources.length === 0
      ? UNREAD
      : sources.map((source) => this.ofSource(source, node)).reduce(either);
  }

  private sourcesOf(node: Node): readonly SourceFound[] {
    return (
      this.resolution
        .sourcesOf([node], "wantedSource", Node.isCallExpression)
        .get(node) ?? []
    );
  }

  private ofSource(source: SourceFound, from: Node): Truths {
    const { leaf, node } = source;
    if (isGiven(source)) {
      return EITHER;
    }

    if (Node.isCallExpression(node ?? undefined)) {
      const call = node as CallExpression;
      return leaf.path.length === 0
        ? this.ofCall(call)
        : this.testOnRequest(call);
    }
    return node === null || node === from || leaf.path.length > 0
      ? UNREAD
      : this.read(node);
  }

  private ofCall(call: CallExpression): Truths {
    const callee = call.getExpression();
    const global = globalNameOf(callee);
    const given = call.getArguments().at(-1);
    if (global === PROMISE_OF) {
      return given === undefined ? ALWAYS_FALSE : this.read(given);
    }

    if (this.givesItsArgument(callee)) {
      return given === undefined ? UNREAD : this.read(given);
    }

    const called = this.projectFunction(callee);
    if (called !== null) {
      return this.ofReturns(called);
    }

    const [tested] = call.getArguments();
    if (global === "Boolean" && tested !== undefined) {
      return asTest(this.read(tested));
    }
    return (global !== null && GLOBAL_TESTS.has(global)) ||
      (Node.isPropertyAccessExpression(callee) &&
        TEST_METHODS.has(callee.getName()))
      ? EITHER
      : this.testOnRequest(call);
  }

  private givesItsArgument(callee: Node): boolean {
    return this.givers.some(({ module, name }) =>
      this.resolution.importedAsOf(callee, [module]).includes(name),
    );
  }

  private projectFunction(callee: Node): FunctionRoot | null {
    const called = this.resolution.resolveCallable(callee);
    return called !== null &&
      hasBody(called) &&
      !isInExternalCode(called.getSourceFile())
      ? (called as FunctionRoot)
      : null;
  }

  private ofReturns(func: FunctionRoot): Truths {
    if (this.reading.has(func)) {
      this.askedAgain.add(func);
      return NEITHER;
    }
    const known = this.known.get(func);
    if (known !== undefined) {
      return known;
    }

    const askedBefore = this.askedAgain;
    this.askedAgain = new Set();
    this.reading.add(func);
    const returned = this.resolution
      .returnedValuesOf(func)
      .map((value) => this.read(value))
      .reduce(either, fallsOffTheEnd(func) ? ALWAYS_FALSE : NEITHER);
    this.reading.delete(func);
    this.askedAgain.delete(func);
    // A function that asked one still being read has part of its answer.
    if (this.askedAgain.size === 0) {
      this.known.set(func, returned);
    }
    this.askedAgain = new Set([...askedBefore, ...this.askedAgain]);
    return returned;
  }

  /** What a method of the request gives, `request.isAuthenticated()`, or a field of what it gives. */
  private testOnRequest(call: CallExpression): Truths {
    return this.isOnRequest(call) ? EITHER : UNREAD;
  }

  private isOnRequest(call: CallExpression): boolean {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
      return false;
    }
    const sources = this.sourcesOf(callee.getExpression());
    return (
      sources.length > 0 &&
      sources.every(
        (source) =>
          isGiven(source) ||
          (Node.isCallExpression(source.node ?? undefined) &&
            source.node !== call &&
            this.isOnRequest(source.node as CallExpression)),
      )
    );
  }
}

/** Whether a value is read off a parameter. What a constructor was given is the application's, and has nothing to do with the request. */
function isGiven({ leaf, node }: SourceFound): boolean {
  if (leaf.end.is !== "parameter" || node === null) {
    return false;
  }
  const parameter = Node.isParameterDeclaration(node)
    ? node
    : node.getFirstAncestorByKind(SyntaxKind.Parameter);
  return !Node.isConstructorDeclaration(parameter?.getParent());
}

/** Whether some path through the function ends without a return, which gives back undefined. */
function fallsOffTheEnd(func: FunctionRoot): boolean {
  const body = func.getBody();
  return (
    Node.isBlock(body) &&
    computePathConditions(func, [body]).fallthrough.length > 0
  );
}

/** What a value that is one of the two can count as. */
function either(one: Truths, other: Truths): Truths {
  return {
    canBeTrue: one.canBeTrue || other.canBeTrue,
    canBeFalse: one.canBeFalse || other.canBeFalse,
    unread: one.unread || other.unread,
  };
}

function negated({ canBeTrue, canBeFalse, unread }: Truths): Truths {
  return { canBeTrue: canBeFalse, canBeFalse: canBeTrue, unread };
}

/** A test the code writes can come out either way, whatever suss knows of the value it is on. */
function asTest(truths: Truths): Truths {
  return truths.unread ? EITHER : truths;
}

const isAlways = (truths: Truths, sure: Truths): boolean =>
  !truths.unread &&
  truths.canBeTrue === sure.canBeTrue &&
  truths.canBeFalse === sure.canBeFalse;

function both(left: Truths, right: Truths): Truths {
  return isAlways(left, ALWAYS_FALSE) || isAlways(right, ALWAYS_FALSE)
    ? ALWAYS_FALSE
    : {
        canBeTrue: left.canBeTrue && right.canBeTrue,
        canBeFalse: left.canBeFalse || right.canBeFalse,
        unread: left.unread || right.unread,
      };
}

/** `a && b`, `a || b` and `a ?? b`, from what each side can count as. */
const COMBINED: Partial<
  Record<SyntaxKind, (left: Truths, right: Truths) => Truths>
> = {
  [SyntaxKind.AmpersandAmpersandToken]: both,
  [SyntaxKind.BarBarToken]: (left, right) =>
    negated(both(negated(left), negated(right))),
  [SyntaxKind.QuestionQuestionToken]: either,
};
