/**
 * The patterns a unit is read with, once its parameters have roles.
 *
 * A pack can point a response pattern at a parameter by role instead of
 * by position, because a Nest handler takes `@Res()` wherever it likes.
 * Each unit gets those patterns with the position its own parameter has
 * the role at, and without the ones whose role none of its parameters
 * has. Everything that reads a pattern after that sees a position.
 *
 * The same roles say whether the handler sends its own response. Nest
 * sends what a handler returns unless the handler takes `@Res()` or
 * `@Next()`, and a decorator that passes `{ passthrough: true }` gives
 * the response back to Nest.
 */

import { Node, SyntaxKind } from "ts-morph";

import { propertyOf } from "./discovery/resolveValue.js";

import type {
  InputMappingPattern,
  RawParameter,
  StatusWritePattern,
  TerminalPattern,
} from "@suss/extractor";
import type { FunctionRoot } from "./conditions.js";
import type { ResolutionStore } from "./facts/store.js";

/** Where each role is among a unit's parameters. */
export type RolePositions = ReadonlyMap<string, number>;

export function rolePositionsOf(
  params: readonly RawParameter[],
): RolePositions {
  const positions = new Map<string, number>();
  for (const param of params) {
    if (param.role !== null && !positions.has(param.role)) {
      positions.set(param.role, param.position);
    }
  }
  return positions;
}

/** The terminals with each parameter role replaced by its position in this unit. */
export function terminalsAtRoles(
  terminals: readonly TerminalPattern[],
  roles: RolePositions,
): TerminalPattern[] {
  return terminals.flatMap((pattern) => {
    const { match } = pattern;
    if (
      match.type !== "parameterMethodCall" ||
      match.parameterRole === undefined
    ) {
      return [pattern];
    }
    const position = roles.get(match.parameterRole);
    if (position === undefined) {
      return [];
    }
    const { parameterRole: _role, ...rest } = match;
    return [{ ...pattern, match: { ...rest, parameterPosition: position } }];
  });
}

/** The status writes with each parameter role replaced by its position in this unit. */
export function statusWritesAtRoles(
  writes: readonly StatusWritePattern[],
  roles: RolePositions,
): StatusWritePattern[] {
  return writes.flatMap((write) => {
    if (write.parameterRole === undefined) {
      return [write];
    }
    const position = roles.get(write.parameterRole);
    if (position === undefined) {
      return [];
    }
    const { parameterRole: _role, ...rest } = write;
    return [{ ...rest, parameterPosition: position }];
  });
}

/**
 * Whether the handler sends its own response, because it takes a
 * parameter the input mapping says takes the response over, and no such
 * parameter's decorator hands the response back to the framework.
 */
export function takesResponse(
  func: FunctionRoot,
  mapping: InputMappingPattern,
  params: readonly RawParameter[],
  resolution: ResolutionStore | undefined,
): boolean {
  if (
    mapping.type !== "decoratedParams" ||
    mapping.takesResponse === undefined
  ) {
    return false;
  }
  const { roles, unlessOption } = mapping.takesResponse;
  const taking = params.filter(
    (param) => param.role !== null && roles.includes(param.role),
  );
  if (taking.length === 0) {
    return false;
  }
  if (unlessOption === undefined) {
    return true;
  }
  const declared = func.getParameters();
  return !taking.some((param) =>
    declared[param.position]
      ?.getDecorators()
      .some((decorator) =>
        setsOption(decorator.getArguments()[0], unlessOption, resolution),
      ),
  );
}

function setsOption(
  options: Node | undefined,
  name: string,
  resolution: ResolutionStore | undefined,
): boolean {
  if (options === undefined || !Node.isObjectLiteralExpression(options)) {
    return false;
  }
  return (
    propertyOf(options, name, resolution)?.getKind() === SyntaxKind.TrueKeyword
  );
}
