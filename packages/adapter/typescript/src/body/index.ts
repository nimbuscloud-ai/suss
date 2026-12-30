/**
 * The bodies of a TypeScript or JavaScript file: one for the file, and one
 * for each function and class in it. They're made from the syntax alone,
 * without the type checker.
 */

import { ts } from "ts-morph";

import { runsToTheEnd } from "@suss/resolution/body";

import {
  constructorNobodyWrote,
  stepsOfClass,
  stepsOfConstructor,
} from "./classes.js";
import { declareNames } from "./declaring.js";
import { expressionOf, runOnly } from "./expressions.js";
import { Making, type Syntax } from "./making.js";
import { undefinedAt } from "./members.js";
import { RecentFiles } from "./recentFiles.js";
import { FileScopes, type Scope } from "./scopes.js";
import { statement, statementsInOrder } from "./statements.js";
import { decoratorsOf, isReceiverType, RECEIVER } from "./syntax.js";
import { assign } from "./targets.js";
import { testOf } from "./tests.js";

import type {
  Contents,
  Expression,
  Parameter,
  Variable,
} from "@suss/resolution/body";

export type { FileScopes, Scope } from "./scopes.js";

const TYPESCRIPT: Syntax = {
  statement,
  statements: statementsInOrder,
  expression: expressionOf,
  test: testOf,
  run: runOnly,
};

/** The bodies of a file. The steps of each are made when somebody reads them. */
export function bodiesIn(path: string, source: ts.SourceFile): FileScopes {
  const file = new FileScopes(path, source, contentsOf);
  declareNames(file);
  return file;
}

/**
 * How many files' bodies stay cached at once. `expandReachableClosure`
 * visits callers and callees across a working set of files, so keeping a
 * small recent window avoids rebuilding them on every hop without keeping
 * every file in a large repository in memory.
 */
export const MAX_CACHED_BODY_FILES = 64;

const byFile = new RecentFiles<ts.SourceFile, FileScopes>(
  MAX_CACHED_BODY_FILES,
);

/** The same for a file of the project, which every reader of the file shares. */
export function bodiesOf(source: ts.SourceFile): FileScopes {
  let bodies = byFile.get(source);
  if (bodies === undefined) {
    bodies = bodiesIn(source.fileName, source);
    byFile.set(source, bodies);
  }
  return bodies;
}

function contentsOf(node: ts.Node, scope: Scope, file: FileScopes): Contents {
  const making = new Making(scope, file, TYPESCRIPT);
  if (ts.isSourceFile(node)) {
    return onlySteps(null, making, () =>
      making.ownStatements(scope, node.statements),
    );
  }
  if (!ts.isClassLike(node)) {
    return functionContents(node as ts.FunctionLikeDeclaration, making);
  }
  return scope.body.kind === "class"
    ? onlySteps(receiverOf(scope), making, () => stepsOfClass(node, making))
    : constructorNobodyWrote(node, making);
}

const onlySteps = (
  receiver: Variable | null,
  making: Making,
  work: () => void,
): Contents => ({
  receiver,
  parameters: [],
  returnType: null,
  steps: making.steps(work),
});

const receiverOf = (scope: Scope): Variable | null =>
  scope.names.get(RECEIVER) ?? null;

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

function functionContents(
  node: ts.FunctionLikeDeclaration,
  making: Making,
): Contents {
  const parameters: Parameter[] = [];
  const steps = making.steps(() => {
    for (const parameter of node.parameters) {
      if (!isReceiverType(parameter)) {
        parameters.push(parameterOf(parameter, parameters.length, making));
      }
    }
    bodySteps(node, making);
  });
  return {
    receiver: receiverOf(making.scope),
    parameters,
    returnType: null,
    steps,
  };
}

function bodySteps(node: ts.FunctionLikeDeclaration, making: Making): void {
  const { body } = node;
  if (body !== undefined && !ts.isBlock(body)) {
    const value = making.expression(body);
    making.push({
      kind: "return",
      ...making.added(body),
      values: [value],
      results: [],
      from: making.scope.body,
    });
    return;
  }

  const steps = making.steps(() => {
    if (ts.isConstructorDeclaration(node)) {
      stepsOfConstructor(node, making);
      return;
    }
    making.ownStatements(making.scope, body?.statements ?? []);
  });
  making.push(...steps);
  if (runsToTheEnd(steps)) {
    making.push({
      kind: "return",
      ...making.added(node),
      values: [undefinedAt(node, making)],
      results: [],
      from: making.scope.body,
    });
  }
}

/** One parameter. Its default and its pattern are the first steps of the function. */
function parameterOf(
  parameter: ts.ParameterDeclaration,
  position: number,
  making: Making,
): Parameter {
  const { name, initializer, dotDotDotToken } = parameter;
  const declared = making.file.declaredAt(name);
  const variable = declared ?? making.temporary();
  if (initializer !== undefined) {
    making.push({
      kind: "if",
      ...making.added(parameter),
      test: { kind: "isLeftOut", ...making.at(name), of: variable },
      steps: making.steps(() => {
        const value = making.expression(initializer);
        making.push({
          kind: "write",
          ...making.added(parameter),
          to: making.readAt(variable, name),
          value,
          changesValue: false,
        });
      }),
      otherwise: [],
    });
  }

  if (declared === null) {
    const step = making.added(parameter);
    assign(name, making.readAt(variable, name), step, making, "here");
  }
  const isRest = dotDotDotToken !== undefined;
  return {
    variable,
    takes: isRest ? "otherPositions" : "position",
    position: isRest ? null : position,
    type: null,
    decorators: decoratorsMadeOf(parameter, making),
  };
}

function decoratorsMadeOf(
  parameter: ts.ParameterDeclaration,
  making: Making,
): Expression[] {
  const decorators = decoratorsOf(parameter);
  return decorators.length === 0
    ? []
    : making.inScope(making.file.of(parameter), () =>
        decorators.map(({ expression }) => making.withoutSteps(expression)),
      );
}
