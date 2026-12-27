/**
 * What mounts each router. A registration whose handler comes to another
 * router mounts it, and so does a mount the route table couldn't read,
 * as chi's `Mount("/admin", auth(admin))` is.
 *
 * Where the handler doesn't come to anything suss can read, every router
 * that may have been put there may be the one mounted, so each of them
 * has a place with no path.
 */

import { goNodeAt } from "./factSource.js";
import { askWhatHandlersCall, handedOnTo } from "./handedOn.js";
import { fileOfKey } from "./handlerReads.js";

import type { CallOps, RouteGap, RouteSet, UnreadMount } from "@suss/extractor";
import type {
  AroundHandler,
  HandlerRead,
  HandlerReading,
} from "./handlerReads.js";
import type { RegisteredRoute, RouteContext } from "./registeredRoutes.js";
import type { Mount, PlaceStep, PlaceUnread } from "./routerPlaces.js";
import type { WrapperLayer } from "./wrappers.js";

/** A mount the route table couldn't read. */
export interface TableMount {
  readonly context: RouteContext;
  readonly gap: RouteGap;
  readonly mount: UnreadMount;
  /** The path it is mounted at, or null when that didn't read. */
  readonly path: string | null;
}

export interface RouterMounts {
  /** The mounts of each router, by the call that built it. */
  readonly mounts: ReadonlyMap<string, readonly Mount[]>;
  /** The steps each registration that mounts a router makes. */
  readonly stepsOf: ReadonlyMap<RegisteredRoute, readonly PlaceStep[]>;
  /** The table's mounts whose routers all read. */
  readonly followed: ReadonlySet<RouteGap>;
}

/** The mounts a route table left unread. */
export function tableMounts(
  set: RouteSet,
  context: RouteContext,
): TableMount[] {
  return set.gaps.flatMap((gap) => {
    if (gap.kind !== "unread" || gap.mount === undefined) {
      return [];
    }
    const { mount, at } = gap;
    const path = at === undefined ? null : context.readPath(at);
    return [{ context, gap, mount, path }];
  });
}

/** A place a router may be handed over at, for the routers that may be handed over there when none reads. */
interface Doubted {
  readonly mount: Mount;
  /** The router the mount is made on. */
  readonly on: string | null;
  /** The routers the walk came through, which the one mounted there isn't. */
  readonly within: readonly string[];
  readonly mayBe: (router: string) => boolean;
}

export function mountsIn(
  routes: readonly RegisteredRoute[],
  fromTables: readonly TableMount[],
): RouterMounts {
  const mounts = new Map<string, Mount[]>();
  const stepsOf = new Map<RegisteredRoute, PlaceStep[]>();
  const followed = new Set<RouteGap>();
  const doubted: Doubted[] = [];
  const add = (router: string, mount: Mount): void => {
    mounts.set(router, [...(mounts.get(router) ?? []), mount]);
  };
  const owners = new Map(
    [
      ...routes,
      ...fromTables.map(({ context, mount }) => ({
        router: mountedOn(mount),
        context,
      })),
    ].flatMap(({ router, context }) =>
      router === null ? [] : [[router, context.pattern] as const],
    ),
  );
  const [first] = routes;
  if (first !== undefined) {
    askWhatHandlersCall(
      routes.flatMap(({ reads }) => reads),
      first.reading.db,
    );
  }
  for (const route of routes) {
    const { reads, reading, context, outcome } = route;
    const { entry } = outcome;
    const at = handlerPosition(route);
    for (const read of reads) {
      if (read.router !== null) {
        const mount = onItsOwnCopy(
          mayBeWrapped(registeredMount(route, read), reads),
          reads,
          entry.form === "call" ? entry.call : null,
          outcome.through,
          context,
        );
        stepsOf.set(route, [...(stepsOf.get(route) ?? []), mount.step]);
        add(read.router, mount);
      }
    }
    doubted.push(
      ...routersInDoubt(reads, {
        reading,
        flow: context.flow,
        within: [],
        mountOf: (read) => registeredMount(route, read),
        mayBe: (router) =>
          at !== null &&
          entry.form === "call" &&
          context.flow.mayPass(entry.call, at, router),
      }),
    );
  }
  for (const from of fromTables) {
    const { gap, mount, context } = from;
    const { flow } = context;
    const reads = flow.mounted(mount);
    const within = (mount.through ?? []).map((call) => call.site?.() ?? "");
    for (const read of withoutOuter(reads, within)) {
      if (read.router !== null) {
        const isOwn = owners.get(read.router) === context.pattern;
        const made = mayBeWrapped(mountFrom(from, read, isOwn), reads);
        const { call, through } = mount;
        add(read.router, onItsOwnCopy(made, reads, call, through, context));
      }
    }
    doubted.push(
      ...routersInDoubt(reads, {
        reading: mountReading(context, mount),
        flow,
        within,
        mountOf: (read) => mountFrom(from, read, false),
        mayBe: (router) => flow.mayPass(mount.call, mount.at, router),
      }),
    );
    if (
      reads.length > 0 &&
      reads.every(
        (read) => read.router !== null && !servesUnread(read, context),
      )
    ) {
      followed.add(gap);
    }
  }
  const exact = new Map(mounts);
  for (const { mount, on, within, mayBe } of doubted) {
    const outer = new Set([...within, ...routersOver(on, exact)]);
    for (const router of owners.keys()) {
      if (!outer.has(router) && mayBe(router)) {
        add(router, { ...mount, unread: "untraced" });
      }
    }
  }
  return { mounts, stepsOf, followed };
}

/** What a mount may mount, less the routers it is already inside when it may be another. No one mounts a router on itself. */
function withoutOuter(
  reads: readonly HandlerRead[],
  within: readonly string[],
): readonly HandlerRead[] {
  const others = reads.filter(
    ({ router }) => router === null || !within.includes(router),
  );
  return others.some(({ router }) => router !== null) ? others : reads;
}

/** A registration whose handlers may be routers, or hand requests on to them. */
interface Mounting
  extends Pick<Doubted, "within" | "mayBe">,
    Pick<RouteContext, "flow"> {
  readonly reading: HandlerReading;
  readonly mountOf: (read: HandlerRead) => Mount;
}

/**
 * Where a registration may serve a router suss can't give a path under
 * it: one its handler's own body hands requests to, and any that may be
 * what suss lost on the way to the handler.
 */
function routersInDoubt(
  reads: readonly HandlerRead[],
  { reading, flow, within, mountOf, mayBe }: Mounting,
): Doubted[] {
  return reads.flatMap((read): Doubted[] => {
    const handedOn = handedOnTo(read, reading);
    const doubted = handedOn.flatMap((handed): Doubted[] => {
      const { read: inner, on, mayRun } = handed;
      const mount = mountOf(inner);
      const { router } = inner;
      const known = {
        mount,
        on: mount.on,
        within,
        mayBe: (one: string) => one === router,
      };
      const lost = {
        ...known,
        mount: unplaced(mount),
        mayBe: (one: string) =>
          one !== router &&
          (mayRun?.has(one) === true ||
            inner.mayRun?.has(one) === true ||
            flow.mayBeAt(on, one)),
      };
      return [
        ...(router === null ? [] : [known]),
        ...(mayRun !== null || isLost(inner) ? [lost] : []),
      ];
    });
    const mount = mountOf(read);
    const lost = { mount: unplaced(mount), on: mount.on, within };
    const mayRun = (one: string) => read.mayRun?.has(one) === true;
    return handedOn.length > 0 || !isLost(read)
      ? [...doubted, { ...lost, mayBe: mayRun }]
      : [{ ...lost, mayBe: (one) => mayRun(one) || mayBe(one) }];
  });
}

/** Whether a mount of a read's router serves paths that no route here has, since an imported package registers them. */
export function servesUnread(
  { router }: HandlerRead,
  { filledByImport }: RouteContext,
): boolean {
  return router !== null && router === filledByImport;
}

/** Whether what a read runs is something suss lost, which may be any router it lost too. */
function isLost({ unfollowed, repeats }: HandlerRead): boolean {
  return unfollowed && repeats !== true;
}

/** A router and each one mounted around it, none of which a mount on it can mount in turn. */
function routersOver(
  on: string | null,
  mounts: ReadonlyMap<string, readonly Mount[]>,
): ReadonlySet<string> {
  const over = new Set<string>();
  const pending = [on];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next !== null && !over.has(next)) {
      over.add(next);
      pending.push(...(mounts.get(next) ?? []).map((one) => one.on));
    }
  }
  return over;
}

/** Which argument a route's handler is, for a library whose handlers can be routers. gin's are functions. */
function handlerPosition({
  outcome: { entry },
  handler,
  context,
}: RegisteredRoute): number | null {
  if (entry.form !== "call" || context.pattern.handlerType !== undefined) {
    return null;
  }
  const { call } = entry;
  const at = Array.from({ length: call.argumentCount() }, (_, i) => i).find(
    (position) => call.valueAt(position)?.site?.() === handler?.site?.(),
  );
  return at ?? null;
}

/** A mount a router may not be at, with one unread entry for whatever middleware is there. */
function unplaced(mount: Mount): Mount {
  const { step } = mount;
  const layer = {
    ...step.layer,
    listed: [],
    unread: [],
    around: [lostAt(step)],
  };
  return { ...mount, on: null, step: { ...step, stripped: [], layer } };
}

/** A mount with one more unread piece of middleware when a loop may have put some around its router, as `h = auth(h)` does. */
function mayBeWrapped(mount: Mount, reads: readonly HandlerRead[]): Mount {
  const { step } = mount;
  if (!reads.some(({ repeats, around }) => repeats && around.length > 0)) {
    return mount;
  }
  const around = [lostAt(step), ...step.layer.around];
  return { ...mount, step: { ...step, layer: { ...step.layer, around } } };
}

/**
 * A mount of one of several handlers, on a router that is built more than
 * once. After `build(users)` and `build(items)` each router has only one
 * of the two, and nothing here says which router is served where.
 */
function onItsOwnCopy(
  mount: Mount,
  reads: readonly HandlerRead[],
  call: CallOps | null,
  through: readonly CallOps[] | undefined,
  { flow }: RouteContext,
): Mount {
  const handlers = new Set(
    reads.flatMap(({ router, fn, repeats }) =>
      repeats === true ? [] : [router ?? fn?.site?.() ?? null],
    ),
  );
  const isShared =
    handlers.size > 1 &&
    call !== null &&
    flow.isOnItsOwnCopy(call, through ?? []);
  return isShared ? { ...mount, on: null, unread: "untraced" } : mount;
}

function lostAt({ at, layer }: PlaceStep): AroundHandler {
  const call = at?.written ?? layer.around[0]?.written;
  const written = call === undefined ? "middleware" : `${call}(...)`;
  return { fn: null, written, site: null };
}

function registeredMount(route: RegisteredRoute, read: HandlerRead): Mount {
  const { own, router: on, registered, inTests, outcome } = route;
  const isUntraced = "unread" in own && own.unread === "untraced";
  const path = "path" in own ? own.path : null;
  const { entry } = outcome;
  const mount = entry.form === "call" ? entry.call.site?.() : undefined;
  return {
    step: {
      ...(mount === undefined ? {} : { mount }),
      at: {
        path,
        method: own.method ?? null,
        registered,
        written: registered.written,
        // `mux.Handle("/api/", h)` takes every path below it, as a mount does.
        ...(path?.endsWith("*") ? { takesEveryPath: true } : {}),
      },
      stripped: read.stripped,
      layer: ownLayer(route, read.around),
    },
    on,
    inTests,
    ...(isUntraced ? { unread: "untraced" } : {}),
  };
}

/** The middleware a route's own registration puts around its handler. */
export function ownLayer(
  { outcome, reading, registered }: RegisteredRoute,
  around: readonly AroundHandler[],
): WrapperLayer {
  return {
    listed: outcome.wrappers ?? [],
    unread: outcome.wrappersUnread ?? [],
    around,
    reading,
    registered,
  };
}

/**
 * The mount a table's own call makes. One of the library's routers has
 * the mount's path in front of its routes. A ServeMux there matches the
 * whole path, so the mount only says which of its routes are reached.
 */
function mountFrom(
  { context, mount, path }: TableMount,
  read: HandlerRead,
  isOwn: boolean,
): Mount {
  const { db } = context;
  const site = mount.call.site?.() ?? "";
  const line = (goNodeAt(db, site)?.startPosition.row ?? 0) + 1;
  const registered = { file: fileOfKey(site), line };
  const written = mount.call.calleeText();
  const under = path === null ? null : `${path.replace(/\/+$/, "")}/*`;
  const step: PlaceStep = {
    mount: site,
    at: {
      path: isOwn ? null : under,
      method: null,
      registered,
      written,
      isMount: true,
    },
    ...(isOwn && path !== null ? { front: path } : {}),
    stripped: isOwn ? [] : read.stripped,
    layer: {
      listed: mount.wrappers ?? [],
      unread: mount.wrappersUnread ?? [],
      around: read.around,
      reading: mountReading(context, mount),
      registered,
    },
  };
  const unread = mountUnread(read, path, isOwn, mount.untraced === true);
  return {
    step,
    on: mountedOn(mount),
    // A test may hand its own router to the production function that mounts this.
    inTests: [mount.call, ...(mount.through ?? [])].some((call) => {
      const file = context.byPath.get(fileOfKey(call.site?.() ?? ""));
      return (file?.parsed.testCode ?? null) !== null;
    }),
    ...(unread === null ? {} : { unread }),
  };
}

/** The outermost router a mount is made on, by the call that built it, or null when the table couldn't trace it. */
export function mountedOn(mount: UnreadMount): string | null {
  return mount.untraced === true
    ? null
    : (mount.through?.[0]?.site?.() ?? null);
}

/** What reading the values a mount writes takes. */
export function mountReading(
  { pattern, db, types, routers, elsewhere }: RouteContext,
  { handedAt, through }: UnreadMount,
): HandlerReading {
  const read = { words: pattern, db, types, routers, ...elsewhere };
  return { ...read, handedAt, through };
}

/** Why a mount gives the router's routes no path, or null when it gives them one. */
function mountUnread(
  read: HandlerRead,
  path: string | null,
  isOwn: boolean,
  isUntraced: boolean,
): PlaceUnread | null {
  if (isUntraced) {
    return "untraced";
  }
  // chi matches what is left after its own mount's path, whatever a `StripPrefix` in between takes off.
  const isStripped = read.stripped.some(
    (prefix) => prefix.text()?.replace(/\/+$/, "") !== path,
  );
  return isOwn && (path === null || isStripped) ? "mountUnread" : null;
}
