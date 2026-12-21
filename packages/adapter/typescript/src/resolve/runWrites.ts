/**
 * Whether running a unit may write a local it captures from a function
 * around it, or write through it. A write to the name, or through one of
 * its members, counts when the run may run it. So does a place where the
 * run hands on a value whose type isn't primitive:
 *
 * - a method that changes what it is called on, as in `list.push(x)`;
 * - `Object.assign` with the value as its target;
 * - a call or a `new` that writes through the parameter the value is
 *   passed as, or a method that writes through `this` when called on it;
 * - another local set to it, as in `const box = ref` or `box = ref`;
 * - a call or a method suss can't read, unless the language or a pack
 *   says it leaves the value alone.
 */

import { Node, SyntaxKind } from "ts-morph";

import {
  runsAsItsOwnBody,
  writeNodesOf,
  writesThroughLocal,
} from "../facts/assignments.js";
import { globalNameOf } from "../facts/extract.js";
import {
  LANGUAGE_CALLS_READING_ARGUMENTS,
  OBJECT_ASSIGN,
  RECEIVER_WRITES,
} from "../facts/languageWords.js";
import { localOf, referencesTo } from "../facts/localReads.js";
import { leavesArgumentsAlone } from "../values/argumentsLeftAlone.js";
import { runsBuiltInMethodLeavingValuesAlone } from "../values/builtInMethods.js";
import { declaredPrimitive } from "../values/declaredType.js";
import { isAssignedTo } from "../walk/nameWrites.js";
import { climbSyntax, peelSyntax } from "../walk/unwrap.js";
import { hasBody } from "./unfollowedCall.js";
import { MOST_FUNCTIONS, mayRunIn, unitCallsStore } from "./unitCalls.js";

import type {
  BinaryExpression,
  CallExpression,
  ClassDeclaration,
  ClassExpression,
  ElementAccessExpression,
  FunctionLikeDeclaration,
  NewExpression,
  ParameterDeclaration,
  PropertyAccessExpression,
  VariableDeclaration,
} from "ts-morph";
import type { LocalDeclaration } from "../facts/assignments.js";

/** Whether running `unit` may write `local`, or write through it. Calls are followed as deep as a run's calls go. */
export function mayBeWrittenIn(local: LocalDeclaration, unit: Node): boolean {
  const runs = (node: Node): boolean => mayRunIn(node, unit);
  const walk: Walk = { seen: new Set(), receivers: new Set(), followed: 0 };
  return writeNodesOf(local).some(runs) || isWrittenThrough(local, runs, walk);
}

/** Which nodes the run may run. */
type Runs = (node: Node) => boolean;

/** In a function the value was passed to, any write may run. */
const EVERYWHERE: Runs = () => true;

type CalledFunction = FunctionLikeDeclaration & Node;

/** What a function suss follows is asked: whether it writes through the value. */
type WritesIn = (fn: CalledFunction, walk: Walk) => boolean;

interface Walk {
  readonly seen: Set<LocalDeclaration>;
  /** The methods already asked whether they write through `this`. */
  readonly receivers: Set<Node>;
  followed: number;
}

/**
 * Where a value is handed on. `at` is null when the hand-off itself
 * needn't run. An argument's `index` is null after a spread, where the
 * parameter it fills can't be told. `builtIn` is a call of a built-in
 * method that leaves the value alone, where only a callback can write.
 */
type HandOff =
  | { readonly kind: "write"; readonly at: Node }
  | {
      readonly kind: "argument";
      readonly at: CallExpression | NewExpression;
      readonly index: number | null;
    }
  | { readonly kind: "receiver"; readonly at: CallExpression }
  | { readonly kind: "builtIn"; readonly at: CallExpression }
  | {
      readonly kind: "alias";
      readonly at: null;
      readonly locals: readonly LocalDeclaration[];
    };

/** Whether what a value is handed to writes through it. */
const HAND_OFF_WRITES: {
  [K in HandOff["kind"]]: (
    handOff: Extract<HandOff, { kind: K }>,
    runs: Runs,
    walk: Walk,
  ) => boolean;
} = {
  write: () => true,
  argument: ({ at, index }, _, walk) => writesArgument(at, index, walk),
  receiver: ({ at }, _, walk) =>
    followedWrites(calledBy(at), walk, writesThroughThis, true),
  builtIn: ({ at }, _, walk) =>
    at.getArguments().some((argument) => callbackWrites(argument, walk)),
  alias: ({ locals }, runs, walk) =>
    locals.some((alias) => isWrittenThrough(alias, runs, walk)),
};

function handOffWrites(handOff: HandOff, runs: Runs, walk: Walk): boolean {
  const writes = HAND_OFF_WRITES[handOff.kind] as (
    one: HandOff,
    runs: Runs,
    walk: Walk,
  ) => boolean;
  return writes(handOff, runs, walk);
}

function isWrittenThrough(
  local: LocalDeclaration,
  runs: Runs,
  walk: Walk,
): boolean {
  if (walk.seen.has(local)) {
    return false;
  }

  walk.seen.add(local);
  return (
    writesThroughLocal(local).some(runs) ||
    handOffsOf(local).some(
      (handOff) =>
        (handOff.at === null || runs(handOff.at)) &&
        handOffWrites(handOff, runs, walk),
    )
  );
}

function handOffsOf(local: LocalDeclaration): HandOff[] {
  return referencesTo(local).flatMap((reference) =>
    handOffsFrom(climbSyntax(reference)),
  );
}

/**
 * What the value at `start`, a name or `this`, is handed to through its
 * members: `ref.current.push(x)` hands `ref.current` to `push`, and
 * `this.last = id` writes through `this`. What a built-in method returns
 * may share the value's elements, so it is followed the same way.
 */
function handOffsFrom(start: Node): HandOff[] {
  let value = start;
  for (;;) {
    if (declaredPrimitive(value)) {
      return [];
    }

    const parent = value.getParent();
    if (Node.isCallExpression(parent) || Node.isNewExpression(parent)) {
      return argumentHandOffs(parent, value);
    }

    // A name read inside a declaration is the value it sets, since the
    // declared name is never one of these references.
    if (Node.isVariableDeclaration(parent)) {
      return [{ kind: "alias", at: null, locals: localsOf(parent) }];
    }

    if (isAssignedFrom(parent, value)) {
      const alias = localOf(parent.getLeft());
      return alias === null
        ? []
        : [{ kind: "alias", at: null, locals: [alias] }];
    }

    if (!isMemberOf(parent, value)) {
      return [];
    }

    const member = climbSyntax(parent);
    if (isAssignedTo(member) || Node.isDeleteExpression(member.getParent())) {
      return [{ kind: "write", at: member }];
    }

    const call = member.getParent();
    if (Node.isCallExpression(call) && call.getExpression() === member) {
      return receiverHandOffs(call, parent);
    }

    value = member;
  }
}

function isMemberOf(
  parent: Node | undefined,
  value: Node,
): parent is PropertyAccessExpression | ElementAccessExpression {
  return (
    (Node.isPropertyAccessExpression(parent) ||
      Node.isElementAccessExpression(parent)) &&
    parent.getExpression() === value
  );
}

/** `box = ref`, where `value` is what is assigned. */
function isAssignedFrom(
  parent: Node | undefined,
  value: Node,
): parent is BinaryExpression {
  return (
    Node.isBinaryExpression(parent) &&
    parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
    parent.getRight() === value
  );
}

function receiverHandOffs(
  call: CallExpression,
  callee: PropertyAccessExpression | ElementAccessExpression,
): HandOff[] {
  if (
    Node.isPropertyAccessExpression(callee) &&
    RECEIVER_WRITES.has(callee.getName())
  ) {
    return [{ kind: "write", at: call }];
  }

  if (runsBuiltInMethodLeavingValuesAlone(call)) {
    return builtInHandOffs(call);
  }

  return [{ kind: "receiver", at: call }];
}

function builtInHandOffs(call: CallExpression): HandOff[] {
  return [{ kind: "builtIn", at: call }, ...handOffsFrom(climbSyntax(call))];
}

function writesThroughThis(fn: CalledFunction, walk: Walk): boolean {
  if (walk.receivers.has(fn)) {
    return false;
  }

  walk.receivers.add(fn);
  const own = Node.isArrowFunction(fn) ? thisScopeOf(fn) : fn;
  return fn.getDescendantsOfKind(SyntaxKind.ThisKeyword).some((self) => {
    const handOffs = thisScopeOf(self) === own ? handOffsFrom(self) : [];
    return handOffs.some((handOff) => handOffWrites(handOff, EVERYWHERE, walk));
  });
}

/** The function or class whose `this` a node sees. An arrow function sees the one around it. */
function thisScopeOf(node: Node): Node | undefined {
  return node.getFirstAncestor(
    (at) =>
      (runsAsItsOwnBody(at) && !Node.isArrowFunction(at)) ||
      Node.isClassDeclaration(at) ||
      Node.isClassExpression(at),
  );
}

function argumentHandOffs(
  call: CallExpression | NewExpression,
  value: Node,
): HandOff[] {
  const written = call.getArguments();
  const index = written.indexOf(value);
  if (index === -1) {
    return [];
  }

  if (
    Node.isCallExpression(call) &&
    runsBuiltInMethodLeavingValuesAlone(call)
  ) {
    return builtInHandOffs(call);
  }

  const spread = written.findIndex(Node.isSpreadElement);
  return [
    {
      kind: "argument",
      at: call,
      index: spread !== -1 && spread < index ? null : index,
    },
  ];
}

/**
 * Whether a callback a built-in method runs writes through what the
 * method gives it, such as an element of the value. A function suss
 * can't read counts as writing.
 */
function callbackWrites(argument: Node, walk: Walk): boolean {
  const passed = peelSyntax(argument);
  if (Node.isArrowFunction(passed) || Node.isFunctionExpression(passed)) {
    return followedWrites(passed, walk, writesThroughParameters, true);
  }

  if (passed.getType().getCallSignatures().length === 0) {
    return false;
  }

  const named = unitCallsStore()?.resolveCalledFunction(passed) ?? null;
  return followedWrites(named, walk, writesThroughParameters, true);
}

function writesThroughParameters(fn: CalledFunction, walk: Walk): boolean {
  return fn
    .getParameters()
    .some((parameter) =>
      localsOf(parameter).some((local) =>
        isWrittenThrough(local, EVERYWHERE, walk),
      ),
    );
}

/** Whether the call or `new` writes through the argument at `index`. */
function writesArgument(
  call: CallExpression | NewExpression,
  index: number | null,
  walk: Walk,
): boolean {
  const global = globalNameOf(peelSyntax(call.getExpression()));
  if (Node.isCallExpression(call) && global === OBJECT_ASSIGN.name) {
    return index === OBJECT_ASSIGN.argument;
  }

  if (
    (global !== null && LANGUAGE_CALLS_READING_ARGUMENTS.has(global)) ||
    leavesArgumentsAlone(call, unitCallsStore() ?? undefined)
  ) {
    return false;
  }

  const writes: WritesIn = (fn) => {
    if (index === null) {
      return true;
    }

    const parameter = parameterAt(fn.getParameters(), index);
    return (
      parameter !== undefined &&
      localsOf(parameter).some((local) =>
        isWrittenThrough(local, EVERYWHERE, walk),
      )
    );
  };
  return Node.isNewExpression(call)
    ? constructionWrites(classOf(call.getExpression()), walk, writes)
    : followedWrites(calledBy(call), walk, writes, true);
}

/** The function a call runs, when suss can tell. */
function calledBy(call: CallExpression): Node | null {
  return unitCallsStore()?.resolveCalledFunction(call.getExpression()) ?? null;
}

/** The class a name refers to, when suss can tell. */
function classOf(name: Node): Node | null {
  return unitCallsStore()?.resolveWrittenClass(name) ?? null;
}

/** Whether the function a call runs writes what `writes` asks about, or `unread` when suss can't read it. */
function followedWrites(
  fn: Node | null,
  walk: Walk,
  writes: WritesIn,
  unread: boolean,
): boolean {
  if (fn === null || !Node.isFunctionLikeDeclaration(fn) || !hasBody(fn)) {
    return unread;
  }

  walk.followed += 1;
  return walk.followed > MOST_FUNCTIONS || writes(fn, walk);
}

/**
 * Whether building one of a class runs a constructor that writes what
 * `writes` asks about. A class that writes no constructor passes what it
 * is given to its base's, or to none.
 */
function constructionWrites(
  made: Node | null,
  walk: Walk,
  writes: WritesIn,
): boolean {
  const known = made ?? undefined;
  if (!Node.isClassDeclaration(known) && !Node.isClassExpression(known)) {
    return true;
  }

  if (isAmbient(known)) {
    return true;
  }

  const [built] = known.getConstructors().filter(hasBody);
  if (built !== undefined) {
    return followedWrites(built, walk, writes, true);
  }

  const base = known.getExtends()?.getExpression();
  walk.followed += 1;
  return (
    base !== undefined &&
    (walk.followed > MOST_FUNCTIONS ||
      constructionWrites(classOf(base), walk, writes))
  );
}

/** A class a declaration file or `declare` states, whose constructor suss can't read. */
function isAmbient(made: ClassDeclaration | ClassExpression): boolean {
  return (
    made.getSourceFile().isDeclarationFile() ||
    (Node.isClassDeclaration(made) && made.hasDeclareKeyword())
  );
}

function parameterAt(
  declared: readonly ParameterDeclaration[],
  index: number,
): ParameterDeclaration | undefined {
  const parameters = declared.filter((one) => one.getName() !== "this");
  const last = parameters.at(-1);
  const rest = last?.isRestParameter() === true ? last : undefined;
  const at = parameters[index];
  return at !== undefined && !at.isRestParameter() ? at : rest;
}

/** The locals a declaration sets: its name, or each name its pattern takes. */
function localsOf(
  declaration: VariableDeclaration | ParameterDeclaration,
): LocalDeclaration[] {
  const name = declaration.getNameNode();
  return Node.isIdentifier(name)
    ? [declaration]
    : name.getDescendantsOfKind(SyntaxKind.BindingElement);
}
