/**
 * The bodies of a Python file: one for the file, and one for each
 * function, class and generator expression in it.
 */

import {
  added,
  at,
  readOf,
  runsToTheEnd,
  written,
} from "@suss/resolution/body";

import { field } from "../ast.js";
import { goThrough } from "./expressions.js";
import { Making, partsOf } from "./making.js";
import { FileScopes, nameOfParameter, type Scope } from "./scopes.js";
import { none, PYTHON } from "./statements.js";

import type {
  Contents,
  Expression,
  Parameter,
  Step,
} from "@suss/resolution/body";
import type { PyNode, PyTree } from "../parser.js";

export type { FileScopes, Scope } from "./scopes.js";

/** The bodies of a file. The steps of each are made when somebody reads them. */
export const bodiesIn = (path: string, root: PyNode): FileScopes =>
  new FileScopes(path, root, contentsOf);

interface KnownBodies {
  readonly bodies: FileScopes;
  readonly path: string;
}

const byTree = new WeakMap<PyTree, KnownBodies>();

/**
 * The same for a file of the project, which every reader of the file shares.
 * The path is only in the keys of the bodies, so a caller that doesn't use
 * any key may leave it out.
 */
export function bodiesOf(root: PyNode, path?: string): FileScopes {
  const known = byTree.get(root.tree);
  if (known !== undefined && (path === undefined || path === known.path)) {
    return known.bodies;
  }
  const bodies = bodiesIn(path ?? "", root);
  byTree.set(root.tree, { bodies, path: path ?? "" });
  return bodies;
}

function contentsOf(node: PyNode, scope: Scope, file: FileScopes): Contents {
  const making = new Making(scope, file, PYTHON);
  const read = CONTENTS[node.type] ?? wholeFile;
  return read(node, making);
}

type ReadsContents = (node: PyNode, making: Making) => Contents;

const onlySteps = (steps: readonly Step[]): Contents => ({
  receiver: null,
  parameters: [],
  returnType: null,
  steps,
});

const wholeFile: ReadsContents = (node, making) =>
  onlySteps(making.block(node));

const CONTENTS: Readonly<Record<string, ReadsContents>> = {
  class_definition: (node, making) =>
    onlySteps(making.block(field(node, "body"))),
  function_definition: (node, making) => ({
    ...firstLineOf(node, making),
    steps: [
      ...defaultsOf(node, making),
      ...endingInReturn(node, making.block(field(node, "body")), making),
    ],
  }),
  lambda: (node, making) => ({
    ...firstLineOf(node, making),
    steps: [
      ...defaultsOf(node, making),
      ...making.steps(() => {
        const value = field(node, "body");
        returnAdded(
          node,
          value === null ? none(node) : making.expression(value),
          making,
        );
      }),
    ],
  }),
  generator_expression: generatorContents,
};

// ---------------------------------------------------------------------------
// The first line of a function
// ---------------------------------------------------------------------------

function firstLineOf(node: PyNode, making: Making): Omit<Contents, "steps"> {
  const returned = field(node, "return_type");
  return {
    receiver: null,
    parameters: parametersOf(node, making),
    returnType: returned === null ? null : typeOf(returned, making),
  };
}

/** A type can use what's around the function, and none of its parameters. */
const typeOf = (type: PyNode, making: Making): Expression =>
  making.inScope(making.scope.firstLine ?? making.scope, () =>
    making.withoutSteps(type),
  );

function parametersOf(node: PyNode, making: Making): Parameter[] {
  const listed = partsOf(field(node, "parameters"));
  const slash = listed.findIndex(({ type }) => type === "positional_separator");
  const found: Parameter[] = [];
  let isPastTheStar = false;
  let position = 0;
  listed.forEach((parameter, index) => {
    const splat = splatOf(parameter);
    if (parameter.type === "keyword_separator") {
      isPastTheStar = true;
    }
    const name = nameOfParameter(parameter);
    const variable =
      name === null ? undefined : making.scope.names.get(name.text);
    if (variable === undefined) {
      return;
    }
    const byPlace = splat === null && !isPastTheStar;
    const type = field(parameter, "type");
    found.push({
      variable,
      takes: splat ?? takesOf(isPastTheStar, index < slash),
      position: byPlace ? position : null,
      type: type === null ? null : typeOf(type, making),
      decorators: [],
    });
    position += byPlace ? 1 : 0;
    isPastTheStar ||= splat === "otherPositions";
  });
  return found;
}

function takesOf(
  isPastTheStar: boolean,
  isBeforeTheSlash: boolean,
): Parameter["takes"] {
  if (isPastTheStar) {
    return "name";
  }
  return isBeforeTheSlash ? "position" : "positionOrName";
}

const SPLATS: Readonly<Record<string, "otherPositions" | "otherNames">> = {
  list_splat_pattern: "otherPositions",
  dictionary_splat_pattern: "otherNames",
};

/** What `*rows` and `**options: str` take, or null for any other parameter. */
function splatOf(parameter: PyNode): "otherPositions" | "otherNames" | null {
  const inside =
    parameter.type === "typed_parameter" ? partsOf(parameter)[0] : parameter;
  return SPLATS[inside?.type ?? ""] ?? null;
}

function defaultsOf(node: PyNode, making: Making): Step[] {
  return partsOf(field(node, "parameters")).flatMap((parameter): Step[] => {
    const value = field(parameter, "value");
    const name = nameOfParameter(parameter);
    const variable =
      name === null ? undefined : making.scope.names.get(name.text);
    if (value === null || name === null || variable === undefined) {
      return [];
    }
    const kept = making.scope.defaults.get(parameter.id);
    return [
      {
        kind: "if",
        ...added(parameter),
        test: { kind: "isLeftOut", ...at(name), of: variable },
        steps: [
          {
            kind: "write",
            ...added(parameter),
            to: readOf(variable, at(name)),
            value:
              kept === undefined
                ? making.withoutSteps(value)
                : readOf(kept, at(value)),
            changesValue: false,
          },
        ],
        otherwise: [],
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// The end of a function
// ---------------------------------------------------------------------------

/** A function that gets to its end gives back `None`. */
function endingInReturn(
  node: PyNode,
  steps: readonly Step[],
  making: Making,
): readonly Step[] {
  return runsToTheEnd(steps)
    ? [...steps, ...making.steps(() => returnAdded(node, none(node), making))]
    : steps;
}

function returnAdded(node: PyNode, value: Expression, making: Making): void {
  making.push({
    kind: "return",
    ...added(node),
    values: [value],
    results: [],
    from: making.scope.body,
  });
}

/** `(row.id for row in rows)` gets what `rows` gave, and gives out one `row.id` after the other. */
function generatorContents(node: PyNode, making: Making): Contents {
  const [body, first, ...clauses] = partsOf(node);
  if (body === undefined || first === undefined) {
    return onlySteps([]);
  }
  const rows = making.temporary();
  return {
    receiver: null,
    parameters: [
      {
        variable: rows,
        takes: "position",
        position: 0,
        type: null,
        decorators: [],
      },
    ],
    returnType: null,
    steps: making.steps(() => {
      goThrough(first, readOf(rows, at(first)), clauses, making, () =>
        making.push({
          kind: "giveOut",
          ...written(body),
          value: making.expression(body),
          each: false,
          into: null,
        }),
      );
      returnAdded(node, none(node), making);
    }),
  };
}
