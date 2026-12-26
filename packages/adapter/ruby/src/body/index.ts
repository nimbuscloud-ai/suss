/**
 * The bodies of a Ruby file: one for the file, and one for each method,
 * block, lambda and class in it.
 */

import { added, at, BodiesByTree, readOf } from "@suss/resolution/body";

import { field } from "../ast.js";
import { Making, partsOf, partsOfType } from "./making.js";
import {
  definesIn,
  FileScopes,
  parametersIn,
  placeOfImplicit,
  type Scope,
  statementsIn,
  takenBy,
} from "./scopes.js";
import { RUBY } from "./statements.js";
import { DESTRUCTURED, takeApart } from "./targets.js";

import type {
  Contents,
  Parameter,
  Step,
  Variable,
} from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

export type { FileScopes, Scope } from "./scopes.js";

/** The bodies of a file. The steps of each are made when somebody reads them. */
export const bodiesIn = (path: string, root: RbNode): FileScopes =>
  new FileScopes(path, root, contentsOf);

const kept = new BodiesByTree(bodiesIn);

/** The same for a file of the project, which every reader of the file shares. */
export const bodiesOf = (root: RbNode, path?: string): FileScopes =>
  kept.of(root, path);

function contentsOf(node: RbNode, scope: Scope, file: FileScopes): Contents {
  const making = new Making(node, scope, file, RUBY);
  const read = CONTENTS[scope.kind];
  return read(node, making);
}

type ReadsContents = (node: RbNode, making: Making) => Contents;

const CONTENTS: Readonly<Record<Scope["kind"], ReadsContents>> = {
  file: (node, making) => ({
    ...NOTHING_PASSED,
    receiver: making.scope.self,
    steps: making.steps(() => {
      // `BEGIN { }` runs before the rest of the file.
      for (const first of partsOfType(node, "begin_block")) {
        making.give(first, "nowhere");
      }
      for (const statement of partsOf(node)) {
        if (statement.type !== "begin_block") {
          making.give(statement, "nowhere");
        }
      }
    }),
  }),
  class: (node, making) => ({
    ...NOTHING_PASSED,
    receiver: making.scope.self,
    steps: making.steps(() => {
      for (const statements of statementsIn(node)) {
        making.give(statements, "nowhere");
      }
    }),
  }),
  method: whatRuns,
  block: whatRuns,
};

const NOTHING_PASSED = { parameters: [], returnType: null } as const;

/** A method, a block or a lambda gives back the value of its last statement. */
function whatRuns(node: RbNode, making: Making): Contents {
  const { scope } = making;
  const { parameters, steps: before } = parametersOf(node, making);
  const steps = making.steps(() =>
    making.giveAll(statementsIn(node), "back", node),
  );
  return {
    receiver: scope.self,
    returnType: null,
    parameters,
    steps: [...before, ...making.restartable(steps, making.startOfBlock, node)],
  };
}

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

/** What the caller passes, and the steps that work out a default or take a value apart. */
function parametersOf(
  node: RbNode,
  making: Making,
): { readonly parameters: Parameter[]; readonly steps: readonly Step[] } {
  const { scope } = making;
  const found: Parameter[] = [];
  const pass = (
    variable: Variable,
    takes: Parameter["takes"],
    position: number | null,
  ): void => {
    found.push({ variable, takes, position, type: null, decorators: [] });
  };
  let position: number | null = 0;
  const steps = making.steps(() => {
    for (const parameter of parametersIn(field(node, "parameters")).given) {
      if (parameter.type === DESTRUCTURED) {
        const whole = making.temporary();
        pass(whole, "position", position);
        takeApart(parameter, () => readOf(whole, at(parameter)), making);
        position = position === null ? null : position + 1;
        continue;
      }
      for (const { name, takes } of takenBy(parameter)) {
        const variable = scope.locals.get(name)?.variable;
        if (variable === undefined) {
          continue;
        }
        pass(variable, takes, takes === "position" ? position : null);
        // After `*rest` the place in the call doesn't say which one it is.
        if (takes === "otherPositions") {
          position = null;
        }
        position =
          takes === "position" && position !== null ? position + 1 : position;
      }
      worksOutDefault(parameter, making);
    }
  });
  if (!scope.namesItsParameters) {
    for (const { variable } of scope.passed) {
      pass(variable, "position", placeOfImplicit(variable.name ?? "it"));
    }
  }
  const { blockPassed } = scope;
  if (
    blockPassed !== null &&
    !found.some(({ variable }) => variable === blockPassed)
  ) {
    pass(blockPassed, "block", null);
  }
  return { parameters: found, steps };
}

/** Ruby works a default out at each call, after the parameters before it. */
function worksOutDefault(parameter: RbNode, making: Making): void {
  const value = field(parameter, "value");
  const name = field(parameter, "name");
  const variable =
    name === null ? undefined : making.scope.locals.get(name.text)?.variable;
  if (value === null || name === null || variable === undefined) {
    return;
  }
  making.push({
    kind: "if",
    ...added(parameter),
    test: { kind: "isLeftOut", ...at(name), of: variable },
    steps: making.steps(() =>
      making.push({
        kind: "write",
        ...added(parameter),
        value: making.expression(value),
        to: readOf(variable, at(name)),
        changesValue: false,
      }),
    ),
    otherwise: [],
  });
}

export { definesIn };
