/**
 * Units for the routes a Go pack's route tables serve. Each route becomes
 * a handler unit on the function it runs, bound to the method and path it
 * is served at, with the parameters the pack says a handler takes and the
 * middleware around it. A route whose handler is no function suss reads
 * is a unit announced at its registration, and one whose path did not
 * read is a unit with no path that says why. What a handler sends is read
 * elsewhere, so every unit here starts with no branches.
 *
 * A route registered in test code, or one whose handler is written
 * there, is test code too, and its summary says so. DESIGN.md says how
 * each library's paths, handlers and middleware are read.
 */

import { patternHole, rangedHole, restBinding } from "@suss/behavioral-ir";
import { assembleSummary } from "@suss/extractor";
import { RoutesRun } from "@suss/recognize";

import { goRouteFunctions } from "./callerConditions.js";
import { functionAt, onlyRead, sharedFunction } from "./handlerReads.js";
import { goHandlerTypes, parametersWritten } from "./handlerTypes.js";
import { inOneOrder } from "./inOneOrder.js";
import { goRouteSets, programReaders } from "./pack.js";
import { filesServingNilElsewhere, libraryServers } from "./programServers.js";
import {
  isTestFile,
  placeRoutes,
  registeredRoutes,
  routerOf,
} from "./registeredRoutes.js";
import { mountedOn, tableMounts } from "./routerMounts.js";
import { importedEntries, servedBesideOf } from "./servedBeside.js";
import { sharedPlaces } from "./sharedPlaces.js";
import { labelOf, onlySomeWaysRun, routeWrappers } from "./wrappers.js";

import type {
  BehavioralSummary,
  CodeUnitKind,
  ServedBesideEntry,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  ExtractorOptions,
  InputMappingPattern,
  RawCodeStructure,
  RawParameter,
} from "@suss/extractor";
import type { GoFunctionAt, GoHandlerWords } from "./handlerReads.js";
import type { LostAt } from "./lostRouters.js";
import type {
  GoPack,
  GoPackFile,
  GoRoutePattern,
  ProgramReaders,
} from "./pack.js";
import type { GoNode } from "./parser.js";
import type {
  PathUnread,
  PlacedRoute,
  PlacedRoutes,
  Registration,
  RouteContext,
} from "./registeredRoutes.js";
import type { GoServedBesideWords } from "./servedBeside.js";
import type { SharedPlaces } from "./sharedPlaces.js";
import type { NextParameter, RegisteredAt, RouteWrappers } from "./wrappers.js";

/** How a library writes a path parameter. */
export type GoPathSyntax =
  /** `:id` for one segment and `*rest` for the rest of the path, as gin writes them. */
  | "colons"
  /** `{id}` or `{id:[0-9]+}` for one segment and a bare `*` for the rest, as chi writes them. */
  | "braces"
  /** `{id}`, `{rest...}` and `{$}`, and a trailing slash serving everything under it, as Go's ServeMux reads them. */
  | "serveMux";

/** A route table and what a pack says about the routes it serves. */
export interface GoRouteDiscoveryPattern
  extends GoRoutePattern,
    GoHandlerWords {
  /** How the library writes a path parameter. Unset reads the path as written. */
  readonly pathSyntax?: GoPathSyntax;
  /** Which parameter of a handler is which part of the request. */
  readonly inputMapping?: InputMappingPattern;
  /** Why a route has no path, worded for this library, by the reason the table gives. */
  readonly unread?: Partial<Record<PathUnread, string>>;
}

/** A Go pack with the words route discovery reads. */
export interface GoRoutePack extends GoPack {
  readonly routes?: readonly GoRouteDiscoveryPattern[];
  readonly servedBeside?: GoServedBesideWords;
  /** True when the framework matches routes in registration order rather than by path specificity. */
  readonly routesInOrder?: boolean;
}

/** A unit discovery built: its structure so far, the function it reads, and whether it is test code. */
export interface GoUnit {
  readonly pack: GoRoutePack;
  /** The unit as far as discovery reads it. Its branches are the response reader's to add. */
  readonly structure: RawCodeStructure;
  /** The function whose body runs, or null for a unit announced at its registration. */
  readonly fn: GoNode | null;
  readonly inTests: boolean;
}

/** A unit for one route, with where the route was registered. */
export interface GoRouteUnit extends GoUnit {
  readonly registered: RegisteredAt;
}

/** A unit for middleware a route runs. */
export interface GoWrapperUnit extends GoUnit {
  readonly fn: GoNode;
  /** For middleware handed the next handler, the parameter it is handed in. Calling that handler hands the request on. */
  readonly next: NextParameter | null;
}

/** What the route tables of a run come to. */
export interface GoRouteUnits {
  /** One unit for each route, and one for each route whose path or handler did not read. */
  readonly routes: readonly GoRouteUnit[];
  /** One unit for each function some route runs as middleware. */
  readonly wrappers: readonly GoWrapperUnit[];
  /** What each pack serves beside its routes, by the pack's name, to write on its routes' summaries. */
  readonly servedBeside: ReadonlyMap<string, readonly ServedBesideEntry[]>;
}

/** The route and middleware units the packs' route tables find over the files of a run. */
export function goRouteUnits(
  files: readonly GoPackFile[],
  packs: readonly GoRoutePack[],
  db: Database,
): GoRouteUnits {
  // TODO: call stateImplementations(db) from @suss/resolution here, once
  // it lands, so a handler reached through an interface with one
  // implementation is followed before any route table reads it.
  const byPath = new Map(files.map((file) => [file.parsed.path, file]));
  const readers = programReaders(files, packs, db);
  const routesRun = new RoutesRun(
    goRouteFunctions({ db, byPath, variables: readers.variables }),
  );
  const sets = new Map(
    goRouteSets(files, packs, db, readers).map((one) => [one.pattern, one]),
  );
  const tables = packs.flatMap((pack) =>
    (pack.routes ?? []).flatMap((pattern) => {
      const read = sets.get(pattern);
      if (read === undefined) {
        return [];
      }
      const outcomes = routesRun.of(read.set.outcomes);
      return [
        {
          pack,
          pattern,
          set: { ...read.set, outcomes },
          flow: read.routerFlow,
        },
      ];
    }),
  );
  const outcomes = tables.flatMap(({ set }) => set.outcomes);
  const mounts = tables
    .flatMap(({ set }) => set.gaps)
    .flatMap((gap) => (gap.kind === "unread" ? (gap.mount ?? []) : []));
  // An import, or a router put in its place, may be all that gives the library's own router any routes.
  const routers = new Set(
    [
      ...outcomes.map(routerOf),
      ...mounts.map(mountedOn),
      readers.sharedRouter,
    ].filter((router) => router !== null),
  );
  const servedBeside = new Map<string, ServedBesideEntry[]>();
  const servesBeside = (pack: string, entries: ServedBesideEntry[]): void => {
    servedBeside.set(pack, [...(servedBeside.get(pack) ?? []), ...entries]);
  };
  const { byImport } = readers.routers;
  const read = tables.map(({ pack, pattern, set, flow }) => {
    const context: RouteContext = {
      pack,
      pattern,
      db,
      byPath,
      routesRun,
      types: goHandlerTypes(files, db, pattern.handlerType),
      routers,
      elsewhere: {
        handed: readers.handed,
        behind: readers.behind,
        sharedRouter: readers.sharedRouter,
        whenUsed: readers.whenUsed,
      },
      filledByImport: byImport.length > 0 ? readers.sharedRouter : null,
      flow,
      readPath: (path) => routePathOf(path, pattern.pathSyntax),
    };
    return {
      context,
      routes: registeredRoutes(set.outcomes, context),
      mounts: tableMounts(set, context),
    };
  });
  const [owning = null] = read.filter(
    ({ context }) => context.pattern.sharedRouter !== undefined,
  );
  const shared =
    owning === null ? null : programCopies(files, owning.context, readers);
  const { placed, placesOf, followed, unreadMounts } = placeRoutes(
    read.flatMap(({ routes }) => routes),
    read.flatMap(({ mounts }) => mounts),
    files,
    shared,
  );
  for (const { pack, pattern, set } of tables) {
    const gaps = set.gaps.filter((gap) => !followed.has(gap));
    servesBeside(
      pack.name,
      servedBesideOf({ ...set, gaps }, files, {
        words: pack.servedBeside ?? {},
        table: pattern.table,
        db,
        readPath: (path) => routePathOf(path, pattern.pathSyntax),
        placesOf,
      }),
    );
    if (shared !== null && pattern.sharedRouter !== undefined) {
      servesBeside(
        pack.name,
        importedEntries(byImport, {
          readPath: (path) => routePathOf(path, pattern.pathSyntax),
          shownPath: (file) => byPath.get(file)?.displayPath ?? file,
          placesOf: (one) => shared.copiesFilledBy(one).flatMap(placesOf),
        }),
      );
    }
  }

  for (const mount of unreadMounts) {
    servesBeside(mount.route.context.pack.name, [unreadMountEntry(mount)]);
  }
  const built = withRouteOrders(
    foldNarrowed(onceEach(placed.map(handlerUnits))),
  );
  const wrappers = new Map<string, GoWrapperUnit>();
  for (const unit of built.flatMap((one) => one.wrappers)) {
    const key = unitKey(unit);
    const seen = wrappers.get(key);
    // Middleware is test code only when every route that runs it is.
    wrappers.set(
      key,
      seen === undefined
        ? unit
        : { ...seen, inTests: seen.inTests && unit.inTests },
    );
  }
  return {
    routes: built.map(({ route }) => route),
    wrappers: [...wrappers.values()],
    servedBeside,
  };
}

/** Each program's copy of the router net/http builds, or null when no file uses it. */
function programCopies(
  files: readonly GoPackFile[],
  { pattern, db, types, routers, elsewhere }: RouteContext,
  { routers: { shared }, uses, routerTypes, startsServer }: ProgramReaders,
): SharedPlaces | null {
  if (shared === null) {
    return null;
  }
  return sharedPlaces(files, {
    shared,
    uses,
    reading: { words: pattern, db, types, routers, ...elsewhere },
    fromLibraries: libraryServers(startsServer, uses(), routerTypes),
    servingNil: filesServingNilElsewhere(uses(), db),
  });
}

/** A mount that may serve paths its routes don't have. Which paths isn't known, so the entry gives none. */
function unreadMountEntry({
  route: { context },
  step: { at, layer },
}: PlacedRoutes["unreadMounts"][number]): ServedBesideEntry {
  const { file, line } = at?.registered ?? layer.registered;
  return {
    by: "unread",
    file: shownPathOf(file, context),
    line,
    ...(at === null ? {} : { written: at.written }),
  };
}

/** The summary of a unit discovery built, once its branches are in, marked as test code when it is. */
export function goUnitSummary(
  unit: GoUnit,
  options?: ExtractorOptions,
): BehavioralSummary {
  const summary = assembleSummary(unit.structure, options);
  if (unit.inTests) {
    summary.location.inTests = true;
  }
  return summary;
}

/** A route's unit, and one for each function it runs as middleware. */
interface OutcomeUnits {
  readonly placed: PlacedRoute;
  readonly route: GoRouteUnit;
  readonly wrappers: readonly GoWrapperUnit[];
  readonly narrowedBy: readonly string[];
}

/**
 * The routes, less each one a test makes by handing its own router to a
 * function the program hands its router to as well. The two are one
 * registration served at one path, and the program serves it. A route
 * its router serves twice at one path has the middleware of both.
 */
function onceEach(built: readonly OutcomeUnits[]): OutcomeUnits[] {
  const keyOf = ({ route }: OutcomeUnits): string => {
    const { structure, registered } = route;
    const { file, span } = structure.identity;
    const served = structure.boundaryBinding?.semantics ?? null;
    return JSON.stringify([registered, served, file, span]);
  };
  const inProgram = new Set(
    built.filter(({ route }) => !route.inTests).map(keyOf),
  );
  const kept: OutcomeUnits[] = [];
  for (const one of built) {
    const key = keyOf(one);
    const same = kept.findIndex(
      ({ placed }, at) =>
        placed.route === one.placed.route &&
        keyOf(kept[at] as OutcomeUnits) === key,
    );
    const seen = kept[same];
    if (seen !== undefined) {
      kept[same] = sharingWrappers(seen, one);
      continue;
    }

    if (!one.route.inTests || !inProgram.has(key)) {
      kept.push(one);
    }
  }
  return kept;
}

/**
 * Folds two narrowed registrations that lead to the same function at the
 * same method and path into one summary whose `narrowedBy` lists what
 * narrows either of them.
 */
function withRouteOrders(built: readonly OutcomeUnits[]): OutcomeUnits[] {
  const byRouter = new Map<string, number[]>();
  for (const [index, one] of built.entries()) {
    const router = one.placed.orderRouter;
    if (
      one.route.pack.routesInOrder !== true ||
      one.route.inTests ||
      one.narrowedBy.length > 0 ||
      router === null ||
      !("path" in one.placed.at)
    ) {
      continue;
    }
    const indices = byRouter.get(router) ?? [];
    indices.push(index);
    byRouter.set(router, indices);
  }
  const orderByIndex = new Map<number, { router: string; at: number }>();
  for (const [router, indices] of byRouter) {
    if (indices.length < 2) {
      continue;
    }
    for (const [at, index] of indices.entries()) {
      orderByIndex.set(index, { router, at });
    }
  }
  if (orderByIndex.size === 0) {
    return [...built];
  }
  return built.map((one, index) => {
    const routeOrder = orderByIndex.get(index);
    return routeOrder === undefined
      ? one
      : {
          ...one,
          route: {
            ...one.route,
            structure: { ...one.route.structure, routeOrder },
          },
        };
  });
}

function foldNarrowed(built: readonly OutcomeUnits[]): OutcomeUnits[] {
  const keyOf = ({ route, narrowedBy }: OutcomeUnits): string | null => {
    const { structure, fn, inTests } = route;
    if (
      narrowedBy.length === 0 ||
      fn === null ||
      structure.unreadBinding !== undefined
    ) {
      return null;
    }
    const { file, span } = structure.identity;
    const served = structure.boundaryBinding?.semantics ?? null;
    return JSON.stringify([inTests, served, file, span]);
  };
  const kept: OutcomeUnits[] = [];
  const atByKey = new Map<string, number>();
  for (const one of built) {
    const key = keyOf(one);
    const same = key === null ? undefined : atByKey.get(key);
    const seen = same === undefined ? undefined : kept[same];
    if (seen === undefined || same === undefined) {
      if (key !== null) {
        atByKey.set(key, kept.length);
      }
      kept.push(one);
      continue;
    }
    const merged = sharingWrappers(seen, one);
    const narrowedBy = [...new Set([...seen.narrowedBy, ...one.narrowedBy])];
    kept[same] = {
      ...merged,
      narrowedBy,
      route: {
        ...merged.route,
        structure: {
          ...merged.route.structure,
          platformUnsettled: narrowedReason(narrowedBy),
        },
      },
    };
  }
  return kept;
}

function narrowedReason(names: readonly string[]): string {
  const quoted = names.map((name) => `\`${name}\``);
  const last = quoted[quoted.length - 1] ?? "";
  const listed =
    quoted.length <= 1 ? last : `${quoted.slice(0, -1).join(", ")} and ${last}`;
  return `this route also matches on ${listed}, which suss doesn't compare`;
}

/** One route's unit from two places. Middleware that runs in only one of them may not run, since a request may not go through it. */
function sharingWrappers(one: OutcomeUnits, other: OutcomeUnits): OutcomeUnits {
  const spelled = ({ file, line, name }: WrapperReference): string =>
    `${file}:${line}:${name}`;
  const { wrappers: around = [], ...structure } = one.route.structure;
  const { wrappers: around2 = [] } = other.route.structure;
  const wrappers = inOneOrder(around, around2, spelled).flatMap(
    ([ours, theirs]): WrapperReference[] => {
      const each = ours ?? theirs;
      if (each === null) {
        return [];
      }
      const isOnBoth = ours !== null && theirs !== null;
      const mayNotRun =
        ours?.mayNotRun ??
        theirs?.mayNotRun ??
        (isOnBoth ? undefined : onlySomeWaysRun(each.name));
      return [mayNotRun === undefined ? each : { ...each, mayNotRun }];
    },
  );
  return {
    ...one,
    wrappers: [...one.wrappers, ...other.wrappers],
    route: {
      ...one.route,
      structure: {
        ...structure,
        ...(wrappers.length === 0 ? {} : { wrappers }),
      },
    },
  };
}

/** The structure bound to where the route is served, or to no path with the reason why. */
function boundTo(
  structure: RawCodeStructure,
  at: PlacedRoute["at"],
  narrowedBy: readonly string[],
  context: RouteContext,
): RawCodeStructure {
  const { pack, pattern } = context;
  const boundaryBinding = restBinding({
    transport: pack.protocol,
    method: at.method ?? null,
    path: "path" in at ? at.path : null,
    recognition: pack.name,
  });
  if ("path" in at) {
    return {
      ...structure,
      boundaryBinding,
      ...(narrowedBy.length === 0
        ? {}
        : { platformUnsettled: narrowedReason(narrowedBy) }),
    };
  }
  const why =
    pattern.unread?.[at.unread] ??
    (at.unread === "routeLinkUnread" && at.unreadLink !== undefined
      ? `This route calls \`${at.unreadLink}\`, which suss doesn't read`
      : UNREAD[at.unread]);
  const below =
    typeof at.below === "string"
      ? `, and "${at.below}" is only its path under that router`
      : "";
  return {
    ...structure,
    boundaryBinding,
    unreadBinding: `${why}${lostPlace(at.lostAt ?? null, context)}${below}, so the binding has no path and doesn't pair with anything`,
  };
}

/** The file and line a reason points at, written after it, or nothing when it has none. */
function lostPlace(lost: LostAt | null, context: RouteContext): string {
  if (lost === null) {
    return "";
  }
  const { what, among, at, isOneOfSeveral } = lost;
  const several = among === undefined ? "" : `, one of ${among} places`;
  const again =
    isOneOfSeveral === true
      ? ", and that code builds more than one router"
      : "";
  return ` (${what} at ${shownPathOf(at.file, context)}:${at.line}${several}${again})`;
}

/**
 * The unit on the function a route runs, or one announced at its
 * registration when the handler is no function suss reads, with the
 * middleware around it and the units for that middleware.
 */
function handlerUnits(placed: PlacedRoute): OutcomeUnits {
  const { context, registered, handler: written, reads } = placed.route;
  const { pack, db } = context;
  const fn = onlyRead(reads)?.fn ?? sharedFunction(reads);
  const at = fn === null ? null : functionAt(fn, db);
  const wrappers = routeWrappers(placed.layers);
  const structure =
    at === null || written === null
      ? announcedStructure(
          registered,
          written?.source?.() ?? registered.label,
          context,
        )
      : functionStructure(
          at,
          "handler",
          context,
          writtenAt(at, registered)
            ? registered.label
            : labelOf(at, written, db),
        );
  const inTests =
    placed.inTests || (at !== null && isTestFile(at.file, context));
  const narrowedBy =
    placed.route.outcome.kind === "route"
      ? (placed.route.outcome.narrowedBy ?? [])
      : [];
  const { file, line } = registered;
  return {
    placed,
    narrowedBy,
    route: {
      pack,
      structure: boundTo(
        withWrappers(structure, wrappers.references, context),
        placed.at,
        narrowedBy,
        context,
      ),
      fn: at?.node ?? null,
      inTests,
      registered: { file: shownPathOf(file, context), line },
    },
    wrappers: wrapperUnits(wrappers, context, inTests),
  };
}

/** The path a summary writes a file under, which is the one a person sees. */
function shownPathOf(path: string, { byPath }: RouteContext): string {
  return byPath.get(path)?.displayPath ?? path;
}

function wrapperUnits(
  wrappers: RouteWrappers,
  context: RouteContext,
  inTests: boolean,
): GoWrapperUnit[] {
  return wrappers.units.map((unit) => ({
    pack: context.pack,
    structure: functionStructure(unit.at, "middleware", context, unit.name),
    fn: unit.at.node,
    next: unit.next,
    inTests: inTests || isTestFile(unit.at.file, context),
  }));
}

function withWrappers(
  structure: RawCodeStructure,
  references: readonly WrapperReference[],
  context: RouteContext,
): RawCodeStructure {
  const wrappers = references.map((one) => ({
    ...one,
    file: shownPathOf(one.file, context),
  }));
  return wrappers.length === 0 ? structure : { ...structure, wrappers };
}

/** Whether a function is written in place at the registration, as a literal handed to it is. */
function writtenAt(at: GoFunctionAt, registered: Registration): boolean {
  const node = registered.node;
  return (
    node !== null &&
    at.file === registered.file &&
    at.node.startIndex >= node.startIndex &&
    at.node.endIndex <= node.endIndex
  );
}

/** A unit on a function, under the name given. The name is a label when it isn't the function's own. */
function functionStructure(
  at: GoFunctionAt,
  kind: CodeUnitKind,
  context: RouteContext,
  name: string,
): RawCodeStructure {
  const named = at.node.type !== "func_literal" && name === at.name;
  return {
    identity: {
      name,
      ...(named ? {} : { nameKind: "label" as const }),
      kind,
      file: shownPathOf(at.file, context),
      range: rangeOf(at.node),
      span: { start: at.node.startIndex, end: at.node.endIndex },
      exportName: named ? name : null,
      exportPath: at.exportPath === null ? null : [...at.exportPath],
    },
    boundaryBinding: null,
    parameters: parametersOf(at.node, context.pattern.inputMapping),
    branches: [],
    bodyContent: "statements",
    dependencyCalls: [],
    declaredContract: null,
  };
}

/** A route whose handler is no function suss reads, announced where it is registered. */
function announcedStructure(
  registered: Registration,
  label: string,
  context: RouteContext,
): RawCodeStructure {
  const node = registered.node;
  return {
    identity: {
      name: label,
      nameKind: "label",
      kind: "handler",
      file: shownPathOf(registered.file, context),
      range:
        node === null
          ? { start: registered.line, end: registered.line }
          : rangeOf(node),
      ...(node === null
        ? {}
        : { span: { start: node.startIndex, end: node.endIndex } }),
      exportName: null,
      exportPath: null,
    },
    boundaryBinding: null,
    parameters: [],
    branches: [],
    // Nothing here is the handler's body, so the summary doesn't read as
    // a handler that does nothing.
    bodyContent: "elsewhere",
    dependencyCalls: [],
    declaredContract: null,
  };
}

function rangeOf(node: GoNode): { start: number; end: number } {
  return { start: node.startPosition.row + 1, end: node.endPosition.row + 1 };
}

/** The parameters of a handler, each with the role the pack's input mapping gives its position. */
function parametersOf(
  fn: GoNode,
  mapping: InputMappingPattern | undefined,
): RawParameter[] {
  const roles = new Map(
    mapping?.type === "positionalParams"
      ? mapping.params.map((param) => [param.position, param.role])
      : [],
  );
  return parametersWritten(fn).map(({ name, type }, position) => ({
    name: name ?? "_",
    typeText: type?.text ?? null,
    position,
    role: roles.get(position) ?? null,
  }));
}

/** Two pieces of middleware can start on one line, so a unit is told apart by where in the file it starts. */
function unitKey({ structure: { identity } }: GoUnit): string {
  return `${identity.file}:${identity.span?.start}:${identity.name}`;
}

/**
 * A route's path with each parameter the library writes turned into a
 * hole. A path that starts with a hole starts with the base the
 * deployment serves the app under, which is kept as written, and the
 * parameters are read after it.
 */
export function routePathOf(
  path: string,
  syntax: GoPathSyntax | undefined,
): string {
  if (syntax === undefined) {
    return path;
  }
  const base = path.startsWith("{") ? leadingHole(path) : "";
  return base + PATH_READERS[syntax](path.slice(base.length));
}

/** The hole a path starts with, its braces matched. */
function leadingHole(path: string): string {
  const end = closingBrace(path, 0);
  return end < 0 ? "" : path.slice(0, end + 1);
}

const BRACE_DEPTH: Readonly<Record<string, number>> = { "{": 1, "}": -1 };

/** Where the brace opened at `open` closes, counting braces nested inside it, or -1. */
function closingBrace(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    depth += BRACE_DEPTH[text[at] ?? ""] ?? 0;
    if (depth === 0) {
      return at;
    }
  }
  return -1;
}

/** Each `{...}` in a path, nested braces and all, replaced with what `read` makes of what is inside it. */
function replaceBraced(path: string, read: (inside: string) => string): string {
  let out = "";
  let at = 0;
  while (at < path.length) {
    const open = path.indexOf("{", at);
    const close = open < 0 ? -1 : closingBrace(path, open);
    if (open < 0 || close < 0) {
      return out + path.slice(at);
    }
    out += path.slice(at, open) + read(path.slice(open + 1, close));
    at = close + 1;
  }
  return out;
}

const PATH_READERS: Record<GoPathSyntax, (path: string) => string> = {
  // A parameter's name runs to the next slash, `:user-id` whole.
  colons: (path) =>
    path
      .replace(/:([^/]+)/g, (_match, name: string) => patternHole(name))
      .replace(/\*([^/]+)/g, (_match, name: string) => rangedHole(name, "any")),
  braces: (path) =>
    replaceBraced(path, (inside) => patternHole(inside.split(":")[0] ?? "")),
  serveMux: (written) => {
    const path = withoutHost(written);
    if (path.endsWith("{$}")) {
      return replaceBraced(path.slice(0, -"{$}".length), serveMuxHole);
    }
    const holes = replaceBraced(path, serveMuxHole);
    return holes.endsWith("/") ? `${holes}*` : holes;
  },
};

/**
 * A ServeMux pattern less the host it may start with. The binding doesn't
 * state the host, since a client with a relative URL still reaches it.
 */
function withoutHost(path: string): string {
  const host = path.slice(0, Math.max(path.indexOf("/"), 0));
  return host.includes("{") ? path : path.slice(host.length);
}

/** A ServeMux wildcard: `{id}` takes one segment, and `{rest...}` the rest of the path. */
function serveMuxHole(inside: string): string {
  return inside.endsWith("...")
    ? rangedHole(inside.slice(0, -"...".length), "any")
    : patternHole(inside);
}

/** Why a route has no path, said in Go's words by default. */
const UNREAD: Record<PathUnread, string> = {
  outsideMount:
    "The router this route is registered on is mounted at a path that doesn't include the route's own",
  outsideMountMethod:
    "The router this route is registered on is mounted for a method that isn't the route's own",
  defaultMux:
    "The router this route is registered on is mounted on net/http's default ServeMux, whose registrations suss doesn't read",
  maybeServed:
    "The route is on net/http's default ServeMux, and suss can't tell whether one of the servers serves it",
  notBuilt:
    "Nothing serves this route. It is on net/http's default ServeMux, and no program is built with the package that registers it, which only this project can import",
  notImported:
    "The route is on net/http's default ServeMux, and no program in this project uses the package that registers it",
  notServed:
    "Nothing serves this route. It is on net/http's default ServeMux, and every server its program starts serves something else",
  replaced:
    "Nothing serves this route. It is on net/http's default ServeMux, and the program puts another one in its place later",
  replacedUnsure:
    "The route is on net/http's default ServeMux, which the program replaces, and suss can't tell which of the two it is on",
  untraced:
    "The route is on a router kept or passed somewhere suss could not follow",
  pathUnread: "suss could not settle the route's path to one string",
  prefixUnread:
    "A group or router the route is registered under has a path that is not a string suss could read",
  unreached: "Nothing suss read mounts the router this route is registered on",
  unlistedLoop:
    "Nothing mounts the router this route is registered on by name, and a loop suss could not list may mount it",
  rivalledMount:
    "The router this route is registered on is mounted inside a function, and a loop suss could not list may mount another router in its place",
  mountUnread:
    "A router above this route is mounted at a path that is not a string suss could read",
  prefixUnstated:
    "A router above this route states no path, and its library makes one up",
  cycle: "The routers above this route mount one another in a loop",
  rootPrefixUnread:
    "The path the app puts in front of every route is not a string suss could read",
  carrierSeveral: "The app is handed more than one value it is built within",
  carrierUnfollowed: "suss could not follow the value the app is built within",
  carrierShared:
    "The value the app is built within is a name assigned more than one value",
  carrierPrefixUnread:
    "The value the app is built within has a path that is not a string suss could read",
  carrierRegistrationUnread:
    "The value the app is built within is registered at a path that is not a string suss could read",
  carrierNested:
    "The value the app is built within is registered on another, which suss does not follow",
  carrierRegisteredTwice:
    "The value the app is built within is registered more than once",
  methodUnread:
    "suss could not settle the route's HTTP method to known strings",
  routeLinkUnread: "This route calls a builder method suss doesn't read",
  conditionalRoute: "Part of this route's registration runs conditionally",
};
