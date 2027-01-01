/**
 * wrapperIndex.ts, finding the functions registered around a handler
 * rather than as one.
 *
 * Express's `app.use(requireCaller)` and Hono's `app.onError(handle)`
 * register a function that runs for every route on the app without
 * appearing in any of their bodies, which is why a 401 or a 500 turns
 * up in a route's contract and in no handler. A wrapper found here
 * becomes a unit of its own, summarized like any other, and the edge
 * built here is a reference to that summary. For one suss has no
 * function for, the reference says what its library sends, or that suss
 * couldn't read it.
 */

import path from "node:path";

import { type CallExpression, Node, type SourceFile } from "ts-morph";

import { joinMountedPath } from "@suss/resolution";

import { recordFileDependency } from "../depTracking.js";
import { nodeId } from "../facts/extract.js";
import { askedOnce } from "../readOnce.js";
import { type HookCall, hookCallOf } from "./appHooks.js";
import { handedOnBy } from "./handedOn.js";
import { type HookCalls, hookCallsOf } from "./hookCalls.js";
import { listingOf } from "./libraryWrapperReading.js";
import { mayChange, placeOf } from "./listChanges.js";
import {
  isMiddlewareFirst,
  parametersTakenBy,
  type Registered,
  type RegisteredFunction,
  registeredBy,
  unfollowedKindOf,
} from "./registeredFunctions.js";
import {
  registrationSubjectsOf,
  storeCanFindSubjects,
  subjectNodeFor,
} from "./registrationCall.js";
import {
  objectLiteralOf,
  propertyFunctionOf,
  propertyNamed,
  propertyValueOf,
  stringValueOf,
} from "./resolveValue.js";
import { buildRouteOrderLookup, type RouteOrder } from "./routeOrder.js";
import { mayBeOneRouter, type RouterCalls, routerKey } from "./routerCalls.js";
import { type CallsLeadingTo, orderOf, type StackPlace } from "./stackOrder.js";
import { factoryNameOf } from "./wrapperFactory.js";
import { numberedOnLine, wrapperNameOf } from "./wrapperName.js";
import { referenceFor, type WrapperRole } from "./wrapperReference.js";

import type { UnfollowedCall, WrapperReference } from "@suss/behavioral-ir";
import type {
  DiscoveryPattern,
  PatternPack,
  TerminalPattern,
  WrapperMethodRegistration,
  WrapperOptionRegistration,
  WrapperRegistration,
} from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { LibraryListing } from "./libraryWrapperReading.js";
import type {
  MountCall,
  MountPrefixIndex,
  RegistrationSubjects,
} from "./registrationCall.js";
import type { DiscoveredUnit } from "./shared.js";

export type { WrapperReference };

/** What a unit's wrappers are looked up by: the routable it was registered on, and the call that did it. */
export type RegisteredUnit = Pick<
  DiscoveredUnit,
  | "registrationSubjectId"
  | "registeredBy"
  | "announcedAt"
  | "onRouter"
  | "routeWrappers"
  | "routeWrapperStages"
>;

export interface WrapperIndex {
  /**
   * The wrappers that run around the unit, outermost first. Those come
   * from the routable it was registered on and, for hooks and where the
   * framework runs its stack in registration order, from each routable
   * it is mounted on in turn. The ones the route lists itself come
   * inside those. Empty when nothing wraps it.
   */
  wrappersFor(unit: RegisteredUnit): readonly WrapperReference[];
  /** The hooks on `subjectId` suss couldn't read, or couldn't follow every call in. */
  unfollowedFor(subjectId: string): readonly UnfollowedCall[];
  /**
   * The wrappers `pack` registers in `file`, as units to summarize
   * beside whatever else the file declares.
   */
  unitsIn(file: string, pack: string): readonly DiscoveredUnit[];
  /** Where the route sits in its router's registration order, when its pack matches routes in registration order. */
  routeOrderFor?(unit: RegisteredUnit): RouteOrder | undefined;
}

const NO_WRAPPERS: WrapperIndex = {
  wrappersFor: (unit) => unit.routeWrappers ?? [],
  unfollowedFor: () => [],
  unitsIn: () => [],
  routeOrderFor: () => undefined,
};

type RegistrationMatch = Extract<
  DiscoveryPattern["match"],
  { type: "registrationCall" }
>;

interface PackWrapperWork {
  sourceFile: SourceFile;
  pattern: DiscoveryPattern;
  match: RegistrationMatch;
  wraps: WrapperRegistration;
  library: LibraryListing;
}

/** One registration a file states, before the candidates are folded together. */
export interface WrapperCandidate {
  /** Identity of the routable the registration call was made on. */
  subjectId: string;
  /** Identity of the registration call, so one call's candidates group. */
  callId: string;
  /** Identity of the registered function, for the same reason. */
  targetId: string;
  /** Whether the declaration that matched constrained the target's arity. */
  byArity: boolean;
  /** The registered function, which becomes a unit in its own right, or null when suss has none to read. */
  target: FunctionRoot | null;
  /** The pattern that matched, which the walk reads the wrapper's shape from. */
  pattern: DiscoveryPattern;
  /** The file the registration call is in, which is the walk that owns the unit. */
  registeredIn: string;
  /** Whether the function had a name of its own to go by. */
  named: boolean;
  reference: WrapperReference;
  /** The registration call, and the argument the function is in. */
  place: StackPlace;
  /** Whether the framework runs it in registration order beside the routes. */
  inStackOrder: boolean;
  /** Whether its path didn't read, so it's only known to run for the router mounted in the same call. */
  pathUnread: boolean;
  /** The argument the function was written in, or its place in a list of them. */
  argument?: Node;
  /** Set for a hook, which also runs for the routes in every plugin below, wherever it was registered. */
  hook?: {
    /** Where its event comes among the ones the pack lists. */
    stage: number;
    terminals: TerminalPattern[];
    /** The files read to find the calls in it that may respond, which each route it covers depends on. */
    files: readonly string[];
  };
}

/** A registration whose function could not be settled on, kept per subject. */
export interface UnresolvedRegistration {
  subjectId: string;
  /** Identity of the registration call, so two patterns reading it record one stop. */
  callId: string;
  stop: UnfollowedCall;
}

/** What one file's scan for a pattern turns up. */
export interface WrapperScan {
  candidates: WrapperCandidate[];
  unresolved: UnresolvedRegistration[];
}

/**
 * Scan every file a pack's discovery gate already applies to for the
 * wrapper registrations the pack declares through
 * `DiscoveryPattern.wraps`. What comes back is the wrappers as units to
 * summarize, and the edge from each wrapped unit to them. A reason
 * writes the files it mentions relative to `root`.
 */
export function buildWrapperIndex(
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
  resolution: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
  root?: string,
): WrapperIndex {
  // Kept per pack, because which registrations one pack's candidates
  // are the narrowest reading of is a question about that pack alone.
  const workByPack = new Map<string, PackWrapperWork[]>();

  for (const [sourceFile, packs] of packsByFile) {
    for (const pack of packs) {
      const work = workByPack.get(pack.name) ?? [];
      for (const pattern of pack.discovery) {
        if (pattern.match.type !== "registrationCall") {
          continue;
        }
        if (pattern.wraps !== undefined) {
          work.push({
            sourceFile,
            pattern,
            match: pattern.match,
            wraps: pattern.wraps,
            library: listingOf(pack.libraryWrappers),
          });
        }
      }
      if (work.length > 0) {
        workByPack.set(pack.name, work);
      }
    }
  }

  const bySubject = new Map<string, WrapperCandidate[]>();
  const unfollowedBySubject = new Map<string, UnfollowedCall[]>();
  const unreadHooks = new Map<string, UnfollowedCall[]>();
  const unitsByFile = new Map<string, DiscoveredUnit[]>();
  const stopsSeen = new Set<string>();
  const byArgument: WrapperReading["byArgument"] = new Map();
  let found = false;

  for (const [packName, work] of workByPack) {
    const candidates: WrapperCandidate[] = [];
    const declared = [...new Set(work.map(({ wraps }) => wraps))];
    const routables = new Set(work.map(({ match }) => match.importName));
    for (const { sourceFile, pattern, match, wraps, library } of work) {
      const scan = discoverWrapperRegistrations(
        sourceFile,
        pattern,
        match,
        wraps,
        {
          resolution,
          mountPrefixes,
          root,
          byArgument,
          library,
          declared,
          routables,
        },
      );
      candidates.push(...scan.candidates);
      for (const { subjectId, callId, stop } of scan.unresolved) {
        if (stopsSeen.has(callId)) {
          continue;
        }
        stopsSeen.add(callId);
        found = true;
        const stops = unfollowedBySubject.get(subjectId) ?? [];
        stops.push(stop);
        unfollowedBySubject.set(subjectId, stops);
        if (IN_A_HOOK.has(stop.reason)) {
          const hooks = unreadHooks.get(subjectId) ?? [];
          hooks.push(stop);
          unreadHooks.set(subjectId, hooks);
        }
      }
    }

    for (const candidate of mostSpecific(candidates)) {
      found = true;
      const registered = bySubject.get(candidate.subjectId) ?? [];
      registered.push(candidate);
      bySubject.set(candidate.subjectId, registered);

      if (candidate.target === null) {
        continue;
      }
      const key = unitKey(candidate.registeredIn, packName);
      const units = unitsByFile.get(key) ?? [];
      units.push(unitFor(candidate, candidate.target));
      unitsByFile.set(key, units);
    }
  }

  const routeOrderFor = buildRouteOrderLookup(
    packsByFile,
    resolution,
    mountPrefixes,
  );

  if (!found) {
    return { ...NO_WRAPPERS, routeOrderFor };
  }

  const stacks: RegisteredStacks = {
    bySubject,
    mountCalls: mountPrefixes?.mountCalls ?? NO_MOUNTS,
    leadingTo: (call) => resolution.callsLeadingTo(call),
    aroundMounts: new Map(),
  };
  const above = new Map<string, readonly UnfollowedCall[]>();
  const hooksAboveOnce = (subjectId: string): readonly UnfollowedCall[] => {
    const found =
      above.get(subjectId) ??
      hooksAbove(subjectId, unreadHooks, stacks.mountCalls);
    above.set(subjectId, found);
    return found;
  };
  return {
    wrappersFor: (unit) => inRunningOrder(wrappersAround(unit, stacks), unit),
    unfollowedFor: (subjectId) => [
      ...(unfollowedBySubject.get(subjectId) ?? []),
      ...hooksAboveOnce(subjectId),
    ],
    unitsIn: (file, pack) => unitsByFile.get(unitKey(file, pack)) ?? [],
    routeOrderFor,
  };
}

/** The unread hooks on every app that mounts this one. They run for its routes wherever they're registered. */
function hooksAbove(
  subjectId: string,
  unreadHooks: ReadonlyMap<string, readonly UnfollowedCall[]>,
  mountCalls: MountCallsByRouter,
): readonly UnfollowedCall[] {
  if (unreadHooks.size === 0 || !mountCalls.has(subjectId)) {
    return [];
  }

  const chains = mountChains(
    { subjectId, calls: null, anchor: undefined },
    mountCalls,
  );
  const above = new Set(chains.flat().map((step) => step.subjectId));
  above.delete(subjectId);
  return [...above].flatMap((id) => unreadHooks.get(id) ?? []);
}

const IN_A_HOOK: ReadonlySet<UnfollowedCall["reason"]> = new Set([
  "unreadHook",
  "callInHook",
]);

/** One routable a unit's request passes through, and the registration on it that leads there. */
export interface StackStep {
  subjectId: string;
  /** Which router it is, when one function makes several. */
  calls: RouterCalls | null;
  /** The route's own registration, or the call mounting the router below. Undefined when not known. */
  anchor: StackPlace | undefined;
  /** The mount the anchor is, when it isn't the route's own registration. */
  mount?: MountCall;
}

/** More ways down to a router than this are not followed. */
const MAX_MOUNT_CHAINS = 32;

export type MountCallsByRouter = ReadonlyMap<string, readonly MountCall[]>;

const NO_MOUNTS: MountCallsByRouter = new Map();

/** A wrapper that runs at one step, and whether its order there was read. */
interface RunningWrapper extends StagedWrapper {
  key: string;
  orderNotRead: boolean;
}

/** Every registration and mount the index found, which each route's wrappers are read from. */
interface RegisteredStacks {
  bySubject: ReadonlyMap<string, readonly WrapperCandidate[]>;
  mountCalls: MountCallsByRouter;
  leadingTo: CallsLeadingTo;
  /** What runs around each mount, the same for every route under it. */
  aroundMounts: Map<MountCall, () => readonly RunningWrapper[]>;
}

/**
 * The wrappers around a unit, outermost first. On the routable the unit
 * was registered on, a wrapper the framework runs in registration order
 * runs when the route comes after middleware, or before an error
 * handler. Above that, the same rule is applied against each call that
 * mounts the router below, on the way to the path the unit is served at.
 * When several mounts lead to one path, a wrapper only some of them run
 * is marked, as is one whose order against the route or a mount wasn't read.
 */
function wrappersAround(
  unit: RegisteredUnit,
  stacks: RegisteredStacks,
): StagedWrapper[] {
  const subjectId = unit.registrationSubjectId;
  if (subjectId === undefined) {
    return [];
  }
  const calls = unit.onRouter?.calls ?? null;
  const every = mountChains(
    { subjectId, calls, anchor: routePlaceOf(unit) },
    stacks.mountCalls,
  );
  const leading = every.filter(
    (chain) => prefixOf(chain) === unit.onRouter?.prefix,
  );
  // A unit with no path, and one past the most chains followed, may be under any of them.
  const chains = leading.length === 0 ? every : leading;
  const perChain = chains.map(
    (chain) =>
      new Map(
        chain
          .flatMap((step) => runningAt(step, stacks))
          .map((one) => [one.key, one]),
      ),
  );
  const seenIn = new Map<string, number>();
  const unread = new Set<string>();
  const ordered = new Map<string, RunningWrapper>();
  for (const running of perChain) {
    for (const [key, one] of running) {
      seenIn.set(key, (seenIn.get(key) ?? 0) + 1);
      if (one.orderNotRead) {
        unread.add(key);
      }
      if (!ordered.has(key)) {
        ordered.set(key, one);
      }
    }
  }
  const marked = (key: string, reference: WrapperReference) => {
    if (seenIn.get(key) !== perChain.length) {
      return { ...reference, mayNotRun: notEveryMount(reference) };
    }
    return unread.has(key)
      ? { ...reference, mayNotRun: orderNotRead(reference) }
      : reference;
  };
  return [...ordered].map(([key, { reference, stage }]) => ({
    reference: marked(key, reference),
    stage,
  }));
}

/** A wrapper, and where its event comes when it's a hook. */
interface StagedWrapper {
  reference: WrapperReference;
  stage: number;
}

/**
 * The app's wrappers and then the route's own, which run inside them.
 * Hooks go event by event instead, so a route's `onRequest` runs before
 * the app's `preHandler`.
 */
function inRunningOrder(
  app: readonly StagedWrapper[],
  unit: RegisteredUnit,
): WrapperReference[] {
  const route = (unit.routeWrappers ?? []).map((reference, at) => ({
    reference,
    stage: unit.routeWrapperStages?.[at] ?? 0,
  }));
  return [...app, ...route]
    .sort((one, other) => one.stage - other.stage)
    .map(({ reference }) => reference);
}

/**
 * One key for a function registered by one call, since two of a pack's
 * patterns can read the same call. A router mounted twice gives one call
 * a scope under each mount, and those are kept apart.
 */
function registrationKey(
  wrapper: WrapperCandidate,
  reference: WrapperReference,
): string {
  return [wrapper.callId, wrapper.targetId, reference.scope ?? ""].join("|");
}

function notEveryMount(reference: WrapperReference): string {
  return `the route's router is mounted in more than one place, and only some of them run this ${wrapperKind(reference)}`;
}

function orderNotRead(reference: WrapperReference): string {
  return `the order the route and this ${wrapperKind(reference)} are registered in wasn't read`;
}

function mountNotRead(reference: WrapperReference): string {
  return `this ${wrapperKind(reference)} is registered with the route's router, at a path suss couldn't read`;
}

function wrapperKind(reference: WrapperReference): string {
  return reference.onThrow === true ? "error handler" : "middleware";
}

/** Where the route was registered, so a wrapper beside it can be put before or after it. */
function routePlaceOf(unit: RegisteredUnit): StackPlace | undefined {
  const call = unit.registeredBy?.call;
  return call === undefined
    ? undefined
    : { call, position: call.getArguments().length - 1 };
}

/**
 * Every way up from a routable through the calls that mount it, each
 * written from the outermost routable down to the one it started from.
 */
export function mountChains(
  start: StackStep,
  mountCalls: MountCallsByRouter,
): StackStep[][] {
  const chains: StackStep[][] = [];
  const parentKeyOf = (mount: MountCall): string =>
    routerKey(mount.parentRouterId, mount.parentCalls);
  const climb = (below: StackStep[], seen: ReadonlySet<string>): void => {
    const top = below[0] as StackStep;
    const mounts = (mountCalls.get(top.subjectId) ?? []).filter(
      (mount) =>
        mayBeOneRouter(mount.childCalls, top.calls) &&
        !seen.has(parentKeyOf(mount)),
    );
    if (mounts.length === 0 || chains.length >= MAX_MOUNT_CHAINS) {
      chains.push(below);
      return;
    }

    for (const mount of mounts) {
      recordFileDependency(mount.call.getSourceFile().getFilePath());
      const step: StackStep = {
        subjectId: mount.parentRouterId,
        calls: mount.parentCalls,
        anchor: { call: mount.call, position: mount.position },
        mount,
      };
      climb([step, ...below], new Set([...seen, parentKeyOf(mount)]));
    }
  };
  climb([start], new Set([routerKey(start.subjectId, start.calls)]));
  return chains;
}

/** The prefix a chain of mounts puts in front of a route. One that doesn't read leaves out the ones above it too. */
export function prefixOf(chain: readonly StackStep[]): string {
  return chain.reduce((prefix, { mount }) => {
    if (mount === undefined) {
      return prefix;
    }
    return mount.prefix === null
      ? ""
      : joinMountedPath(prefix, mount.prefix, mount.slashBefore);
  }, "");
}

/**
 * The wrappers on one routable that run for a request reaching the
 * anchor. Above the route's own routable only hooks and the ones the
 * framework runs in registration order are followed, since any other
 * wrapper has no rule here for what a parent's wrappers reach.
 */
function runningAt(
  step: StackStep,
  stacks: RegisteredStacks,
): readonly RunningWrapper[] {
  return step.mount === undefined
    ? readStep(step, stacks)
    : askedOnce(stacks.aroundMounts, step.mount, () => readStep(step, stacks));
}

function readStep(
  step: StackStep,
  { bySubject, leadingTo }: RegisteredStacks,
): RunningWrapper[] {
  const mounting = step.mount !== undefined;
  return (bySubject.get(step.subjectId) ?? []).flatMap((wrapper) => {
    const reachesBelow = wrapper.inStackOrder || wrapper.hook !== undefined;
    if (
      (mounting && !reachesBelow) ||
      (wrapper.pathUnread && !isBesideRouter(wrapper, step))
    ) {
      return [];
    }
    const runs = runsAround(wrapper, step.anchor, leadingTo);
    if (runs === "skipped") {
      return [];
    }
    if (mounting || wrapper.hook !== undefined) {
      recordFileDependency(wrapper.registeredIn);
    }

    for (const file of wrapper.hook?.files ?? []) {
      recordFileDependency(file);
    }

    if (wrapper.argument !== undefined) {
      // A list of middleware can be written in a file of its own.
      recordFileDependency(wrapper.argument.getSourceFile().getFilePath());
    }
    const reference = referenceThrough(wrapper, step);
    return [
      {
        key: registrationKey(wrapper, reference),
        reference,
        stage: wrapper.hook?.stage ?? 0,
        orderNotRead: runs === "orderNotRead",
      },
    ];
  });
}

/**
 * Whether the wrapper runs for a request reaching the anchor. One whose
 * order against the anchor wasn't read is kept, since dropping it would
 * lose what it adds where it does run.
 */
function runsAround(
  wrapper: WrapperCandidate,
  anchor: StackPlace | undefined,
  leadingTo: CallsLeadingTo,
): "runs" | "skipped" | "orderNotRead" {
  if (!wrapper.inStackOrder) {
    return "runs";
  }
  const order =
    anchor === undefined
      ? "unknown"
      : orderOf(wrapper.place, anchor, leadingTo);
  if (order === "unknown") {
    return "orderNotRead";
  }
  const runs =
    wrapper.reference.onThrow === true ? order === "after" : order === "before";
  return runs ? "runs" : "skipped";
}

/** Whether the wrapper is registered in the call that mounts the router below. */
function isBesideRouter(wrapper: WrapperCandidate, step: StackStep): boolean {
  return step.mount !== undefined && wrapper.place.call === step.mount.call;
}

/**
 * A wrapper registered in the call that mounts the router covers every
 * route under that mount, so its path, which is the mount's own, is
 * dropped. A route whose mount has a path that doesn't read has no
 * prefix to test it against.
 */
function referenceThrough(
  wrapper: WrapperCandidate,
  step: StackStep,
): WrapperReference {
  if (!isBesideRouter(wrapper, step)) {
    return wrapper.reference;
  }
  const { scope: _scope, ...unscoped } = wrapper.reference;
  return step.mount?.prefix === null
    ? { ...unscoped, mayNotRun: mountNotRead(unscoped) }
    : unscoped;
}

function unitKey(file: string, pack: string): string {
  return `${pack}::${file}`;
}

function unitFor(
  candidate: WrapperCandidate,
  target: FunctionRoot,
): DiscoveredUnit {
  const { argument } = candidate;
  return {
    func: target,
    kind: candidate.pattern.kind,
    name: candidate.reference.name,
    pattern: candidate.pattern,
    ...(candidate.named ? {} : { nameKind: "label" as const }),
    ...(argument === undefined ? {} : { registeredArgument: argument }),
    ...(candidate.hook === undefined
      ? {}
      : { terminals: candidate.hook.terminals }),
  };
}

/**
 * The candidates left once each registration call keeps only its
 * narrowest reading.
 *
 * Express writes middleware and error handlers alike as `app.use(fn)`
 * and tells them apart by the function's arity, so a four-argument
 * handler matches the pack's plain declaration as well as its
 * arity-constrained one, and keeping both would say one function runs
 * in two places.
 */
function mostSpecific(
  candidates: readonly WrapperCandidate[],
): WrapperCandidate[] {
  const constrained = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.byArity) {
      constrained.add(`${candidate.callId}|${candidate.targetId}`);
    }
  }
  return candidates.filter(
    (candidate) =>
      candidate.byArity ||
      !constrained.has(`${candidate.callId}|${candidate.targetId}`),
  );
}

/**
 * Every wrapper registration in `sourceFile` matching `wraps`'s shape
 * on a variable this pattern's `match` already treats as the routable.
 *
 * When the declaration states an arity, the registered function has to
 * be declared with exactly that many parameters. One suss couldn't
 * follow to a function comes out with what its library sends, or as
 * unread. One registered at a path that didn't read is marked, since it
 * may not run for any given route.
 */
export function discoverWrapperRegistrations(
  sourceFile: SourceFile,
  pattern: DiscoveryPattern,
  match: RegistrationMatch,
  wraps: WrapperRegistration,
  reading: WrapperReading,
): WrapperScan {
  const { resolution, mountPrefixes, root } = reading;
  const subjects = registrationSubjectsOf(
    sourceFile,
    match.importModule,
    match.importName,
    resolution,
  );
  if ("constructorOption" in wraps) {
    return discoverConstructorOptions(
      sourceFile,
      pattern,
      wraps,
      subjects,
      reading,
    );
  }
  if (
    subjects.size === 0 &&
    !storeCanFindSubjects(sourceFile, match, resolution)
  ) {
    return { candidates: [], unresolved: [] };
  }

  const candidates: WrapperCandidate[] = [];
  const unresolved: UnresolvedRegistration[] = [];

  sourceFile.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) {
      return;
    }

    const callee = node.getExpression();
    if (
      !Node.isPropertyAccessExpression(callee) ||
      callee.getName() !== wraps.method
    ) {
      return;
    }

    const subjectNode = subjectNodeFor(
      callee.getExpression(),
      subjects,
      match,
      resolution,
    );
    if (subjectNode === undefined) {
      return;
    }

    const args = node.getArguments();
    if (wraps.events !== undefined) {
      const read = hookCallOf(node, wraps, wraps.events, resolution);
      const subjectId = nodeId(subjectNode);
      if (read?.kind === "read") {
        const calls = hookCallsOf(read.target, read.hook, resolution);
        candidates.push(
          hookCandidateOf(node, subjectId, read, calls, pattern, wraps),
        );
        if (calls.unfollowed !== null) {
          const callId = nodeId(node);
          unresolved.push({ subjectId, callId, stop: calls.unfollowed });
        }
      }

      if (read?.kind === "unread") {
        const file = path.basename(sourceFile.getFilePath());
        unresolved.push({
          subjectId,
          callId: nodeId(node),
          stop: {
            callee: (read.written.split("\n")[0] ?? "").slice(0, 200),
            reason: "unreadHook",
            at: `${file}:${node.getStartLineNumber()}`,
          },
        });
      }
      return;
    }

    const routers = mountPrefixes?.mountedRouters?.get(node) ?? NO_POSITIONS;
    const registered = registeredArguments(args, wraps, routers, reading);
    if (registered === null) {
      return;
    }
    const subjectId = nodeId(subjectNode);
    const mountedScopes =
      registered.scope === undefined
        ? [undefined]
        : scopesWhenMounted(subjectId, mountPrefixes, registered.scope);
    const pathDoubt =
      registered.pathUnread && routers.size === 0
        ? `this ${roleOf(wraps).what} is registered at a path suss couldn't read`
        : undefined;

    const written = registered.positions.flatMap((position) => {
      const { functions, changedAt } = registeredIn(
        args[position] as Node,
        reading,
      );
      const listDoubt =
        changedAt === null
          ? undefined
          : `this middleware comes from ${mayChange(placeOf(changedAt), root)}`;
      return functions.map((one) => ({
        ...one,
        position,
        mayNotRun: one.mayNotRun ?? listDoubt ?? pathDoubt,
      }));
    });
    const wrappers = written.flatMap(({ position, mayNotRun, ...one }) => {
      const wrapper = registeredWrapper(one, node, wraps, reading);
      return wrapper === null
        ? []
        : [wrapper, ...handedOnFrom(wrapper, wraps, reading)].map((each) => ({
            wrapper: each,
            position,
            mayNotRun,
            argument: one.written,
          }));
    });
    for (const { wrapper, position, mayNotRun, argument } of wrappers) {
      candidates.push(
        ...mountedScopes.map((scope) =>
          candidateOf(
            {
              subjectId,
              callId: nodeId(node),
              wrapper,
              byArity: wraps.arity !== undefined && wrapper.target !== null,
              onThrow: wraps.throwParam !== undefined,
              scope,
              place: { call: node, position },
              inStackOrder: runsInOrder(wraps),
              pathUnread: registered.pathUnread && routers.size > 0,
              argument,
              mayNotRun,
            },
            pattern,
            sourceFile,
          ),
        ),
      );
    }
  });

  return { candidates, unresolved };
}

const NO_POSITIONS: ReadonlySet<number> = new Set();

/** What a scan for one of a pack's patterns reads with. */
export interface WrapperReading {
  resolution: ResolutionStore;
  mountPrefixes: MountPrefixIndex | undefined;
  root: string | undefined;
  /** What each argument registers, kept for the run, since a pack can read one call through several patterns. */
  byArgument: Map<Node, () => Registered>;
  /** The library wrappers the pack lists. */
  library: LibraryListing;
  /** Every wrapper registration the pack declares. */
  declared: readonly WrapperRegistration[];
  /** The names the pack's framework exports its apps and routers under. */
  routables: ReadonlySet<string>;
}

/** One registered function as a wrapper: what a route's reference to it says, and the function when suss has one to read. */
interface ReferredWrapper {
  target: FunctionRoot | null;
  targetId: string;
  /** Whether it has a name of its own to go by. */
  named: boolean;
  reference: WrapperReference;
}

/** What the function is to this pattern, or null when another of the pack's patterns reads it, or it never responds. */
function registeredWrapper(
  { written, target }: Pick<RegisteredFunction, "written" | "target">,
  call: CallExpression,
  wraps: WrapperMethodRegistration,
  reading: WrapperReading,
): ReferredWrapper | null {
  if (target !== null) {
    return wraps.arity === undefined ||
      target.getParameters().length === wraps.arity
      ? followedWrapper(target, labelFor(written, wraps), call)
      : null;
  }

  return isReadBy(written, wraps, reading)
    ? unfollowedWrapper(written, roleOf(wraps), reading)
    : null;
}

/**
 * Whether this pattern is the one for a value suss couldn't follow. The
 * type of an error handler has as many parameters as the pack asks for.
 * One without a type is taken for middleware, as most are.
 */
function isReadBy(
  written: Node,
  { method, arity }: WrapperMethodRegistration,
  { declared, routables }: WrapperReading,
): boolean {
  const kind = unfollowedKindOf(written, method, routables);
  if (kind === "router" || kind === "neither") {
    return false;
  }

  const arities = declared.flatMap((other) =>
    "method" in other && other.method === method ? (other.arity ?? []) : [],
  );
  const takes = parametersTakenBy(written);
  const expected =
    takes !== null && arities.includes(takes) ? takes : undefined;
  return arity === expected;
}

const MIDDLEWARE: WrapperRole = { what: "middleware", runs: "before" };
const ERROR_HANDLER: WrapperRole = { what: "error handler", runs: "onThrow" };

function roleOf({ throwParam }: WrapperRegistration): WrapperRole {
  return throwParam === undefined ? MIDDLEWARE : ERROR_HANDLER;
}

function followedWrapper(
  target: FunctionRoot,
  label: string,
  registration: Node,
): ReferredWrapper {
  const { name, named, line } = wrapperNameOf(target, registration, () => ({
    name: numberedOnLine(label, target, registration),
    named: false,
    line: target.getStartLineNumber(),
  }));
  return {
    target,
    targetId: nodeId(target),
    named,
    reference: {
      file: target.getSourceFile().getFilePath(),
      name,
      ...(line === undefined ? {} : { line }),
    },
  };
}

/** Null for a library's that never responds. */
function unfollowedWrapper(
  written: Node,
  role: WrapperRole,
  { library, resolution }: WrapperReading,
): ReferredWrapper | null {
  const reference = referenceFor(written, role, library, resolution);
  return reference === null ? null : withoutFunction(written, role, reference);
}

function withoutFunction(
  written: Node,
  role: WrapperRole,
  reference: WrapperReference,
): ReferredWrapper {
  return {
    target: null,
    // Two patterns can read one value, each as another kind of wrapper.
    targetId: `${nodeId(written)}|${role.what}`,
    named: true,
    reference,
  };
}

/** The middleware a wrapper of the project's hands the request to, which runs where it does. */
function handedOnFrom(
  { target, named, reference }: ReferredWrapper,
  wraps: WrapperMethodRegistration,
  { library, resolution }: WrapperReading,
): ReferredWrapper[] {
  if (target === null) {
    return [];
  }
  const role = roleOf(wraps);
  return handedOnBy(
    {
      func: target,
      continuationParam: wraps.continuationParam,
      name: named ? reference.name : `this ${role.what}`,
      role,
    },
    library,
    resolution,
  ).map((one) => withoutFunction(one.written, role, one.reference));
}

/** A hook as a wrapper read the way its own event says, for every route on the app and in its plugins. */
function hookCandidateOf(
  call: CallExpression,
  subjectId: string,
  { hook, stage, target }: Extract<HookCall, { kind: "read" }>,
  { files }: HookCalls,
  pattern: DiscoveryPattern,
  wraps: WrapperMethodRegistration,
): WrapperCandidate {
  const { continuationParam } = hook;
  const candidate = candidateOf(
    {
      subjectId,
      callId: nodeId(call),
      wrapper: followedWrapper(target, hook.option, call),
      byArity: false,
      onThrow: false,
      scope: undefined,
      place: { call, position: wraps.targetPosition },
      inStackOrder: false,
      pathUnread: false,
    },
    { ...pattern, wraps: { ...wraps, continuationParam } },
    call.getSourceFile(),
  );
  return { ...candidate, hook: { stage, terminals: hook.terminals, files } };
}

/** The arguments a registration call registers functions in, and the path it narrows them to. */
interface RegisteredArguments {
  positions: number[];
  scope: string | undefined;
  /** Whether the call writes a path that didn't read. */
  pathUnread: boolean;
}

function registeredIn(argument: Node, reading: WrapperReading): Registered {
  return askedOnce(reading.byArgument, argument, () =>
    registeredBy(argument, reading.resolution),
  );
}

/** Which arguments of the call are registrations, or null when an argument the pack asks for is missing or didn't read. */
function registeredArguments(
  args: readonly Node[],
  wraps: WrapperMethodRegistration,
  routers: ReadonlySet<number>,
  reading: WrapperReading,
): RegisteredArguments | null {
  const pathCovers = pathCoversOf(wraps);
  if (pathCovers !== undefined) {
    return variadicArguments(args, wraps.method, pathCovers, routers, reading);
  }
  if (args[wraps.targetPosition] === undefined) {
    return null;
  }
  const scope = scopeOf(args, wraps, reading.resolution);
  return scope === null
    ? null
    : { positions: [wraps.targetPosition], scope, pathUnread: false };
}

/** Whether the line a wrapper is on decides which routes it runs for, in the words of this version or of a pack written before 0.42.5. */
function runsInOrder({
  runs,
  inStackOrder,
}: WrapperMethodRegistration): boolean {
  return runs === undefined ? inStackOrder === true : runs === "inOrder";
}

type PathCovers = Exclude<
  WrapperMethodRegistration["variadic"],
  true | undefined
>["pathCovers"];

/** What a path covers in a call that takes any number of functions, and undefined for a call that takes one. */
function pathCoversOf({
  variadic,
}: WrapperMethodRegistration): PathCovers | undefined {
  return variadic === true ? "everythingBelow" : variadic?.pathCovers;
}

/** The pattern of the routes that a path written ahead of the functions covers. */
const SCOPE_OF_PATH: Record<PathCovers, (path: string) => string> = {
  everythingBelow: (path) => joinMountedPath(path, "/*"),
  whatItMatches: (path) => path,
};

/**
 * `use(path?, ...handlers)`: the first of several arguments is the path
 * unless it is middleware or a router. Every argument after it but a
 * router is a registration.
 */
function variadicArguments(
  args: readonly Node[],
  method: string,
  pathCovers: PathCovers,
  routers: ReadonlySet<number>,
  reading: WrapperReading,
): RegisteredArguments | null {
  const first = args[0];
  if (first === undefined) {
    return null;
  }
  const { resolution } = reading;
  const pathless =
    args.length === 1 ||
    routers.has(0) ||
    isMiddlewareFirst(
      registeredIn(first, reading).functions,
      method,
      resolution,
    );
  const path = pathless ? undefined : stringValueOf(first, resolution);
  const start = path === undefined ? 0 : 1;
  const positions = args
    .map((_arg, position) => position)
    .filter((position) => position >= start && !routers.has(position));
  return {
    positions,
    scope: path == null ? undefined : SCOPE_OF_PATH[pathCovers](path),
    pathUnread: path === null,
  };
}

/**
 * The wrapper each construction in `sourceFile` hands its constructor
 * under the option `wraps` asks for, `new OpenAPIHono({ defaultHook })`.
 * The construction is the subject, so the hook covers every route on
 * that app, wherever the route is registered. A construction this file
 * only received as a parameter is read by the file that wrote it.
 */
function discoverConstructorOptions(
  sourceFile: SourceFile,
  pattern: DiscoveryPattern,
  wraps: WrapperOptionRegistration,
  subjects: RegistrationSubjects,
  reading: WrapperReading,
): WrapperScan {
  const candidates: WrapperCandidate[] = [];
  const seen = new Set<string>();

  for (const construction of subjects.values()) {
    const subjectId = nodeId(construction);
    if (seen.has(subjectId) || construction.getSourceFile() !== sourceFile) {
      continue;
    }
    seen.add(subjectId);

    const option = constructorOptionOf(construction, wraps, reading.resolution);
    const wrapper =
      option === undefined ? null : optionWrapper(option, wraps, reading);
    if (option === undefined || wrapper === null) {
      continue;
    }

    candidates.push(
      candidateOf(
        {
          subjectId,
          callId: nodeId(option),
          wrapper,
          byArity: false,
          onThrow: wraps.throwParam !== undefined,
          scope: undefined,
          place: { call: option, position: wraps.targetPosition },
          inStackOrder: false,
          pathUnread: false,
        },
        pattern,
        sourceFile,
      ),
    );
  }

  return { candidates, unresolved: [] };
}

const HOOK: WrapperRole = { what: "hook", runs: "before" };

/** The function an option is set to, or null for a value that can't be one. */
function optionWrapper(
  option: Node,
  wraps: WrapperOptionRegistration,
  reading: WrapperReading,
): ReferredWrapper | null {
  const written = propertyValueOf(option);
  const target = propertyFunctionOf(option, reading.resolution);
  if (target !== null) {
    const label = written === null ? undefined : factoryNameOf(written);
    return followedWrapper(target, label ?? wraps.constructorOption, option);
  }
  return written === null ||
    unfollowedKindOf(written, wraps.constructorOption) === "neither"
    ? null
    : unfollowedWrapper(written, HOOK, reading);
}

/** The property under `wraps.constructorOption` in the construction's options object. */
function constructorOptionOf(
  construction: Node,
  wraps: WrapperOptionRegistration,
  resolution: ResolutionStore | undefined,
): Node | undefined {
  if (
    !(Node.isNewExpression(construction) || Node.isCallExpression(construction))
  ) {
    return undefined;
  }
  const optionsArg = construction.getArguments()[wraps.targetPosition];
  if (optionsArg === undefined) {
    return undefined;
  }
  const options = objectLiteralOf(optionsArg, resolution);
  if (options === null) {
    return undefined;
  }
  return (
    propertyNamed(options, wraps.constructorOption, resolution) ?? undefined
  );
}

/** One registration the scan settled on, before it becomes a candidate. */
interface SettledRegistration {
  subjectId: string;
  callId: string;
  wrapper: ReferredWrapper;
  byArity: boolean;
  onThrow: boolean;
  scope: string | undefined;
  place: StackPlace;
  inStackOrder: boolean;
  pathUnread: boolean;
  argument?: Node;
  /** Why it may not run for a route it covers, when it may not. */
  mayNotRun?: string | undefined;
}

function candidateOf(
  registration: SettledRegistration,
  pattern: DiscoveryPattern,
  sourceFile: SourceFile,
): WrapperCandidate {
  const { wrapper, onThrow, scope, mayNotRun } = registration;
  return {
    subjectId: registration.subjectId,
    callId: registration.callId,
    targetId: wrapper.targetId,
    byArity: registration.byArity,
    target: wrapper.target,
    pattern,
    registeredIn: sourceFile.getFilePath(),
    named: wrapper.named,
    place: registration.place,
    inStackOrder: registration.inStackOrder,
    pathUnread: registration.pathUnread,
    ...(registration.argument === undefined
      ? {}
      : { argument: registration.argument }),
    reference: {
      ...wrapper.reference,
      ...(onThrow ? { onThrow: true } : {}),
      ...(scope === undefined ? {} : { scope }),
      ...(mayNotRun === undefined ? {} : { mayNotRun }),
    },
  };
}

/**
 * What an unnamed function written in the registration goes by: the
 * factory it is passed to, `asyncHandler` for
 * `app.use(asyncHandler(async (req, res, next) => ...))`, and otherwise
 * the method.
 */
function labelFor(targetArg: Node, wraps: WrapperMethodRegistration): string {
  return factoryNameOf(targetArg) ?? wraps.method;
}

/**
 * `scope` under each prefix its router is mounted at, so it is written
 * in the same terms as the paths of the routes it covers. With no prefix
 * read, the scope is kept as written, and covers no route, since a route
 * on that router has no path to test against it.
 */
function scopesWhenMounted(
  subjectId: string,
  mountPrefixes: MountPrefixIndex | undefined,
  scope: string,
): string[] {
  const mounts = mountPrefixes?.mountsForId?.(subjectId);
  return mounts === undefined || mounts.paths.length === 0
    ? [scope]
    : mounts.paths.map((prefix) =>
        joinMountedPath(prefix, scope, mounts.slashBefore),
      );
}

/**
 * The path pattern a registration narrows itself to: undefined when the
 * declaration asks for none, and null when it asks for one the call
 * does not give as a readable string, which drops the call.
 */
function scopeOf(
  args: readonly Node[],
  wraps: WrapperMethodRegistration,
  resolution: ResolutionStore | undefined,
): string | undefined | null {
  if (wraps.scopePosition === undefined) {
    return undefined;
  }
  const scopeArg = args[wraps.scopePosition] as Node | undefined;
  if (scopeArg === undefined) {
    return null;
  }
  return stringValueOf(scopeArg, resolution);
}
