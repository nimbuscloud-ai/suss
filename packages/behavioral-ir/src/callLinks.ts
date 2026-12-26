/**
 * Pointing each recorded call at the summary it reaches.
 *
 * An adapter that followed a call knows where the callee is declared
 * and writes that on the effect as `declaredAt`. The summary of the
 * unit declared there is the one the call reaches, so the link is a
 * join on location, which needs nothing from the language the adapter
 * read. Once the link is written the offsets are removed from the
 * effect, so every adapter writes a reached call the same way and the
 * CLI reads one field.
 */

import { normalizeCalleeText } from "./effectIdentity.js";
import { BOUNDARY_ROLE } from "./index.js";
import { summaryIdentifier } from "./summaryId.js";
import { unfollowedCallGap } from "./unfollowedCall.js";

import type { BehavioralSummary, Effect } from "./index.js";

type InvocationEffect = Extract<Effect, { type: "invocation" }>;

/** Where a call's callee is declared, as an adapter wrote it on the effect. */
export type DeclaredAt = NonNullable<InvocationEffect["declaredAt"]>;

/** A call, made through one of the scanned unit's own parameters, to record on its matching invocation effect. */
export interface ParameterCall {
  readonly callee: string;
  readonly parameterIndex: number;
}

/**
 * A place in a file by character offsets, in the one format that
 * writers of `declaredAt` and readers of `location.span` share.
 */
export function declarationKey(
  file: string,
  span: { start: number; end: number },
): string {
  return `${file}:${span.start}-${span.end}`;
}

/** Record on each invocation effect where its callee is declared, so the link step can find the summary there. */
export function placeCalls(
  summary: BehavioralSummary,
  targets: ReadonlyMap<string, DeclaredAt> | undefined,
): void {
  if (targets === undefined) {
    return;
  }
  for (const transition of summary.transitions) {
    for (const effect of transition.effects) {
      if (effect.type !== "invocation") {
        continue;
      }
      const target = targets.get(normalizeCalleeText(effect.callee));
      if (target !== undefined) {
        effect.declaredAt = target;
      }
    }
  }
}

/**
 * What a walk found about a call's receiver: that the call is on the
 * body's own receiver, or the constructions the receiver was made at.
 */
export interface ReceiverOf {
  own?: true;
  made?: readonly string[];
}

/** Record on each invocation effect what its receiver is, matched by callee text as `placeCalls` matches. */
export function placeReceivers(
  summary: BehavioralSummary,
  receivers: ReadonlyMap<string, ReceiverOf> | undefined,
): void {
  if (receivers === undefined) {
    return;
  }
  for (const transition of summary.transitions) {
    for (const effect of transition.effects) {
      if (effect.type !== "invocation") {
        continue;
      }
      const receiver = receivers.get(normalizeCalleeText(effect.callee));
      if (receiver?.own === true) {
        effect.onOwnReceiver = true;
      }
      if (receiver?.made !== undefined && receiver.made.length > 0) {
        effect.receiverConstructions = [...receiver.made];
      }
    }
  }
}

/**
 * Where a scanned body's calls, and the arguments passed by name into
 * them, are declared. A walk fills it with `place`, `placeStop` and
 * `placeArg` as it visits each call, and reads it back through `targets`
 * and `argTargets` when it finishes, in the form `placeCalls` and
 * `placeArgTargets` take. Every adapter's reachable-closure walk uses
 * it, so the rule for a shadowed name is defined once.
 *
 * `placeCalls` matches effects by callee text, so every call written the
 * same way in one body gets the same place.
 */
export class TargetPlacements {
  private readonly byCallee = new Map<string, DeclaredAt | null>();
  private readonly stops = new Map<string, DeclaredAt>();
  private readonly byCalleeAndPosition = new Map<
    string,
    Map<number, DeclaredAt | null>
  >();
  private readonly possibleByCallee = new Map<string, DeclaredAt[] | null>();
  private readonly receiversByCallee = new Map<string, ReceiverOf | null>();

  /**
   * Record what a followed call runs on, or null when the walk could not
   * tell. Calls written the same way share one record, so two that run
   * on different objects leave it out.
   */
  placeReceiver(calleeText: string, receiver: ReceiverOf | null): void {
    const key = normalizeCalleeText(calleeText);
    const known = this.receiversByCallee.get(key);
    if (known === undefined) {
      this.receiversByCallee.set(key, receiver);
      return;
    }
    if (
      known !== null &&
      (receiver === null || !sameReceiver(known, receiver))
    ) {
      this.receiversByCallee.set(key, null);
    }
  }

  /** What each callee text runs on, where every call written that way agrees, as `placeReceivers` takes it. */
  get receivers(): ReadonlyMap<string, ReceiverOf> {
    return onlySettled(this.receiversByCallee);
  }

  /**
   * Record where a callee is declared. When one callee text is placed at
   * two declarations, as with a shadowed name, neither is kept.
   */
  place(calleeText: string, placed: DeclaredAt | null): void {
    if (placed === null) {
      return;
    }
    settle(this.byCallee, normalizeCalleeText(calleeText), placed);
  }

  /**
   * Record a call the walk stopped at, placed at the call itself, where
   * no summary is. Every call written the same way in the body is then
   * left unlinked, even one placed at a declaration, because the link
   * step cannot tell which effect came from which call.
   */
  placeStop(calleeText: string, call: DeclaredAt): void {
    const key = normalizeCalleeText(calleeText);
    if (!this.stops.has(key)) {
      this.stops.set(key, call);
    }
  }

  // Same shadow handling as `place`, one level down: the argument at
  // this position in calls written as `calleeText`.
  placeArg(calleeText: string, position: number, placed: DeclaredAt): void {
    const key = normalizeCalleeText(calleeText);
    const byPosition = this.byCalleeAndPosition.get(key) ?? new Map();
    this.byCalleeAndPosition.set(key, byPosition);
    settle(byPosition, position, placed);
  }

  /**
   * Record the functions a call may run when it takes one from a table.
   * One callee text placed at two different sets keeps neither, as with
   * a shadowed name.
   */
  placePossible(calleeText: string, placed: readonly DeclaredAt[]): void {
    if (placed.length === 0) {
      return;
    }
    const key = normalizeCalleeText(calleeText);
    const sorted = [...placed].sort(byDeclaration);
    const known = this.possibleByCallee.get(key);
    if (known === undefined) {
      this.possibleByCallee.set(key, sorted);
      return;
    }
    if (known !== null && !samePlaces(known, sorted)) {
      this.possibleByCallee.set(key, null);
    }
  }

  /**
   * Every callee text placed at one set of possible functions, as
   * `placePossibleCalls` takes it. A text also placed at one declaration
   * or at a stop is left out, since the link step cannot tell which
   * effect came from which call.
   */
  get possibleTargets(): ReadonlyMap<string, readonly DeclaredAt[]> {
    const found = new Map<string, readonly DeclaredAt[]>();
    for (const [calleeText, placed] of this.possibleByCallee) {
      if (
        placed !== null &&
        !this.byCallee.has(calleeText) &&
        !this.stops.has(calleeText)
      ) {
        found.set(calleeText, placed);
      }
    }
    return found;
  }

  /** Every callee text placed at exactly one declaration or at a stop, as `placeCalls` takes it. */
  get targets(): ReadonlyMap<string, DeclaredAt> {
    const targets = new Map(onlySettled(this.byCallee));
    for (const [calleeText, call] of this.stops) {
      targets.set(calleeText, call);
    }
    return targets;
  }

  /** Every callee text's argument positions placed at exactly one declaration, as `placeArgTargets` takes them. */
  get argTargets(): ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>> {
    const settled = new Map<string, ReadonlyMap<number, DeclaredAt>>();
    for (const [calleeText, byPosition] of this.byCalleeAndPosition) {
      const positions = onlySettled(byPosition);
      if (positions.size > 0) {
        settled.set(calleeText, positions);
      }
    }
    return settled;
  }
}

function settle<K>(
  map: Map<K, DeclaredAt | null>,
  key: K,
  placed: DeclaredAt,
): void {
  const known = map.get(key);
  if (known === undefined) {
    map.set(key, placed);
    return;
  }
  if (known !== null && !samePlace(known, placed)) {
    map.set(key, null);
  }
}

/** Where one scanned body's calls go, in the forms `TargetPlacements` gives. */
export interface BodyPlacements {
  readonly targets?: ReadonlyMap<string, DeclaredAt> | undefined;
  readonly argTargets?:
    | ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>>
    | undefined;
  readonly possibleTargets?:
    | ReadonlyMap<string, readonly DeclaredAt[]>
    | undefined;
}

/**
 * Whether two scans of one method send every call to the same places,
 * whichever subclass each place runs on. A method that inherits a body
 * is scanned once on its own class and once on each subclass, and this
 * says whether the subclass's scan changed where any call goes.
 */
export function sameDeclarations(
  a: BodyPlacements,
  b: BodyPlacements,
): boolean {
  return declarationsOf(a) === declarationsOf(b);
}

function declarationsOf(body: BodyPlacements): string {
  const at = (place: DeclaredAt): string =>
    declarationKey(place.file, place.span);
  return JSON.stringify(
    [
      [...(body.targets ?? [])].map(([callee, place]) => [callee, at(place)]),
      [...(body.possibleTargets ?? [])].map(([callee, places]) => [
        callee,
        places.map(at),
      ]),
      [...(body.argTargets ?? [])].map(([callee, byPosition]) => [
        callee,
        [...byPosition].map(([position, place]) => [position, at(place)]),
      ]),
    ].map((entries) => entries.sort()),
  );
}

function samePlace(a: DeclaredAt, b: DeclaredAt): boolean {
  return (
    declarationKey(a.file, a.span) === declarationKey(b.file, b.span) &&
    a.receiverClass?.file === b.receiverClass?.file &&
    a.receiverClass?.name === b.receiverClass?.name
  );
}

function byDeclaration(a: DeclaredAt, b: DeclaredAt): number {
  const left = declarationKey(a.file, a.span);
  const right = declarationKey(b.file, b.span);
  return left < right ? -1 : left > right ? 1 : 0;
}

function samePlaces(
  a: readonly DeclaredAt[],
  b: readonly DeclaredAt[],
): boolean {
  return (
    a.length === b.length &&
    a.every((place, at) => byDeclaration(place, b[at] as DeclaredAt) === 0)
  );
}

function sameReceiver(a: ReceiverOf, b: ReceiverOf): boolean {
  return (
    a.own === b.own && (a.made ?? []).join("\n") === (b.made ?? []).join("\n")
  );
}

function onlySettled<K, V>(map: ReadonlyMap<K, V | null>): ReadonlyMap<K, V> {
  const out = new Map<K, V>();
  for (const [key, value] of map) {
    if (value !== null) {
      out.set(key, value);
    }
  }
  return out;
}

/**
 * Record on each invocation effect where an identifier argument that is
 * itself a project function is declared, keyed by its position among
 * the call's arguments. `linkArgs` later turns each entry into
 * `argsSummary`, the same way `placeCalls` feeds `declaredAt` into
 * `linkCallsToSummaries`. Every adapter that follows an argument passed
 * by name uses this, because once the walk has resolved the argument,
 * matching the effect by callee text is the same in every language.
 */
export function placeArgTargets(
  summary: BehavioralSummary,
  argTargets: ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>> | undefined,
): void {
  if (argTargets === undefined) {
    return;
  }
  for (const transition of summary.transitions) {
    for (const effect of transition.effects) {
      if (effect.type !== "invocation") {
        continue;
      }
      const byPosition = argTargets.get(normalizeCalleeText(effect.callee));
      if (byPosition === undefined) {
        continue;
      }
      const argsDeclaredAt: Record<string, DeclaredAt> = {};
      for (const [position, target] of byPosition) {
        argsDeclaredAt[String(position)] = target;
      }
      if (Object.keys(argsDeclaredAt).length > 0) {
        effect.argsDeclaredAt = argsDeclaredAt;
      }
    }
  }
}

/**
 * Record on each invocation effect the functions it may run when it
 * takes one from a table. The link step turns them into
 * `possibleSummaries`, the way it turns `declaredAt` into `summary`.
 */
export function placePossibleCalls(
  summary: BehavioralSummary,
  possibleTargets: ReadonlyMap<string, readonly DeclaredAt[]> | undefined,
): void {
  if (possibleTargets === undefined || possibleTargets.size === 0) {
    return;
  }
  for (const transition of summary.transitions) {
    for (const effect of transition.effects) {
      if (effect.type !== "invocation") {
        continue;
      }
      const placed = possibleTargets.get(normalizeCalleeText(effect.callee));
      if (placed !== undefined) {
        effect.possibleDeclaredAt = [...placed];
      }
    }
  }
}

/**
 * Record on each invocation effect which of the scanned unit's own
 * parameters it calls. A caller elsewhere that passes a function into
 * that position is joined to this call through it.
 */
export function placeCalleeParameters(
  summary: BehavioralSummary,
  parameterCalls: readonly ParameterCall[] | undefined,
): void {
  if (parameterCalls === undefined) {
    return;
  }
  const byCallee = new Map(
    parameterCalls.map(({ callee, parameterIndex }) => [
      normalizeCalleeText(callee),
      parameterIndex,
    ]),
  );
  for (const transition of summary.transitions) {
    for (const effect of transition.effects) {
      if (effect.type !== "invocation") {
        continue;
      }
      const parameterIndex = byCallee.get(normalizeCalleeText(effect.callee));
      if (parameterIndex !== undefined) {
        effect.calleeParameter = parameterIndex;
      }
    }
  }
}

/** The class a call was sent to, as an invocation's `receiverClass` records it. */
export type ReceiverClass = NonNullable<InvocationEffect["receiverClass"]>;

/**
 * The class each call in a scanned body was sent to, by callee text. Two
 * calls written the same way on two classes leave that text with none,
 * the rule `TargetPlacements` applies to a shadowed name.
 */
export class ReceiverClasses {
  private readonly byCallee = new Map<string, ReceiverClass | null>();

  add(calleeText: string, sentTo: ReceiverClass): void {
    const key = normalizeCalleeText(calleeText);
    const known = this.byCallee.get(key);
    if (known === undefined) {
      this.byCallee.set(key, sentTo);
      return;
    }
    if (
      known !== null &&
      (known.file !== sentTo.file || known.name !== sentTo.name)
    ) {
      this.byCallee.set(key, null);
    }
  }

  /** Every callee text sent to exactly one class, as `placeReceiverClasses` takes it. */
  get settled(): ReadonlyMap<string, ReceiverClass> {
    return onlySettled(this.byCallee);
  }
}

/** Record on each invocation effect the class its call was sent to. */
export function placeReceiverClasses(
  summary: BehavioralSummary,
  classes: ReadonlyMap<string, ReceiverClass> | undefined,
): void {
  if (classes === undefined || classes.size === 0) {
    return;
  }
  for (const transition of summary.transitions) {
    for (const effect of transition.effects) {
      if (effect.type !== "invocation") {
        continue;
      }
      const sentTo = classes.get(normalizeCalleeText(effect.callee));
      if (sentTo !== undefined) {
        effect.receiverClass = sentTo;
      }
    }
  }
}

/**
 * A call through one of a unit's own parameters is a gap only once the
 * whole run is scanned and nothing anywhere passes a function into
 * that position: until then it is the ordinary `callerSupplied` stop,
 * which nothing records. `key` identifies a scanned unit the same way
 * across `parameterCallsByKey`, `summariesByKey`, and the position
 * strings in `passedPositions`, whatever scheme an adapter's own walk
 * uses to key a unit.
 */
export function recordParameterGaps(
  parameterCallsByKey: ReadonlyMap<string, readonly ParameterCall[]>,
  summariesByKey: ReadonlyMap<string, BehavioralSummary[]>,
  passedPositions: ReadonlySet<string>,
): void {
  for (const [key, parameterCalls] of parameterCallsByKey) {
    const unbound = parameterCalls.filter(
      ({ parameterIndex }) => !passedPositions.has(`${key}#${parameterIndex}`),
    );
    if (unbound.length === 0) {
      continue;
    }
    for (const summary of summariesByKey.get(key) ?? []) {
      summary.gaps.push(
        ...unbound.map(({ callee }) =>
          unfollowedCallGap({ callee, reason: "unboundParameter" }),
        ),
      );
    }
  }
}

/**
 * Point each call at the summary it reaches, and drop `declaredAt`.
 *
 * A call the adapter placed records where its callee is declared, and
 * the summary of the unit declared there is the one it reaches. A
 * callee declared outside the run has no summary there and gets no
 * link, whatever else in the run shares its name. Only a call the
 * adapter could not place at all is matched by name, and then only
 * against the summaries in its own file, since that is where an
 * unqualified call usually goes. When two summaries share the name, the
 * call stays unlinked, since a reader can notice a missing link but not
 * a wrong one.
 */
export function linkCallsToSummaries(summaries: BehavioralSummary[]): void {
  const { byLocation, byFileAndName } = callIndexesOf(summaries);
  // Every route a middleware runs around shares the middleware's calls. A
  // second visit wouldn't find where the callee is declared any more, and
  // would match it by name in the route's file.
  const placed = new Set<InvocationEffect>();
  for (const summary of summaries) {
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (effect.type !== "invocation" || placed.has(effect)) {
          continue;
        }

        if (
          effect.declaredAt !== undefined ||
          effect.possibleDeclaredAt !== undefined
        ) {
          placed.add(effect);
        }

        const reached = summaryReachedBy(
          effect,
          summary.location.file,
          byLocation,
          byFileAndName,
        );
        delete effect.declaredAt;
        if (reached !== null) {
          effect.summary = summaryIdentifier(reached);
        }
        linkArgs(effect, byLocation);
        linkPossible(effect, byLocation);
      }
    }
  }
}

/**
 * The same link, per argument position: an argument that is itself a
 * project function reaches the summary declared there, by the same
 * location join `declaredAt` uses for the callee.
 */
function linkArgs(
  effect: InvocationEffect,
  byLocation: ReadonlyMap<string, BehavioralSummary[]>,
): void {
  if (effect.argsDeclaredAt === undefined) {
    return;
  }
  const argsSummary: Record<string, string> = {};
  for (const [position, target] of Object.entries(effect.argsDeclaredAt)) {
    const reached = summaryAtPlace(
      byLocation.get(declarationKey(target.file, target.span)) ?? [],
      target.receiverClass,
    );
    if (reached !== null) {
      argsSummary[position] = summaryIdentifier(reached);
    }
  }
  delete effect.argsDeclaredAt;
  if (Object.keys(argsSummary).length > 0) {
    effect.argsSummary = argsSummary;
  }
}

/** The same location join, for each function a call may run when it takes one from a table. */
function linkPossible(
  effect: InvocationEffect,
  byLocation: ReadonlyMap<string, BehavioralSummary[]>,
): void {
  if (effect.possibleDeclaredAt === undefined) {
    return;
  }
  const reached = new Set<string>();
  for (const target of effect.possibleDeclaredAt) {
    const found = summaryAtPlace(
      byLocation.get(declarationKey(target.file, target.span)) ?? [],
      target.receiverClass,
    );
    if (found !== null) {
      reached.add(summaryIdentifier(found));
    }
  }
  delete effect.possibleDeclaredAt;
  if (reached.size > 0) {
    effect.possibleSummaries = [...reached].sort();
  }
}

interface CallIndexes {
  byLocation: Map<string, BehavioralSummary[]>;
  byFileAndName: Map<string, BehavioralSummary[]>;
}

function callIndexesOf(summaries: readonly BehavioralSummary[]): CallIndexes {
  const byLocation = new Map<string, BehavioralSummary[]>();
  const byFileAndName = new Map<string, BehavioralSummary[]>();
  for (const summary of summaries) {
    // A label is there for the reader and nothing in the code can call
    // it, so a callee segment that matches one is a coincidence.
    if (summary.identity.nameKind === "label") {
      continue;
    }

    if (summary.location.span !== undefined) {
      remember(
        byLocation,
        declarationKey(summary.location.file, summary.location.span),
        summary,
      );
    }
    // A call reaches a method on a subclass only through a placement
    // that says which subclass.
    if (summary.receiverClass !== undefined) {
      continue;
    }
    remember(
      byFileAndName,
      `${summary.location.file}::${summary.identity.name}`,
      summary,
    );
  }
  return { byLocation, byFileAndName };
}

/** The summary each call in a run reaches, the one the link step points it at. */
export class CallTargets {
  private readonly indexes: CallIndexes;
  private readonly byId: ReadonlyMap<string, BehavioralSummary>;

  constructor(summaries: readonly BehavioralSummary[]) {
    this.indexes = callIndexesOf(summaries);
    this.byId = new Map(
      summaries.map((summary) => [summaryIdentifier(summary), summary]),
    );
  }

  /** Through `summary` once calls are linked, and the way linking finds it before then. */
  reachedBy(
    effect: InvocationEffect,
    caller: BehavioralSummary,
  ): BehavioralSummary | null {
    if (effect.summary !== undefined) {
      return this.byId.get(effect.summary) ?? null;
    }
    return summaryReachedBy(
      effect,
      caller.location.file,
      this.indexes.byLocation,
      this.indexes.byFileAndName,
    );
  }
}

function remember(
  index: Map<string, BehavioralSummary[]>,
  key: string,
  summary: BehavioralSummary,
): void {
  const found = index.get(key);
  if (found === undefined) {
    index.set(key, [summary]);
    return;
  }
  found.push(summary);
}

function summaryReachedBy(
  effect: InvocationEffect,
  callerFile: string,
  byLocation: ReadonlyMap<string, BehavioralSummary[]>,
  byFileAndName: ReadonlyMap<string, BehavioralSummary[]>,
): BehavioralSummary | null {
  const declaredAt = effect.declaredAt;
  if (declaredAt !== undefined) {
    return summaryAtPlace(
      byLocation.get(declarationKey(declaredAt.file, declaredAt.span)) ?? [],
      declaredAt.receiverClass,
    );
  }
  // The adapter found each function this one may run. A match by name
  // would say it always runs the one in the caller's file.
  if (
    effect.possibleDeclaredAt !== undefined ||
    effect.possibleSummaries !== undefined
  ) {
    return null;
  }

  // A method call includes its receiver, and the last segment is the
  // function, which is what a summary is named after.
  const called = effect.callee.split(".").pop() ?? effect.callee;
  return onlyAnswer(byFileAndName, `${callerFile}::${called}`);
}

/**
 * Every summary at one place describes the same body: a function
 * exported through two packages has a provider summary per package,
 * and one that also calls out has a consumer summary beside them. The
 * link goes to a provider, because callers know the function by the
 * provider's id, and otherwise to the first summary. A summary of the
 * method running on a subclass is reached only by a call placed there.
 */
function summaryAtPlace(
  found: BehavioralSummary[],
  receiverClass?: ReceiverClass,
): BehavioralSummary | null {
  const onSubclass =
    receiverClass === undefined
      ? undefined
      : found.find((summary) =>
          sameClass(summary.receiverClass, receiverClass),
        );
  if (onSubclass !== undefined) {
    return onSubclass;
  }
  const own = found.filter((summary) => summary.receiverClass === undefined);
  const provider = own.find(
    (summary) => BOUNDARY_ROLE[summary.kind] === "provider",
  );
  return provider ?? own[0] ?? null;
}

function sameClass(a: ReceiverClass | undefined, b: ReceiverClass): boolean {
  return a?.file === b.file && a.name === b.name;
}

function onlyAnswer(
  index: ReadonlyMap<string, BehavioralSummary[]>,
  key: string,
): BehavioralSummary | null {
  const found = index.get(key) ?? [];
  return found.length === 1 ? (found[0] as BehavioralSummary) : null;
}
