/**
 * The middleware a Go route runs: what its router and its registration
 * list, and the calls written around its handler or around a router it is
 * served through.
 *
 * Each piece becomes a reference on the route's unit and a unit of its
 * own. One suss can't read is a reference to no unit, which the checker
 * reads as middleware that may send any status. DESIGN.md's Routes
 * section says how each library's middleware is read.
 */

import { goNodeAt } from "./factSource.js";
import { localDeclarationOf } from "./facts/names.js";
import { functionsIn } from "./functionNames.js";
import {
  fileOfKey,
  functionAt,
  handlerOf,
  isWithin,
  namedFunctionAround,
  nodeOf,
  WRAPPING_DEPTH,
  withBudget,
} from "./handlerReads.js";
import { parametersWritten } from "./handlerTypes.js";
import { peelParens } from "./values/nodes.js";
import { isParameter, mayBeSetAgain } from "./valuesBefore.js";
import { returnedBy } from "./valuesLost.js";

import type { WrapperReference } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { ValueOps, WrapperUnread } from "@suss/extractor";
import type {
  AroundHandler,
  GoFunctionAt,
  GoWrapperForm,
  HandlerReading,
} from "./handlerReads.js";
import type { GoHandlerTypes } from "./handlerTypes.js";
import type { GoNode } from "./parser.js";

/** The middleware a route runs, as references for its unit and the functions they point at. */
export interface RouteWrappers {
  readonly references: readonly WrapperReference[];
  /** The function each reference that read points at, with the name the reference gives it. */
  readonly units: readonly WrapperFunction[];
}

/** A function some route runs as middleware, under the name its references give it. */
export interface WrapperFunction {
  readonly at: GoFunctionAt;
  readonly name: string;
  /** For middleware handed the next handler, the parameter it is handed in. */
  readonly next: NextParameter | null;
}

/** The parameter a function is handed the next handler in. */
export interface NextParameter {
  readonly fn: GoNode;
  /** The file the function is written in, which the handler it returns need not be. */
  readonly file: string;
  readonly position: number;
}

/** Where a route was registered, for a reference to middleware suss could not read. */
export interface RegisteredAt {
  readonly file: string;
  readonly line: number;
}

/** The middleware one registration puts around what it registers. */
export interface WrapperLayer {
  /** What the scopes and the registration itself list. */
  readonly listed: readonly ValueOps[];
  /** Each registration that may put something around that suss can't say. */
  readonly unread: readonly WrapperUnread[];
  /** The calls written around the handler value itself. */
  readonly around: readonly AroundHandler[];
  readonly reading: HandlerReading;
  readonly registered: RegisteredAt;
}

/** The middleware a route runs, outermost first, from the outermost layer in. */
export function routeWrappers(layers: readonly WrapperLayer[]): RouteWrappers {
  const read = layers.map(layerWrappers);
  return {
    references: read.flatMap((one) => one.references),
    units: read.flatMap((one) => one.units),
  };
}

function layerWrappers(layer: WrapperLayer): RouteWrappers {
  const { listed, unread, around, registered } = layer;
  const reading = withBudget(layer.reading);
  const form = reading.words.wrapperForm;
  if (form === undefined) {
    return { references: [], units: [] };
  }
  const functionsOf = WRAPPER_FUNCTIONS[form];
  const listedAs = (value: ValueOps): LayerPiece => ({
    written: callWritten(
      {
        fn: form === "takesNext" ? (value.function?.() ?? null) : null,
        written: value.source?.() ?? "",
      },
      reading,
    ),
    site: value.site?.() ?? null,
    found: functionsOf(value, reading),
  });
  const unreadAs = ({ call, wrappers }: WrapperUnread): LayerPiece[] => {
    const written = `${call.calleeText()}(...)`;
    return wrappers === undefined
      ? [{ written, site: call.site?.() ?? null, found: null }]
      : wrappers.map((value) => ({
          ...listedAs(value),
          mayNotRun: `only some ways to this route call ${written}`,
        }));
  };
  const unreadAfter = (count: number): LayerPiece[] =>
    unread
      .filter(({ after = listed.length }) => after === count)
      .flatMap(unreadAs);
  const read: LayerPiece[] = [
    ...listed.flatMap((value, at) => [...unreadAfter(at), listedAs(value)]),
    ...unreadAfter(listed.length),
    ...around.map((one) => ({
      written: callWritten(one, reading),
      site: one.site,
      found: returnedHandlers(one.fn, null, reading, 0),
      ...(one.isOnSomeWays ? { mayNotRun: onlySomeWaysRun(one.written) } : {}),
    })),
  ];
  return {
    references: read.flatMap(({ written, site, found, mayNotRun }) => {
      const doubt = mayNotRun === undefined ? {} : { mayNotRun };
      return found === null
        ? [
            {
              ...placeOf(site, reading.db, registered),
              name: written,
              ...doubt,
            },
          ]
        : found.map((one) => ({ ...referenceTo(one), ...doubt }));
    }),
    units: read.flatMap(({ found }) => found ?? []),
  };
}

/** Why middleware that is around only some ways to a route may not run. */
export function onlySomeWaysRun(middleware: string): string {
  return `only some ways to this route run ${middleware}`;
}

/**
 * What to call the middleware `auth(next)` when suss can't read it. `fn`
 * is `auth` when that is a function of the project. With its name alone,
 * a reader would find the summary of `auth`, and what `auth` returns isn't
 * what the middleware sends, except when it only hands `next` back.
 */
function callWritten(
  { fn, written }: Pick<AroundHandler, "fn" | "written">,
  reading: HandlerReading,
): string {
  return fn === null || written.endsWith(")") || handsNextBack(fn, reading)
    ? written
    : `${written}(...)`;
}

/** Whether `func logged(next http.Handler) http.Handler { return next }` returns what it was handed on every way out. */
function handsNextBack(fn: ValueOps, reading: HandlerReading): boolean {
  const at = functionAt(fn, reading.db);
  const next = at === null ? null : nextParameterOf(at, reading.types);
  const returned = fn.returns?.() ?? [];
  return (
    at !== null &&
    next !== null &&
    returned.length > 0 &&
    returned.every((value) => value.parameterAt?.(fn) === next.position) &&
    !returnsParameterSetAgain(at.node)
  );
}

/** Whether a function returns `next` after `next = wrap(next)`, which the facts still take for what it was handed. */
function returnsParameterSetAgain(fn: GoNode): boolean {
  return returnedBy(fn, 0).some(({ node }) => {
    const read = peelParens(node);
    const declared = localDeclarationOf(read)?.declaration.name;
    return (
      declared !== undefined && isParameter(declared) && mayBeSetAgain(read)
    );
  });
}

/** One piece of middleware in a layer. */
interface LayerPiece {
  readonly written: string;
  readonly site: string | null;
  /** The functions it runs, or null when suss can't read it. */
  readonly found: readonly WrapperFunction[] | null;
  /** Why it may not run for the route, when it may not. */
  readonly mayNotRun?: string;
}

/** Where middleware suss can't read is written, or where the route was registered when that has no place. */
function placeOf(
  site: string | null,
  db: Database,
  registered: RegisteredAt,
): RegisteredAt {
  const node = site === null ? null : goNodeAt(db, site);
  return site === null || node === null
    ? { file: registered.file, line: registered.line }
    : { file: fileOfKey(site), line: node.startPosition.row + 1 };
}

function referenceTo(found: WrapperFunction): WrapperReference {
  return {
    file: found.at.file,
    name: found.name,
    line: found.at.node.startPosition.row + 1,
  };
}

/** The functions a piece of middleware listed on a router runs, outermost first, by the library's form. */
const WRAPPER_FUNCTIONS: Record<
  GoWrapperForm,
  (value: ValueOps, reading: HandlerReading) => WrapperFunction[] | null
> = {
  handler: (value, reading) => {
    const read = handlerOf(value, reading);
    const at = read?.fn ? functionAt(read.fn, reading.db) : null;
    if (read === null || at === null) {
      return null;
    }
    const around = eachFunction(read.around, reading, 0);
    return around === null
      ? null
      : [...around, { at, name: labelOf(at, value, reading.db), next: null }];
  },
  takesNext: (value, reading) =>
    returnedHandlers(value.function?.() ?? null, value, reading, 0),
};

/** The functions each piece of middleware runs around a handler, or null when one of them does not read. */
function eachFunction(
  around: readonly AroundHandler[],
  reading: HandlerReading,
  depth: number,
): WrapperFunction[] | null {
  const each = around.map(({ fn }) =>
    returnedHandlers(fn, null, reading, depth),
  );
  return each.some((one) => one === null)
    ? null
    : each.flatMap((one) => one ?? []);
}

/**
 * The handler a function handed the next one returns, as the unit the
 * middleware is read on, named after the function that returns it. One
 * that returns `logged(audited(next))` runs both, outermost first. One
 * that returns two different handlers, or one suss can't read, is unread,
 * and a path that hands `next` straight back adds nothing.
 */
function returnedHandlers(
  fn: ValueOps | null,
  written: ValueOps | null,
  reading: HandlerReading,
  depth: number,
): WrapperFunction[] | null {
  const outer = fn === null ? null : functionAt(fn, reading.db);
  const isUnread =
    outer === null ||
    depth > WRAPPING_DEPTH ||
    returnsParameterSetAgain(outer.node);
  if (fn === null || isUnread) {
    return null;
  }
  const name =
    written === null
      ? (outer.name ?? "middleware")
      : labelOf(outer, written, reading.db);
  const labels = { name, next: nextParameterOf(outer, reading.types) };
  // What the route came through says nothing about a value written in here.
  const body: HandlerReading = { ...reading, handedAt: undefined, inside: fn };
  const runs = (fn.returns?.() ?? [])
    .filter((value) => (value.parameterAt?.(fn) ?? null) === null)
    .map((value) => functionsRun(value, labels, outer.node, body, depth));
  const [first] = runs;
  const isOne = runs.every((run) => sitesOf(run) === sitesOf(first ?? null));
  return first === undefined || !isOne ? null : first;
}

/** The first parameter that takes a handler, or null for a function without one. */
function nextParameterOf(
  { node: fn, file }: GoFunctionAt,
  types: GoHandlerTypes,
): NextParameter | null {
  const position = parametersWritten(fn).findIndex(
    ({ type }) => type !== null && types.isHandler(type),
  );
  return position === -1 ? null : { fn, file, position };
}

/** What runs when a middleware function returns this value: the calls around the next handler, and the handler it writes itself. */
function functionsRun(
  returned: ValueOps,
  labels: Pick<WrapperFunction, "name" | "next">,
  middleware: GoNode,
  reading: HandlerReading,
  depth: number,
): WrapperFunction[] | null {
  const read = handlerOf(returned, reading);
  if (read === null) {
    return null;
  }
  const around = eachFunction(read.around, reading, depth + 1);
  const node = nodeOf(read.fn, reading.db);
  // A handler written outside the middleware is the next one, which the calls are around.
  const isNext = read.around.length > 0 && !isWithin(node, middleware);
  if (around === null || read.fn === null || isNext) {
    return around;
  }
  const at = functionAt(read.fn, reading.db);
  return at === null ? null : [...around, { at, ...labels }];
}

function sitesOf(run: readonly WrapperFunction[] | null): string | null {
  return run === null
    ? null
    : run.map(({ at }) => `${at.file}:${at.node.startIndex}`).join(" ");
}

/**
 * What a function goes by where a value came to it. A literal a factory
 * returns goes by the factory's name. One written where the value is has
 * a number, so two on one line stay apart.
 */
export function labelOf(
  at: GoFunctionAt,
  written: ValueOps,
  db: Database,
): string {
  const place = nodeOf(written, db);
  const inFactory =
    place !== null &&
    namedFunctionAround(place)?.id !== namedFunctionAround(at.node)?.id;
  if (at.name !== null && (inFactory || at.node.type !== "func_literal")) {
    return at.name;
  }
  const numbered = functionsIn(at.node.tree.rootNode).find(
    ({ fn }) => fn.id === at.node.id,
  );
  return numbered?.name ?? at.name ?? "middleware";
}
