/**
 * What a file adds to an object after writing it out:
 *
 *   config.basePath = "/docs";
 *   Object.assign(config, shared);
 *   addDocs(config);
 *
 * This doesn't look at whether a branch or a function makes the change,
 * so what it gives may have been added and needn't have been.
 */

import { Node } from "ts-morph";

import { writesThroughLocal } from "./facts/assignments.js";
import { isObjectAssign } from "./facts/commonJs.js";
import { globalNameOf } from "./facts/extract.js";
import { localOf, referencesTo } from "./facts/localReads.js";
import { leavesArgumentsAlone } from "./values/argumentsLeftAlone.js";
import { climbValue, peelSyntax } from "./walk/unwrap.js";

import type { CallExpression } from "ts-morph";
import type { LocalDeclaration } from "./facts/assignments.js";
import type { ResolutionStore } from "./facts/store.js";

/** A key given a value, with a null name for a key suss can't read. */
export interface KeyWritten {
  readonly name: string | null;
  readonly value: Node;
}

export interface AddedLater {
  readonly keys: readonly KeyWritten[];
  /** Each object whose keys are copied over. */
  readonly merged: readonly Node[];
  /** Each call of a function that may add anything to its argument. */
  readonly passedTo: readonly CallExpression[];
}

export function addedLaterTo(object: Node, store: ResolutionStore): AddedLater {
  const locals = localsGiven(object);
  const calls = locals
    .flatMap(referencesTo)
    .flatMap((reference) => callPassed(climbValue(reference)) ?? []);
  return {
    keys: locals.flatMap(writesThroughLocal).flatMap(keyWritten),
    merged: calls.flatMap(({ call, index }) =>
      isObjectAssign(call) && index === 0 ? call.getArguments().slice(1) : [],
    ),
    passedTo: calls
      .map(({ call }) => call)
      .filter(
        (call) =>
          globalNameOf(peelSyntax(call.getExpression())) === null &&
          !leavesArgumentsAlone(call, store),
      ),
  };
}

/** The variable a value is read from, every one it's written into, and each one given any of those. */
function localsGiven(object: Node): LocalDeclaration[] {
  const locals = new Set<LocalDeclaration>();
  const given = [object];
  for (const value of given) {
    for (const local of [localOf(peelSyntax(value)), localGiven(value)]) {
      if (local !== null && !locals.has(local)) {
        locals.add(local);
        given.push(...referencesTo(local));
      }
    }
  }
  return [...locals];
}

function localGiven(object: Node): LocalDeclaration | null {
  const value = climbValue(object);
  const parent = value.getParent();
  if (Node.isVariableDeclaration(parent)) {
    return Node.isIdentifier(parent.getNameNode()) ? parent : null;
  }
  return Node.isBinaryExpression(parent) && parent.getRight() === value
    ? localOf(peelSyntax(parent.getLeft()))
    : null;
}

function keyWritten(write: Node): KeyWritten[] {
  if (!Node.isBinaryExpression(write)) {
    return [];
  }
  let member: Node = peelSyntax(write.getLeft());
  let name: string | null = null;
  // `config.images.domains = []` changes what is at `images`.
  while (
    Node.isPropertyAccessExpression(member) ||
    Node.isElementAccessExpression(member)
  ) {
    name = Node.isPropertyAccessExpression(member)
      ? member.getName()
      : literalKeyOf(member.getArgumentExpression());
    member = peelSyntax(member.getExpression());
  }
  return [{ name, value: write.getRight() }];
}

function literalKeyOf(key: Node | undefined): string | null {
  return Node.isStringLiteral(key) || Node.isNoSubstitutionTemplateLiteral(key)
    ? key.getLiteralText()
    : null;
}

function callPassed(
  value: Node,
): { call: CallExpression; index: number } | null {
  const call = value.getParent();
  if (!Node.isCallExpression(call)) {
    return null;
  }
  const index = call.getArguments().indexOf(value);
  return index === -1 ? null : { call, index };
}
