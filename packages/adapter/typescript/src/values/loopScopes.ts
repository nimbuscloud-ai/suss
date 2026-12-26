/**
 * What TypeScript says to `TimesRun` in `@suss/values`: which loops and
 * functions are around a place, what gives their names a value, and which
 * conditions come before it. It reads one file without the type checker,
 * as the evaluator for a folder does.
 */

import { Node, ts } from "ts-morph";

import { partTakenBy } from "../walk/bindingPattern.js";
import { forEachDescendantWhere } from "../walk/rawDescent.js";
import { climbValue, peelValue } from "../walk/unwrap.js";
import {
  functionNamed,
  isFunction,
  listsAFolder,
  namesUnder,
} from "./folderEvaluator.js";

import type {
  CallInFile,
  ConditionFor,
  NamesGiven,
  ScopesOf,
} from "@suss/values";
import type { CallExpression, SourceFile } from "ts-morph";
import type { FunctionNode } from "./lowering.js";

/** The methods that run a callback once for each element, the element first. */
const RUNS_FOR_EACH = new Set([
  "forEach",
  "map",
  "flatMap",
  "filter",
  "some",
  "every",
  "find",
]);

const NOTHING: NamesGiven<Node> = { kind: "nothing" };

/** The loops and functions of one file. */
export function loopScopesOf(sourceFile: SourceFile): ScopesOf<Node> {
  let calls: Map<Node, CallExpression[]> | undefined;
  const callsTo = (fn: Node): readonly CallExpression[] => {
    calls ??= callsByFunction(sourceFile);
    return calls.get(fn) ?? [];
  };
  return {
    around: scopeAround,
    namesGiven: (scope) => namesGivenIn(scope, callsTo),
    conditionsBefore,
    namesSetBy: (declared) =>
      namesUnder(declared).flatMap((name) => {
        const path = pathTo(name, declared);
        return path === null ? [] : [{ name, path }];
      }),
    readsOf,
    idOf: (node) => node,
  };
}

/** The loop or the function whose body has the node in it. */
function scopeAround(node: Node): Node | null {
  let child = node;
  for (const parent of node.getAncestors()) {
    if (
      isFunction(parent) ||
      (Node.isForOfStatement(parent) && parent.getStatement() === child)
    ) {
      return parent;
    }
    child = parent;
  }
  return null;
}

function namesGivenIn(
  scope: Node,
  callsTo: (fn: Node) => readonly CallExpression[],
): NamesGiven<Node> {
  if (Node.isForOfStatement(scope)) {
    const list = scope.getInitializer();
    const [element] = Node.isVariableDeclarationList(list)
      ? list.getDeclarations()
      : [];
    return {
      kind: "each",
      over: scope.getExpression(),
      element: element ?? null,
    };
  }

  if (!isFunction(scope)) {
    return NOTHING;
  }

  const written = climbValue(scope);
  const call = written.getParent();
  if (Node.isCallExpression(call) && call.getArguments().includes(written)) {
    return givenToCallback(scope, call);
  }
  return {
    kind: "calls",
    parameters: scope.getParameters(),
    calls: callsTo(scope).map((at) => callOf(scope, at)),
  };
}

/** What a function written into a call gets when that call runs it. */
function givenToCallback(
  fn: FunctionNode,
  call: CallExpression,
): NamesGiven<Node> {
  const [first, second] = fn.getParameters();
  const callee = peelValue(call.getExpression());
  if (Node.isPropertyAccessExpression(callee) && first !== undefined) {
    const receiver = callee.getExpression();
    if (RUNS_FOR_EACH.has(callee.getName())) {
      return {
        kind: "each",
        over: receiver,
        element: first,
        ...(second === undefined ? {} : { position: second }),
      };
    }

    if (callee.getName() === "then") {
      return { kind: "value", name: first, value: receiver };
    }
  }

  // `fs.readdir(folder, (error, files) => { ... })`
  return second !== undefined && listsAFolder(call)
    ? { kind: "value", name: second, value: call }
    : NOTHING;
}

function callOf(fn: FunctionNode, at: CallExpression): CallInFile<Node> {
  const args = at.getArguments();
  return {
    at,
    passes: fn
      .getParameters()
      .map((one, position) => args[position] ?? one.getInitializer() ?? null),
    isOwn: at.getAncestors().includes(fn),
  };
}

/** The calls in a file to each function it declares or sets a name to. */
function callsByFunction(sourceFile: SourceFile): Map<Node, CallExpression[]> {
  const byFunction = new Map<Node, CallExpression[]>();
  forEachDescendantWhere(sourceFile, ts.isCallExpression, (call) => {
    const called = Node.isCallExpression(call)
      ? functionNamed(peelValue(call.getExpression()))
      : null;
    if (called !== null && Node.isCallExpression(call)) {
      byFunction.set(called, [...(byFunction.get(called) ?? []), call]);
    }
    return false;
  });
  return byFunction;
}

/** The keys that lead from a declaration's value to one of its names, or null past a rest. */
function pathTo(name: Node, declared: Node): string[] | null {
  if (name === declared || !Node.isBindingElement(name)) {
    return [];
  }
  const outer = pathTo(name.getParent().getParent(), declared);
  const key = partTakenBy(name);
  return outer === null || key === null ? null : [...outer, key];
}

function readsOf(declared: Node, scope: Node): Node[] {
  const name =
    Node.isVariableDeclaration(declared) ||
    Node.isParameterDeclaration(declared) ||
    Node.isBindingElement(declared)
      ? declared.getNameNode()
      : undefined;
  if (!Node.isIdentifier(name)) {
    return [];
  }

  const text = name.getText();
  const reads: Node[] = [];
  forEachDescendantWhere(
    scope,
    (raw) => ts.isIdentifier(raw) && raw.text === text,
    (one) => {
      if (one !== name) {
        reads.push(one);
      }
      return false;
    },
  );
  return reads;
}

function conditionsBefore(node: Node, scope: Node): ConditionFor<Node>[] {
  const conditions: ConditionFor<Node>[] = [];
  let child = node;
  for (const parent of node.getAncestors()) {
    if (parent === scope) {
      return conditions;
    }
    conditions.push(...conditionsIn(parent, child));
    child = parent;
  }
  return conditions;
}

/** What has to come out one way for the child to run once the parent does. */
function conditionsIn(parent: Node, child: Node): ConditionFor<Node>[] {
  if (Node.isIfStatement(parent)) {
    return armTaken(child, parent.getExpression(), [
      parent.getThenStatement(),
      parent.getElseStatement(),
    ]);
  }

  if (Node.isConditionalExpression(parent)) {
    return armTaken(child, parent.getCondition(), [
      parent.getWhenTrue(),
      parent.getWhenFalse(),
    ]);
  }

  if (Node.isBinaryExpression(parent)) {
    const comesOut = GOES_ON_WHEN[parent.getOperatorToken().getText()];
    return comesOut !== undefined && child === parent.getRight()
      ? [{ condition: parent.getLeft(), comesOut }]
      : [];
  }

  if (!Node.isStatemented(parent) || !Node.isStatement(child)) {
    return [];
  }
  const statements = parent.getStatements();
  return statements
    .slice(0, statements.indexOf(child))
    .flatMap((one) =>
      Node.isIfStatement(one) && leaves(one.getThenStatement())
        ? [{ condition: one.getExpression(), comesOut: false }]
        : [],
    );
}

/** What the left side has to be for `&&` and `||` to go on to the right one. */
const GOES_ON_WHEN: Readonly<Record<string, boolean>> = {
  "&&": true,
  "||": false,
};

function armTaken(
  child: Node,
  condition: Node,
  [whenTrue, whenFalse]: readonly [Node, Node | undefined],
): ConditionFor<Node>[] {
  if (child === whenTrue) {
    return [{ condition, comesOut: true }];
  }

  return child === whenFalse ? [{ condition, comesOut: false }] : [];
}

/** Whether what comes after the statement is passed over, as after `continue`. */
function leaves(statement: Node): boolean {
  if (Node.isBlock(statement)) {
    const last = statement.getStatements().at(-1);
    return last !== undefined && leaves(last);
  }

  return (
    Node.isContinueStatement(statement) ||
    Node.isBreakStatement(statement) ||
    Node.isReturnStatement(statement) ||
    Node.isThrowStatement(statement)
  );
}
