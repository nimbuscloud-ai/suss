/**
 * What one argument registers where a framework takes middleware, in
 * `app.use(...)` or before a route's handler: a function, each one in a
 * list, or whichever one the code picks as it runs.
 *
 * A value suss can't follow to a function stays in the result, so that
 * whoever reads it can say so. Where the code picks one of several, each
 * comes with the reason it may not run.
 */

import { Node } from "ts-morph";

import { factKeyOf } from "../facts/extract.js";
import { peelValue } from "../walk/unwrap.js";
import { importedFromPackage } from "./importScan.js";
import { changeToList } from "./listChanges.js";
import { type ListedValues, listedValuesOf } from "./mountLoop.js";
import { pickedValuesOf } from "./pickedValues.js";
import {
  arrayElementsOf,
  arrayLiteralOf,
  functionValueOf,
  functionValuesOf,
  writtenNodeOf,
} from "./resolveValue.js";
import { oneLineOf } from "./shared.js";
import { leftmostName } from "./wrappedExport.js";

import type { Type } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";

/** One value an argument registers. */
export interface RegisteredFunction {
  /** Where the code writes it. */
  written: Node;
  /** The function it comes to, or null when suss couldn't follow it to one. */
  target: FunctionRoot | null;
  /** Why it may not run, when the code picks it out of several. */
  mayNotRun?: string;
}

export interface Registered {
  functions: readonly RegisteredFunction[];
  /** What may change the list they come from. */
  changedAt: ListedValues["changedAt"];
}

export function registeredBy(
  argument: Node,
  resolution: ResolutionStore | undefined,
): Registered {
  return registeredIn(argument, resolution, new Set());
}

/** `open` has the lists the argument is in, which ends one that spreads itself. */
function registeredIn(
  argument: Node,
  resolution: ResolutionStore | undefined,
  open: ReadonlySet<Node>,
): Registered {
  const target = functionValueOf(argument, resolution);
  if (target !== null || isText(argument)) {
    return { functions: [{ written: argument, target }], changedAt: null };
  }

  const value = Node.isSpreadElement(argument)
    ? argument.getExpression()
    : argument;
  const listed = listedValuesOf(value, resolution);
  if (listed === null) {
    return (
      partlyListed(value, resolution, open) ?? {
        functions: pickedFunctions(value, resolution),
        changedAt: null,
      }
    );
  }
  const targets = functionValuesOf(listed.values, resolution);
  return {
    functions: listed.values.flatMap((written): RegisteredFunction[] => {
      const found = targets.get(written) ?? null;
      return found === null
        ? pickedFunctions(written, resolution)
        : [{ written, target: found }];
    }),
    changedAt: listed.changedAt,
  };
}

/** What a list registers when one part of it can't be read, since the rest still runs. Null for anything else, and for an empty list. */
function partlyListed(
  value: Node,
  resolution: ResolutionStore | undefined,
  open: ReadonlySet<Node>,
): Registered | null {
  const list = arrayLiteralOf(value, resolution);
  const elements = arrayElementsOf(value, resolution) ?? [];
  if (list === null || elements.length === 0 || open.has(list)) {
    return null;
  }
  const inside = new Set(open).add(list);
  const parts = elements.map((one) => registeredIn(one, resolution, inside));
  const changes = [
    changeToList(list, value),
    ...parts.map(({ changedAt }) => changedAt),
  ];
  return {
    functions: parts.flatMap(({ functions }) => functions),
    changedAt: changes.find((change) => change !== null) ?? null,
  };
}

/**
 * Each function the code may pick for this value, or the value itself
 * when it picks none. One it picks may be a pick again, as in
 * `guards[mode] ?? requireAuth`. `within` ends a value that comes back
 * to itself.
 */
function pickedFunctions(
  value: Node,
  resolution: ResolutionStore | undefined,
  within: ReadonlySet<Node> = new Set(),
): RegisteredFunction[] {
  const picked = within.has(value) ? null : pickedValuesOf(value, resolution);
  if (picked === null) {
    return [{ written: value, target: null }];
  }
  // One side may be a list, as in `...(isProd ? [limiter] : [])`.
  const values = picked.values
    .flatMap((one) => listedValuesOf(one, resolution)?.values ?? [one])
    .filter((one) => !isNothing(one));
  const targets = functionValuesOf(values, resolution);
  const inside = new Set(within).add(value);
  const mayNotRun = `suss couldn't tell whether \`${oneLineOf(value)}\` gives this one`;
  return [
    ...values.flatMap((written) => {
      const target = targets.get(written) ?? null;
      const found =
        target === null
          ? pickedFunctions(written, resolution, inside)
          : [{ written, target }];
      return found.map((one) => ({ ...one, mayNotRun }));
    }),
    ...(picked.complete ? [] : [{ written: value, target: null }]),
  ];
}

const NO_NAMES: ReadonlySet<string> = new Set();

/** What a value suss couldn't follow to a function may be, going by its type and by where it comes from. */
export type UnfollowedKind =
  | "middleware"
  /** An app or a router, whose routes suss reads or lists elsewhere. */
  | "router"
  | "neither"
  | "unknown";

/**
 * `method` is the one that registers middleware, which a router has too.
 * `routables` are the names the framework exports its apps and routers
 * under. The checker keeps the name of a type whose package isn't
 * installed, so `express.Router[]` still says these are routers.
 */
export function unfollowedKindOf(
  written: Node,
  method: string,
  routables: ReadonlySet<string> = NO_NAMES,
): UnfollowedKind {
  if (isText(written)) {
    return "neither";
  }
  const types = typesOf(written);
  if (types.some((type) => type.isAny() || type.isUnknown())) {
    return types.some((type) =>
      routables.has(type.getAliasSymbol()?.getName() ?? ""),
    )
      ? "router"
      : "unknown";
  }

  if (types.some((type) => type.getProperty(method) !== undefined)) {
    return "router";
  }
  return types.some((type) => type.getCallSignatures().length > 0)
    ? "middleware"
    : "neither";
}

/**
 * Whether the first of several arguments is middleware. Anything else is
 * the path of the others. Without types, a call counts as middleware and
 * so does what a package exports, since neither is how a path is written.
 */
export function isMiddlewareFirst(
  functions: readonly RegisteredFunction[],
  method: string,
  resolution: ResolutionStore | undefined,
): boolean {
  return functions.some(({ written, target }) => {
    if (target !== null) {
      return true;
    }
    const kind = unfollowedKindOf(written, method);
    return (
      kind === "middleware" ||
      kind === "router" ||
      (kind === "unknown" &&
        (Node.isCallExpression(factKeyOf(written)) ||
          fromPackage(written, resolution)))
    );
  });
}

/** How many parameters a value suss couldn't follow takes, or null when it has no type that says. */
export function parametersTakenBy(written: Node): number | null {
  const [signature] = typesOf(written).flatMap((type) =>
    type.getCallSignatures(),
  );
  return signature?.getParameters().length ?? null;
}

/** Whether a package gives it, written there as `helmet()` or kept in a constant first. */
export function fromPackage(
  entry: Node,
  resolution: ResolutionStore | undefined,
): boolean {
  const written = [entry, writtenNodeOf(entry, resolution)];
  return written.some((value) => {
    if (value === null) {
      return false;
    }
    const made =
      Node.isCallExpression(value) || Node.isNewExpression(value)
        ? value.getExpression()
        : value;
    return importedFromPackage(value.getSourceFile(), leftmostName(made));
  });
}

/** What the value may be: each side of a union, and the element of a list. */
function typesOf(written: Node): Type[] {
  const given = written.getType();
  // Without its nulls, a type the checker couldn't find loses its name.
  const type = given.isAny() ? given : given.getNonNullableType();
  return (type.isUnion() ? type.getUnionTypes() : [type]).map(
    (one) => one.getArrayElementType() ?? one,
  );
}

function isText(value: Node): boolean {
  const written = peelValue(value);
  return (
    Node.isStringLiteral(written) ||
    Node.isNoSubstitutionTemplateLiteral(written) ||
    Node.isTemplateExpression(written) ||
    Node.isRegularExpressionLiteral(written)
  );
}

/** `undefined`, `null` or `false`, which is how a condition leaves middleware out. */
function isNothing(value: Node): boolean {
  const written = peelValue(value);
  return (
    Node.isNullLiteral(written) ||
    Node.isFalseLiteral(written) ||
    (Node.isIdentifier(written) && written.getText() === "undefined")
  );
}
