/**
 * The routes a pack declares as a route table, composed once over every
 * file of the run. FastAPI writes a route as a decorator called on an
 * app or a router, and flask-restx as a decorator on a class, called on
 * an API or a namespace. Either library mounts a router with a call that
 * can be in any file, so no file's routes can be read from that file
 * alone. Discovery asks for the routes each decorator declares, and the
 * wrapper index asks for the mounts above a router.
 *
 * The table gives one outcome for each way a walk from the app reaches a
 * decorator. They fold into one answer per method: the distinct prefixes
 * the route is served under, or why it has no path, where a reason about
 * the route's own router is said before one about a router above it.
 */

import { isTestFileIn } from "@suss/behavioral-ir/files";
import { composeAppRoutes } from "@suss/recognize";
import { filesOnlyTestsRun } from "@suss/resolution";

import { rangeOf } from "./ast.js";
import { pythonModuleOps } from "./declaredDiscovery.js";
import { nodeOfResolutionKey } from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type {
  CallOps,
  RootPath,
  RouteGap,
  RouteOutcome,
  MountHop as TableHop,
} from "@suss/extractor";
import type { BoundPythonFile } from "./boundFiles.js";
import type {
  PythonDiscoveryPattern,
  PythonPack,
  RootUnreadWords,
  RouterUnreadWords,
} from "./pack.js";
import type { PyNode } from "./parser.js";

/** One mount above a router: the call that mounts it, as a node and as call ops, and the router it mounts it on, null for the app. */
export interface MountHop {
  call: PyNode;
  mount: CallOps;
  file: string;
  parentKey: string | null;
}

/** A prefix a route is served under. It's in doubt when suss kept only the part of it that read. */
export interface ServedPrefix {
  readonly prefix: string;
  readonly doubt?: PrefixDoubt;
  readonly routeOrder?: { readonly router: string; readonly at: number };
}

/** Why a prefix may be wrong, and what of it surely comes right before the route's own path, for each way the table reaches the route. Null when that isn't known. */
export interface PrefixDoubt {
  readonly why: string;
  readonly below: readonly string[] | null;
}

/**
 * What one decorator declares for one method: the prefixes its route is
 * served under, or why it has no path. `through` is the key of the
 * library call a project wrapper the decorator calls returns, which the
 * route's wrappers are read off. `router` is the key of the call that
 * built the app or the router the decorator is made on, unset when it
 * comes to no one value.
 */
export type DeclaredRoute = (
  | { kind: "served"; method: string; prefixes: readonly ServedPrefix[] }
  | { kind: "unread"; method: string; reason: string }
) & { through?: string; router?: string; handler?: string };

export interface DeclaredRouteIndex {
  /** By the key of the decorator's call, what it declares for each method it serves, in the order the table gives them. */
  routesAt(pattern: PythonDiscoveryPattern, decorator: string): DeclaredRoute[];
  /**
   * The mounts above the router built by this call, innermost first, up
   * to the one on the app. Null unless the table reaches the router one
   * way only, since a route reached two ways runs only the wrappers of
   * the way a request took.
   */
  mountsAbove(
    pattern: PythonDiscoveryPattern,
    routerKey: string,
  ): MountHop[] | null;
  /**
   * Whether the routes on a router are served from the root that a
   * registration on another object reaches: that object when it is a root
   * itself, and otherwise each root it is mounted on. `some` when only
   * part of the ways to the routes go through one of those, and `unread`
   * when the table can't say and the run has more than one root.
   */
  servedFromRootOf(
    pattern: PythonDiscoveryPattern,
    routerKey: string,
    registeredOn: { key: string; isRoot: boolean },
  ): "yes" | "some" | "no" | "unread";
  /** What the table could not follow, such as a mount of a router a library builds, with the path it is mounted at when that read. */
  unfollowed(pattern: PythonDiscoveryPattern): readonly RouteGap[];
  /** Every route the table read off a decorator, once for each way a walk reached it. */
  declared(pattern: PythonDiscoveryPattern): readonly TableDeclared[];
  /** Where the entries of each app or API the table read are, by the key of its construction. */
  roots(pattern: PythonDiscoveryPattern): ReadonlyMap<string, RootPath>;
}

/** A route the table read off a decorator: the method it serves and its whole path as the library writes it, each null where it did not read or is in doubt. */
export interface TableDeclared {
  method: string | null;
  path: string | null;
  /** The decorator's call. */
  call: CallOps;
}

type Unread = Extract<RouteOutcome, { kind: "unread"; handler: unknown }>;
type Walked = Extract<RouteOutcome, { handler: unknown }>;

/** What a reason's sentence is made from: why a route has no path, or why its path is in doubt. */
type Why = Pick<
  Unread,
  "reason" | "router" | "loops" | "shared" | "mounts" | "on"
>;

/** What one pattern's table gave, by decorator and by router. */
interface PatternRoutes {
  readonly byDecorator: ReadonlyMap<string, readonly Walked[]>;
  readonly orders: ReadonlyMap<
    Walked,
    { readonly router: string; readonly at: number }
  >;
  readonly chains: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly TableHop[]>
  >;
  /** By router key, the root each way to one of its routes starts at, null for a way whose root did not read. */
  readonly rootsAbove: ReadonlyMap<string, ReadonlySet<string | null>>;
  readonly folded: Map<string, DeclaredRoute[]>;
  readonly gaps: readonly RouteGap[];
  readonly roots: ReadonlyMap<string, RootPath>;
}

/** `pathInText` gives a file's path the way a reason is to write it, the same on every machine. */
export function buildRouteTables(
  files: readonly BoundPythonFile[],
  packs: readonly PythonPack[],
  facts: Database,
  pathInText: (file: string) => string = (file) => file,
): DeclaredRouteIndex {
  const patterns = packs.flatMap((pack) => pack.discovery);
  const sources =
    patterns.length === 0
      ? []
      : files.map((file) => ({
          module: pythonModuleOps(file, facts),
          displayPath: file.displayPath,
        }));
  const onlyTests =
    patterns.length === 0
      ? new Set<string>()
      : filesOnlyTestsRun(
          facts,
          files.map(({ file }) => file),
          (file) => isTestFileIn(facts, file),
        );
  const inTestCode = (call: CallOps): boolean =>
    onlyTests.has(call.file?.() ?? "");
  const byPattern = new Map<PythonDiscoveryPattern, PatternRoutes>();
  for (const pattern of patterns) {
    const { outcomes, gaps, roots } = composeAppRoutes(
      pattern.routes.table,
      sources,
      { inTestCode },
    );
    byPattern.set(pattern, { ...indexOutcomes(outcomes), gaps, roots });
  }
  const sentencesOf = (pattern: PythonDiscoveryPattern): Sentences => ({
    words: pattern.routes.unread,
    pathInText,
    facts,
  });

  return {
    routesAt(pattern, decorator) {
      const routes = byPattern.get(pattern);
      if (routes === undefined) {
        return [];
      }
      const known = routes.folded.get(decorator);
      if (known !== undefined) {
        return known;
      }
      const found = foldedRoutes(
        routes.byDecorator.get(decorator) ?? [],
        sentencesOf(pattern),
        routes.orders,
      );
      routes.folded.set(decorator, found);
      return found;
    },

    mountsAbove(pattern, routerKey) {
      const chains = byPattern.get(pattern)?.chains.get(routerKey);
      const [only, ...more] = [...(chains?.values() ?? [])];
      return only === undefined || more.length > 0 ? null : hopsOf(only, facts);
    },

    servedFromRootOf(pattern, routerKey, registeredOn) {
      const roots = byPattern.get(pattern)?.rootsAbove ?? new Map();
      return servedFrom(roots, routerKey, registeredOn);
    },

    unfollowed(pattern) {
      return byPattern.get(pattern)?.gaps ?? [];
    },

    roots(pattern) {
      return byPattern.get(pattern)?.roots ?? new Map();
    },

    declared(pattern) {
      const byDecorator = byPattern.get(pattern)?.byDecorator ?? new Map();
      return [...byDecorator.values()].flatMap((outcomes: readonly Walked[]) =>
        outcomes.flatMap((outcome) =>
          outcome.entry.form === "call"
            ? [
                {
                  method: outcome.method ?? null,
                  path:
                    outcome.kind === "route" && outcome.doubt === undefined
                      ? outcome.path
                      : null,
                  call: outcome.entry.call,
                },
              ]
            : [],
        ),
      );
    },
  };
}

function indexOutcomes(
  outcomes: readonly RouteOutcome[],
): Omit<PatternRoutes, "gaps" | "roots"> {
  const byDecorator = new Map<string, Walked[]>();
  const chains = new Map<string, Map<string, readonly TableHop[]>>();
  const rootsAbove = new Map<string, Set<string | null>>();
  for (const outcome of outcomes) {
    if (!("handler" in outcome) || outcome.entry.form !== "call") {
      continue;
    }
    const key = outcome.entry.call.site?.() ?? "";
    const onDecorator = byDecorator.get(key) ?? [];
    onDecorator.push(outcome);
    byDecorator.set(key, onDecorator);

    const router = outcome.on?.site?.();
    if (router !== undefined) {
      const known = rootsAbove.get(router) ?? new Set();
      rootsAbove.set(router, known.add(rootOf(outcome)));
    }

    const mounts = outcome.mounts ?? [];
    const own = mounts[mounts.length - 1]?.value.site?.();
    if (own === undefined || !mountsCompose(outcome)) {
      continue;
    }
    const ways = chains.get(own) ?? new Map<string, readonly TableHop[]>();
    ways.set(
      mounts.map((hop) => hop.call.site?.() ?? "").join("\u0000"),
      mounts,
    );
    chains.set(own, ways);
  }
  return {
    byDecorator,
    orders: outcomeOrders(outcomes),
    chains,
    rootsAbove,
    folded: new Map(),
  };
}

function outcomeOrders(
  outcomes: readonly RouteOutcome[],
): ReadonlyMap<Walked, { readonly router: string; readonly at: number }> {
  const walked = outcomes.filter(
    (outcome): outcome is Walked =>
      "handler" in outcome &&
      outcome.entry.form === "call" &&
      outcome.doubt === undefined &&
      (outcome.kind === "route" || outcome.reason === "pathUnread"),
  );
  const filesByRouter = new Map<string, Set<string>>();
  const noteCallOn = (router: string | null, call: CallOps): void => {
    if (router === null) {
      return;
    }
    const files = filesByRouter.get(router) ?? new Set<string>();
    files.add(call.file?.() ?? "");
    filesByRouter.set(router, files);
  };
  for (const outcome of walked) {
    const root = rootOf(outcome);
    const mounts = outcome.mounts ?? [];
    for (const [at, hop] of mounts.entries()) {
      const parent = at === 0 ? root : (mounts[at - 1]?.value.site?.() ?? null);
      noteCallOn(parent, hop.call);
    }
    const own =
      mounts.length === 0
        ? root
        : (mounts[mounts.length - 1]?.value.site?.() ?? null);
    if (outcome.entry.form === "call") {
      noteCallOn(own, outcome.entry.call);
    }
  }
  const routerKeyOf = (outcome: Walked): string | null => {
    const root = rootOf(outcome);
    if (root === null || outcome.entry.form !== "call") {
      return null;
    }
    const mounts = outcome.mounts ?? [];
    const steps: Array<readonly [string | null, CallOps]> = [
      ...mounts.map(
        (hop, at) =>
          [
            at === 0 ? root : (mounts[at - 1]?.value.site?.() ?? null),
            hop.call,
          ] as const,
      ),
      [
        mounts.length === 0
          ? root
          : (mounts[mounts.length - 1]?.value.site?.() ?? null),
        outcome.entry.call,
      ],
    ];
    const parts = [root];
    for (const [router, call] of steps) {
      if (router !== null && (filesByRouter.get(router)?.size ?? 0) > 1) {
        parts.push(`${router}:${call.file?.() ?? ""}`);
      }
    }
    return parts.join("@");
  };
  const byRouter = new Map<string, Walked[]>();
  for (const outcome of walked) {
    const router = routerKeyOf(outcome);
    if (router === null) {
      continue;
    }
    const list = byRouter.get(router) ?? [];
    list.push(outcome);
    byRouter.set(router, list);
  }
  const orders = new Map<
    Walked,
    { readonly router: string; readonly at: number }
  >();
  for (const [router, list] of byRouter) {
    if (list.length < 2) {
      continue;
    }
    for (const [at, outcome] of list.entries()) {
      orders.set(outcome, { router, at });
    }
  }
  return orders;
}

/**
 * The root a way to a route starts at: what its outermost mount is called
 * on, or with no mounts what its own router is made on, as an API is for
 * `api.namespace(...)`, and that router itself when it is made on
 * nothing. Null for a route no walk from a root reached.
 */
function rootOf({ mounts, on }: Walked): string | null {
  if (mounts === undefined) {
    return null;
  }
  const outermost = mounts[0];
  if (outermost !== undefined) {
    return outermost.call.receiver()?.site?.() ?? null;
  }
  return on?.receiver()?.site?.() ?? on?.site?.() ?? null;
}

/** What `servedFromRootOf` says, from the roots of each router. */
function servedFrom(
  roots: ReadonlyMap<string, ReadonlySet<string | null>>,
  routerKey: string,
  registeredOn: { key: string; isRoot: boolean },
): "yes" | "some" | "no" | "unread" {
  const ofRoute = [...(roots.get(routerKey) ?? [null])];
  const reached = new Set(
    registeredOn.isRoot
      ? [registeredOn.key]
      : (roots.get(registeredOn.key) ?? [null]),
  );
  if (ofRoute.includes(null) || reached.has(null)) {
    const all = [...roots.values()].flatMap((each) => [...each]);
    const known = new Set([...all, ...reached].filter((one) => one !== null));
    return known.size > 1 ? "unread" : "yes";
  }
  const shared = ofRoute.filter((root) => reached.has(root)).length;
  if (shared === 0) {
    return "no";
  }
  return shared === ofRoute.length ? "yes" : "some";
}

/**
 * Whether every mount on the way to the outcome's router composed, so a
 * wrapper registered on one of them runs for the route: it served, or
 * what stopped it was its own path, its own router's prefix, or a loop
 * that may mount the router in its mount's place.
 */
function mountsCompose(outcome: Walked): boolean {
  if (outcome.kind !== "unread") {
    return true;
  }
  if (outcome.reason === "pathUnread" || outcome.reason === "rivalledMount") {
    return true;
  }
  return outcome.reason === "prefixUnread" && placeOf(outcome) === "own";
}

/** The table's mounts, outermost first, as the wrapper index reads them: innermost first, each with the router it is called on. */
function hopsOf(
  mounts: readonly TableHop[],
  facts: Database,
): MountHop[] | null {
  const hops: MountHop[] = [];
  for (const [at, hop] of mounts.entries()) {
    const call = nodeOfResolutionKey(hop.call.site?.() ?? "", facts);
    if (call === null) {
      return null;
    }
    const parent = at === 0 ? undefined : mounts[at - 1];
    hops.push({
      call,
      mount: hop.call,
      file: hop.call.file?.() ?? "",
      parentKey: parent?.value.site?.() ?? null,
    });
  }
  return hops.reverse();
}

interface Sentences {
  readonly words: RouterUnreadWords;
  readonly pathInText: (file: string) => string;
  readonly facts: Database;
}

/** One answer per method, in the order the table first gave each. */
function foldedRoutes(
  outcomes: readonly Walked[],
  sentences: Sentences,
  orders: ReadonlyMap<Walked, { readonly router: string; readonly at: number }>,
): DeclaredRoute[] {
  const byMethod = new Map<string, Walked[]>();
  for (const outcome of outcomes) {
    const method = outcome.method ?? "";
    const list = byMethod.get(method) ?? [];
    list.push(outcome);
    byMethod.set(method, list);
  }
  return [...byMethod].map(([method, found]) =>
    foldedRoute(method, found, sentences, orders),
  );
}

/**
 * A route the table left unread on any way to it has no path, since its
 * served paths could not all be said. A route's own path that did not
 * read is the adapter's to read, so that one is served under its prefix.
 */
function foldedRoute(
  method: string,
  outcomes: readonly Walked[],
  sentences: Sentences,
  orders: ReadonlyMap<Walked, { readonly router: string; readonly at: number }>,
): DeclaredRoute {
  const made = outcomes[0]?.made?.site?.();
  const router = outcomes[0]?.on?.site?.();
  const handler = outcomes[0]?.handler?.site?.();
  const through = {
    ...(made === undefined ? {} : { through: made }),
    ...(router === undefined ? {} : { router }),
    ...(handler === undefined ? {} : { handler }),
  };
  const said = outcomes.flatMap((outcome) =>
    outcome.kind === "unread" && outcome.reason !== "pathUnread"
      ? [reasonOf(outcome, sentences)]
      : [],
  );
  const first = said.find((one) => !one.chain) ?? said[0];
  if (first !== undefined) {
    return { kind: "unread", method, reason: first.text, ...through };
  }
  return {
    kind: "served",
    method,
    prefixes: servedPrefixes(outcomes, sentences, orders),
    ...through,
  };
}

/**
 * Each prefix the outcomes serve a route under, once. A prefix one of
 * them doubts is in doubt, though another serves the route there, since
 * the route may be at a second path suss doesn't list.
 */
function servedPrefixes(
  outcomes: readonly Walked[],
  sentences: Sentences,
  orders: ReadonlyMap<Walked, { readonly router: string; readonly at: number }>,
): ServedPrefix[] {
  const served = new Map<string, PrefixDoubt | null>();
  const ordersByPrefix = new Map<
    string,
    Array<{ readonly router: string; readonly at: number } | undefined>
  >();
  for (const outcome of outcomes) {
    const prefix = outcome.prefix ?? "";
    served.set(
      prefix,
      eitherDoubt(served.get(prefix) ?? null, doubtSaid(outcome, sentences)),
    );
    const list = ordersByPrefix.get(prefix) ?? [];
    list.push(orders.get(outcome));
    ordersByPrefix.set(prefix, list);
  }
  return [...served].map(([prefix, doubt]) => {
    const seen = ordersByPrefix.get(prefix) ?? [];
    const routeOrder =
      doubt === null && seen.length === 1 ? seen[0] : undefined;
    return {
      prefix,
      ...(doubt === null ? {} : { doubt }),
      ...(routeOrder === undefined ? {} : { routeOrder }),
    };
  });
}

/** Two doubts about one prefix as one, with the first reason and every end either gives. */
function eitherDoubt(
  known: PrefixDoubt | null,
  found: PrefixDoubt | null,
): PrefixDoubt | null {
  if (known === null || found === null) {
    return known ?? found;
  }

  return {
    why: known.why,
    below:
      known.below === null || found.below === null
        ? null
        : [...new Set([...known.below, ...found.below])],
  };
}

/** Why the prefix an outcome serves a route under is in doubt, worded as a reason for no path is, or null when it isn't. */
function doubtSaid(outcome: Walked, sentences: Sentences): PrefixDoubt | null {
  const { doubt, mounts, on } = outcome;
  if (doubt === undefined) {
    return null;
  }

  const { below, ...why } = doubt;
  const said = reasonOf(
    {
      ...why,
      ...(mounts === undefined ? {} : { mounts }),
      ...(on === undefined ? {} : { on }),
    },
    sentences,
  );
  return { why: said.text, below: below === undefined ? null : [below] };
}

/** Where along the mounts to a route the router an outcome's reason is about is. */
type Place = "own" | "onto" | "above";

/**
 * The route's own router, the one it is mounted onto, or one above that.
 * An outcome no walk reached has no mounts, and the table then says a
 * router other than its own only when it is the one it is mounted onto.
 */
function placeOf(outcome: Why): Place {
  const { mounts, router } = outcome;
  if (router === undefined || sameCall(router, outcome.on)) {
    return "own";
  }
  if (
    mounts === undefined ||
    sameCall(router, mounts[mounts.length - 2]?.value)
  ) {
    return "onto";
  }
  return "above";
}

function sameCall(one: CallOps, other: CallOps | undefined): boolean {
  return other !== undefined && one.site?.() === other.site?.();
}

/** What a reason says, and whether it is about a router above the route's own. */
interface Said {
  readonly text: string;
  readonly chain: boolean;
}

/** Each reason, said of the router it is about when that is the route's own, and as a chain of routers otherwise. */
const REASONS: Readonly<
  Record<
    Unread["reason"],
    (outcome: Why, place: Place, sentences: Sentences) => Said
  >
> = {
  unreached: (outcome, _place, { words }) => unreachedAs(outcome, words),
  unlistedLoop: (outcome, _place, sentences) =>
    own(withLoops(sentences.words.unlistedLoop, outcome, sentences)),
  rivalledMount: (outcome, place, sentences) =>
    place === "own"
      ? own(withLoops(sentences.words.rivalledMount, outcome, sentences))
      : chain(sentences.words),
  mountUnread: (_outcome, place, { words }) =>
    place === "own" ? own(words.mountUnread) : chain(words),
  prefixUnread: (_outcome, place, { words }) => PREFIX_UNREAD[place](words),
  prefixUnstated: (_outcome, place, { words }) =>
    ownWhenSaid(place, words.prefixUnstated, words),
  cycle: chainOnly,
  pathUnread: chainOnly,
  rootPrefixUnread: rootReason("rootPrefixUnread"),
  carrierSeveral: rootReason("carrierSeveral"),
  carrierUnfollowed: rootReason("carrierUnfollowed"),
  carrierShared: rootReason("carrierShared"),
  carrierPrefixUnread: rootReason("carrierPrefixUnread"),
  carrierRegistrationUnread: rootReason("carrierRegistrationUnread"),
  carrierNested: rootReason("carrierNested"),
  carrierRegisteredTwice: rootReason("carrierRegisteredTwice"),
  methodUnread: chainOnly,
  routeLinkUnread: chainOnly,
  conditionalRoute: chainOnly,
};

/**
 * A reason the words say only as a chain of routers: a cycle, a path of
 * the route's own, which the adapter reads, and the reasons a route
 * built link by link gives, which no Python library has yet.
 */
function chainOnly(_outcome: Why, _place: Place, sentences: Sentences): Said {
  return chain(sentences.words);
}

/** A reason about the route's own router, in the words for it when the library has any. */
function ownWhenSaid(
  place: Place,
  text: string | undefined,
  words: RouterUnreadWords,
): Said {
  return place === "own" && text !== undefined ? own(text) : chain(words);
}

/**
 * A reason about the root a route is served from, said of the root for
 * a route declared on it, and of the object a router is mounted on for
 * a route declared on that router.
 */
function rootReason(
  reason: Exclude<keyof RootUnreadWords, "mountedOn">,
): (outcome: Why, place: Place, sentences: Sentences) => Said {
  return (_outcome, place, { words }) => {
    const root = words.root;
    if (root === undefined) {
      return chain(words);
    }
    return own(
      place === "own"
        ? root[reason]
        : root.mountedOn.replace("{reason}", root[reason]),
    );
  };
}

const PREFIX_UNREAD: Readonly<
  Record<Place, (words: RouterUnreadWords) => Said>
> = {
  own: (words) => own(words.prefixUnread),
  onto: (words) => own(words.ontoPrefixUnread),
  above: (words) => chain(words),
};

/** A router no walk reached: on a name assigned two, mounted onto a router no walk reached either, or mounted by nothing. */
function unreachedAs(outcome: Why, words: RouterUnreadWords): Said {
  if (outcome.shared === true) {
    return own(words.shared);
  }
  return outcome.router === undefined ? own(words.unreached) : chain(words);
}

function reasonOf(outcome: Why, sentences: Sentences): Said {
  return REASONS[outcome.reason](outcome, placeOf(outcome), sentences);
}

function own(text: string): Said {
  return { text, chain: false };
}

function chain(words: RouterUnreadWords): Said {
  return { text: words.chain, chain: true };
}

/** The words with "a loop at main.py:14 mounts" or "loops at main.py:14, api.py:9 mount" in place of `{loops}`, each loop once, at the line its `for` is written on. */
function withLoops(text: string, outcome: Why, sentences: Sentences): string {
  const locations = [
    ...new Set(
      (outcome.loops ?? []).flatMap((loop) => {
        const at = loopLine(loop, sentences.facts);
        return at === null
          ? []
          : [`${sentences.pathInText(loop.file?.() ?? "")}:${at}`];
      }),
    ),
  ].sort();
  const clause =
    locations.length === 1
      ? `a loop at ${locations[0]} mounts`
      : `loops at ${locations.join(", ")} mount`;
  return text.replace("{loops}", clause);
}

/** The line of the `for` statement a mount is written in. */
function loopLine(mount: CallOps, facts: Database): number | null {
  let node = nodeOfResolutionKey(mount.site?.() ?? "", facts);
  while (node !== null && node.type !== "for_statement") {
    node = node.parent;
  }
  return node === null ? null : rangeOf(node).start;
}
