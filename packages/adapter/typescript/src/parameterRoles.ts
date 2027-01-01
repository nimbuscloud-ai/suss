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
import { isOnParameter } from "./terminals/shared.js";
import { earlierStatusWrite } from "./terminals/statusWrites.js";

import type {
  ContentTypeWritePattern,
  InputMappingPattern,
  ParameterAddress,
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

/**
 * An address with its role replaced by the position that role has in
 * this unit. Null when none of the unit's parameters has the role.
 */
export function addressAtRoles<A extends ParameterAddress>(
  address: A,
  roles: RolePositions,
): A | null {
  if (address.parameterRole === undefined) {
    return address;
  }
  const position = roles.get(address.parameterRole);
  if (position === undefined) {
    return null;
  }
  const { parameterRole: _role, ...rest } = address;
  return { ...rest, parameterPosition: position } as A;
}

/** The terminals with each parameter role replaced by its position in this unit. */
export function terminalsAtRoles(
  terminals: readonly TerminalPattern[],
  roles: RolePositions,
): TerminalPattern[] {
  return terminals.flatMap((declared) => {
    const pattern = withStatusFromRead(declared);
    const { match } = pattern;
    if (!isOnParameter(match)) {
      return [pattern];
    }
    const moved = addressAtRoles(match, roles);
    return moved === null ? [] : [{ ...pattern, match: moved }];
  });
}

/**
 * A terminal that takes its status from an earlier write sends the
 * status written on its path, and the `otherwise` status on a path that
 * wrote none, which is what the rest of the reading knows a pattern's
 * default and written status by.
 */
function withStatusFromRead(pattern: TerminalPattern): TerminalPattern {
  const { statusFrom } = pattern;
  if (statusFrom === undefined) {
    return pattern;
  }
  return {
    ...pattern,
    extraction: {
      ...pattern.extraction,
      defaultStatusCode: statusFrom.otherwise,
      sendsWrittenStatus: true,
    },
  };
}

/** The status writes with each parameter role replaced by its position in this unit. */
export function statusWritesAtRoles(
  writes: readonly StatusWritePattern[],
  roles: RolePositions,
): StatusWritePattern[] {
  return writes.flatMap((write) => {
    const moved = addressAtRoles(write, roles);
    return moved === null ? [] : [moved];
  });
}

/** The content-type writes with each parameter role replaced by its position in this unit. */
export function contentTypeWritesAtRoles(
  writes: readonly ContentTypeWritePattern[],
  roles: RolePositions,
): ContentTypeWritePattern[] {
  return writes.flatMap((write) => {
    const moved = addressAtRoles(write, roles);
    return moved === null ? [] : [moved];
  });
}

/** The writes the terminals' `statusFrom` take their status from, once each, at this unit's positions. */
export function earlierWritesAtRoles(
  terminals: readonly TerminalPattern[],
  roles: RolePositions,
): StatusWritePattern[] {
  const writes = new Map(
    terminals.flatMap(({ statusFrom }) => {
      if (statusFrom === undefined) {
        return [];
      }
      const write = earlierStatusWrite(statusFrom.earlier);
      return [[JSON.stringify(write), write] as const];
    }),
  );
  return statusWritesAtRoles([...writes.values()], roles);
}

/**
 * The parameter the handler sends its own response through: the first
 * one the input mapping says takes the response over, when no such
 * parameter's decorator hands the response back to the framework. Null
 * when the framework sends the response.
 */
export function responseTakenBy(
  func: FunctionRoot,
  mapping: InputMappingPattern,
  params: readonly RawParameter[],
  resolution: ResolutionStore | undefined,
): string | null {
  if (
    mapping.type !== "decoratedParams" ||
    mapping.takesResponse === undefined
  ) {
    return null;
  }
  const { roles, unlessOption } = mapping.takesResponse;
  const taking = params.filter(
    (param) => param.role !== null && roles.includes(param.role),
  );
  const first = taking[0];
  if (first === undefined) {
    return null;
  }
  if (unlessOption === undefined) {
    return first.name;
  }
  const declared = func.getParameters();
  const handedBack = taking.some((param) =>
    declared[param.position]
      ?.getDecorators()
      .some((decorator) =>
        setsOption(decorator.getArguments()[0], unlessOption, resolution),
      ),
  );
  return handedBack ? null : first.name;
}

/**
 * The terminals of a handler that sends its own response. A pattern for
 * what the framework sends doesn't apply there, but a path that ends at
 * one still ends, and the response on it is sent by code suss didn't
 * read, through the parameter named `taker`.
 */
export function terminalsWithResponseTaken(
  terminals: readonly TerminalPattern[],
  taker: string | null,
): TerminalPattern[] {
  if (taker === null) {
    return [...terminals];
  }
  return terminals.map((pattern) =>
    pattern.whenFrameworkResponds === true
      ? { ...pattern, extraction: { unreadSend: { statusText: taker } } }
      : pattern,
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
