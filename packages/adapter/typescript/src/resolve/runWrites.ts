/**
 * Whether running a unit may write a local it captures from a function
 * around it, or write through it. A write to the name, or through one of
 * its members, counts when the run may run it. So does a place where the
 * run hands the value on:
 *
 * - a method that changes what it is called on, as in `list.push(x)`;
 * - `Object.assign` with the value as its target;
 * - a call of a function that writes through the parameter the value is
 *   passed as, or through `this` when it is a method called on the value;
 * - another local set to it, as in `const box = ref`, written through.
 *
 * Calls are followed as deep as a run's calls go, and no further.
 */

import { Node, SyntaxKind } from "ts-morph";

import {
  runsAsItsOwnBody,
  writeNodesOf,
  writesThroughLocal,
} from "../facts/assignments.js";
import { globalNameOf } from "../facts/extract.js";
import { OBJECT_ASSIGN, RECEIVER_WRITES } from "../facts/languageWords.js";
import { referencesTo } from "../facts/localReads.js";
import { isAssignedTo } from "../walk/nameWrites.js";
import { climbSyntax, peelSyntax } from "../walk/unwrap.js";
import { MOST_FUNCTIONS, mayRunIn, unitCallsStore } from "./unitCalls.js";

import type {
  CallExpression,
  ElementAccessExpression,
  FunctionLikeDeclaration,
  ParameterDeclaration,
  PropertyAccessExpression,
  VariableDeclaration,
} from "ts-morph";
import type { LocalDeclaration } from "../facts/assignments.js";

/** Whether running `unit` may write `local`, or write through it. A call suss can't follow counts as leaving what it is passed alone. */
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

interface Walk {
  readonly seen: Set<LocalDeclaration>;
  /** The methods already asked whether they write through `this`. */
  readonly receivers: Set<Node>;
  followed: number;
}

/** Where a value is handed on. `at` is null when the hand-off itself needn't run. */
type HandOff =
  | { readonly kind: "write"; readonly at: Node }
  | {
      readonly kind: "argument";
      readonly at: CallExpression;
      readonly index: number;
    }
  | { readonly kind: "receiver"; readonly at: CallExpression }
  | {
      readonly kind: "alias";
      readonly at: null;
      readonly declaration: VariableDeclaration;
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
  receiver: ({ at }, _, walk) => writesThroughCall(at, walk, writesThroughThis),
  alias: ({ declaration }, runs, walk) =>
    localsOf(declaration).some((alias) => isWrittenThrough(alias, runs, walk)),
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
  return referencesTo(local).flatMap((reference) => handOffAt(reference) ?? []);
}

/**
 * What the value read at `reference`, a name or `this`, is handed to
 * through its members: `ref.current.push(x)` hands `ref.current` to
 * `push`, and `this.last = id` writes through `this`.
 */
function handOffAt(reference: Node): HandOff | null {
  let value: Node = climbSyntax(reference);
  for (;;) {
    const parent = value.getParent();
    if (Node.isCallExpression(parent)) {
      return argumentHandOff(parent, value);
    }

    // A name read inside a declaration is the value it sets, since the
    // declared name is never one of these references.
    if (Node.isVariableDeclaration(parent)) {
      return { kind: "alias", at: null, declaration: parent };
    }

    if (!isMemberOf(parent, value)) {
      return null;
    }

    const member = climbSyntax(parent);
    if (isAssignedTo(member) || Node.isDeleteExpression(member.getParent())) {
      return { kind: "write", at: member };
    }

    const call = member.getParent();
    if (Node.isCallExpression(call) && call.getExpression() === member) {
      return receiverHandOff(call, parent);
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

function receiverHandOff(
  call: CallExpression,
  callee: PropertyAccessExpression | ElementAccessExpression,
): HandOff {
  const changesReceiver =
    Node.isPropertyAccessExpression(callee) &&
    RECEIVER_WRITES.has(callee.getName());
  return { kind: changesReceiver ? "write" : "receiver", at: call };
}

function writesThroughThis(fn: CalledFunction, walk: Walk): boolean {
  if (walk.receivers.has(fn)) {
    return false;
  }

  walk.receivers.add(fn);
  const own = Node.isArrowFunction(fn) ? thisScopeOf(fn) : fn;
  return fn.getDescendantsOfKind(SyntaxKind.ThisKeyword).some((self) => {
    const handOff = thisScopeOf(self) === own ? handOffAt(self) : null;
    return handOff !== null && handOffWrites(handOff, EVERYWHERE, walk);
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

function argumentHandOff(call: CallExpression, value: Node): HandOff | null {
  const written = call.getArguments();
  const index = written.indexOf(value);
  const spread = written.findIndex(Node.isSpreadElement);
  return index === -1 || (spread !== -1 && spread < index)
    ? null
    : { kind: "argument", at: call, index };
}

/** Whether the call writes through the argument at `index`. */
function writesArgument(
  call: CallExpression,
  index: number,
  walk: Walk,
): boolean {
  if (globalNameOf(peelSyntax(call.getExpression())) === OBJECT_ASSIGN.name) {
    return index === OBJECT_ASSIGN.argument;
  }

  return writesThroughCall(call, walk, (fn) => {
    const parameter = parameterAt(fn.getParameters(), index);
    return (
      parameter !== undefined &&
      localsOf(parameter).some((local) =>
        isWrittenThrough(local, EVERYWHERE, walk),
      )
    );
  });
}

/** Whether the function a call runs writes what `writes` asks about, when suss can follow the call. */
function writesThroughCall(
  call: CallExpression,
  walk: Walk,
  writes: (fn: CalledFunction, walk: Walk) => boolean,
): boolean {
  const fn =
    unitCallsStore()?.resolveCalledFunction(call.getExpression()) ?? null;
  if (fn === null || !Node.isFunctionLikeDeclaration(fn)) {
    return false;
  }

  walk.followed += 1;
  return walk.followed > MOST_FUNCTIONS || writes(fn, walk);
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
