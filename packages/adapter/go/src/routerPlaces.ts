/**
 * Where each router a project builds is served, for a router that is
 * itself a handler. `mux.Handle("/v1/", http.StripPrefix("/v1", auth(api)))`
 * serves every route of `api` under `/v1`, behind `auth` and whatever is
 * around `mux`. A router two registrations serve has two places.
 *
 * The outermost router has no registration, so its middleware is read off
 * what the program hands net/http to serve, `http.ListenAndServe(addr,
 * auth(mux))`, or else off what the function that builds it returns.
 */

import { routePathsMeet } from "@suss/ir-core";

import { factSourceOf, goNodeAt } from "./factSource.js";
import { enclosingFunction, nodeKey } from "./facts/names.js";
import { fieldsSet, valueAtKey } from "./handedValues.js";
import { argumentAt, fileOfKey, handlersOf } from "./handlerReads.js";
import { goModuleOps } from "./pack.js";

import type { Database } from "@suss/datalog";
import type { CallOps, ValueOps } from "@suss/extractor";
import type { HandlerRead, HandlerReading, ReadAt } from "./handlerReads.js";
import type { LostAt } from "./lostRouters.js";
import type { GoPackFile } from "./pack.js";
import type { RegisteredAt, WrapperLayer } from "./wrappers.js";

/** The registration that mounts a router: the requests it takes, or null for a path suss can't read. */
export interface MountedAt {
  readonly path: string | null;
  readonly method: string | null;
  readonly registered: RegisteredAt;
  /** What the source calls to register it. */
  readonly written: string;
  /** Set for a call that takes every path under its own, as chi's `Mount` does, and not for a route with one path. */
  readonly isMount?: true;
  /** Set for a route whose pattern takes every path, as `mux.Handle("/api/", h)` does. The library calls it a route. */
  readonly takesEveryPath?: true;
}

/** One step out from a router: the registration it is mounted by, if any, the prefixes taken off, and the middleware around it. */
export interface PlaceStep {
  readonly at: MountedAt | null;
  /** The call that mounts the router, for a step that is one. */
  readonly mount?: string;
  /** The path a mount puts in front of the router's own, as chi's does. */
  readonly front?: string;
  readonly stripped: readonly ValueOps[];
  readonly layer: WrapperLayer;
}

/** Why a router's place gives its routes no path. */
export type PlaceUnread =
  /** Only routers that mount one another in a loop reach it. */
  | "cycle"
  /** It is registered on net/http's own mux, whose routes no table reads. */
  | "defaultMux"
  /** It is the library's own router, and a server that serves it may have a handler in its place. */
  | "maybeServed"
  /** The path it is mounted at didn't read. */
  | "mountUnread"
  /** It is the library's own router, and no program is built with the package that registers the route, which only this project can import. */
  | "notBuilt"
  /** It is the library's own router, and only a program in another project may be built with the package that registers the route. */
  | "notImported"
  /** It is the library's own router, and every server the program runs serves something else. */
  | "notServed"
  /** It is the library's own router, and the program puts another in its place later. */
  | "replaced"
  /** The program replaces the library's own router, and suss can't tell whether the route is on the new one. */
  | "replacedUnsure"
  /** It is mounted on a router suss can't trace, or may be mounted where suss can't read what is. */
  | "untraced";

/** A way requests reach a router, from the router out. */
export interface RouterPlace {
  readonly steps: readonly PlaceStep[];
  /** Whether a test registers one of the mounts. */
  readonly inTests: boolean;
  readonly unread?: PlaceUnread;
  /** What the reason points at, when that isn't the outermost step. */
  readonly lostAt?: LostAt;
}

/** The reasons that say no request reaches a router, where the others say suss doesn't know. */
const UNSERVED: ReadonlySet<PlaceUnread> = new Set([
  "notBuilt",
  "notServed",
  "replaced",
]);

/** Whether a place is known to be reached by no request. */
export function isUnserved({ unread }: RouterPlace): boolean {
  return unread !== undefined && UNSERVED.has(unread);
}

/** A router some route's handler comes to. */
export interface Mount {
  readonly step: PlaceStep;
  /** The router the route is registered on. */
  readonly on: string | null;
  readonly inTests: boolean;
  /** Set when where the mount serves the router isn't known. */
  readonly unread?: PlaceUnread;
}

export interface PlaceSources {
  /** The mounts of each router, by the call that built it. */
  readonly mounts: ReadonlyMap<string, readonly Mount[]>;
  /** Where the program serves each router, by the call that built it. */
  readonly served: ReadonlyMap<string, readonly RouterPlace[]>;
  readonly isTestFile: (path: string) => boolean;
  /** What is around a router in the values the function that builds it returns. */
  readonly returned: (router: string) => readonly PlaceStep[];
  /** A server whose handler suss couldn't follow, which a router nothing else serves may be behind. */
  readonly unfollowed: (router: string) => PlaceStep | null;
  /** Whether the table itself mounts the router, so it is served there and nowhere else unless a mount here says so. */
  readonly isInTable: (router: string) => boolean;
  /** Why no request reaches a router nothing in sight serves, or null when one may. */
  readonly unserved: (router: string) => RouterPlace | null;
}

/** Where every router is served. */
export interface RouterPlaces {
  readonly placesOf: (router: string) => readonly RouterPlace[];
  /** The mounts whose places went past the limit, filled in as routers are asked about. */
  readonly leftOut: ReadonlySet<PlaceStep>;
}

const UNMOUNTED: RouterPlace = { steps: [], inTests: false };

/** How many places one router has. A router mounted twice at each of twelve levels would have 4,096. */
export const PLACE_LIMIT = 64;

/** How many routers are looked at for one router's places, which only routers that mount one another go through again. */
const VISIT_LIMIT = 1_000;

/** The places found for a router, and whether a mount was passed over because the router it is on was already open. */
interface PlacesFound {
  readonly places: readonly RouterPlace[];
  readonly cut: boolean;
}

/**
 * The places of each router. A request that comes back to a router it
 * went through is the same request to the same routes, so a mount on a
 * router further out is passed over. A router with no other way in gets
 * a place that says so, and one mounted on itself is as if it weren't.
 */
export function routerPlaces(sources: PlaceSources): RouterPlaces {
  const known = new Map<string, readonly RouterPlace[]>();
  const leftOut = new Set<PlaceStep>();
  let visits = 0;

  const withinLimit = (
    places: readonly RouterPlace[],
  ): readonly RouterPlace[] => {
    if (places.length <= PLACE_LIMIT) {
      return places;
    }
    const inProgram = places.filter((place) => !place.inTests);
    const inTests = places.filter((place) => place.inTests);
    const ordered = [...inProgram, ...inTests];
    for (const { steps } of ordered.slice(PLACE_LIMIT)) {
      for (const step of steps.slice(0, 1)) {
        leftOut.add(step);
      }
    }
    return ordered.slice(0, PLACE_LIMIT);
  };

  const find = (router: string, open: ReadonlySet<string>): PlacesFound => {
    const seen = known.get(router);
    if (seen !== undefined) {
      return { places: seen, cut: false };
    }
    visits += 1;
    const within = new Set([...open, router]);
    let cut = false;
    const outerOf = ({ on, step }: Mount): readonly RouterPlace[] => {
      if (on === null) {
        return [UNMOUNTED];
      }
      if (on === router) {
        return [];
      }
      if (visits > VISIT_LIMIT) {
        leftOut.add(step);
      }
      if (within.has(on) || visits > VISIT_LIMIT) {
        cut = true;
        return [];
      }
      const outer = find(on, within);
      cut ||= outer.cut;
      return outer.places;
    };
    const mounted = (sources.mounts.get(router) ?? []).flatMap((mount) =>
      outerOf(mount).map((outer) => ({
        ...(mount.unread === undefined ? {} : { unread: mount.unread }),
        ...outer,
        steps: [mount.step, ...outer.steps],
        inTests: mount.inTests || outer.inTests,
      })),
    );
    const served = [...mounted, ...(sources.served.get(router) ?? [])];
    const places = withinLimit([
      ...(isPlaced(served, router, sources)
        ? []
        : unplaced(router, cut, open.size === 0, sources)),
      ...served,
    ]);
    if (!cut || open.size === 0) {
      known.set(router, places);
    }
    return { places, cut };
  };

  return {
    leftOut,
    placesOf: (router) => {
      visits = 0;
      return find(router, new Set()).places;
    },
  };
}

/** Whether the places are all the router has. A production router only a test mounts is still served by the program. */
function isPlaced(
  places: readonly RouterPlace[],
  router: string,
  sources: PlaceSources,
): boolean {
  return (
    sources.isInTable(router) ||
    places.some((place) => !place.inTests) ||
    (places.length > 0 && sources.isTestFile(fileOfKey(router)))
  );
}

/** Where a router nothing in sight serves is: behind what is returned around it, and behind a server suss couldn't follow. */
function unplaced(
  router: string,
  cut: boolean,
  isAsked: boolean,
  sources: PlaceSources,
): RouterPlace[] {
  const returned = sources.returned(router).map((step) => [step]);
  if (returned.length === 0 && cut) {
    return isAsked ? [{ ...UNMOUNTED, unread: "cycle" }] : [];
  }
  const unserved = sources.unserved(router);
  if (unserved !== null) {
    return [unserved];
  }
  const server = sources.unfollowed(router);
  return (returned.length === 0 ? [[]] : returned).map((steps) => ({
    steps: server === null ? steps : [...steps, server],
    inTests: false,
  }));
}

/** What a route is served as at one place. */
export type ServedAt =
  /** A null path is one behind a prefix suss can't read, which `unread` is the registration of. */
  | {
      readonly path: string | null;
      readonly method: string;
      readonly unread: PlaceStep | null;
    }
  /** No request that reaches the router matches the route, since the mount leaves out its path or its method. */
  | { readonly unreached: "outsideMount" | "outsideMountMethod" };

/** The path and the method a route is served at in one place, from the ones it is registered with. */
export function servedAt(
  route: { readonly path: string; readonly method: string },
  place: RouterPlace,
): ServedAt {
  let path: string | null = route.path;
  let method = route.method;
  let unread: PlaceStep | null = null;
  for (const step of place.steps) {
    for (const prefix of [...step.stripped].reverse()) {
      path = pathUnder(prefix.text(), path);
    }
    if (step.front !== undefined) {
      path = pathUnder(step.front, path);
    }
    unread ??= path === null ? step : null;
    const mount = step.at?.path ?? null;
    if (path !== null && mount !== null) {
      if (!routePathsMeet(mount, path)) {
        return { unreached: "outsideMount" };
      }
      path = narrowerOf(path, mount);
    }
    const taken = methodTaken(method, step.at?.method ?? null);
    if (taken === null) {
      return { unreached: "outsideMountMethod" };
    }
    method = taken;
  }
  return { path, method, unread };
}

/** A path with a prefix in front, or null when either didn't read. A path that starts with a base only reads at the front. */
function pathUnder(prefix: string | null, path: string | null): string | null {
  const front = prefix?.replace(/\/+$/, "") ?? null;
  const isBased = path?.startsWith("{") === true;
  return front === null || path === null || (isBased && front !== "")
    ? null
    : `${front}${path}`;
}

/** The mount's path for a route that serves everything under a path the mount's is under, or else the route's own. */
function narrowerOf(path: string, mount: string): string {
  return path.endsWith("/*") && mount.startsWith(path.slice(0, -1))
    ? mount
    : path;
}

const EVERY_METHOD = "*";

/** The method both a route and the mount around it take, or null when they take none in common. */
function methodTaken(route: string, mount: string | null): string | null {
  if (mount === null || mount === EVERY_METHOD || mount === route) {
    return route;
  }
  return route === EVERY_METHOD ? mount : null;
}

/** net/http's functions that serve a handler, with the argument it is at. */
const SERVES: ReadonlyMap<string, number> = new Map([
  ["ListenAndServe", 1],
  ["ListenAndServeTLS", 3],
  ["Serve", 1],
  ["ServeTLS", 1],
]);

/** Whether a call of this name starts a server when it is net/http's. */
export function isServingName(name: string): boolean {
  return SERVES.has(name);
}

/** The calls that register a handler on net/http's default mux, which `http.ListenAndServe(addr, nil)` serves. */
const REGISTERS: ReadonlySet<string> = new Set(["Handle", "HandleFunc"]);

const NONE: ReadonlySet<string> = new Set();

/** net/http's name for its default mux. */
const DEFAULT_MUX = "DefaultServeMux";

/** The pattern that serves every path, so a router registered with it has its own paths. */
const EVERY_PATH = "/";

const NET_HTTP = ["net/http"];

/** The field of an `http.Server` its handler is in. */
const SERVER_HANDLER = "Handler";

/** What the program hands net/http to serve. */
export interface ServedRouters {
  /** The places of each router served, by the call that built it. */
  readonly places: ReadonlyMap<string, readonly RouterPlace[]>;
  /** A server whose handler suss couldn't follow to a router or to anything else, or null when it followed every one. */
  readonly unfollowed: PlaceStep | null;
}

/** A handler net/http is handed, and the place it gives a router read out of it. */
export interface HandedToServe {
  readonly handler: ReadAt;
  /** What the source calls or builds to serve it, and where. */
  readonly written: string;
  readonly site: string;
  /** Set for one the default mux serves somewhere other than every path. */
  readonly unread?: PlaceUnread;
}

/** The routers the program hands net/http to serve, each with what is around it there. */
export function servedRouters(
  files: readonly GoPackFile[],
  reading: HandlerReading,
): ServedRouters {
  const places = new Map<string, RouterPlace[]>();
  let unfollowed: PlaceStep | null = null;
  for (const one of handedToServe(files, reading)) {
    const through = placesThrough(one, reading);
    unfollowed ??= through.unfollowed;
    for (const [router, place] of through.places) {
      places.set(router, [...(places.get(router) ?? []), place]);
    }
  }
  return { places, unfollowed };
}

/** Every handler production code hands net/http to serve. */
export function handedToServe(
  files: readonly GoPackFile[],
  reading: HandlerReading,
): HandedToServe[] {
  const production = files.filter((file) => file.parsed.testCode === null);
  return [
    ...production.flatMap((file) => handlersInCalls(file, reading)),
    ...handlersOfServers(production, reading),
  ];
}

/** The place one server gives each router in its handler, and the step through the server when suss couldn't follow all of it. */
export function placesThrough(
  one: HandedToServe,
  reading: HandlerReading,
): {
  readonly places: readonly (readonly [string, RouterPlace])[];
  readonly unfollowed: PlaceStep | null;
} {
  const reads = handlersOf(one.handler, reading);
  const lost = reads.filter((read) => read.unfollowed);
  // A struct with a `ServeHTTP` of its own may hand each request on to a router.
  const mayHandOn = reads.some((read) => read.fn !== null);
  // A loop that runs `h = auth(h)` may put `auth` around the router any number of times.
  const mayWrap = lost.some((read) => read.around.length > 0);
  const places = reads.flatMap((read) => {
    const { router } = read;
    if (router === null) {
      return [];
    }
    const step = stepAround(read, router, reading);
    const steps = mayWrap ? [step, stepBehind(one, reading)] : [step];
    const place: RouterPlace =
      one.unread === undefined
        ? { steps, inTests: false }
        : {
            steps: [{ ...step, at: registeredBy(one, reading) }],
            inTests: false,
            unread: one.unread,
          };
    return [[router, place] as const];
  });
  const isLost = lost.length > 0 || mayHandOn;
  return { places, unfollowed: isLost ? stepBehind(one, reading) : null };
}

function importsNetHttp({ imports }: GoPackFile["parsed"]): boolean {
  return imports.some((one) => NET_HTTP.includes(one.path));
}

/** A registration on the default mux, whose path no table reads. */
function registeredBy(
  { written, site }: HandedToServe,
  { db }: HandlerReading,
): MountedAt {
  return { path: null, method: null, registered: placeAt(site, db), written };
}

export function placeAt(site: string, db: Database): RegisteredAt {
  const line = (goNodeAt(db, site)?.startPosition.row ?? 0) + 1;
  return { file: fileOfKey(site), line };
}

/** The handlers one file passes to `http.ListenAndServe` and the like, and those it registers on the default mux. */
function handlersInCalls(
  file: GoPackFile,
  reading: HandlerReading,
): HandedToServe[] {
  const { parsed } = file;
  if (!importsNetHttp(parsed)) {
    return [];
  }
  // With a table that reads the default ServeMux, these registrations are routes on it.
  const registers = (reading.sharedRouter ?? null) === null ? REGISTERS : NONE;
  return goModuleOps(parsed, reading.db)
    .calls("file")
    .flatMap((call) => {
      const named = call.method() ?? "";
      const at = SERVES.get(named) ?? (registers.has(named) ? 1 : undefined);
      const handler =
        at !== undefined && isNetHttps(call, named)
          ? argumentAt(call, at, reading)
          : null;
      const isUnread =
        REGISTERS.has(named) && call.valueAt(0)?.text() !== EVERY_PATH;
      return handler === null
        ? []
        : [
            {
              handler,
              written: call.calleeText(),
              site: call.site?.() ?? "",
              ...(isUnread ? { unread: "defaultMux" as const } : {}),
            },
          ];
    });
}

/** Whether a call is net/http's own function, or the same method on its default mux. */
function isNetHttps(call: CallOps, named: string): boolean {
  return (
    call.isFrom({
      origin: "imported",
      importedFrom: NET_HTTP,
      named: [named],
    }) ||
    (REGISTERS.has(named) &&
      call.receiverIsFrom({
        origin: "imported",
        importedFrom: NET_HTTP,
        named: [DEFAULT_MUX],
      }))
  );
}

/** The handlers written in an `http.Server` literal, and those assigned with `srv.Handler = mux`. */
function handlersOfServers(
  files: readonly GoPackFile[],
  { db, types }: HandlerReading,
): HandedToServe[] {
  const source = factSourceOf(db);
  const isServer = (on: string): boolean => {
    const literals = [on, ...(source.writtenAsEach?.(on) ?? [])].map(
      (key) => goNodeAt(db, key)?.childForFieldName("type") ?? null,
    );
    return [source.declaredTypeOf(on), ...literals].some(
      (type) => type !== null && types.isServer(type),
    );
  };
  return fieldsSet(SERVER_HANDLER, files, db)
    .filter(({ on }) => isServer(on))
    .map(({ on, given }) => {
      const [scope = on] = on.split("#");
      return {
        handler: given,
        written: "http.Server",
        site:
          given.node === null ? scope : nodeKey(fileOfKey(scope), given.node),
      };
    });
}

/** What is around a router in what the function that builds it returns, for a router nothing in sight serves. */
export function returnedAround(
  router: string,
  reading: HandlerReading,
): PlaceStep[] {
  const { db } = reading;
  const node = goNodeAt(db, router);
  const fn = node === null ? null : enclosingFunction(node);
  if (fn === null) {
    return [];
  }
  const { value } = valueAtKey(nodeKey(fileOfKey(router), fn), db);
  return (value.returns?.() ?? [])
    .flatMap((one) => handlersOf({ value: one, node: null }, reading))
    .filter((read) => read.router === router)
    .map((read) => stepAround(read, router, reading));
}

/** The step out through the calls written around a router, with no registration. */
export function stepAround(
  { around, stripped }: Pick<HandlerRead, "around" | "stripped">,
  site: string,
  reading: HandlerReading,
): PlaceStep {
  return {
    at: null,
    stripped,
    layer: {
      listed: [],
      unread: [],
      around,
      reading,
      registered: placeAt(site, reading.db),
    },
  };
}

/** The step out through a server whose handler suss couldn't follow: middleware it can't read, where the server is written. */
export function stepBehind(
  { written, site }: Pick<HandedToServe, "written" | "site">,
  reading: HandlerReading,
): PlaceStep {
  const around = [{ fn: null, written, site }];
  return stepAround({ around, stripped: [] }, site, reading);
}
