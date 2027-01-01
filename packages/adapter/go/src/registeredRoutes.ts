/**
 * Each route a table registers, with what its handler comes to, and each
 * path it is served at once the routers around it are counted in.
 *
 * A registration whose handler is another router mounts that router. The
 * mounted router's routes are the ones that serve, so the registration
 * has no unit of its own once one of them is reached through it.
 */

import { goNodeAt } from "./factSource.js";
import {
  argumentsWritten,
  fileOfKey,
  handlersOf,
  isSetAgain,
  writtenThrough,
} from "./handlerReads.js";
import { inOneOrder } from "./inOneOrder.js";
import { receiverLostAt, setByLoop, wrappedAt } from "./lostRouters.js";
import {
  mountedOn,
  mountReading,
  mountsIn,
  ownLayer,
  servesUnread,
} from "./routerMounts.js";
import {
  isUnserved,
  returnedAround,
  routerPlaces,
  servedAt,
  servedRouters,
} from "./routerPlaces.js";

import type { Database } from "@suss/datalog";
import type {
  CallOps,
  RouteGap,
  RouteOutcome,
  ValueOps,
} from "@suss/extractor";
import type { RoutesRun } from "@suss/recognize";
import type { GoRouteDiscoveryPattern, GoRoutePack } from "./discovery.js";
import type {
  AroundHandler,
  HandlerRead,
  HandlerReading,
  ReadAt,
  ValuesElsewhere,
} from "./handlerReads.js";
import type { GoHandlerTypes } from "./handlerTypes.js";
import type { LostAt } from "./lostRouters.js";
import type { GoPackFile } from "./pack.js";
import type { GoNode } from "./parser.js";
import type { GoRouterFlow } from "./routerFlow.js";
import type { TableMount } from "./routerMounts.js";
import type {
  Mount,
  PlaceStep,
  PlaceUnread,
  RouterPlace,
  ServedRouters,
} from "./routerPlaces.js";
import type { SharedPlaces, WrittenIn } from "./sharedPlaces.js";
import type { WrapperLayer } from "./wrappers.js";

type Served = Extract<RouteOutcome, { kind: "route" }>;
type Abstained = Extract<RouteOutcome, { kind: "unread"; handler: ValueOps }>;
/** A route whose handler is in a slice spread into its registration, or stopped by an unknown builder link. */
type Spread = Extract<RouteOutcome, { reason: "handlerSpread" }> & {
  readonly unreadLink?: string;
};
type HandlerOutcome = Served | Abstained | Spread;

/**
 * Why a route has no path: a reason the table gives, one its router's
 * place gives, or that no request reaches it, since the router is mounted
 * at a path or for a method that leaves it out.
 */
export type PathUnread =
  | Abstained["reason"]
  | PlaceUnread
  | "outsideMount"
  | "outsideMountMethod";

export interface RouteContext {
  readonly pack: GoRoutePack;
  readonly pattern: GoRouteDiscoveryPattern;
  readonly db: Database;
  /** The run's files, by the path their keys start with. */
  readonly byPath: ReadonlyMap<string, GoPackFile>;
  readonly types: GoHandlerTypes;
  /** Which routes run, by what the functions that register them are passed. */
  readonly routesRun: RoutesRun<GoNode>;
  /** The calls that build a router some route is registered on. */
  readonly routers: ReadonlySet<string>;
  readonly elsewhere: ValuesElsewhere;
  /** The library's own router when an import registers on it, so a mount of it serves more than the routes read here. */
  readonly filledByImport: string | null;
  /** Where the table's routers go. */
  readonly flow: GoRouterFlow;
  /** A path the library writes, with its parameters turned into holes. */
  readonly readPath: (path: string) => string;
}

/** Where a route was registered. */
export interface Registration {
  readonly file: string;
  readonly line: number;
  readonly node: GoNode | null;
  /** What a unit with no name of its own goes by: the method the route is registered with. */
  readonly label: string;
  /** What the source calls to register it. */
  readonly written: string;
}

export interface RegisteredRoute {
  readonly context: RouteContext;
  readonly outcome: HandlerOutcome;
  readonly registered: Registration;
  readonly reading: HandlerReading;
  /** The handler as written, or null for one in a slice. */
  readonly handler: ValueOps | null;
  /** Every handler the route may run. */
  readonly reads: readonly HandlerRead[];
  /** The path and the method it is registered with, with a reason when it has no path. */
  readonly own:
    | { readonly path: string; readonly method: string }
    | {
        readonly unread: PathUnread;
        readonly method: string | undefined;
        /** For a route stopped by a link the table does not list, that link's name. */
        readonly unreadLink?: string;
        /** For a route on a router suss can't trace, the path it has under that router, when it reads. */
        readonly below?: string | null;
        /** Where suss lost the router or the path. */
        readonly lostAt?: LostAt | null;
      };
  /** The outermost router it is registered on, by the call that built it. */
  readonly router: string | null;
  /** Whether a test registers it, or builds the router it is on. */
  readonly inTests: boolean;
}

/** A route at one path it is served at. */
export interface PlacedRoute {
  readonly route: RegisteredRoute;
  readonly at: RegisteredRoute["own"];
  /** The outermost router this route runs on when its registration order is preserved, or null when mounted through an HTTP handler step. */
  readonly orderRouter: string | null;
  /** The middleware around it, from the outermost router in, its own registration's last. */
  readonly layers: readonly WrapperLayer[];
  readonly inTests: boolean;
}

/**
 * The routes at each path they are served at, and each mount that may
 * serve paths they don't have: one whose prefix did not read while its
 * routes have another path, or one past the limit on a router's places.
 */
export interface PlacedRoutes {
  readonly placed: readonly PlacedRoute[];
  /** Where a router is served, for what it serves beside its routes. */
  readonly placesOf: (router: string) => readonly RouterPlace[];
  /** The table's mounts whose routers have their routes placed here. */
  readonly followed: ReadonlySet<RouteGap>;
  readonly unreadMounts: readonly {
    readonly route: RegisteredRoute;
    readonly step: PlaceStep;
  }[];
}

/** The call that built the router an outcome's route is registered on, or null when the table couldn't trace it. */
export function routerOf(outcome: RouteOutcome): string | null {
  if ("untraced" in outcome && outcome.untraced !== undefined) {
    return null;
  }
  return "through" in outcome ? (outcome.through?.[0]?.site?.() ?? null) : null;
}

/** The routes among a table's outcomes. A list item or a chain link serves beside the routes. */
export function registeredRoutes(
  outcomes: readonly RouteOutcome[],
  context: RouteContext,
): RegisteredRoute[] {
  return outcomes.flatMap((outcome) => {
    if (outcome.kind === "unread" && outcome.reason === "chainLinkUnread") {
      const unknown: Spread = {
        kind: "unread",
        reason: "handlerSpread",
        method: "*",
        path: null,
        noPath: "routeLinkUnread",
        unreadLink: outcome.link.method() ?? outcome.link.calleeText(),
        entry: { form: "call", call: outcome.link },
      };
      return [registeredRoute(unknown, context)];
    }
    const isRoute =
      outcome.kind === "route" ||
      outcome.reason === "handlerSpread" ||
      "handler" in outcome;
    return isRoute ? [registeredRoute(outcome as HandlerOutcome, context)] : [];
  });
}

function registeredRoute(
  outcome: HandlerOutcome,
  context: RouteContext,
): RegisteredRoute {
  const { db, types, routers, elsewhere, pattern } = context;
  const registered = registrationOf(outcome, db);
  const handler = "handler" in outcome ? outcome.handler : null;
  const reading: HandlerReading = {
    words: pattern,
    db,
    types,
    routers,
    ...elsewhere,
    handedAt: outcome.handedAt,
    through: outcome.through,
  };
  const passedThrough = (outcome.through ?? []).map((call) =>
    fileOfKey(call.site?.() ?? ""),
  );
  return {
    context,
    outcome,
    registered,
    reading,
    handler,
    reads:
      handler === null
        ? []
        : handlersOf(writtenAt(handler, outcome, reading), reading),
    own: ownPath(outcome, registered, context),
    router: routerOf(outcome),
    inTests: [registered.file, ...passedThrough].some((file) =>
      isTestFile(file, context),
    ),
  };
}

function ownPath(
  outcome: HandlerOutcome,
  registered: Registration,
  { readPath, elsewhere, db }: RouteContext,
): RegisteredRoute["own"] {
  if (outcome.kind === "route") {
    return { path: readPath(outcome.path), method: outcome.method };
  }
  const { file, line, written } = registered;
  const itself: LostAt = { what: `\`${written}\``, at: { file, line } };
  if (outcome.reason !== "handlerSpread") {
    const { untraced, method, reason, router, entry, unreadLink } = outcome;
    const withLink = unreadLink === undefined ? {} : { unreadLink };
    if (untraced === undefined) {
      const calls = entry.form === "call" ? [entry.call] : [];
      const inLoop = () =>
        setByLoop([...(outcome.through ?? []), ...calls].reverse(), db);
      const lostAt =
        reason === "pathUnread" || router === undefined
          ? (inLoop() ?? itself)
          : callAt(router, db);
      return { unread: reason, method, ...withLink, lostAt };
    }
    const { below, isOneOfSeveral } = untraced;
    const lost =
      entry.form === "call"
        ? receiverLostAt(entry.call, elsewhere.handed, db)
        : null;
    const lostAt =
      lost === null || isOneOfSeveral === undefined
        ? lost
        : { ...lost, isOneOfSeveral };
    return { unread: "untraced", method, ...withLink, below, lostAt };
  }
  const { path, method, noPath = "pathUnread", unreadLink } = outcome;
  return path === null
    ? {
        unread: noPath,
        method: noPath === "routeLinkUnread" ? undefined : method,
        ...(unreadLink === undefined ? {} : { unreadLink }),
        lostAt: itself,
      }
    : { path: readPath(path), method };
}

function callAt(call: CallOps, db: Database): LostAt {
  const site = call.site?.() ?? "";
  const line = (goNodeAt(db, site)?.startPosition.row ?? 0) + 1;
  return {
    what: `\`${call.calleeText()}\``,
    at: { file: fileOfKey(site), line },
  };
}

/**
 * The handler with the argument that writes it. For one written as a
 * parameter, the table gives what the caller hands over, which a helper
 * that runs `h = auth(h)` first no longer registers.
 */
function writtenAt(
  handler: ValueOps,
  { entry }: HandlerOutcome,
  { db, handedAt, through }: HandlerReading,
): ReadAt {
  const site = handler.site?.() ?? null;
  if (entry.form !== "call" || site === null) {
    return { value: handler, node: null };
  }
  const written = argumentsWritten(entry.call, db);
  const isHandler = ({ value }: ReadAt): boolean => value.site?.() === site;
  return (
    written.find(isHandler) ??
    written.find(
      (one) => isSetAgain(one) && handedAt?.(one.value).site?.() === site,
    ) ??
    writtenThrough(handler, through, db)
  );
}

export function isTestFile(path: string, { byPath }: RouteContext): boolean {
  return (byPath.get(path)?.parsed.testCode ?? null) !== null;
}

/** Where a route was registered: its entry's call, or the value an entry is written as. */
function registrationOf(outcome: HandlerOutcome, db: Database): Registration {
  const entry = outcome.entry;
  const place: CallOps | ValueOps =
    entry.form === "call" ? entry.call : entry.value;
  const key = place.site?.() ?? "";
  const node = goNodeAt(db, key);
  const isCall = entry.form === "call";
  return {
    file: fileOfKey(key),
    line: node === null ? 0 : node.startPosition.row + 1,
    node,
    label: isCall ? (entry.call.method() ?? "route") : "route",
    written: isCall ? entry.call.calleeText() : (entry.value.source?.() ?? ""),
  };
}

/** Every route at each path it is served at, over the routes of every table. */
export function placeRoutes(
  routes: readonly RegisteredRoute[],
  fromTables: readonly TableMount[],
  files: readonly GoPackFile[],
  shared: SharedPlaces | null,
): PlacedRoutes {
  const { mounts: found, stepsOf, followed } = mountsIn(routes, fromTables);
  const mounts =
    shared === null
      ? found
      : shared.mountsBetween(found, mountsWritten(stepsOf));
  const inTable = mountedInTable([
    ...routes.map(({ outcome }) => outcome),
    ...fromTables.map(({ mount }) => mount),
  ]);
  const readings = readingByRouter(routes, fromTables);
  const servedBy = servedByPattern(readings, files);
  const tests = new Set(
    files.flatMap(({ parsed }) =>
      parsed.testCode === null ? [] : [parsed.path],
    ),
  );
  const { placesOf, leftOut } = routerPlaces({
    mounts,
    served: new Map([
      ...[...readings.keys()].map(
        (router) =>
          [router, servedBy(router)?.places.get(router) ?? []] as const,
      ),
      ...(shared?.served ?? []),
    ]),
    isInTable: (router) => inTable.has(router),
    unserved: (router) => shared?.unserved(router) ?? null,
    isTestFile: (path) => tests.has(path),
    returned: (router) => {
      const reading = readings.get(router);
      return reading === undefined ? [] : returnedAround(router, reading);
    },
    unfollowed: (router) =>
      tests.has(fileOfKey(router))
        ? null
        : (shared?.unfollowed(router) ?? servedBy(router)?.unfollowed ?? null),
  });
  /** The routers a route may be registered on: one, or a copy of net/http's own for each program that has the route. */
  const routersOf = (route: RegisteredRoute): readonly string[] => {
    const { router } = route;
    if (router === null || shared === null || router !== shared.router) {
      return router === null ? [] : [router];
    }
    return shared.copiesOf(routeWritten(route));
  };
  const reached = new Set<PlaceStep>();
  const unreadMounts = new Map<string, PlacedRoutes["unreadMounts"][number]>();
  const placed = routes.map((route) => {
    const places =
      route.router === null
        ? [{ steps: [], inTests: false }]
        : routersOf(route).flatMap(placesOf);
    const having = places.filter(
      ({ steps: [step] }) =>
        step?.mount === undefined ||
        !route.context.routesRun.isLeftOutAt(route.outcome, step.mount),
    );
    if (having.length === 0 && places.length > 0) {
      for (const step of places.flatMap(({ steps }) => steps)) {
        reached.add(step);
      }
      return { route, shown: [] };
    }
    const at = placesServed(route, having);
    for (const { place } of at.reached) {
      for (const step of place.steps) {
        reached.add(step);
      }
    }
    for (const step of at.behindUnread) {
      unreadMounts.set(stepKey(step), { route, step });
    }
    return { route, shown: at.shown };
  });
  for (const step of leftOut) {
    const route = routes.find(
      ({ context }) => context.pattern === step.layer.reading.words,
    );
    if (route !== undefined) {
      unreadMounts.set(stepKey(step), { route, step });
    }
  }
  return {
    placesOf: (router) =>
      (router === shared?.router ? shared.copies : [router]).flatMap(placesOf),
    followed,
    placed: placed.flatMap(({ route, shown }) => {
      const steps = stepsOf.get(route) ?? [];
      const isMount =
        steps.length > 0 &&
        steps.length === route.reads.length &&
        !route.reads.some((read) => servesUnread(read, route.context)) &&
        steps.every((step) => reached.has(step) || leftOut.has(step));
      return isMount ? [] : shown;
    }),
    unreadMounts: [...unreadMounts.values()],
  };
}

/** Where a route is registered, with each call it comes through after the one that builds its router. */
function routeWritten({ registered, outcome }: RegisteredRoute): WrittenIn {
  const [, ...calls] = outcome.through ?? [];
  return {
    node: registered.node,
    file: registered.file,
    through: calls.map((call) => fileOfKey(call.site?.() ?? "")),
  };
}

/** Where each mount is written, going by the route that makes it when one does. */
function mountsWritten(
  stepsOf: ReadonlyMap<RegisteredRoute, readonly PlaceStep[]>,
): (mount: Mount) => WrittenIn {
  const routeOf = new Map(
    [...stepsOf].flatMap(([route, steps]) =>
      steps.map((step) => [step, route] as const),
    ),
  );
  return ({ step }) => {
    const route = routeOf.get(step);
    const { file } = step.at?.registered ?? step.layer.registered;
    return route === undefined
      ? { node: null, file, through: [] }
      : routeWritten(route);
  };
}

/** Where a step is written, so one mount many routes are behind is listed once. */
function stepKey({ at, layer }: PlaceStep): string {
  const { file, line } = at?.registered ?? layer.registered;
  return `${file}:${line}`;
}

/** The routers the table was walked through a mount to, on the way to a route or another mount. */
function mountedInTable(
  walked: readonly { readonly through?: readonly CallOps[] }[],
): Set<string> {
  return new Set(
    walked.flatMap(({ through = [] }) =>
      through.slice(1).map((call) => call.site?.() ?? ""),
    ),
  );
}

/** The reading each router with a route or a mount is read with, less what one registration hands over. */
function readingByRouter(
  routes: readonly RegisteredRoute[],
  fromTables: readonly TableMount[],
): Map<string, HandlerReading> {
  const read = [
    ...fromTables.map(({ context, mount }) => ({
      router: mountedOn(mount),
      reading: mountReading(context, mount),
    })),
    ...routes,
  ];
  return new Map(
    read.flatMap(({ router, reading }) =>
      router === null
        ? []
        : [[router, { ...reading, handedAt: undefined, through: undefined }]],
    ),
  );
}

/** What the program hands net/http to serve, read once in the words of each table that has routes, and given for a router in its own table's. */
function servedByPattern(
  readings: ReadonlyMap<string, HandlerReading>,
  files: readonly GoPackFile[],
): (router: string) => ServedRouters | undefined {
  const byWords = new Map(
    [...readings.values()].map((reading) => [reading.words, reading]),
  );
  const found = new Map(
    [...byWords].map(([words, reading]) => [
      words,
      servedRouters(files, reading),
    ]),
  );
  return (router) => {
    const reading = readings.get(router);
    return reading === undefined ? undefined : found.get(reading.words);
  };
}

/** One place a route may be served at, and what it is served as there. */
interface Candidate {
  readonly place: RouterPlace;
  readonly at: RegisteredRoute["own"];
}

interface PlacesServed {
  readonly shown: readonly PlacedRoute[];
  /** The places a request for the route comes through. */
  readonly reached: readonly Candidate[];
  /** The steps with a prefix that did not read, when the route has a path without them. */
  readonly behindUnread: readonly PlaceStep[];
}

function placesServed(
  route: RegisteredRoute,
  places: readonly RouterPlace[],
): PlacesServed {
  const { own, router } = route;
  const behindUnread: PlaceStep[] = [];
  const candidates = places.map((place): Candidate => {
    if (!("path" in own)) {
      return { place, at: own };
    }
    if (place.unread !== undefined) {
      const outermost = place.steps[place.steps.length - 1];
      if (outermost !== undefined && !isUnserved(place)) {
        behindUnread.push(outermost);
      }
      const lostAt =
        place.lostAt ?? (outermost === undefined ? null : stepAt(outermost));
      const { method } = own;
      const below = place.steps.length === 0 ? own.path : null;
      return { place, at: { unread: place.unread, method, below, lostAt } };
    }
    const served = servedAt(own, place);
    if ("unreached" in served) {
      return { place, at: { unread: served.unreached, method: own.method } };
    }
    const { path, method, unread } = served;
    if (unread !== null && !place.inTests) {
      behindUnread.push(unread);
    }
    return {
      place,
      at:
        path === null
          ? {
              unread: "prefixUnread",
              method,
              lostAt: unread === null ? null : stepAt(unread),
            }
          : { path, method },
    };
  });
  const inProgram = candidates.filter(({ place }) => !place.inTests);
  const inTests = candidates.filter(({ place }) => place.inTests);
  const wrappedIn = () =>
    router === null ? null : wrappedAt(router, route.context.db);
  const kept =
    inProgram.length === 0
      ? shownOf(inTests, wrappedIn)
      : [
          ...shownOf(inProgram, wrappedIn),
          ...inTests.filter(({ at }) => "path" in at),
        ];
  const around = sharedAround(route.reads);
  return {
    shown: kept.map(({ place, at }) => ({
      route,
      at,
      orderRouter: place.steps.every((step) => step.at === null)
        ? route.router
        : null,
      layers: [
        ...place.steps.map((step) => step.layer).reverse(),
        ownLayer(route, around),
      ],
      inTests: route.inTests || place.inTests,
    })),
    reached: candidates.filter(({ at }) => !isOutsideMount(at)),
    behindUnread: kept.some(({ at }) => "path" in at) ? behindUnread : [],
  };
}

/** Whether no request for a route comes through a place, since the mount leaves the route out. */
function isOutsideMount(at: RegisteredRoute["own"]): boolean {
  return (
    "unread" in at &&
    (at.unread === "outsideMount" || at.unread === "outsideMountMethod")
  );
}

/** The places a route has a path at, or else one that says why it has none. `wrappedIn` finds the call its router was given back through. */
function shownOf(
  candidates: readonly Candidate[],
  wrappedIn: () => LostAt | null,
): readonly Candidate[] {
  const withPath = candidates.filter(({ at }) => "path" in at);
  const unread = candidates.filter(
    ({ at }) => "unread" in at && !isOutsideMount(at),
  );
  // One program not serving it says nothing while another may.
  const doubted = unread.filter(({ place }) => !isUnserved(place));
  const known = unread.length > 0 ? unread : candidates;
  const why = doubted.length > 0 ? doubted : known;
  if (withPath.length > 0) {
    return withPath;
  }
  // Files are read in no order that matters, so the first of several is the first by where it is written.
  const byKey = new Map(why.map((one) => [placeKey(one.place), one]));
  const inOrder = [...byKey.keys()]
    .sort()
    .flatMap((key) => byKey.get(key) ?? []);
  // A mount suss lost says more than a route whose handler may be the router.
  const firstWith = (kind: "isMount" | "takesEveryPath") =>
    inOrder.find(({ place }) => place.steps.some(({ at }) => at?.[kind]));
  const one = firstWith("isMount") ?? firstWith("takesEveryPath") ?? inOrder[0];
  if (one === undefined || byKey.size === 1 || !("unread" in one.at)) {
    return one === undefined ? [] : [one];
  }
  // Each place has its own middleware, so none of it is known to run.
  const { lostAt } = one.at;
  const wrapped = one.at.unread === "untraced" ? wrappedIn() : null;
  // A route that lost its own path has the same reason at every place.
  const isOwn = why.every(({ at }) => at === one.at);
  const among =
    lostAt == null || isOwn
      ? (lostAt ?? null)
      : (wrapped ?? { ...lostAt, among: byKey.size });
  return [
    {
      at: { ...one.at, lostAt: among },
      place: { ...one.place, steps: [] },
    },
  ];
}

function placeKey({ steps }: RouterPlace): string {
  return steps.map(stepKey).join(" ");
}

/** The registration a step is, for a reason that points at it. */
function stepAt({ at, layer }: PlaceStep): LostAt {
  const written = at?.written ?? layer.around[0]?.written;
  return {
    what: written === undefined ? "a call" : `\`${written}\``,
    at: at?.registered ?? layer.registered,
  };
}

/** The calls around the handlers a route may run, outermost first. One that's around only some of them may not run. */
function sharedAround([
  first,
  ...others
]: readonly HandlerRead[]): readonly AroundHandler[] {
  const keyOf = ({ site, written }: AroundHandler): string => site ?? written;
  return others.reduce<readonly AroundHandler[]>(
    (all, { around }) =>
      inOneOrder(all, around, keyOf).flatMap(([ours, theirs]) => {
        const one = ours ?? theirs;
        if (one === null) {
          return [];
        }
        const isOnBoth = ours !== null && theirs !== null;
        return [isOnBoth ? one : { ...one, isOnSomeWays: true }];
      }),
    first?.around ?? [],
  );
}
