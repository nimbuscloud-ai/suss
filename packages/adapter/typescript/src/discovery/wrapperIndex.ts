/**
 * wrapperIndex.ts, finding the functions registered around a handler
 * rather than as one.
 *
 * Express's `app.use(requireCaller)` and Hono's `app.onError(handle)`
 * register a function that runs for every route on the app without
 * appearing in any of their bodies, which is why a 401 or a 500 turns
 * up in a route's contract and in no handler. The function is usually
 * written in another file than the app registering it, so finding it
 * means asking the store the question `registrationCall` already asks.
 * A wrapper found here becomes a unit of its own, summarized like any
 * other, and the edge built here is a reference to that summary.
 */

import { Node, type SourceFile } from "ts-morph";

import { joinMountedPath } from "@suss/resolution";

import { recordFileDependency } from "../depTracking.js";
import { nodeId } from "../facts/extract.js";
import {
  registrationSubjectsOf,
  storeCanFindSubjects,
  subjectNodeFor,
} from "./registrationCall.js";
import {
  functionValueOf,
  objectLiteralOf,
  propertyFunctionOf,
  propertyNamed,
  propertyValueOf,
  stringValueOf,
} from "./resolveValue.js";
import { type CallsLeadingTo, orderOf, type StackPlace } from "./stackOrder.js";
import { factoryNameOf, factoryStopOf } from "./wrapperFactory.js";
import { numberedOnLine, wrapperNameOf } from "./wrapperName.js";

import type { UnfollowedCall, WrapperReference } from "@suss/behavioral-ir";
import type {
  DiscoveryPattern,
  PatternPack,
  WrapperMethodRegistration,
  WrapperOptionRegistration,
  WrapperRegistration,
} from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { MountCall, MountPrefixIndex } from "./registrationCall.js";
import type { DiscoveredUnit } from "./shared.js";

export type { WrapperReference };

/** What a unit's wrappers are looked up by: the routable it was registered on, and the call that did it. */
export type RegisteredUnit = Pick<
  DiscoveredUnit,
  "registrationSubjectId" | "registeredBy"
>;

export interface WrapperIndex {
  /**
   * The wrappers that run around the unit, outermost first. Those come
   * from the routable it was registered on and, where the framework runs
   * its stack in registration order, from each routable it is mounted
   * on in turn. Empty when nothing wraps it.
   */
  wrappersFor(unit: RegisteredUnit): readonly WrapperReference[];
  /**
   * The registrations on `subjectId` whose function the store could not
   * settle on, so a route there is read without a wrapper it has.
   */
  unfollowedFor(subjectId: string): readonly UnfollowedCall[];
  /**
   * The wrappers `pack` registers in `file`, as units to summarize
   * beside whatever else the file declares.
   */
  unitsIn(file: string, pack: string): readonly DiscoveredUnit[];
}

const NO_WRAPPERS: WrapperIndex = {
  wrappersFor: () => [],
  unfollowedFor: () => [],
  unitsIn: () => [],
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
  /** The registered function, which becomes a unit in its own right. */
  target: FunctionRoot;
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
 * summarize, and the edge from each wrapped unit to them.
 */
export function buildWrapperIndex(
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
  resolution: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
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
  const unitsByFile = new Map<string, DiscoveredUnit[]>();
  const stopsSeen = new Set<string>();
  let found = false;

  for (const [packName, work] of workByPack) {
    const candidates: WrapperCandidate[] = [];
    for (const { sourceFile, pattern, match, wraps } of work) {
      const scan = discoverWrapperRegistrations(
        sourceFile,
        pattern,
        match,
        wraps,
        resolution,
        mountPrefixes,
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
      }
    }

    for (const candidate of mostSpecific(candidates)) {
      found = true;
      const registered = bySubject.get(candidate.subjectId) ?? [];
      registered.push(candidate);
      bySubject.set(candidate.subjectId, registered);

      const key = unitKey(candidate.registeredIn, packName);
      const units = unitsByFile.get(key) ?? [];
      units.push(unitFor(candidate));
      unitsByFile.set(key, units);
    }
  }

  if (!found) {
    return NO_WRAPPERS;
  }

  const leadingTo: CallsLeadingTo = (call) => resolution.callsLeadingTo(call);
  return {
    wrappersFor: (unit) =>
      wrappersAround(
        unit,
        bySubject,
        mountPrefixes?.mountCalls ?? NO_MOUNTS,
        leadingTo,
      ),
    unfollowedFor: (subjectId) => unfollowedBySubject.get(subjectId) ?? [],
    unitsIn: (file, pack) => unitsByFile.get(unitKey(file, pack)) ?? [],
  };
}

/** One routable a unit's request passes through, and the registration on it that leads there. */
interface StackStep {
  subjectId: string;
  /** The route's own registration, or the call mounting the router below. Undefined when not known. */
  anchor: StackPlace | undefined;
  /** Set when the anchor is a mount call. */
  mounting: boolean;
}

/** More ways down to a router than this are not followed. */
const MAX_MOUNT_CHAINS = 32;

type MountCallsByRouter = ReadonlyMap<string, readonly MountCall[]>;

const NO_MOUNTS: MountCallsByRouter = new Map();

/** A wrapper that runs at one step, and whether its order there was read. */
interface RunningWrapper {
  wrapper: WrapperCandidate;
  reference: WrapperReference;
  orderNotRead: boolean;
}

/**
 * The wrappers around a unit, outermost first. On the routable the unit
 * was registered on, a wrapper the framework runs in registration order
 * runs when the route comes after middleware, or before an error
 * handler. Above that, the same rule is applied against each call that
 * mounts the router below. A router mounted in several places gets the
 * wrappers of every mount, and one only some of them run is marked, as
 * is one whose order against the route or a mount wasn't read.
 */
function wrappersAround(
  unit: RegisteredUnit,
  bySubject: ReadonlyMap<string, readonly WrapperCandidate[]>,
  mountCalls: MountCallsByRouter,
  leadingTo: CallsLeadingTo,
): WrapperReference[] {
  const subjectId = unit.registrationSubjectId;
  if (subjectId === undefined) {
    return [];
  }
  const chains = mountChains(
    { subjectId, anchor: routePlaceOf(unit), mounting: false },
    mountCalls,
  );
  const perChain = chains.map(
    (chain) =>
      new Map(
        chain
          .flatMap((step) => runningAt(step, bySubject, leadingTo))
          .map((one) => [registrationKey(one), one]),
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
  return [...ordered].map(([key, { reference }]) => {
    if (seenIn.get(key) !== perChain.length) {
      return { ...reference, mayNotRun: notEveryMount(reference) };
    }
    return unread.has(key)
      ? { ...reference, mayNotRun: orderNotRead(reference) }
      : reference;
  });
}

/**
 * One key for a function registered by one call, since two of a pack's
 * patterns can read the same call. A router mounted twice gives one call
 * a scope under each mount, and those are kept apart.
 */
function registrationKey({ wrapper, reference }: RunningWrapper): string {
  return [wrapper.callId, wrapper.targetId, reference.scope ?? ""].join("|");
}

function notEveryMount(reference: WrapperReference): string {
  return `the route's router is mounted in more than one place, and only some of them run this ${wrapperKind(reference)}`;
}

function orderNotRead(reference: WrapperReference): string {
  return `the order the route and this ${wrapperKind(reference)} are registered in wasn't read`;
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
function mountChains(
  start: StackStep,
  mountCalls: MountCallsByRouter,
): StackStep[][] {
  const chains: StackStep[][] = [];
  const climb = (below: StackStep[], seen: ReadonlySet<string>): void => {
    const top = below[0] as StackStep;
    const mounts = (mountCalls.get(top.subjectId) ?? []).filter(
      (mount) => !seen.has(mount.parentRouterId),
    );
    if (mounts.length === 0 || chains.length >= MAX_MOUNT_CHAINS) {
      chains.push(below);
      return;
    }

    for (const mount of mounts) {
      recordFileDependency(mount.call.getSourceFile().getFilePath());
      const step: StackStep = {
        subjectId: mount.parentRouterId,
        anchor: { call: mount.call, position: mount.position },
        mounting: true,
      };
      climb([step, ...below], new Set([...seen, mount.parentRouterId]));
    }
  };
  climb([start], new Set([start.subjectId]));
  return chains;
}

/**
 * The wrappers on one routable that run for a request reaching the
 * anchor. Above the route's own routable only the ones the framework
 * runs in registration order are followed, since a framework that keeps
 * no such order has no rule here for what a parent's wrappers reach.
 */
function runningAt(
  step: StackStep,
  bySubject: ReadonlyMap<string, readonly WrapperCandidate[]>,
  leadingTo: CallsLeadingTo,
): RunningWrapper[] {
  return (bySubject.get(step.subjectId) ?? []).flatMap((wrapper) => {
    if (step.mounting && !wrapper.inStackOrder) {
      return [];
    }
    const runs = runsAround(wrapper, step.anchor, leadingTo);
    if (runs === "skipped") {
      return [];
    }
    if (step.mounting) {
      recordFileDependency(wrapper.registeredIn);
    }
    return [
      {
        wrapper,
        reference: referenceThrough(wrapper, step),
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

/**
 * A wrapper registered in the call that mounts the router covers every
 * route under that mount, so its path, which is the mount's own, is
 * dropped. A router mounted in two places has no one prefix in front of
 * its routes' paths to test the path against.
 */
function referenceThrough(
  wrapper: WrapperCandidate,
  step: StackStep,
): WrapperReference {
  if (
    !step.mounting ||
    wrapper.place.call !== step.anchor?.call ||
    wrapper.reference.scope === undefined
  ) {
    return wrapper.reference;
  }
  const { scope: _scope, ...unscoped } = wrapper.reference;
  return unscoped;
}

function unitKey(file: string, pack: string): string {
  return `${pack}::${file}`;
}

function unitFor(candidate: WrapperCandidate): DiscoveredUnit {
  const { call, position } = candidate.place;
  const argument = Node.isCallExpression(call)
    ? call.getArguments()[position]
    : undefined;
  return {
    func: candidate.target,
    kind: candidate.pattern.kind,
    name: candidate.reference.name,
    pattern: candidate.pattern,
    ...(candidate.named ? {} : { nameKind: "label" as const }),
    ...(argument === undefined ? {} : { registeredArgument: argument }),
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
 * The registered function has to resolve to something concrete and,
 * when the declaration states an arity, to a function declared with
 * exactly that many parameters. A scope the declaration asks for has to
 * read as a string. Any of those failing drops the call rather than
 * guessing, which is the convention mount discovery follows for a
 * prefix and route discovery follows for a path.
 */
export function discoverWrapperRegistrations(
  sourceFile: SourceFile,
  pattern: DiscoveryPattern,
  match: RegistrationMatch,
  wraps: WrapperRegistration,
  resolution?: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
): WrapperScan {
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
      resolution,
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
    const registered = registeredArguments(
      args,
      wraps,
      mountPrefixes?.mountedRouters?.get(node) ?? NO_POSITIONS,
      resolution,
    );
    if (registered === null) {
      return;
    }
    const subjectId = nodeId(subjectNode);
    const mountedScopes =
      registered.scope === undefined
        ? [undefined]
        : scopesWhenMounted(subjectId, mountPrefixes, registered.scope);

    for (const position of registered.positions) {
      const targetArg = args[position] as Node;
      const target = functionValueOf(targetArg, resolution);
      if (target === null) {
        const stop = factoryStopOf(targetArg);
        if (stop !== null) {
          unresolved.push({ subjectId, callId: nodeId(node), stop });
        }
        continue;
      }
      if (
        wraps.arity !== undefined &&
        target.getParameters().length !== wraps.arity
      ) {
        continue;
      }

      candidates.push(
        ...mountedScopes.map((scope) =>
          candidateOf(
            {
              subjectId,
              callId: nodeId(node),
              target,
              label: labelFor(targetArg, wraps),
              byArity: wraps.arity !== undefined,
              onThrow: wraps.throwParam !== undefined,
              scope,
              place: { call: node, position },
              inStackOrder: wraps.inStackOrder === true,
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

/** The arguments a registration call registers functions in, and the path it narrows them to. */
interface RegisteredArguments {
  positions: number[];
  scope: string | undefined;
}

/**
 * Which arguments of the call are registrations, or null when the call
 * has to be dropped: a declared argument missing, or a path that does
 * not read as a string.
 */
function registeredArguments(
  args: readonly Node[],
  wraps: WrapperMethodRegistration,
  routers: ReadonlySet<number>,
  resolution: ResolutionStore | undefined,
): RegisteredArguments | null {
  if (wraps.variadic === true) {
    return variadicArguments(args, routers, resolution);
  }
  if (args[wraps.targetPosition] === undefined) {
    return null;
  }
  const scope = scopeOf(args, wraps, resolution);
  return scope === null ? null : { positions: [wraps.targetPosition], scope };
}

/**
 * `use(path?, ...handlers)`: a first argument that is not a function or
 * a router is the path, which Express matches as a prefix of the
 * request's. Every argument after it but a router is a registration.
 */
function variadicArguments(
  args: readonly Node[],
  routers: ReadonlySet<number>,
  resolution: ResolutionStore | undefined,
): RegisteredArguments | null {
  const first = args[0];
  if (first === undefined) {
    return null;
  }
  const pathless =
    routers.has(0) ||
    functionValueOf(first, resolution) !== null ||
    factoryStopOf(first) !== null;
  const path = pathless ? undefined : stringValueOf(first, resolution);
  if (path === null) {
    return null;
  }
  const start = path === undefined ? 0 : 1;
  const positions = args
    .map((_arg, position) => position)
    .filter((position) => position >= start && !routers.has(position));
  return {
    positions,
    scope: path === undefined ? undefined : joinMountedPath(path, "/*"),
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
  subjects: ReadonlyMap<string, Node>,
  resolution: ResolutionStore | undefined,
): WrapperScan {
  const candidates: WrapperCandidate[] = [];
  const unresolved: UnresolvedRegistration[] = [];
  const seen = new Set<string>();

  for (const construction of subjects.values()) {
    const subjectId = nodeId(construction);
    if (seen.has(subjectId) || construction.getSourceFile() !== sourceFile) {
      continue;
    }
    seen.add(subjectId);

    const option = constructorOptionOf(construction, wraps, resolution);
    if (option === undefined) {
      continue;
    }
    const callId = nodeId(option);
    const written = propertyValueOf(option);
    const target = propertyFunctionOf(option, resolution);
    if (target === null) {
      const stop = written === null ? null : factoryStopOf(written);
      if (stop !== null) {
        unresolved.push({ subjectId, callId, stop });
      }
      continue;
    }

    candidates.push(
      candidateOf(
        {
          subjectId,
          callId,
          target,
          label:
            (written === null ? undefined : factoryNameOf(written)) ??
            wraps.constructorOption,
          byArity: false,
          onThrow: wraps.throwParam !== undefined,
          scope: undefined,
          place: { call: option, position: wraps.targetPosition },
          inStackOrder: false,
        },
        pattern,
        sourceFile,
      ),
    );
  }

  return { candidates, unresolved };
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
  target: FunctionRoot;
  /** What the wrapper goes by when it is an unnamed function written in the registration. */
  label: string;
  byArity: boolean;
  onThrow: boolean;
  scope: string | undefined;
  place: StackPlace;
  inStackOrder: boolean;
}

function candidateOf(
  registration: SettledRegistration,
  pattern: DiscoveryPattern,
  sourceFile: SourceFile,
): WrapperCandidate {
  const { target, label, onThrow, scope, place } = registration;
  const { name, named, line } = wrapperNameOf(target, place.call, () => ({
    name: numberedOnLine(label, target, place.call),
    named: false,
    line: target.getStartLineNumber(),
  }));
  return {
    subjectId: registration.subjectId,
    callId: registration.callId,
    targetId: nodeId(target),
    byArity: registration.byArity,
    target,
    pattern,
    registeredIn: sourceFile.getFilePath(),
    named,
    place,
    inStackOrder: registration.inStackOrder,
    reference: {
      file: target.getSourceFile().getFilePath(),
      name,
      ...(line === undefined ? {} : { line }),
      ...(onThrow ? { onThrow: true } : {}),
      ...(scope === undefined ? {} : { scope }),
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
  const paths = mountPrefixes?.pathsForId?.(subjectId) ?? [];
  return paths.length === 0
    ? [scope]
    : paths.map((prefix) => joinMountedPath(prefix, scope));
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
