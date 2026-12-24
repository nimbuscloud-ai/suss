/**
 * Whether what a function returns can count as true, as false, or as
 * either, for a caller that goes by that alone. A NestJS guard's caller
 * does: the request goes on for a true value and gets a 403 for any other.
 *
 * The store says where the value comes from, through names, properties and
 * the project's own functions. A test can come out either way, and so can
 * anything read off the request the function was given. Any other value is
 * `unread`, such as what a package hands back or the `true` of
 * `FlagGuard(true)`, since that one may always be the same.
 */

import { Node, SyntaxKind } from "ts-morph";

import { globalNameOf } from "../facts/extract.js";
import {
  GLOBAL_TESTS,
  PROMISE_OF,
  TEST_METHODS,
} from "../facts/languageWords.js";
import { computePathConditions } from "../paths/pathConditions.js";
import { argumentsInPlace } from "../predicates.js";
import { hasBody, isInExternalCode } from "../resolve/unfollowedCall.js";
import { takenApartBy } from "../walk/bindingPattern.js";
import { returnsOf } from "../walk/returnedValues.js";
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

/** What the value `func` returns can count as. A bare `return` gives undefined, which counts as false. */
export function truthsOf(
  value: Node | undefined,
  func: FunctionRoot,
  resolution: ResolutionStore,
  givers: readonly ValueGiver[] = [],
): Truths {
  return value === undefined
    ? ALWAYS_FALSE
    : new TruthReader(func, resolution, givers).readAll(value);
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
  /** The parameters in reach, where the code is being read, that have the request or a part of it. */
  private given: ReadonlySet<Node>;
  // One function can be handed the request by one call and an option by the
  // next, so what is known of it is kept by `readAs`, not by the function.
  /** The values and functions being read, which one that leads back to itself comes to again. */
  private readonly reading = new Set<string>();
  /** What each came to in this pass, so several that ask for one read it once. */
  private readonly known = new Map<string, Truths>();
  /** What each has come to in all passes. */
  private readonly soFar = new Map<string, Truths>();
  /** The ones that lead back to themselves. */
  private readonly circular = new Set<string>();
  /** Whether one of those came to more than it had when it was asked again. */
  private hasMore = false;
  /** Whether a call gives a part of the request, false while that is being asked. */
  private readonly givesRequest = new Map<string, boolean>();

  constructor(
    func: FunctionRoot,
    private readonly resolution: ResolutionStore,
    private readonly givers: readonly ValueGiver[],
  ) {
    this.given = new Set(func.getParameters());
  }

  /**
   * Reads the value, and reads it again while something that leads back to
   * itself comes to more, as `ok` does in `ok = ok && role.on` in a loop.
   */
  readAll(value: Node): Truths {
    const found = this.read(value);
    if (!this.hasMore) {
      return found;
    }
    this.hasMore = false;
    this.known.clear();
    return this.readAll(value);
  }

  private read(value: Node): Truths {
    const settled = javascriptTruthiness(soundValueOf(value, this.resolution));
    if (settled !== null) {
      return settled ? ALWAYS_TRUE : ALWAYS_FALSE;
    }
    const node = peelValue(value);
    return this.once(`value ${this.readAs(node)}`, () =>
      either(
        this.ofOperator(node) ?? this.ofSources(node),
        this.resolution.mayBeUnset(node) ? ALWAYS_FALSE : NEITHER,
      ),
    );
  }

  /** Reads it once in a pass. Where it leads back to itself, it is what the passes before came to. */
  private once(key: string, read: () => Truths): Truths {
    const known = this.known.get(key);
    if (known !== undefined) {
      return known;
    }
    const before = this.soFar.get(key) ?? NEITHER;
    if (this.reading.has(key)) {
      this.circular.add(key);
      return before;
    }

    this.reading.add(key);
    const found = either(before, read());
    this.reading.delete(key);
    this.known.set(key, found);
    this.soFar.set(key, found);
    this.hasMore ||= this.circular.has(key) && !isSame(found, before);
    return found;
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
    // This question stops at a call and at an import, which `ofSource` reads.
    // Following a call here would make the store read all callers of its function.
    const found = this.resolution.sourcesOf(
      [node],
      "wantedInputRead",
      (one) =>
        one !== node &&
        (this.resolution.mayBeUnset(one) || isTakenOffParameter(one)),
    );
    return found.get(node) ?? [];
  }

  private ofSource(source: SourceFound, from: Node): Truths {
    const { leaf, node } = source;
    if (this.isGiven(source)) {
      return EITHER;
    }

    if (Node.isCallExpression(node ?? undefined)) {
      const call = node as CallExpression;
      return leaf.path.length === 0
        ? this.ofCall(call)
        : this.testOnRequest(call);
    }

    if (node === null || leaf.path.length > 0 || isTakenOffParameter(node)) {
      return UNREAD;
    }
    const written =
      leaf.end.is === "import"
        ? this.resolution.resolveWrittenValue(node)
        : node;
    return written === null || written === from ? UNREAD : this.read(written);
  }

  private ofCall(call: CallExpression): Truths {
    const callee = call.getExpression();
    const global = globalNameOf(callee);
    const given = call.getArguments().at(-1);
    if (global === PROMISE_OF) {
      return given === undefined ? ALWAYS_FALSE : this.read(given);
    }

    const called = this.projectFunction(callee);
    if (called !== null) {
      return this.within(called, call, () => this.ofReturns(called));
    }

    if (this.givesItsArgument(callee)) {
      return given === undefined ? UNREAD : this.read(given);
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
    return this.once(`returned ${this.readAs(func)}`, () =>
      this.resolution
        .returnedValuesOf(func)
        .map((value) => this.read(value))
        .reduce(either, mayGiveNothing(func) ? ALWAYS_FALSE : NEITHER),
    );
  }

  /** Reads inside a function the way this call runs it, by which of its parameters the call hands the request. */
  private within<Found>(
    func: FunctionRoot,
    call: CallExpression,
    read: () => Found,
  ): Found {
    const outside = this.given;
    this.given = new Set([
      ...[...outside].filter((one) => isAround(one.getParent(), func)),
      ...this.handedRequest(func, call),
    ]);
    const found = read();
    this.given = outside;
    return found;
  }

  private handedRequest(func: FunctionRoot, call: CallExpression): Node[] {
    const passed = argumentsInPlace(call);
    return func
      .getParameters()
      .filter((parameter) => parameter.getName() !== "this")
      .filter((parameter, at) => {
        const handed = parameter.isRestParameter()
          ? passed.slice(at)
          : passed.slice(at, at + 1);
        return (
          handed.length > 0 && handed.every((one) => this.isOffRequest(one))
        );
      });
  }

  /** Which reading of a function or a call this is. The parameters in reach are all in the node's own file. */
  private readAs(node: Node): string {
    const starts = [...this.given].map((one) => one.getStart());
    return `${node.getSourceFile().getFilePath()}:${node.getStart()}-${node.getEnd()}:${starts}`;
  }

  /** What a method of the request gives, `request.isAuthenticated()`, or a field of what it gives. */
  private testOnRequest(call: CallExpression): Truths {
    return this.isGivingRequest(call) ? EITHER : UNREAD;
  }

  private isGivingRequest(call: CallExpression): boolean {
    const key = this.readAs(call);
    const known = this.givesRequest.get(key);
    if (known !== undefined) {
      return known;
    }
    this.givesRequest.set(key, false);
    const gives = this.isReadingRequest(call);
    this.givesRequest.set(key, gives);
    return gives;
  }

  private isReadingRequest(call: CallExpression): boolean {
    const callee = call.getExpression();
    const called = this.projectFunction(callee);
    if (called !== null) {
      return this.within(called, call, () => {
        const returned = this.resolution.returnedValuesOf(called);
        return (
          returned.length > 0 && returned.every((one) => this.isOffRequest(one))
        );
      });
    }
    return (
      Node.isPropertyAccessExpression(callee) &&
      this.isOffRequest(callee.getExpression())
    );
  }

  /** Whether all a value can be is the request, a part of it, or what a method of one of those gives. */
  private isOffRequest(value: Node): boolean {
    const sources = this.sourcesOf(value);
    return (
      sources.length > 0 &&
      sources.every(
        (source) =>
          this.isGiven(source) ||
          (Node.isCallExpression(source.node ?? undefined) &&
            this.isGivingRequest(source.node as CallExpression)),
      )
    );
  }

  private isGiven({ node }: SourceFound): boolean {
    return (
      node !== null &&
      this.given.has(Node.isBindingElement(node) ? takenApartBy(node) : node)
    );
  }
}

/**
 * Whether it's a name in a parameter's pattern, as in `({ admin = false })
 * => admin`. From there the store would only go on to the default, and not
 * to what the caller hands over.
 */
function isTakenOffParameter(node: Node): boolean {
  return (
    Node.isBindingElement(node) &&
    Node.isParameterDeclaration(takenApartBy(node))
  );
}

/** Whether `inner` is written inside `outer`, so its code can read the parameters of `outer`. */
function isAround(outer: Node | undefined, inner: Node): boolean {
  return inner.getFirstAncestor((one) => one === outer) !== undefined;
}

/** Whether some path through the function ends without a return or at a bare one, which gives back undefined. */
function mayGiveNothing(func: FunctionRoot): boolean {
  const body = func.getBody();
  return (
    Node.isBlock(body) &&
    (returnsOf(func).some((one) => one.getExpression() === undefined) ||
      computePathConditions(func, [body]).fallthrough.length > 0)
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

function isSame(one: Truths, other: Truths): boolean {
  return (
    one.canBeTrue === other.canBeTrue &&
    one.canBeFalse === other.canBeFalse &&
    one.unread === other.unread
  );
}

function both(left: Truths, right: Truths): Truths {
  return isSame(left, ALWAYS_FALSE) || isSame(right, ALWAYS_FALSE)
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
