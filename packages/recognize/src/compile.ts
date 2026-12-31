/**
 * Turns a chain into the recognizer hook the adapters already call.
 *
 * Every link is a guard, and the compiled hook checks the cheapest one
 * first. Looking a method up in a table costs nothing, while following
 * a receiver to the library that made it walks declarations. So the
 * hook ignores the order the pack declared its links in. A start that
 * looks past the call's own receiver states the steps it takes there.
 *
 * A chain that states a subject asks its questions of a call next to
 * the one in hand, and the walk to that call is also here. DESIGN.md
 * describes what each step reaches and why the walk is bounded.
 */

import {
  functionCallBinding,
  ioBinding,
  messageBusBinding,
  resourceNameIn,
  storageBinding,
  unitInvocationBinding,
} from "@suss/behavioral-ir";
import { byOrigin, callSiteKey, nameForClass } from "@suss/extractor";
import { readSqlAccess, splitQualifiedTable, sqlFromParts } from "@suss/sql";

import { compileReads } from "./compileReads.js";
import { compileReceives } from "./compileReceives.js";
import { imported, modulesOf, opsIn } from "./ops.js";
import { type SlotColumns, slotsDeclared } from "./slots.js";

import type { Effect, TypeShape } from "@suss/behavioral-ir";
import type {
  AstCapableValueOps,
  ByOrigin,
  DiscoveredSubUnit,
  DiscoveredSubUnitParent,
  EffectArg,
  InvocationRecognizer,
  PatternPack,
  StatedSlot,
  SubUnitOpsCarrier,
  ValueForm,
} from "@suss/extractor";
import type { QualifiedTable, SqlPlaceholder } from "@suss/sql";
import type {
  AccessKind,
  AccessPathLink,
  ArgumentItemsLeaf,
  ArgumentPick,
  CallbackAnyArgument,
  CallbackArgument,
  CallbackMethod,
  CallbackPick,
  CallbackProperty,
  CallStep,
  Chain,
  ChannelPart,
  ClaimMetadata,
  ClaimMetadataLeaf,
  ClassNaming,
  ClassPick,
  ClassSource,
  ColumnsPick,
  ConditionsPick,
  ContainerArgument,
  ContainerClass,
  ContainerLink,
  ContainerMember,
  ContainersLink,
  Ending,
  FieldsReadPick,
  InputLink,
  InterpolatesLink,
  KeysOfPick,
  KeywordsOfPick,
  KindAsAsked,
  Link,
  ManyIn,
  MatchStart,
  MessageLocation,
  MessageSendEnding,
  MessageSendMethod,
  MethodMeaning,
  MethodsLink,
  NamePick,
  NamesStated,
  Naming,
  OneArgument,
  ParameterPick,
  RelatedAccess,
  RelationsLink,
  RenderedPropsLink,
  ScheduleEnding,
  ScheduleUnread,
  ScopeLink,
  SlotsLink,
  SqlEnding,
  SqlMethod,
  StatedInputs,
  StatedRule,
  StorageEnding,
  StorageMethod,
  StorageSystem,
  StreamWriteEnding,
  StreamWriteMethod,
  SubjectLink,
  SubUnitNamePart,
  TextLeaf,
  ToArgument,
  ToBuilder,
  ToChained,
  ToChainStart,
  ToMember,
  ToPassedTo,
  ToReceiver,
  UnitInvokeEnding,
  UnitInvokeMethod,
  UnitWhenInPlaceLink,
  UnitWhenNamedInParentLink,
} from "./chain.js";
import type {
  CallOps,
  Global,
  ReceiverOrigin,
  UnsettledName,
  ValueOps,
  ValueRead,
} from "./ops.js";

/** What every ending is handed once the shared links have matched. */
interface Matched {
  /** The call in hand, which is what the effect records as its callee. */
  ops: CallOps;
  /** The call the chain is about, which every question is asked of. */
  subject: CallOps;
  /** The operation as the source spells it. */
  method: string;
  /** What the method table says this method does, as its ending reads it. */
  meaning: MethodMeaning;
  chain: Chain<MethodMeaning>;
  recognition: string;
  /** Whether the call matched as a call of the client itself, with no receiver. */
  bare: boolean;
}

/** A chain, as the hook the adapter dispatches to on every call. */
export function compile(
  chain: Chain<MethodMeaning>,
  recognition: string,
  options: CompileOptions = {},
): InvocationRecognizer {
  // A read chain runs on a read site rather than a call.
  const yields = chain.ending.yields;
  if (yields === "runtimeRead") {
    return compileReads(chain, recognition);
  }
  // A receive is read at a decoder, which no method table lists.
  if (yields === "messageReceive") {
    return compileReceives(chain, recognition);
  }
  const receiverMethods = methodsWhoseReceiversAreAsked(chain);
  const modules = modulesOfChain(chain);
  const onlyWhereWritten = options.onlyWhereWritten === true;
  const outermost = linkIn(chain, "outermost") !== null;
  const hook = (_call: unknown, ctx: unknown): Effect[] | null => {
    const ops = opsIn(ctx);
    if (ops === null || (outermost && hasCallChainedOn(ops))) {
      return null;
    }

    const bare = bareCall(chain, ops, modules);
    if (bare !== null) {
      return YIELD[yields]({
        ops,
        subject: ops,
        method: bare.method,
        meaning: bare.meaning,
        chain,
        recognition,
        bare: true,
      });
    }

    const methods = methodsIn(chain);
    if (methods === null) {
      return null;
    }
    if (receiverMethods !== null) {
      ops.readingReceivers?.(receiverMethods);
    }
    for (const subject of subjectsOf(chain, ops)) {
      const matched = methodMatched(
        chain,
        methods,
        subject,
        modules,
        onlyWhereWritten,
      );
      if (matched === null) {
        continue;
      }
      return YIELD[yields]({
        ops,
        subject,
        method: matched.method,
        meaning: matched.meaning,
        chain,
        recognition,
        bare: false,
      });
    }
    return null;
  };
  const claimed = outermost
    ? Object.assign(hook, { claimsChainStart: true as const })
    : hook;
  const naming = containerNaming(chain);
  return naming === undefined
    ? claimed
    : Object.assign(claimed, { containerNaming: naming });
}

/** How a class container names its class, for an adapter that names a class outside the chain. */
function containerNaming(
  chain: Chain<MethodMeaning>,
): readonly ClassNaming[] | undefined {
  const link = linkIn(chain, "container");
  return link !== null && "class" in link ? link.named : undefined;
}

/**
 * Whether something is chained on what the call returns, so the call is
 * not the last of its chain. An adapter that cannot say leaves every
 * call as the last.
 */
function hasCallChainedOn(ops: CallOps): boolean {
  return (ops.chainedOn?.() ?? null) !== null;
}

/**
 * The operation a subject goes to and what the table says it does, once
 * the chain's start accepts the subject. A method the table does not list
 * takes the table's `otherwise`, when it has one. A call with no receiver
 * that the table does not list as written is read as the export its
 * callee was imported as, so `new Get(...)` after `import { GetCommand
 * as Get }` is `GetCommand`.
 */
function methodMatched(
  chain: Chain<MethodMeaning>,
  methods: MethodsLink<MethodMeaning>,
  subject: CallOps,
  modules: readonly string[],
  onlyWhereWritten: boolean,
): MethodMatch | null {
  const named = methodCallOf(methods, subject);
  if (named === null) {
    return null;
  }
  const asWritten = matchedAsWritten(chain, methods, subject, named);
  if (asWritten !== undefined) {
    return asWritten;
  }
  if (named.method() !== null && methods.otherwise !== undefined) {
    return startsHere(chain, subject)
      ? { method: operationOf(named), meaning: methods.otherwise }
      : null;
  }
  return bareMatched(chain, methods, subject, named, modules, onlyWhereWritten);
}

/**
 * The call the table is looked up by: the subject, or the call the
 * table's steps reach from it. Null when the steps reach none.
 */
function methodCallOf(
  methods: MethodsLink<MethodMeaning>,
  subject: CallOps,
): CallOps | null {
  if (methods.of === undefined) {
    return subject;
  }
  return walk([subject], methods.of)[0] ?? null;
}

/** The same match, for the sub-unit hook, which looks the table up on the subject itself. */
function claimMatched(
  chain: Chain<MethodMeaning>,
  methods: MethodsLink<MethodMeaning>,
  subject: CallOps,
  modules: readonly string[],
  onlyWhereWritten: boolean,
): MethodMatch | null {
  const asWritten = matchedAsWritten(chain, methods, subject, subject);
  if (asWritten !== undefined) {
    return asWritten;
  }
  return bareMatched(
    chain,
    methods,
    subject,
    subject,
    modules,
    onlyWhereWritten,
  );
}

/**
 * The match for a call with no receiver that the table does not list as
 * written, by the export its callee was imported as. The export is asked
 * before the start: a callee no import binds is turned down without
 * asking the store, and the start check can build the callee's value.
 * With `onlyWhereWritten`, a file that mentions none of the modules is
 * asked neither.
 */
function bareMatched(
  chain: Chain<MethodMeaning>,
  methods: MethodsLink<MethodMeaning>,
  subject: CallOps,
  named: CallOps,
  modules: readonly string[],
  onlyWhereWritten: boolean,
): MethodMatch | null {
  if (
    named.method() !== null ||
    (onlyWhereWritten && !mentionsAny(subject, modules))
  ) {
    return null;
  }
  const byExport = matchedByExport(methods, named, modules);
  return byExport !== null && startsHere(chain, subject) ? byExport : null;
}

interface MethodMatch {
  readonly method: string;
  readonly meaning: MethodMeaning;
}

/** The match for an operation the table lists as written, or undefined when it does not list it. */
function matchedAsWritten(
  chain: Chain<MethodMeaning>,
  methods: MethodsLink<MethodMeaning>,
  subject: CallOps,
  named: CallOps,
): MethodMatch | null | undefined {
  const written = operationOf(named);
  const meaning = listed(methods, written);
  if (meaning === null) {
    return undefined;
  }
  return startsHere(chain, subject) ? { method: written, meaning } : null;
}

/** The match for a bare call by the export its callee was imported as. */
function matchedByExport(
  methods: MethodsLink<MethodMeaning>,
  subject: CallOps,
  modules: readonly string[],
): MethodMatch | null {
  const exported = subject.calleeImportedAs?.(modules) ?? null;
  const byExport = exported === null ? null : listed(methods, exported);
  return exported === null || byExport === null
    ? null
    : { method: exported, meaning: byExport };
}

/** Whether the call's file mentions one of the words, or the adapter cannot say. */
function mentionsAny(subject: CallOps, words: readonly string[]): boolean {
  return (
    subject.mentions === undefined ||
    words.some((word) => subject.mentions?.(word) === true)
  );
}

/**
 * Every module a chain's origins mention: where its match starts, the
 * command a subject step steps to, and what an interpolated value must
 * come from. A file that imports none of them cannot match the chain.
 */
export function modulesOfChain(chain: Chain<MethodMeaning>): string[] {
  const modules = new Set<string>();
  for (const origin of originsIn(chain)) {
    for (const module of modulesOf(origin)) {
      modules.add(module);
    }
  }
  return [...modules];
}

function originsIn(chain: Chain<MethodMeaning>): ReceiverOrigin[] {
  const found: ReceiverOrigin[] = [];
  for (const link of chain.links) {
    if (link.asks === "start" && link.at.starts === "receiver") {
      found.push(link.at.origin);
    }
    if (link.asks === "interpolates" && link.from !== undefined) {
      found.push(link.from);
    }
    if (link.asks !== "subject") {
      continue;
    }
    for (const step of link.of) {
      if (step.to === "argument" && step.origin !== undefined) {
        found.push(step.origin);
      }
    }
  }
  return found;
}

/**
 * The methods whose receivers the chain asks about, or null when it does
 * not say. A chain asks what made the receiver of every call whose
 * method it lists when the match starts at the receiver of the call in
 * hand and the origin is a construction. A table that ignores case, has
 * an `otherwise` or is looked up on another call says nothing.
 */
function methodsWhoseReceiversAreAsked(
  chain: Chain<MethodMeaning>,
): ReadonlySet<string> | null {
  const start = linkIn(chain, "start");
  const table = methodsIn(chain);
  if (
    start === null ||
    start.at.starts !== "receiver" ||
    start.at.origin.origin !== "constructed" ||
    start.at.of !== undefined ||
    linkIn(chain, "subject") !== null ||
    table === null ||
    table.ignoringCase ||
    table.otherwise !== undefined ||
    table.of !== undefined
  ) {
    return null;
  }
  return new Set(Object.keys(table.table));
}

/** The link for one question, or null when the chain does not ask it. */
function linkIn<TAsks extends Link<MethodMeaning>["asks"]>(
  chain: Chain<MethodMeaning>,
  asks: TAsks,
): Extract<Link<MethodMeaning>, { asks: TAsks }> | null {
  const link = chain.links.find((candidate) => candidate.asks === asks);
  return (link as Extract<Link<MethodMeaning>, { asks: TAsks }>) ?? null;
}

/**
 * A bare call of the tracked client itself, when the chain has a calls
 * link. There is no method name to look up, so the link's one meaning
 * applies. The call matches only when its callee is a bound name that
 * came from the chain's origin.
 */
function bareCall(
  chain: Chain<MethodMeaning>,
  ops: CallOps,
  modules: readonly string[],
): { method: string; meaning: MethodMeaning } | null {
  const start = linkIn(chain, "start");
  if (start?.at.origin.origin === "global") {
    return globalCalled(chain, ops, start.at.origin);
  }
  const link = linkIn(chain, "calls");
  if (link === null || start === null || start.at.starts !== "receiver") {
    return null;
  }
  if (ops.method() !== null || ops.namedCallee?.() !== true) {
    return null;
  }
  if (!byOrigin(BARE_CALL_FROM, start.at.origin, ops)) {
    return null;
  }
  return {
    method: ops.calleeImportedAs?.(modules) ?? ops.calleeText(),
    meaning: link.meaning,
  };
}

/**
 * A call with no receiver to the global a chain starts from, `print(x)`
 * or `puts x`, read as a method on that global: the callee is looked up
 * in the methods table, whatever the adapter says the method is. Ruby
 * says `puts` is a method on `self`.
 */
function globalCalled(
  chain: Chain<MethodMeaning>,
  ops: CallOps,
  origin: Global,
): { method: string; meaning: MethodMeaning } | null {
  const methods = methodsIn(chain);
  const callee = ops.calleeText();
  const meaning = methods === null ? null : listed(methods, callee);
  if (meaning === null || !ops.isFrom(origin)) {
    return null;
  }
  return { method: callee, meaning };
}

/**
 * Where a bare call's callee came from. An imported function is the
 * name itself, a global is spelled as itself, and anything else is the
 * call the name was written as, such as the `create(...)` behind a
 * store hook.
 */
const BARE_CALL_FROM: ByOrigin<boolean, [CallOps]> = {
  imported: (origin, ops) => ops.isFrom(origin),
  declaredBy: (origin, ops) => writtenFrom(origin, ops),
  constructed: (origin, ops) => writtenFrom(origin, ops),
  returnedBy: (origin, ops) => writtenFrom(origin, ops),
  typed: (origin, ops) => writtenFrom(origin, ops),
  inherits: (origin, ops) => writtenFrom(origin, ops),
  handedBy: (origin, ops) => writtenFrom(origin, ops),
  anyOf: (origin, ops) =>
    origin.of.some((one) => byOrigin(BARE_CALL_FROM, one, ops)),
  allOf: (origin, ops) =>
    origin.of.every((one) => byOrigin(BARE_CALL_FROM, one, ops)),
  global: (origin, ops) => ops.isFrom(origin),
  spelled: (origin, ops) => ops.isFrom(origin),
  readOff: (origin, ops) => writtenFrom(origin, ops),
};

/** Whether the call the callee was written as came from the origin. */
function writtenFrom(origin: ReceiverOrigin, ops: CallOps): boolean {
  return ops.callee()?.isFrom(origin) === true;
}

/** The methods link, which every chain that recognizes calls states. */
function methodsIn(
  chain: Chain<MethodMeaning>,
): MethodsLink<MethodMeaning> | null {
  return linkIn(chain, "methods");
}

/**
 * The name the call goes to, as written. A method call says it as the
 * method, and a call that reaches for no receiver, `new
 * GetObjectCommand(...)`, says it as the callee.
 */
export function operationOf(ops: CallOps): string {
  return ops.method() ?? ops.calleeText();
}

/**
 * What the method table says this operation does, or null. Only the
 * table's own keys count, so `client.toString()` never finds the method
 * every object inherits.
 */
export function listed(
  link: MethodsLink<MethodMeaning>,
  method: string,
): MethodMeaning | null {
  const key = link.ignoringCase ? method.toLowerCase() : method;
  return Object.hasOwn(link.table, key) ? (link.table[key] ?? null) : null;
}

/**
 * The calls a chain could be about. Without a subject link that is the
 * call in hand, and with one it is each call the steps reach, tried in
 * turn until the rest of the chain matches. A call in hand the link does
 * not let through is turned down before the walk asks anything.
 */
function subjectsOf(chain: Chain<MethodMeaning>, ops: CallOps): CallOps[] {
  const link: SubjectLink | null = linkIn(chain, "subject");
  if (link === null) {
    return [ops];
  }
  if (
    link.calledAs !== undefined &&
    !link.calledAs.includes(ops.method() ?? "")
  ) {
    return [];
  }
  announceArgumentReads(link.of, ops);
  return walk([ops], link.of);
}

/**
 * A subject walk that starts at the arguments reads them at every call
 * the walk visits, since this hook runs on each of those calls. Saying
 * so before the first read lets the adapter ask about them together.
 */
function announceArgumentReads(steps: readonly CallStep[], ops: CallOps): void {
  const first = steps[0];
  if (first === undefined || first.to !== "argument") {
    return;
  }
  const at = first.at;
  if (typeof at === "number") {
    ops.readingArguments?.(at, at);
    return;
  }
  ops.readingArguments?.(at.from);
}

/** One way of stepping from a call to the calls it reaches. */
const STEP: Record<
  CallStep["to"],
  (step: CallStep, ops: CallOps) => CallOps[]
> = {
  receiver: (step, ops) => receiversOf(ops, step as ToReceiver),
  argument: (step, ops) => argumentsOf(ops, step as ToArgument),
  member: (step, ops) => membersOf(ops, step as ToMember),
  chained: (step, ops) => chainedOf(ops, step as ToChained),
  builder: (step, ops) => builderOf(ops, step as ToBuilder),
  passedTo: (step, ops) => passedToOf(ops, step as ToPassedTo),
  chainStart: (step, ops) => chainStartsOf(ops, step as ToChainStart),
};

/** The calls a list of steps reaches from where it starts. */
function walk(from: readonly CallOps[], steps: readonly CallStep[]): CallOps[] {
  let reached = [...from];
  for (const step of steps) {
    reached = reached.flatMap((ops) => STEP[step.to](step, ops));
  }
  return reached;
}

/**
 * The calls a pick reads: the ones its steps reach from the subject,
 * then with `itself` the subject, when the first step would have
 * reached it.
 */
export function callsReached(
  subject: CallOps,
  pick: { readonly of?: readonly CallStep[]; readonly itself?: true },
): CallOps[] {
  const steps = pick.of ?? [];
  const reached = walk([subject], steps);
  const [first] = steps;
  return pick.itself === true &&
    first !== undefined &&
    ADMITS[first.to](first, subject)
    ? [...reached, subject]
    : reached;
}

/**
 * Whether a step would keep this call, by what the step says about the
 * calls it keeps. A step that says nothing about them keeps any call.
 */
const ADMITS: Record<
  CallStep["to"],
  (step: CallStep, ops: CallOps) => boolean
> = {
  receiver: (step, ops) => {
    const { method, except, origin, until } = step as ToReceiver;
    const start = until === undefined ? null : chainStartOn(ops, until);
    return (
      methodWanted(ops, method) &&
      !passedOver(ops, except) &&
      cameFrom(ops, origin) &&
      (start === null || !sameCall(ops, start))
    );
  },
  chained: (step, ops) => {
    const { method, except } = step as ToChained;
    return methodWanted(ops, method) && !passedOver(ops, except);
  },
  argument: keepsAny,
  member: keepsAny,
  builder: keepsAny,
  passedTo: keepsAny,
  chainStart: keepsAny,
};

/** A step that says nothing about the calls it keeps keeps any of them. */
function keepsAny(): boolean {
  return true;
}

/**
 * The receiver, or the one up the chain that calls the named method,
 * when it came from the step's origin. With `every`, each call up the
 * chain the step accepts. A call the walk starts from is reached as
 * itself, since nothing it was reached from is chained on it.
 */
function receiversOf(ops: CallOps, step: ToReceiver): CallOps[] {
  const start = step.until === undefined ? null : chainStartOn(ops, step.until);
  const climbing: Climbing = {
    hop: step.inPlace === true ? receiverInPlace : (at) => at.receiver(),
    wanted: (at) =>
      methodWanted(at, step.method) && !passedOver(at, step.except),
    ...(start === null ? {} : { stop: (at: CallOps) => sameCall(at, start) }),
  };
  const found =
    step.every === true
      ? climbed(ops, climbing).filter((one) => cameFrom(one.at, step.origin))
      : climbed(ops, { ...climbing, limit: 1 }).filter((one) =>
          cameFrom(one.at, step.origin),
        );
  return found.map((one) =>
    one.from === null ? one.at : chainedBack(one.at, one.from),
  );
}

/**
 * The receiver, when the source writes it in place, so that the call is
 * chained on it there. An adapter that cannot say what is chained on a
 * call gives every receiver.
 */
function receiverInPlace(at: CallOps): CallOps | null {
  const receiver = at.receiver();
  if (receiver === null || receiver.chainedOn === undefined) {
    return receiver;
  }
  const chained = receiver.chainedOn();
  return chained !== null && sameCall(chained, at) ? receiver : null;
}

/** Whether two ops are about the same call, by their sites where the adapter gives them. */
function sameCall(one: CallOps, other: CallOps): boolean {
  const site = one.site?.();
  return site === undefined ? one === other : site === other.site?.();
}

/**
 * The first call of the chain written in place that the call is part
 * of: its receivers in place, up to the one made on something other
 * than a call. A call that comes round again ends the climb.
 */
function chainStartOf(ops: CallOps): CallOps {
  const chain = climbed(ops, {
    hop: receiverInPlace,
    wanted: () => true,
    fromItself: true,
  });
  return chain[chain.length - 1]?.at ?? ops;
}

/** Each call's chain start on each origin, since a chain's picks ask for it once each. */
const chainStarts = new WeakMap<CallOps, Map<ReceiverOrigin, CallOps | null>>();

/**
 * The chain's first call on the origin: the first call, from this one up
 * its receivers written in place, that the origin accepts. A call made
 * on a call written in place is made on the session that call gives
 * back, so the chain starts where that call's own chain does. Null when
 * no call on the way is the origin's.
 */
function chainStartOn(ops: CallOps, origin: ReceiverOrigin): CallOps | null {
  let known = chainStarts.get(ops);
  if (known === undefined) {
    known = new Map();
    chainStarts.set(ops, known);
  }
  const asked = known.get(origin);
  if (asked !== undefined) {
    return asked;
  }
  const [accepted] = climbed(ops, {
    hop: receiverInPlace,
    wanted: (at) => at.isFrom(origin),
    fromItself: true,
    limit: 1,
  });
  const start = accepted === undefined ? null : chainStartOf(accepted.at);
  known.set(origin, start);
  return start;
}

/** The chain start of the call, as a step reaches it. */
function chainStartsOf(ops: CallOps, step: ToChainStart): CallOps[] {
  const start = chainStartOf(ops);
  return methodWanted(start, step.method) && !passedOver(start, step.except)
    ? [start]
    : [];
}

/** Whether the call makes the step's method, or one of its methods, when the step says. */
function methodWanted(
  at: CallOps,
  method: string | readonly string[] | undefined,
): boolean {
  if (method === undefined) {
    return true;
  }
  const made = at.method();
  return typeof method === "string"
    ? made === method
    : made !== null && method.includes(made);
}

/** Whether a step's `except` passes over this call. */
function passedOver(
  at: CallOps,
  except: readonly string[] | undefined,
): boolean {
  return except !== undefined && except.includes(at.method() ?? "");
}

/**
 * The call a climb stopped at, and the call it stepped there from: null
 * for the call the climb started at, when the walk counts that one.
 */
interface Climbed {
  readonly at: CallOps;
  readonly from: CallOps | null;
}

/** How one climb goes: the hop it takes, the calls it keeps, and where it ends. */
interface Climbing {
  readonly hop: (at: CallOps) => CallOps | null;
  readonly wanted: (at: CallOps) => boolean;
  /** How many calls the climb keeps before it ends. */
  readonly limit?: number;
  /** The climb ends before a call this accepts, the call it starts at included. */
  readonly stop?: (at: CallOps) => boolean;
  /** The call the climb starts at is the first one it meets. */
  readonly fromItself?: boolean;
}

/**
 * Every call `wanted` accepts, one hop after another from `ops`, in the
 * order the climb meets them, up to `limit` of them. A call the climb
 * has already passed ends it. A receiver kept in a variable can be a
 * call made on that same variable, as in `x = x.next()`, and a field,
 * or two variables each written as a call on the other, come back round
 * the same way.
 */
function climbed(ops: CallOps, climbing: Climbing): Climbed[] {
  const { hop, wanted, stop } = climbing;
  const limit = climbing.limit ?? Number.POSITIVE_INFINITY;
  const found: Climbed[] = [];
  if (stop?.(ops) === true) {
    return found;
  }
  const passed = new Set<unknown>();
  let from: CallOps | null = null;
  let at: CallOps | null = ops;
  if (climbing.fromItself !== true) {
    from = ops;
    at = hop(ops);
  }
  for (; at !== null; at = hop(at)) {
    const site = at.site?.() ?? at;
    if (passed.has(site) || (at !== ops && stop?.(at) === true)) {
      return found;
    }
    if (wanted(at)) {
      found.push({ at, from });
      if (found.length >= limit) {
        return found;
      }
    }
    passed.add(site);
    from = at;
  }
  return found;
}

/**
 * A receiver the walk reached, which knows the call it was reached from
 * is made on what it returns. The ops see that only where the source
 * chains the two calls in place, so without this a select kept in a
 * name, `const query = db.select(); query.from(t)`, would lose its
 * `.from` once a chain stepped back out to it.
 */
function chainedBack(receiver: CallOps, from: CallOps): CallOps {
  const reached: CallOps = Object.create(receiver);
  reached.chainedOn = () => receiver.chainedOn?.() ?? from;
  return reached;
}

/** The member read the call is made on, when it is read under the step's name. */
function membersOf(ops: CallOps, step: ToMember): CallOps[] {
  const member = ops.member?.() ?? null;
  if (member === null) {
    return [];
  }
  return step.named === undefined || member.method() === step.named
    ? [member]
    : [];
}

/**
 * The nearest call to the step's method out along the calls chained on
 * what this call returns, or with `every` each such call. The walk is
 * `receiversOf` pointed the other way.
 */
function chainedOf(ops: CallOps, step: ToChained): CallOps[] {
  const found = climbed(ops, {
    hop: (at) => at.chainedOn?.() ?? null,
    wanted: (at) =>
      (step.method === undefined || at.method() === step.method) &&
      !passedOver(at, step.except),
    limit: step.every === true ? Number.POSITIVE_INFINITY : 1,
    fromItself: step.fromItself === true,
  });
  return found.map((one) => one.at);
}

/** The call this call's result is passed to in place, when it makes the step's method at the step's position. */
function passedToOf(ops: CallOps, step: ToPassedTo): CallOps[] {
  const passed = ops.passedTo?.() ?? null;
  if (
    passed === null ||
    (step.method !== undefined && passed.call.method() !== step.method) ||
    (step.at !== undefined && passed.at !== step.at)
  ) {
    return [];
  }
  return [passed.call];
}

/**
 * How many receivers a builder step climbs past. A schema with more
 * refinements chained on it than this loses its keys, and a receiver
 * that comes back round to itself ends the climb here.
 */
const MAX_RECEIVER_HOPS = 8;

/** The call the step's builder made, from this call up through its receivers. */
function builderOf(ops: CallOps, step: ToBuilder): CallOps[] {
  let at: CallOps | null = ops;
  for (let hops = 0; at !== null && hops <= MAX_RECEIVER_HOPS; hops += 1) {
    if (isBuilder(at, step)) {
      return [at];
    }
    at = at.receiver();
  }
  return [];
}

/**
 * Whether the call is the builder: its method called on a value the
 * file imported from one of the modules, or the export itself called
 * bare. The method's name is compared before the store is asked.
 */
function isBuilder(at: CallOps, step: ToBuilder): boolean {
  const method = at.method();
  if (method !== null) {
    return (
      method === step.method && at.receiverIsFrom(imported({ from: step.from }))
    );
  }
  return at.calleeImportedAs?.(step.from) === step.method;
}

/**
 * The calls the picked arguments are, in the order the call passes
 * them, dropping the ones the step's origin rules out.
 */
function argumentsOf(ops: CallOps, step: ToArgument): CallOps[] {
  const found: CallOps[] = [];
  for (const index of positions(ops, step.at)) {
    const argument = ops.argument(index);
    if (argument !== null && cameFrom(argument, step.origin)) {
      found.push(argument);
    }
  }
  return found;
}

/** Whether an argument is the one the step's origin asked for. */
function cameFrom(argument: CallOps, origin: ReceiverOrigin | undefined) {
  return origin === undefined || argument.isFrom(origin);
}

/** The argument positions a pick covers. */
function positions(
  ops: CallOps,
  pick: number | { readonly from: number } | ArgumentPick,
): number[] {
  if (typeof pick === "number") {
    return [pick];
  }
  const first = "at" in pick ? pick.at : pick.from;
  const last = "at" in pick ? pick.at + 1 : ops.argumentCount();
  const found: number[] = [];
  for (let index = first; index < last; index += 1) {
    found.push(index);
  }
  return found;
}

/** One check per place a match can start from. */
const START: Record<
  MatchStart["starts"],
  (start: MatchStart, ops: CallOps) => boolean
> = {
  receiver: (start, ops) =>
    walk([ops], start.of ?? []).some(
      (at) => at.receiverIsFrom(start.origin) || callsClient(at, start.origin),
    ),
};

/** Whether a call made on nothing is a call of the client itself, as a bare call is read. */
function callsClient(ops: CallOps, origin: ReceiverOrigin): boolean {
  return (
    ops.method() === null &&
    ops.namedCallee?.() === true &&
    byOrigin(BARE_CALL_FROM, origin, ops)
  );
}

/** Whether the call is where the chain says its match starts. */
export function startsHere(
  chain: Chain<MethodMeaning>,
  subject: CallOps,
): boolean {
  return chain.links.every((link) =>
    link.asks === "start" ? START[link.at.starts](link.at, subject) : true,
  );
}

/**
 * One ending per thing a call chain can produce. A chain that only
 * claims callbacks or reads requests produces nothing here.
 */
const YIELD: Record<
  Exclude<Ending["yields"], "runtimeRead" | "messageReceive">,
  (matched: Matched) => Effect[] | null
> = {
  storageAccess: storageAccess,
  sqlAccess: sqlAccess,
  messageSend: messageSend,
  unitInvoke: unitInvoke,
  schedule: schedule,
  claims: () => null,
  streamWrite: streamWrite,
  httpRequest: () => null,
};

/** The `to` of a method that writes to the stream it is called on. */
const RECEIVER_STREAM = "receiver";

/**
 * One write to a stream the process owns. Its id is the callee and a
 * hash of what it writes, so a second site writing something else in
 * the same unit gets its own.
 */
function streamWrite(matched: Matched): Effect[] | null {
  const { ops, subject, recognition } = matched;
  const { onlyWithArguments } = matched.meaning as StreamWriteMethod;
  if (onlyWithArguments === true && positionalCountOf(subject) === 0) {
    return null;
  }
  const keyword = streamAtKeyword(matched);
  if (keyword === "file") {
    return null;
  }
  const effect: Extract<Effect, { type: "interaction" }> = {
    type: "interaction",
    binding: ioBinding({
      recognition,
      target: keyword === "noKeyword" ? streamTarget(matched) : keyword.target,
    }),
    callee: ops.calleeText(),
    interaction: { class: "stream-write", ...writtenPayload(subject) },
  };
  return [{ ...effect, groupId: callSiteKey(effect) }];
}

/**
 * What the call's `streamAt` keyword says: that the call passes none, that
 * no stream reaches its value so the call writes to a file, or the stream
 * it writes to, null when two of them reach the value.
 */
type KeywordStream = "noKeyword" | "file" | { readonly target: string | null };

function streamAtKeyword(matched: Matched): KeywordStream {
  const { streamAt } = matched.meaning as StreamWriteMethod;
  const value =
    streamAt === undefined
      ? null
      : (matched.subject.keywordAt?.(streamAt.keyword) ?? null);
  if (value === null) {
    return "noKeyword";
  }
  const { streams } = matched.chain.ending as StreamWriteEnding;
  const path = value.globalPath?.(Object.keys(streams));
  if (path === undefined) {
    return "file";
  }
  return { target: path === null ? null : (streams[path] ?? null) };
}

/** How many arguments the call passes by position, where the adapter counts keywords apart. */
function positionalCountOf(call: CallOps): number {
  return call.positionalCount?.() ?? call.argumentCount();
}

/**
 * The stream a write goes to, or null when the source does not settle
 * one. A method's own `to` is where the global itself sends that method,
 * so a receiver matched only by its type, some instance the source does
 * not say more about, writes to no stream in particular. So does a
 * receiver two of the globals reach.
 */
function streamTarget(matched: Matched): string | null {
  const { subject, chain } = matched;
  const { to } = matched.meaning as StreamWriteMethod;
  if (matched.bare) {
    return to === RECEIVER_STREAM ? null : to;
  }
  const start = linkIn(chain, "start");
  const paths = start === null ? [] : byOrigin(GLOBAL_PATHS, start.at.origin);
  const path = subject.receiverGlobal?.(paths) ?? null;
  if (path === null) {
    return null;
  }
  const { streams } = chain.ending as StreamWriteEnding;
  return to === RECEIVER_STREAM ? (streams[path] ?? null) : to;
}

/** The global paths an origin accepts a receiver spelled as. */
const GLOBAL_PATHS: ByOrigin<readonly string[]> = {
  global: (origin) => origin.paths,
  anyOf: (origin) => origin.of.flatMap((one) => byOrigin(GLOBAL_PATHS, one)),
  allOf: (origin) => origin.of.flatMap((one) => byOrigin(GLOBAL_PATHS, one)),
  readOff: () => [],
  declaredBy: () => [],
  constructed: () => [],
  returnedBy: () => [],
  typed: () => [],
  inherits: () => [],
  handedBy: () => [],
  imported: () => [],
  spelled: () => [],
};

/**
 * What a write writes, as the shape the source writes it in. One value
 * written through an encoder is recorded as what went in, and so is one
 * a template puts nothing but whitespace around, the way a command ends
 * its JSON report with a newline. Several values are written one after
 * another, so their shapes are keyed by position.
 */
function writtenPayload(subject: CallOps): {
  payload: TypeShape | null;
  serialized: "json" | "text";
} {
  const count = positionalCountOf(subject);
  if (count !== 1) {
    const properties: Record<string, TypeShape> = {};
    for (let at = 0; at < count; at += 1) {
      properties[String(at)] = subject.valueAt(at)?.shape?.() ?? {
        type: "unknown",
      };
    }
    return { payload: { type: "record", properties }, serialized: "text" };
  }
  const only = subject.valueAt(0);
  for (const written of [heldInWhitespace(only), only]) {
    const encoded = written?.encoded?.() ?? null;
    if (encoded?.codec === "json") {
      return { payload: encoded.value.shape?.() ?? null, serialized: "json" };
    }
  }
  return { payload: only?.shape?.() ?? null, serialized: "text" };
}

/** The one value a template puts nothing but whitespace around, or null. */
function heldInWhitespace(value: ValueOps | null): ValueOps | null {
  const parts = value?.parts() ?? null;
  const [hole] = value?.interpolated?.() ?? [];
  if (
    parts === null ||
    parts.length !== 2 ||
    hole === undefined ||
    parts.some((part) => part.trim() !== "")
  ) {
    return null;
  }
  return hole;
}

/**
 * One effect for the callback a call hands over, saying which function
 * runs: one written in place, one the source names, or a reason the run
 * cannot tell.
 */
function schedule(matched: Matched): Effect[] {
  const { ops, subject, chain, recognition } = matched;
  const ending = chain.ending as ScheduleEnding;
  const callee = ops.calleeText();
  const { callback, delay } = matched.meaning as CallbackMethod;
  const found = callbackIn(subject, callback);
  return [
    {
      type: "interaction",
      binding: functionCallBinding({ transport: "in-process", recognition }),
      callee,
      interaction: {
        class: "schedule",
        via: callee,
        callbackRef:
          found === null
            ? { type: "opaque", reason: ending.unread.missing }
            : CALLBACK_REF[formOf(found)](found, ending.unread),
        hasDelay: delay !== undefined && subject.argumentCount() > delay.at,
      },
    },
  ];
}

type CallbackRef = Extract<
  Extract<Effect, { type: "interaction" }>["interaction"],
  { class: "schedule" }
>["callbackRef"];

/** What the effect says about the callback, by how the source wrote it. */
const CALLBACK_REF: Record<
  ValueForm,
  (found: ValueOps, unread: ScheduleUnread) => CallbackRef
> = {
  function: () => ({ type: "literal" }),
  name: (found) => ({ type: "identifier", name: found.source?.() ?? "" }),
  object: (_found, unread) => ({ type: "opaque", reason: unread.other }),
  element: (_found, unread) => ({ type: "opaque", reason: unread.other }),
  other: (_found, unread) => ({ type: "opaque", reason: unread.other }),
};

function formOf(value: ValueOps): ValueForm {
  return value.form?.() ?? "other";
}

/**
 * The callback a call hands over, when the chain's start and methods
 * take the call, for a reader that finds the call itself: FastAPI's
 * `Depends(get_user)` in a route's `dependencies` list. Null for a call
 * the chain does not take, and for one that hands over nothing.
 */
export function callbackHandedOver(
  chain: Chain<CallbackMethod>,
  call: CallOps,
): ValueOps | null {
  const methods = methodsIn(chain);
  const matched =
    methods === null
      ? null
      : methodMatched(chain, methods, call, modulesOfChain(chain), false);
  return matched === null
    ? null
    : callbackIn(call, (matched.meaning as CallbackMethod).callback);
}

/** The first value one of the picks finds, in the order the method lists them. */
function callbackIn(
  subject: CallOps,
  says: CallbackMethod["callback"],
): ValueOps | null {
  const picks: readonly CallbackPick[] = Array.isArray(says)
    ? says
    : [says as CallbackPick];
  for (const pick of picks) {
    const found = CALLBACK_PICKED[pick.written](subject, pick);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** How each kind of pick reads the call. */
const CALLBACK_PICKED: Record<
  CallbackPick["written"],
  (subject: CallOps, pick: CallbackPick) => ValueOps | null
> = {
  callback: (subject, pick) =>
    callbackWrittenAt(subject, pick as CallbackArgument),
  argument: (subject, pick) => {
    const written = pick as CallbackAnyArgument;
    return pickedIn(subject, written, written.at);
  },
  here: (subject, pick) => propertyWrittenAt(subject, pick as CallbackProperty),
  block: (subject) => subject.block?.() ?? null,
};

/**
 * The argument, when it is a function written in place or a name for
 * something other than an object. A name for an object is the call's
 * options rather than its callback.
 */
function callbackWrittenAt(
  subject: CallOps,
  pick: CallbackArgument,
): ValueOps | null {
  const value = pickedIn(subject, pick, pick.at);
  if (value === null) {
    return null;
  }
  const form = formOf(value);
  if (form === "function") {
    return value;
  }
  return form === "name" && (value.object?.() ?? null) === null ? value : null;
}

/** One of the properties the object written out at the pick states, the first the pick lists. */
function propertyWrittenAt(
  subject: CallOps,
  pick: CallbackProperty,
): ValueOps | null {
  const value = pickedIn(subject, pick, pick.at);
  if (value === null || formOf(value) !== "object") {
    return null;
  }
  for (const property of pick.property) {
    const held = value.ownProperty?.(property) ?? null;
    if (held !== null) {
      return held;
    }
  }
  return null;
}

type SubUnitsHook = NonNullable<PatternPack["subUnits"]>;

/**
 * The `subUnits` hook for the chains that say what a function handed
 * over becomes: a callback a call writes in place, or a function an
 * element is handed under a matching attribute. Each element chain's
 * claims come first, in the order of the chains, then the calls'. Null
 * when no chain says.
 */
export function compileSubUnits(
  chains: readonly Chain<MethodMeaning>[],
  options: CompileOptions = {},
): SubUnitsHook | null {
  const hooks = [
    ...chains.flatMap((chain) => {
      const hook = elementClaimsOf(chain);
      return hook === null ? [] : [hook];
    }),
    ...(callClaimsOf(chains, options) ?? []),
  ];
  if (hooks.length === 0) {
    return null;
  }
  return (parent, ctx) => hooks.flatMap((hook) => hook(parent, ctx));
}

/**
 * The hook for the chains that claim a callback a call writes in place.
 * It reads the calls the adapter says the parent runs, matches each the
 * way the recognizer does, and claims the first chain's callback.
 */
function callClaimsOf(
  chains: readonly Chain<MethodMeaning>[],
  options: CompileOptions,
): [SubUnitsHook] | null {
  const claiming = chains.flatMap((chain) => {
    const link: UnitWhenInPlaceLink | null = linkIn(chain, "unitWhenInPlace");
    const methods = methodsIn(chain);
    return link === null || methods === null
      ? []
      : [{ chain, link, methods, modules: modulesOfChain(chain) }];
  });
  if (claiming.length === 0) {
    return null;
  }
  const words =
    options.onlyWhereWritten === true
      ? claiming.flatMap(({ methods, modules }) => [
          ...Object.keys(methods.table),
          ...modules,
        ])
      : null;
  const hook: SubUnitsHook = (parent, ctx) => {
    if (words !== null && !writesAny(ctx, parent, words)) {
      return [];
    }
    const calls = ctx.calls?.(parent) ?? [];
    const counts = new Map<string, number>();
    const countsInParent = new Map<UnitWhenInPlaceLink, number>();
    const claims: DiscoveredSubUnit[] = [];
    for (const call of calls) {
      const claim = claiming
        .map((one) => ({
          one,
          func: claimedIn(one, call, words !== null),
        }))
        .find(({ func }) => func !== null);
      if (claim === undefined) {
        continue;
      }
      const { link } = claim.one;
      const callee = call.calleeText();
      const count = counts.get(callee) ?? 0;
      counts.set(callee, count + 1);
      const countInParent = countsInParent.get(link) ?? 0;
      countsInParent.set(link, countInParent + 1);
      claims.push(
        claimed(claim.func, link, {
          ...NO_ELEMENT,
          parent: parent.name,
          callee,
          count,
          countInParent,
          countedAs: link.countedAs ?? callee,
          call,
        }),
      );
    }
    return claims;
  };
  return [hook];
}

/** How a hand-built pack asks for its compiled hooks. */
export interface CompileOptions {
  /**
   * Read the file's text before asking the store. The sub-unit hook
   * skips a parent whose file writes none of the chains' method names or
   * modules, and a bare call is read as another name's export only where
   * the file mentions one of the modules. A callee a project module
   * re-exports under another name is lost, so a pack that allows that
   * leaves this off.
   */
  readonly onlyWhereWritten?: boolean;
}

/** Whether the parent's file writes one of the words, or the adapter cannot say. */
function writesAny(
  carrier: SubUnitOpsCarrier,
  parent: DiscoveredSubUnitParent,
  words: readonly string[],
): boolean {
  const mentions = carrier.mentions;
  return mentions === undefined || words.some((word) => mentions(parent, word));
}

/** A claim's unit: its kind, its name built from the link's parts, its inputs and its metadata. */
function claimed(
  func: unknown,
  link: UnitWhenInPlaceLink | UnitWhenNamedInParentLink,
  naming: ClaimNaming,
): DiscoveredSubUnit {
  return {
    func,
    kind: link.kind,
    name: link.name.map((part) => NAME_PART[part](naming)).join(""),
    inputMapping: {
      type: "positionalParams",
      params: [...(link.inputs ?? [])],
    },
    ...(link.metadata === undefined
      ? {}
      : { metadata: metadataOf(link.metadata, naming) }),
  };
}

/**
 * The hook for a chain over the elements a parent renders. For each
 * attribute whose name the chain's pattern matches, it claims a function
 * written there in place, or a function handed over by name that the
 * parent's own body writes. A name ending in `countOnCollision` gets
 * `#N` only when two claims in the parent come out with the same name.
 */
function elementClaimsOf(chain: Chain<MethodMeaning>): SubUnitsHook | null {
  const start: RenderedPropsLink | null = linkIn(chain, "renderedProps");
  if (start === null) {
    return null;
  }
  const matching = new RegExp(start.matching);
  const links: AttributeClaimLinks = {
    inPlace: linkIn(chain, "unitWhenInPlace"),
    named: linkIn(chain, "unitWhenNamedInParent"),
  };
  return (parent, ctx) => {
    const found: AttributeClaim[] = [];
    for (const element of ctx.elements?.(parent) ?? []) {
      for (const { name, value } of element.attributes()) {
        const claim = matching.test(name)
          ? ATTRIBUTE_CLAIM[formOf(value)]?.(value, links, {
              parent,
              carrier: ctx,
            })
          : null;
        if (claim !== null && claim !== undefined) {
          found.push({
            ...claim,
            naming: {
              ...NO_CALL,
              parent: parent.name,
              callee: element.tag(),
              countInParent: found.length,
              prop: name,
              written: value.source?.() ?? "",
            },
          });
        }
      }
    }
    return numberedOnCollision(found);
  };
}

/** What an element chain's two claim links are, when the chain gives them. */
interface AttributeClaimLinks {
  readonly inPlace: UnitWhenInPlaceLink | null;
  readonly named: UnitWhenNamedInParentLink | null;
}

/** One function an attribute hands over, before its name is numbered. */
interface AttributeClaim {
  readonly func: unknown;
  readonly link: UnitWhenInPlaceLink | UnitWhenNamedInParentLink;
  readonly naming: ClaimNaming;
}

/** How each form of an attribute's value is claimed, by the link that takes it. */
const ATTRIBUTE_CLAIM: Partial<
  Record<
    ValueForm,
    (
      value: ValueOps,
      links: AttributeClaimLinks,
      reading: {
        parent: DiscoveredSubUnitParent;
        carrier: SubUnitOpsCarrier;
      },
    ) => Omit<AttributeClaim, "naming"> | null
  >
> = {
  function: (value, links) => {
    const func = (value as Partial<AstCapableValueOps>).ast?.() ?? null;
    return links.inPlace === null || func === null
      ? null
      : { func, link: links.inPlace };
  },
  name: (value, links, { parent, carrier }) => {
    const fn = value.function?.() ?? null;
    const func = (fn as Partial<AstCapableValueOps> | null)?.ast?.() ?? null;
    const written = fn !== null && carrier.writes?.(parent, fn) === true;
    return links.named === null || func === null || !written
      ? null
      : { func, link: links.named };
  },
};

/** The claims as units, each name that more than one claim comes out with numbered in source order. */
function numberedOnCollision(
  found: readonly AttributeClaim[],
): DiscoveredSubUnit[] {
  const units = found.map(({ func, link, naming }) =>
    claimed(func, link, naming),
  );
  const colliding = new Map<string, number>();
  units.forEach((unit, at) => {
    if (found[at]?.link.name.includes("countOnCollision") === true) {
      colliding.set(unit.name, (colliding.get(unit.name) ?? 0) + 1);
    }
  });
  const seen = new Map<string, number>();
  return units.map((unit, at) => {
    const numbered =
      found[at]?.link.name.includes("countOnCollision") === true &&
      (colliding.get(unit.name) ?? 0) > 1;
    if (!numbered) {
      return unit;
    }
    const index = seen.get(unit.name) ?? 0;
    seen.set(unit.name, index + 1);
    return { ...unit, name: `${unit.name}#${index}` };
  });
}

/** What a claimed function's name and metadata are built from. */
interface ClaimNaming {
  readonly parent: string;
  /** The callee as written, or an element's tag. */
  readonly callee: string;
  /** The claims under this callee in the parent before this one. */
  readonly count: number;
  /** The claims this chain made in the parent before this one. */
  readonly countInParent: number;
  readonly countedAs: string;
  /** The call that handed the callback over, or null for an element. */
  readonly call: CallOps | null;
  /** The attribute an element handed the function over under. */
  readonly prop: string;
  /** The name the function was handed over as. */
  readonly written: string;
}

/** The naming a call's claim has no element for. */
const NO_ELEMENT = { prop: "", written: "" } as const;

/** The naming an element's claim has no call for. */
const NO_CALL = { count: 0, countedAs: "", call: null } as const;

/** Each name part; `countOnCollision` is added once every claim in the parent has its name. */
const NAME_PART: Record<SubUnitNamePart, (naming: ClaimNaming) => string> = {
  parent: (naming) => naming.parent,
  callee: (naming) => `.${naming.callee}`,
  countPerCallee: (naming) => `#${naming.count}`,
  countInParent: (naming) => `.${naming.countedAs}#${naming.countInParent}`,
  prop: (naming) => `.${naming.prop}`,
  written: (naming) => `.${naming.written}`,
  countOnCollision: () => "",
};

/** How each kind of metadata leaf reads the claim. */
const METADATA_LEAF: Record<
  ClaimMetadataLeaf["reads"],
  (leaf: ClaimMetadataLeaf, naming: ClaimNaming) => unknown
> = {
  callee: (_leaf, naming) => naming.callee,
  text: (leaf) => (leaf as TextLeaf).text,
  parent: (_leaf, naming) => naming.parent,
  count: (_leaf, naming) => naming.countInParent,
  argumentItems: (leaf, naming) =>
    naming.call === null
      ? null
      : argumentItems(naming.call, (leaf as ArgumentItemsLeaf).at),
};

/** The metadata the link declares, with each leaf read off the claim, in the order the pack wrote the keys. */
function metadataOf(
  declared: ClaimMetadata,
  naming: ClaimNaming,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(declared).map(([namespace, fields]) => [
      namespace,
      Object.fromEntries(
        Object.entries(fields).map(([field, leaf]) => [
          field,
          METADATA_LEAF[leaf.reads](leaf, naming),
        ]),
      ),
    ]),
  );
}

/**
 * The items of a list the call passes at `at`, each as written, so a
 * reader sees what the source lists. Anything else is its whole text in
 * a list of one, since a name for a list is what the call passes.
 */
function argumentItems(call: CallOps, at: number): readonly string[] | null {
  const value = call.valueAt(at);
  if (value === null) {
    return null;
  }
  return value.writtenItems?.() ?? [value.source?.() ?? ""];
}

/**
 * The adapter's own node for the callback a call writes in place, when
 * this chain matches the call. A bare call of a global is asked first,
 * the order the recognizer asks in.
 */
function claimedIn(
  claiming: {
    chain: Chain<MethodMeaning>;
    methods: MethodsLink<MethodMeaning>;
    modules: readonly string[];
  },
  call: CallOps,
  onlyWhereWritten: boolean,
): unknown {
  const matched =
    bareCall(claiming.chain, call, claiming.modules) ??
    claimMatched(
      claiming.chain,
      claiming.methods,
      call,
      claiming.modules,
      onlyWhereWritten,
    );
  const found =
    matched === null
      ? null
      : callbackIn(call, (matched.meaning as CallbackMethod).callback);
  if (found === null || formOf(found) !== "function") {
    return null;
  }
  return (found as Partial<AstCapableValueOps>).ast?.() ?? null;
}

/** One container a call reached, and what the call says about it. */
interface Reached {
  /** What the container is called, when the map's own key says. */
  readonly container: string | null;
  /** The entry, or null when the call reached a single container. */
  readonly entry: ValueOps | null;
  /** Whether the chain's containers link is what said. */
  readonly stated: boolean;
}

/** What one storage effect is built from, beyond the links themselves. */
interface Access {
  /** The object the call states its inputs as, when the chain says where. */
  readonly input: ValueOps | null;
  readonly kind: "read" | "write";
  readonly reached: Reached;
  readonly unsettled: UnsettledName;
}

function storageAccess(matched: Matched): Effect[] | null {
  const { subject, chain } = matched;
  const meaning = matched.meaning as StorageMethod;
  const unsettled = (chain.ending as StorageEnding).unsettledName;
  const kind = kindOf(meaning.kind, subject, unsettled);
  if (kind === "nothing") {
    return [];
  }
  const link: InputLink | null = linkIn(chain, "input");
  const input = link === null ? null : statedValue(subject, link.at);
  if (kind === null || (link !== null && input === null)) {
    return null;
  }
  const effects = reachedBy(chain, subject, unsettled).flatMap((reached) =>
    accessEffects(matched, { input, kind, reached, unsettled }),
  );
  return effects.length > 0 ? effects : null;
}

/** The store a call reached: the one the ending states, or the one the call's project says. */
function systemOf(system: StorageSystem, ops: CallOps): string {
  if (typeof system === "string") {
    return system;
  }
  const file = ops.file?.() ?? null;
  return (file === null ? null : system.byFile(file)) ?? system.otherwise;
}

/** The namespace and the container one access reached. */
interface Address {
  readonly scope: string;
  readonly container: string | null;
}

/**
 * Where one access landed. A container the chain reads as a qualified
 * name gives its own namespace, the way a table written in a statement
 * does, and a name that does not settle leaves the access with no
 * address at all.
 */
function addressOf(
  matched: Matched,
  access: Access,
  selector: readonly string[],
  settled: string | null,
): Address | null {
  const { subject, chain } = matched;
  const { reached, unsettled } = access;
  const scope =
    scopeOf(chain, subject, unsettled) ?? (chain.ending as StorageEnding).scope;
  if (reached.stated || settled !== null) {
    return { scope, container: settled };
  }
  const link: ContainerLink | null = linkIn(chain, "container");
  if (link === null || !("argument" in link) || link.qualified !== true) {
    return {
      scope,
      container: containerOf(chain, selector, subject, unsettled),
    };
  }
  const split = qualifiedTableAt(subject, link.argument, unsettled);
  if (split === null) {
    return null;
  }
  return {
    scope: split.qualifier[split.qualifier.length - 1] ?? scope,
    container: split.table,
  };
}

/**
 * The first table one of the picks gives, split from the namespaces
 * written in front of it. A pick whose name is not a table falls to the
 * next one, as a pick that reaches no name does.
 */
function qualifiedTableAt(
  subject: CallOps,
  says: ContainerArgument["argument"],
  unsettled: UnsettledName,
): QualifiedTable | null {
  for (const pick of inOrder(says)) {
    const [name] = namesAt(subject, pick, unsettled);
    const split = name === undefined ? null : splitQualifiedTable(name);
    if (split !== null) {
      return split;
    }
  }
  return null;
}

/**
 * The effect one access is, and one more for each access the call makes
 * through a relation of its container, on the same binding.
 */
function accessEffects(matched: Matched, access: Access): Effect[] {
  const settled = settledContainer(matched, access);
  const stated: StatedValues = {
    input: access.input,
    entry: access.reached.entry,
    kind: access.kind,
    container: settled,
    call: matched.subject,
  };
  const own = accessEffect(matched, access, stated);
  if (own === null) {
    return [];
  }
  const link: RelationsLink | null = linkIn(matched.chain, "relations");
  if (link === null) {
    return [own.effect];
  }
  const related = link.by({
    ...stated,
    input: statedValue(matched.subject, link.of) ?? NOTHING_STATED,
    container: own.container,
  });
  return [own.effect, ...related.map((one) => relatedEffect(own.effect, one))];
}

/** What a rule is handed, before the chain has found the value it reads. */
type StatedValues = Omit<StatedInputs, "input"> & { input: ValueOps | null };

/**
 * The container a link settles without reading the call's inputs: the
 * entry of a call that reaches several, or the member the call is made
 * on. Null otherwise, and the selector decides it once the rules have run.
 */
function settledContainer(matched: Matched, access: Access): string | null {
  if (access.reached.stated) {
    return access.reached.container;
  }
  const link: ContainerLink | null = linkIn(matched.chain, "container");
  return link !== null && "of" in link
    ? memberNamed(matched.subject, link)
    : null;
}

/** The name of the member the link's steps reach, spelled as the link says. */
function memberNamed(subject: CallOps, link: ContainerMember): string | null {
  const name = walk([subject], link.of)[0]?.method() ?? null;
  return name === null || name === ""
    ? null
    : SPELLED[link.naming ?? "asWritten"](name);
}

const SPELLED: Record<Naming, (name: string) => string> = {
  asWritten: (name) => name,
  upperFirst: (name) => name.slice(0, 1).toUpperCase() + name.slice(1),
};

type Interaction = Extract<Effect, { type: "interaction" }>;

/** An effect that records one storage access. */
type StorageAccessEffect = Interaction & {
  interaction: Extract<Interaction["interaction"], { class: "storage-access" }>;
};

/** One access through a relation, recorded the way the container's own access is. */
function relatedEffect(
  own: StorageAccessEffect,
  related: RelatedAccess,
): Effect {
  return {
    type: "interaction",
    binding: own.binding,
    callee: own.callee,
    interaction: {
      class: "storage-access",
      kind: related.kind,
      fields: [...related.fields],
      operation: related.operation ?? own.interaction.operation,
      ...(related.selector !== undefined && related.selector.length > 0
        ? { selector: [...related.selector] }
        : {}),
      relationPath: [...related.path],
      ...(related.relationKey === true ? { relationKey: true } : {}),
    },
  };
}

function accessEffect(
  matched: Matched,
  access: Access,
  stated: StatedValues,
): { effect: StorageAccessEffect; container: string | null } | null {
  const { ops, subject, method, chain, recognition } = matched;
  const meaning = matched.meaning as StorageMethod;
  const ending = chain.ending as StorageEnding;
  const { input, kind, unsettled } = access;
  const declared: SlotsLink | null = linkIn(chain, "slots");
  // A chain that declares its slots has no use for what its rules read.
  const recordsReads = ops.statesSlots !== undefined && declared === null;
  const selectorRead: ReadValues | null = recordsReads ? new Map() : null;
  const fieldsRead: ReadValues | null = recordsReads ? new Map() : null;
  const selector = namesFor(
    meaning.selector,
    subject,
    stated,
    unsettled,
    selectorRead,
  );
  const fields = namesFor(
    meaning.fields,
    subject,
    stated,
    unsettled,
    fieldsRead,
  );
  const address = addressOf(matched, access, selector, stated.container);
  if (address === null) {
    return null;
  }

  const effect: StorageAccessEffect = {
    type: "interaction",
    binding: storageBinding({
      recognition,
      storageSystem: systemOf(ending.system, ops),
      ...(ending.transport === undefined
        ? {}
        : { transport: ending.transport }),
      scope: address.scope,
      container: address.container,
      accessPath: accessPathOf(chain, subject, unsettled),
    }),
    callee: ops.calleeText(),
    interaction: {
      class: "storage-access",
      kind,
      fields,
      operation: namesAt(subject, meaning.operation, unsettled)[0] ?? method,
      ...(selector.length > 0 ? { selector } : {}),
    },
  };
  const slots =
    declared === null
      ? [
          ...slotsRead("selector", selector, selectorRead),
          ...slotsRead("field", fields, fieldsRead),
        ]
      : slotsHeard(ops, declared, input ?? subject.valueAt(0), {
          selector,
          fields,
          kind,
        });
  if (slots.length > 0) {
    ops.statesSlots?.(effect, slots);
  }
  return { effect, container: address.container };
}

/** The slots a chain declares, read off the call only when somebody listens. */
function slotsHeard(
  ops: CallOps,
  declared: SlotsLink,
  input: ValueOps | null,
  columns: SlotColumns,
): StatedSlot[] {
  if (ops.statesSlots === undefined) {
    return [];
  }
  return slotsDeclared(input, declared.says, columns);
}

/**
 * The values a pack's rule read, by the entry or property name it read
 * each one under. A column the rule reported is given every value it
 * read under that name, which is how a slot finds its value without the
 * pack saying anything more than the names.
 */
type ReadValues = Map<string, ValueOps[]>;

function slotsRead(
  slot: StatedSlot["slot"],
  names: readonly string[],
  read: ReadValues | null,
): StatedSlot[] {
  if (read === null) {
    return [];
  }
  return [...new Set(names)].flatMap((name) =>
    (read.get(name) ?? []).map((value) => ({ slot, name, value })),
  );
}

function noteRead(read: ReadValues, name: string, value: ValueOps): void {
  const already = read.get(name);
  if (already === undefined) {
    read.set(name, [value]);
    return;
  }
  if (!already.includes(value)) {
    already.push(value);
  }
}

/**
 * The same value, noting every entry and property a rule reads off it.
 * An optional member the value has is passed through, and one it lacks
 * stays missing, so a rule sees the same ops it would see unwatched.
 */
function recording(value: ValueOps, read: ReadValues): ValueOps {
  const watchedValue = (inside: ValueOps | null): ValueOps | null =>
    inside === null ? null : recording(inside, read);
  return {
    text: () => value.text(),
    name: (unsettled) => value.name(unsettled),
    flag: () => value.flag(),
    entries: (unsettled) =>
      value.entries(unsettled).map((entry) => {
        if (entry.key !== null) {
          noteRead(read, entry.key, entry.value);
        }
        return { key: entry.key, value: recording(entry.value, read) };
      }),
    items: () => value.items().map((item) => recording(item, read)),
    property: (name) => {
      const inside = value.property(name);
      if (inside === null) {
        return null;
      }
      noteRead(read, name, inside);
      return recording(inside, read);
    },
    asArg: () => value.asArg(),
    parts: () => value.parts(),
    holes: () => value.holes(),
    ...optionalMember(
      value,
      "names",
      (cap: number) => value.names?.(cap) ?? null,
    ),
    ...optionalMember(
      value,
      "interpolated",
      () => value.interpolated?.() ?? [],
    ),
    ...optionalMember(value, "evaluated", () => value.evaluated?.() ?? null),
    ...optionalMember(value, "object", () =>
      watchedValue(value.object?.() ?? null),
    ),
    ...optionalMember(value, "function", () =>
      watchedValue(value.function?.() ?? null),
    ),
    ...optionalMember(value, "source", () => value.source?.() ?? ""),
    ...optionalMember(value, "form", () => value.form?.() ?? "other"),
    ...optionalMember(value, "ownProperty", (name: string) => {
      const inside = value.ownProperty?.(name) ?? null;
      if (inside === null) {
        return null;
      }
      noteRead(read, name, inside);
      return recording(inside, read);
    }),
    ...optionalMember(
      value,
      "importedFrom",
      () => value.importedFrom?.() ?? null,
    ),
    ...optionalMember(value, "shape", () => value.shape?.() ?? null),
    ...optionalMember(
      value,
      "readsOff",
      (object: ValueOps) => value.readsOff?.(object) ?? [],
    ),
    ...optionalMember(value, "encoded", () => {
      const found = value.encoded?.() ?? null;
      return found === null
        ? null
        : { codec: found.codec, value: recording(found.value, read) };
    }),
  };
}

/** The optional members of `ValueOps`, which an adapter may leave out. */
type OptionalValueMember = {
  [K in keyof ValueOps]-?: undefined extends ValueOps[K] ? K : never;
}[keyof ValueOps];

/** `{ [member]: reads }` when the value has that member, and nothing when it does not. */
function optionalMember<K extends OptionalValueMember>(
  value: ValueOps,
  member: K,
  reads: NonNullable<ValueOps[K]>,
): Partial<Pick<ValueOps, K>> {
  return value[member] === undefined
    ? {}
    : ({ [member]: reads } as Partial<Pick<ValueOps, K>>);
}

/** A rule's inputs, noting what the rule reads when somebody listens. */
function watched(inputs: StatedInputs, read: ReadValues | null): StatedInputs {
  if (read === null) {
    return inputs;
  }
  return {
    ...inputs,
    input: recording(inputs.input, read),
    entry: inputs.entry === null ? null : recording(inputs.entry, read),
  };
}

/**
 * The containers the call reached. A call that states a map of them
 * reached one per entry, and every other call reached the single
 * container the container link picks out.
 */
function reachedBy(
  chain: Chain<MethodMeaning>,
  subject: CallOps,
  unsettled: UnsettledName,
): Reached[] {
  const link: ContainersLink | null = linkIn(chain, "containers");
  const alone: Reached[] = [{ container: null, entry: null, stated: false }];
  const stated = link === null ? null : statedValue(subject, link.in);
  if (link === null || stated === null) {
    return alone;
  }
  if (link.each === "name") {
    const named = stated.items().map((item) => ({
      container: item.name(unsettled),
      entry: null,
      stated: true,
    }));
    // A list this run cannot read is still a call against the store.
    // Dropping it would make a unit that reads look like one that does not.
    return named.length === 0 ? alone : named;
  }
  return stated.entries(unsettled).map((entry) => ({
    container: entry.key,
    entry: entry.value,
    stated: true,
  }));
}

/**
 * Whether the call reads or writes, or null when one of its arguments
 * says and what it said is not something this chain matches.
 */
function kindOf(
  kind: AccessKind,
  subject: CallOps,
  unsettled: UnsettledName,
): "read" | "write" | "nothing" | null {
  if (typeof kind === "string") {
    return kind;
  }
  const asked = kind as KindAsAsked;
  const [answer] = namesAt(subject, asked.asks, unsettled);
  const said = answer === undefined ? undefined : asked.means[answer];
  return said ?? asked.otherwise ?? null;
}

/** The container the selector belongs to, by the pack's own rule. */
function containerOf(
  chain: Chain<MethodMeaning>,
  selector: readonly string[],
  subject: CallOps,
  unsettled: UnsettledName,
): string | null {
  const link: ContainerLink | null = linkIn(chain, "container");
  if (link === null) {
    return selector[0] ?? null;
  }
  if ("from" in link) {
    return link.from(selector, subject);
  }
  if ("class" in link) {
    return classContainer(subject, link);
  }
  if ("of" in link) {
    return memberNamed(subject, link);
  }
  for (const pick of inOrder(link.argument)) {
    const [name] = namesAt(subject, pick, unsettled);
    if (name !== undefined) {
      return name;
    }
  }
  return null;
}

/** A pick written alone, or each pick of a list, in the order to try them. */
function inOrder<T extends object>(says: T | readonly T[]): readonly T[] {
  return Array.isArray(says) ? (says as readonly T[]) : [says as T];
}

/** Which way into the container the call took, when the chain says where. */
function accessPathOf(
  chain: Chain<MethodMeaning>,
  subject: CallOps,
  unsettled: UnsettledName,
): string | null {
  const link: AccessPathLink | null = linkIn(chain, "accessPath");
  return link === null
    ? null
    : (namesAt(subject, link.argument, unsettled)[0] ?? null);
}

/** Which namespace the call reached, when a scope link picks the argument. */
function scopeOf(
  chain: Chain<MethodMeaning>,
  subject: CallOps,
  unsettled: UnsettledName,
): string | null {
  const link: ScopeLink | null = linkIn(chain, "scope");
  return link === null
    ? null
    : (namesAt(subject, link.argument, unsettled)[0] ?? null);
}

/** The value the call states where a pick points, or null for none. */
export function statedValue(
  subject: CallOps,
  pick: OneArgument,
): ValueOps | null {
  for (const ops of callsReached(subject, pick)) {
    const stated = pickedIn(ops, pick, pick.at);
    const inside = stated === null ? null : propertyIn(stated, pick.property);
    if (inside !== null) {
      return inside;
    }
  }
  return null;
}

/**
 * What a call passed nowhere. A rule pointed at an argument the call
 * left out still runs, because only the pack knows what leaving it out
 * means: a Mongoose read with no projection reads every field there is.
 */
export const NOTHING_STATED: ValueOps = {
  text: () => null,
  name: () => null,
  asArg: () => null,
  flag: () => null,
  entries: () => [],
  items: () => [],
  property: () => null,
  parts: () => null,
  holes: () => [],
};

/** What the call reached, by the argument it picks or by the pack's rule. */
function namesFor(
  says: NamesStated | undefined,
  subject: CallOps,
  stated: StatedValues,
  unsettled: UnsettledName,
  read: ReadValues | null = null,
): string[] {
  if (says === undefined) {
    return [];
  }
  if (isPickList(says)) {
    return [
      ...new Set(
        says.flatMap((pick) =>
          namesFor(pick, subject, stated, unsettled, read),
        ),
      ),
    ];
  }
  if (Array.isArray(says)) {
    return [...(says as readonly string[])];
  }
  if (typeof says === "function") {
    const input = stated.input;
    return input === null ? [] : [...says(watched({ ...stated, input }, read))];
  }
  if ("fieldsRead" in says) {
    return fieldsReadOff(subject, says);
  }
  if ("conditions" in says) {
    return conditionsRead(subject, says, read);
  }
  if ("columns" in says) {
    return columnsWritten(subject, says);
  }
  if ("keysOf" in says) {
    return keysStated(subject, says, unsettled);
  }
  if ("keywordsOf" in says) {
    return keywordsPassed(subject, says, read);
  }
  if ("selectorParam" in says) {
    return [...(subject.parameterReadsAt?.(says.selectorParam) ?? [])];
  }
  const pointed = says as ArgumentPick | StatedRule;
  if (!("by" in pointed)) {
    return namesAt(subject, pointed, unsettled);
  }
  const input = statedValue(subject, pointed.of) ?? NOTHING_STATED;
  return [...pointed.by(watched({ ...stated, input }, read))];
}

/** The properties the picked conditions read off the value `off` points at, each once. */
function fieldsReadOff(subject: CallOps, pick: FieldsReadPick): string[] {
  const object = statedValue(subject, pick.off);
  if (object === null) {
    return [];
  }
  const read = conditionsAt(subject, pick.fieldsRead).flatMap(
    (condition) => condition.readsOff?.(object) ?? [],
  );
  return [...new Set(read)];
}

/** The values a pick reaches: the one argument, or every argument from its position in each call the steps reach. */
function conditionsAt(subject: CallOps, pick: ArgumentPick): ValueOps[] {
  if ("at" in pick) {
    const one = statedValue(subject, pick);
    return one === null ? [] : [one];
  }
  return callsReached(subject, pick).flatMap((ops) =>
    positions(ops, pick).flatMap((index) => {
      const value = ops.valueAt(index);
      const inside = value === null ? null : propertyIn(value, pick.property);
      return inside === null ? [] : [inside];
    }),
  );
}

/** The value itself, or the first of its properties it states. */
function propertyIn(
  value: ValueOps,
  properties: readonly string[] | undefined,
): ValueOps | null {
  if (properties === undefined) {
    return value;
  }
  for (const property of properties) {
    const inside = value.property(property);
    if (inside !== null) {
      return inside;
    }
  }
  return null;
}

/**
 * The keywords the reached calls pass, each once, in the order written.
 * When somebody listens, each keyword's value is noted under its name.
 */
function keywordsPassed(
  subject: CallOps,
  pick: KeywordsOfPick,
  read: ReadValues | null,
): string[] {
  return [
    ...new Set(
      callsReached(subject, pick.keywordsOf).flatMap((ops) =>
        keywordsNoted(ops, read),
      ),
    ),
  ];
}

/** The keywords one call passes, noting each one's value when somebody listens. */
function keywordsNoted(ops: CallOps, read: ReadValues | null): string[] {
  const names = ops.keywordNames?.() ?? [];
  if (read !== null) {
    for (const name of names) {
      const value = ops.keywordAt?.(name) ?? null;
      if (value !== null) {
        noteRead(read, name, value);
      }
    }
  }
  return [...names];
}

/**
 * The columns the reached calls pick rows by: each call's keywords and
 * the columns it pins to a value, then every column compared anywhere
 * in them, each once. When somebody listens, a keyword's value and a
 * pinned column's value are noted under its name.
 */
function conditionsRead(
  subject: CallOps,
  pick: ConditionsPick,
  read: ReadValues | null,
): string[] {
  const owner = classNamed(subject, pick.ofClass);
  const calls = callsReached(subject, pick.conditions);
  const names: string[] = [];
  for (const call of calls) {
    names.push(...keywordsNoted(call, read));
    const pinned =
      owner === null
        ? []
        : argumentValues(call).flatMap((value) =>
            pinnedColumns(value, owner, pick),
          );
    for (const one of pinned) {
      names.push(one.name);
      if (read !== null) {
        noteRead(read, one.name, one.value);
      }
    }
  }
  if (owner !== null) {
    for (const call of calls) {
      names.push(
        ...argumentValues(call).flatMap((value) =>
          comparedColumns(value, owner, pick),
        ),
      );
    }
  }
  return [...new Set(names)];
}

/** The value a call passes at each position, in order. */
function argumentValues(call: CallOps): ValueOps[] {
  const values: ValueOps[] = [];
  for (let at = 0; at < call.argumentCount(); at += 1) {
    const value = call.valueAt(at);
    if (value !== null) {
      values.push(value);
    }
  }
  return values;
}

/**
 * The columns of the class a condition pins to a value, each with that
 * value: a comparison of two operands under one of the equality
 * operators, where the left operand is tried first, inside any of the
 * `pinnedBy` calls.
 */
function pinnedColumns(
  condition: ValueOps,
  owner: string,
  pick: ConditionsPick,
): { name: string; value: ValueOps }[] {
  const call = condition.asCall?.() ?? null;
  if (call !== null) {
    return pick.pinnedBy.includes(operationOf(call))
      ? argumentValues(call).flatMap((inner) =>
          pinnedColumns(inner, owner, pick),
        )
      : [];
  }
  const [only, ...more] = condition.comparisons?.() ?? [];
  if (
    only === undefined ||
    more.length > 0 ||
    !pick.equality.includes(only.operator)
  ) {
    return [];
  }
  const left = columnOf(only.left, owner, pick.ofClass);
  if (left !== null) {
    return [{ name: left, value: only.right }];
  }
  const right = columnOf(only.right, owner, pick.ofClass);
  return right === null ? [] : [{ name: right, value: only.left }];
}

/** The columns of the class that are operands of a comparison in the condition, inside any of the `combinedBy` calls. */
function comparedColumns(
  condition: ValueOps,
  owner: string,
  pick: ConditionsPick,
): string[] {
  const call = condition.asCall?.() ?? null;
  if (call !== null) {
    return pick.combinedBy.includes(operationOf(call))
      ? argumentValues(call).flatMap((inner) =>
          comparedColumns(inner, owner, pick),
        )
      : [];
  }
  const rows = condition.comparisons?.() ?? [];
  const [first] = rows;
  const operands =
    first === undefined ? [] : [first.left, ...rows.map((row) => row.right)];
  return operands.flatMap((operand) => {
    const column = columnOf(operand, owner, pick.ofClass);
    return column === null ? [] : [column];
  });
}

/**
 * The column a value is, when the source writes it in place as a read
 * off the class: `id` for `User.id` when the class is `User`. A name
 * kept for a read elsewhere is not a column here.
 */
function columnOf(
  value: ValueOps,
  owner: string,
  pick: ClassPick,
): string | null {
  const read = readInPlace(value);
  return read !== null && read.object.className?.(pick.notFrom) === owner
    ? read.key
    : null;
}

/** The member read a value is written as, through the adapter's `memberRead` where it has one. */
function readInPlace(value: ValueOps): ValueRead | null {
  if (value.memberRead !== undefined) {
    return value.memberRead();
  }
  return value.form?.() === "name" ? null : (value.read?.() ?? null);
}

/**
 * The columns a query asks for, each once: narrowed by an option call
 * such as `load_only`, replaced by a call such as `with_entities`, or
 * listed directly in the starting call. When none narrows the columns and
 * the query asks for the model itself, `otherwise` applies (typically `["*"]`).
 */
function columnsWritten(subject: CallOps, pick: ColumnsPick): string[] {
  const owner = classNamed(subject, pick.ofClass);
  if (pick.narrowedBy !== undefined) {
    const narrowed = narrowedColumns(subject, pick, owner);
    if (narrowed !== null) {
      return narrowed;
    }
  }
  const replacements =
    pick.replacedBy === undefined
      ? []
      : inOrder(pick.replacedBy).flatMap((one) => callsReached(subject, one));
  const replaced = replacements[0] !== undefined;
  const targets =
    replacements[0] !== undefined
      ? argumentValues(replacements[0])
      : conditionsAt(subject, pick.columns);
  if (owner !== null) {
    const columns = targets.flatMap((value) => {
      const column = columnOf(value, owner, pick.ofClass);
      return column === null ? [] : [column];
    });
    if (columns.length > 0) {
      return [...new Set(columns)];
    }
  }
  if (pick.otherwise === undefined) {
    return [];
  }
  const asksWholeRow =
    targets.length === 0
      ? !replaced
      : targets.some(
          (value) =>
            (value.asCall?.() ?? null) === null &&
            (owner === null ||
              value.className?.(pick.ofClass.notFrom) === owner),
        );
  return asksWholeRow ? [...pick.otherwise] : [];
}

/**
 * Columns narrowed by an option call such as `.options(load_only(User.id))`,
 * or null when no matching narrowing call applies to this model. A narrowing
 * call chained on a relation loader (`joinedload(Order.items).load_only(...)`)
 * only counts when it names columns of `owner`.
 */
function narrowedColumns(
  subject: CallOps,
  pick: ColumnsPick,
  owner: string | null,
): string[] | null {
  const spec = pick.narrowedBy;
  if (spec === undefined) {
    return null;
  }
  let matched = false;
  const columns: string[] = [];
  for (const call of callsReached(subject, spec.in)) {
    for (const arg of argumentValues(call)) {
      const inner = arg.asCall?.() ?? null;
      if (inner === null || !spec.through.includes(operationOf(inner))) {
        continue;
      }
      const ownColumns = argumentValues(inner).flatMap((one) => {
        const col = owner === null ? null : columnOf(one, owner, pick.ofClass);
        if (col !== null) {
          return [col];
        }
        const literal = one.text();
        return literal === null ? [] : [literal];
      });
      // A bare narrowing call (`load_only(...)` or `orm.load_only(...)`) always
      // narrows this model; a chained one (`joinedload(...).load_only(...)`)
      // only narrows this model when its columns belong to `owner`.
      if (inner.receiver() === null) {
        matched = true;
        columns.push(...ownColumns);
      } else if (
        owner !== null &&
        argumentValues(inner).some(
          (one) => columnOf(one, owner, pick.ofClass) !== null,
        )
      ) {
        matched = true;
        columns.push(...ownColumns);
      }
    }
  }
  return matched ? [...new Set(columns)] : null;
}

/**
 * The class each call's picks found, by the pick's sources and then its
 * modules, so the container and the picks that read its columns ask
 * once. A container link is a copy of its pick, and the two share both.
 */
const classesFound = new WeakMap<
  CallOps,
  Map<ClassPick["class"], Map<readonly string[], FoundClass | null>>
>();

/** The class a pick found: the value it was read off, and the class's name. */
interface FoundClass {
  readonly value: ValueOps;
  readonly name: string;
}

/** The name of the first class a source of the pick reaches, in the order the pick lists them. */
function classNamed(subject: CallOps, pick: ClassPick): string | null {
  return classFound(subject, pick)?.name ?? null;
}

/** The container's name for the class the pick found, the first of its namings that gives one. */
function classContainer(subject: CallOps, link: ContainerClass): string | null {
  const found = classFound(subject, link);
  if (found === null) {
    return null;
  }
  return nameForClass(link.named ?? ["className"], {
    name: () => found.name,
    attribute: (attribute) =>
      found.value.classAttribute?.(attribute, link.notFrom) ?? null,
    inherits: (bases) =>
      found.value.classInherits?.(bases, link.notFrom) ?? false,
  });
}

function classFound(subject: CallOps, pick: ClassPick): FoundClass | null {
  let bySources = classesFound.get(subject);
  if (bySources === undefined) {
    bySources = new Map();
    classesFound.set(subject, bySources);
  }
  let byModules = bySources.get(pick.class);
  if (byModules === undefined) {
    byModules = new Map();
    bySources.set(pick.class, byModules);
  }
  const asked = byModules.get(pick.notFrom);
  if (asked !== undefined) {
    return asked;
  }
  const found = firstClassIn(subject, pick);
  byModules.set(pick.notFrom, found);
  return found;
}

function firstClassIn(subject: CallOps, pick: ClassPick): FoundClass | null {
  for (const source of inOrder(pick.class)) {
    for (const value of sourceValues(subject, source)) {
      const name = value.className?.(pick.notFrom) ?? null;
      if (name !== null) {
        return { value, name };
      }
    }
  }
  return null;
}

/** Each value one class source reaches, in the order its calls are reached. */
function sourceValues(subject: CallOps, source: ClassSource): ValueOps[] {
  return callsReached(subject, source).flatMap((ops) => {
    const value =
      "receiver" in source
        ? (ops.receiverValue?.() ?? null)
        : pickedIn(ops, source, source.at);
    const inside =
      value === null || "receiver" in source
        ? value
        : propertyIn(value, source.property);
    return inside === null ? [] : [inside];
  });
}

/** Whether a stated list is picks to read in order, rather than the names themselves. */
function isPickList(says: NamesStated): says is readonly NamePick[] {
  return (
    Array.isArray(says) && says.some((one: unknown) => typeof one !== "string")
  );
}

/**
 * The keys the picked object states, or every object in the picked
 * list, each once in the order first written. A call that states none
 * reads what the pick says it reads otherwise.
 */
function keysStated(
  subject: CallOps,
  pick: KeysOfPick,
  unsettled: UnsettledName,
): string[] {
  const value = statedValue(subject, pick.keysOf);
  const keys = new Set<string>();
  for (const object of value === null ? [] : objectsIn(value, pick.under)) {
    for (const entry of object.entries(unsettled)) {
      if (entry.key !== null) {
        keys.add(entry.key);
      }
    }
  }
  return keys.size > 0 ? [...keys] : [...(pick.otherwise ?? [])];
}

/**
 * The objects a keys pick reads: the value, or what it states under each
 * property `under` lists, with a list read as the objects in it.
 */
function objectsIn(
  value: ValueOps,
  under: readonly string[] | undefined,
): ValueOps[] {
  const read =
    under === undefined
      ? [value]
      : under.flatMap((name) => {
          const inside = value.property(name);
          return inside === null ? [] : [inside];
        });
  return read.flatMap((one) => {
    const items = one.items();
    return items.length > 0 ? [...items] : [one];
  });
}

/** The name each picked argument gives, dropping the ones nothing settles. */
function namesAt(
  subject: CallOps,
  pick: ArgumentPick | undefined,
  unsettled: UnsettledName,
): string[] {
  if (pick === undefined) {
    return [];
  }
  const names: string[] = [];
  for (const ops of callsReached(subject, pick)) {
    for (const index of positions(ops, pick)) {
      const name = nameOf(ops, pick, index, unsettled);
      if (name !== null) {
        names.push(name);
      }
    }
  }
  return names;
}

/**
 * The value a pick points at in one call: under its keyword when the call
 * passes one there, else at `index`, then down its path.
 */
export function pickedIn(
  ops: CallOps,
  pick: ArgumentPick,
  index: number,
): ValueOps | null {
  const keyword = "keyword" in pick ? pick.keyword : undefined;
  const passed =
    (keyword === undefined ? null : (ops.keywordAt?.(keyword) ?? null)) ??
    ops.valueAt(index);
  let at = passed;
  for (const key of ("path" in pick ? pick.path : undefined) ?? []) {
    at = at?.property(key) ?? null;
  }
  return at;
}

/** Whether a pick reads past the plain argument, so only the value ops can follow it. */
function readsPastArgument(pick: ArgumentPick): boolean {
  return (
    "at" in pick && (pick.keyword !== undefined || pick.path !== undefined)
  );
}

/** What one argument says: the argument itself, or a property inside it. */
function nameOf(
  ops: CallOps,
  pick: ArgumentPick,
  index: number,
  unsettled: UnsettledName,
): string | null {
  if (readsPastArgument(pick)) {
    const value = pickedIn(ops, pick, index);
    return value === null ? null : nameIn(value, pick.property, unsettled);
  }
  if (pick.property === undefined) {
    return ops.nameAt(index, unsettled);
  }
  for (const property of pick.property) {
    const name = ops.propertyAt(index, property, unsettled);
    if (name !== null) {
      return name;
    }
  }
  return null;
}

/** The name a value gives, or the first of its properties that gives one. */
function nameIn(
  value: ValueOps,
  properties: readonly string[] | undefined,
  unsettled: UnsettledName,
): string | null {
  if (properties === undefined) {
    return value.name(unsettled);
  }
  for (const property of properties) {
    const name = value.property(property)?.name(unsettled) ?? null;
    if (name !== null) {
      return name;
    }
  }
  return null;
}

/**
 * One effect per message the call sends.
 *
 * A library either takes the message as the call's input or takes a
 * collection of them under a property, and the ending says which. The
 * channel is read off each message, so a batch of sends to different
 * queues records one effect per queue.
 */
function messageSend(matched: Matched): Effect[] | null {
  const { ops, subject, chain, recognition } = matched;
  const ending = chain.ending as MessageSendEnding;
  const input = inputOf(matched, ending);
  if (input === null) {
    return null;
  }

  // A batch whose messages this run cannot read is still a send. Record
  // it once, with only the channel parts on the input, so a service that
  // sends never looks like one that sends nothing.
  const messages = messagesIn(input, ending.messages);
  const sent = messages.length === 0 ? [NOTHING_STATED] : messages;
  const effects: Effect[] = [];
  for (const message of sent) {
    const sending = { message, input, subject, ending };
    for (const channel of channelsOf(sending)) {
      effects.push({
        type: "interaction",
        binding: messageBusBinding({
          recognition,
          messageBus: ending.wire,
          channel,
        }),
        callee: ops.calleeText(),
        interaction: {
          class: "message-send",
          ...bodyOf(sending),
          ...routingKeyOf(sending),
        },
      });
    }
  }
  return effects;
}

/**
 * The value the call states its messages in. A call whose own arguments
 * are the message states no such value, so nothing is read off one.
 */
function inputOf(matched: Matched, ending: MessageSendEnding): ValueOps | null {
  const { input } = matched.meaning as MessageSendMethod;
  if (input === undefined) {
    return ending.messages.each === "theCall" ? NOTHING_STATED : null;
  }
  return statedValue(matched.subject, input);
}

/** One reading per way a library takes the messages a call sends. */
const MESSAGES_IN: Record<
  MessageLocation["each"],
  (input: ValueOps, location: MessageLocation) => readonly ValueOps[]
> = {
  theInput: (input) => [input],
  in: (input, location) =>
    input.property((location as ManyIn).property)?.items() ?? [],
  inTheInput: (input) => input.items(),
  theCall: (input) => [input],
};

/** Each message the call sends, however the library takes them. */
function messagesIn(
  input: ValueOps,
  location: MessageLocation,
): readonly ValueOps[] {
  return MESSAGES_IN[location.each](input, location);
}

/**
 * How many channels one message may go to. A part the source limits to
 * a few strings sends the message once per string, and two such parts
 * multiply. Past this many, the message is read as the one channel it
 * would be if no part had been spelled out string by string.
 */
const CHANNEL_CAP = 16;

/** One message, the call input it was sent with, and the call itself. */
interface Sending {
  readonly message: ValueOps;
  readonly input: ValueOps;
  readonly subject: CallOps;
  readonly ending: MessageSendEnding;
}

/**
 * Whether a written part is read as every string it can be, or as the
 * one name it states.
 */
type PartReading = "everyString" | "oneName";

function oneName(
  written: ValueOps,
  unsettled: UnsettledName,
): readonly string[] | null {
  const stated = written.name(unsettled);
  return stated === null || stated === "" ? null : [stated];
}

/**
 * `` `record.${op}` `` with `op` typed `"a" | "b"` is two strings, so
 * the send is two sends. A value that is only ever one string, or that
 * could be anything, is read as one name.
 */
function everyString(
  written: ValueOps,
  unsettled: UnsettledName,
): readonly string[] | null {
  const each = written.names?.(CHANNEL_CAP) ?? null;
  if (each === null || each.length < 2 || each.includes("")) {
    return oneName(written, unsettled);
  }
  return each;
}

/** Every channel one message goes to, one per string a part can be. */
function channelsOf(sending: Sending): readonly (string | null)[] {
  const each = channelsRead(sending, "everyString");
  return each.length > CHANNEL_CAP ? channelsRead(sending, "oneName") : each;
}

/**
 * The channels one message states, or a lone null when the source
 * leaves a part of it unsaid. A channel spelled by half of itself would
 * pair across wires, so a message missing a part records the send with
 * nothing claimed about where it went.
 */
function channelsRead(
  sending: Sending,
  read: PartReading,
): readonly (string | null)[] {
  const separator = sending.ending.channelSeparator ?? "#";
  let channels: readonly string[] | null = null;
  for (const part of sending.ending.channel) {
    const values = partValues(part, sending, read);
    if (values === null) {
      return [null];
    }
    channels =
      channels === null ? values : crossed(channels, values, separator);
  }
  return channels ?? [""];
}

/** Each head followed by each value. */
function crossed(
  heads: readonly string[],
  values: readonly string[],
  separator: string,
): readonly string[] {
  return heads.flatMap((head) =>
    values.map((value) => `${head}${separator}${value}`),
  );
}

/**
 * The strings one part of a channel can be, or null when it is unsaid.
 *
 * A part that is absent and a part that is written but unsettled mean
 * different things. When the part is absent the library fills it in,
 * and `whenAbsent` gives that value. When it is written but unsettled,
 * the code set it somewhere this run cannot read, and using the
 * library's default would put the send on a channel it never goes to.
 */
function partValues(
  part: ChannelPart,
  sending: Sending,
  read: PartReading,
): readonly string[] | null {
  const unsettled = part.unsettled ?? sending.ending.unsettledName;
  if ("argument" in part) {
    const stated = statedValue(sending.subject, part.argument);
    return stated === null ? null : READ_PART[read](stated, unsettled);
  }
  const holder = part.on === "theInput" ? sending.input : sending.message;
  const written = firstWritten(holder, part.property);
  if (written === null) {
    return part.whenAbsent === undefined ? null : [part.whenAbsent];
  }
  return READ_PART[read](written, unsettled);
}

const READ_PART: Record<
  PartReading,
  (written: ValueOps, unsettled: UnsettledName) => readonly string[] | null
> = {
  everyString,
  oneName,
};

/**
 * The first of these properties the message wrote. Trying them in order
 * means the pack decides which spelling wins when a message writes two
 * of them, whatever order the source wrote them in.
 */
function firstWritten(
  holder: ValueOps,
  properties: readonly string[],
): ValueOps | null {
  for (const property of properties) {
    const written = holder.property(property);
    if (written !== null) {
      return written;
    }
  }
  return null;
}

/**
 * The body a message states, in the form an effect records an argument,
 * so the field set a consumer reads pairs against it.
 */
function bodyOf(sending: Sending): { body?: EffectArg } {
  const stated = decodedArg(bodyWritten(sending));
  return stated === null ? {} : { body: stated };
}

/**
 * A value as an effect argument, read as what went into it when the
 * source encodes it. A consumer reads the fields of `JSON.stringify({...})`
 * back after `JSON.parse`, so the object is what pairs.
 */
function decodedArg(written: ValueOps | null): EffectArg | null {
  if (written === null) {
    return null;
  }
  return (written.encoded?.()?.value ?? written).asArg();
}

/** Where the body is: a property of the message, the message, or an argument of the call. */
function bodyWritten({ message, subject, ending }: Sending): ValueOps | null {
  const where = ending.body;
  if (where === undefined) {
    return null;
  }
  if (typeof where === "string") {
    return message.property(where);
  }
  return "argument" in where ? statedValue(subject, where.argument) : message;
}

/**
 * The routing key a send states, when it states one as a literal: on
 * the message, or as an argument of the call.
 */
function routingKeyOf({ message, subject, ending }: Sending): {
  routingKey?: string;
} {
  const where = ending.routingKey;
  if (where === undefined) {
    return {};
  }
  const written =
    typeof where === "string"
      ? message.property(where)
      : statedValue(subject, where);
  const stated = written?.text() ?? null;
  return stated === null || stated === "" ? {} : { routingKey: stated };
}

/**
 * One effect for the unit a call invokes.
 *
 * A call reaches one callee however much it hands over, so this yields
 * a single effect and reads the name off the call's own request object.
 * A call whose request this run cannot read does not match. A call that
 * states a name nothing settles is recorded with no name, so a service
 * that invokes never looks like one that invokes nothing.
 */
function unitInvoke(matched: Matched): Effect[] | null {
  const { ops, subject, chain, recognition } = matched;
  const ending = chain.ending as UnitInvokeEnding;
  const input = statedValue(
    subject,
    (matched.meaning as UnitInvokeMethod).input,
  );
  if (input === null) {
    return null;
  }
  return [
    {
      type: "interaction",
      binding: unitInvocationBinding({
        recognition,
        deploymentTarget: ending.platform,
        instanceName: invokedUnitIn(input, ending),
      }),
      callee: ops.calleeText(),
      interaction: {
        class: "unit-invoke",
        ...payloadOf(input, ending),
      },
    },
  ];
}

/** The unit a call states, reduced from whatever id it was written as. */
function invokedUnitIn(
  input: ValueOps,
  ending: UnitInvokeEnding,
): string | null {
  for (const property of ending.named) {
    const stated = input.property(property)?.name(ending.unsettledName) ?? null;
    if (stated !== null && stated !== "") {
      return resourceNameIn(stated);
    }
  }
  return null;
}

/** The payload a call hands over, in the form an effect records an argument. */
function payloadOf(
  input: ValueOps,
  ending: UnitInvokeEnding,
): { payload?: EffectArg } {
  if (ending.payload === undefined) {
    return {};
  }
  const stated = decodedArg(input.property(ending.payload));
  return stated === null ? {} : { payload: stated };
}

/**
 * Every table the statement touches, as one effect each.
 *
 * The kind, the fields and the selector come from the parse, so the
 * method table is read only to find where the call put the statement.
 * A statement the parser cannot read yields nothing, and the call goes
 * unrecorded. A table suss can't read the name of is an effect too.
 */
function sqlAccess(matched: Matched): Effect[] | null {
  const { ops, subject, method, chain, recognition } = matched;
  const ending = chain.ending as SqlEnding;
  const stated = statementIn(subject, (matched.meaning as SqlMethod).statement);
  if (stated === null) {
    return null;
  }
  const statement = sqlFromParts(
    stated.parts,
    namesInHoles(chain, stated.value),
    settledHoles(stated),
  );
  const accesses = readSqlAccess(statement, {
    dialect: systemOf(ending.dialect, ops),
    placeholders: ops.statesSlots !== undefined,
  });
  if (accesses.length === 0) {
    return null;
  }
  const member: ContainerLink | null = linkIn(chain, "container");
  if (member !== null && "of" in member) {
    return [databaseAccess(matched, accesses, memberNamed(subject, member))];
  }
  const values = placeholderValues(
    stated,
    subject,
    (matched.meaning as SqlMethod).parameters,
  );
  const system = systemOf(ending.system, ops);
  const scope = scopeOf(chain, subject, "nothing") ?? ending.scope;
  return accesses.map((access) => {
    const effect: Effect = {
      type: "interaction",
      binding: storageBinding({
        recognition,
        storageSystem: system,
        ...(ending.transport === undefined
          ? {}
          : { transport: ending.transport }),
        // A statement that qualifies its table says which namespace
        // the access is in. The call's own scope, then the pack's, are
        // the fallbacks for a statement that leaves it out.
        scope: access.qualifier[access.qualifier.length - 1] ?? scope,
        container: access.table,
      }),
      callee: ops.calleeText(),
      interaction: {
        class: "storage-access",
        kind: access.kind,
        fields: access.fields,
        operation: method,
        ...(access.selector.length > 0 ? { selector: access.selector } : {}),
      },
    };
    const slots = (access.placeholders ?? []).flatMap((one) => {
      const value = placeholderValue(values, one.placeholder);
      return value === null
        ? []
        : [{ slot: SLOT_OF[one.clause], name: one.field, value }];
    });
    if (slots.length > 0) {
      ops.statesSlots?.(effect, slots);
    }
    return effect;
  });
}

/**
 * One access on the database a statement runs against, for a store
 * whose contract declares the database and not its tables: a write when
 * the statement writes any table, else a read, with no fields and no
 * selector, since the tables are not what the access is on.
 */
function databaseAccess(
  matched: Matched,
  accesses: readonly { readonly kind: "read" | "write" }[],
  container: string | null,
): Effect {
  const { ops, subject, method, chain, recognition } = matched;
  const ending = chain.ending as SqlEnding;
  return {
    type: "interaction",
    binding: storageBinding({
      recognition,
      storageSystem: systemOf(ending.system, ops),
      ...(ending.transport === undefined
        ? {}
        : { transport: ending.transport }),
      scope: scopeOf(chain, subject, "nothing") ?? ending.scope,
      container,
    }),
    callee: ops.calleeText(),
    interaction: {
      class: "storage-access",
      kind: accesses.some((access) => access.kind === "write")
        ? "write"
        : "read",
      fields: [],
      operation: method,
    },
  };
}

const SLOT_OF: Record<SqlPlaceholder["clause"], StatedSlot["slot"]> = {
  fields: "field",
  selector: "selector",
};

/**
 * The value the call passes for each placeholder. A template's holes are
 * numbered in order, unless its text writes placeholders of its own, as
 * `` `SELECT id FROM ${USERS} WHERE id = $1` `` does. Those, and every
 * placeholder in plain text, take their values from where the method
 * says the call puts them.
 */
function placeholderValues(
  stated: Statement,
  subject: CallOps,
  says: SqlMethod["parameters"],
): PlaceholderValues {
  const writesItsOwn = stated.parts.some((part) => /\$\d/.test(part));
  if (stated.parts.length > 1 && !writesItsOwn) {
    return { numbered: stated.value.interpolated?.() ?? [], named: null };
  }
  const picks = says === undefined ? [] : inOrder(says);
  const given = picks
    .map((pick) => parametersAt(subject, pick))
    .find((value): value is ValueOps => value !== null);
  return given === undefined
    ? { numbered: [], named: null }
    : { numbered: given.items(), named: given };
}

/** The value one parameter pick reaches: an argument, or the keywords of the first reached call that passes any. */
function parametersAt(subject: CallOps, pick: ParameterPick): ValueOps | null {
  if (!("keywords" in pick)) {
    return statedValue(subject, pick);
  }
  for (const ops of walk([subject], pick.of ?? [])) {
    const names = ops.keywordNames?.() ?? [];
    if (names.length > 0) {
      return keywordsAsObject(ops, names);
    }
  }
  return null;
}

/** A call's keywords, read as an object whose properties are the keywords, as a `:name` placeholder reads it. */
function keywordsAsObject(ops: CallOps, names: readonly string[]): ValueOps {
  return {
    ...NOTHING_STATED,
    property: (name) =>
      names.includes(name) ? (ops.keywordAt?.(name) ?? null) : null,
  };
}

/** The values a statement's `$n` placeholders take, and the object its `:name` ones read. */
interface PlaceholderValues {
  numbered: readonly ValueOps[];
  named: ValueOps | null;
}

function placeholderValue(
  values: PlaceholderValues,
  placeholder: number | string,
): ValueOps | null {
  if (typeof placeholder === "number") {
    return values.numbered[placeholder - 1] ?? null;
  }
  return values.named?.property(placeholder) ?? null;
}

/** The statement one of a method's picks reaches, in the pieces it was written in. */
interface Statement {
  readonly value: ValueOps;
  readonly parts: readonly string[];
}

/**
 * The first of a method's picks that reaches text. A pick that lands on
 * something with no text means the call was written the other way, so
 * the next pick is tried.
 */
function statementIn(
  subject: CallOps,
  says: SqlMethod["statement"],
): Statement | null {
  for (const pick of inOrder(says)) {
    const value = statedValue(subject, pick);
    const parts = value?.parts() ?? null;
    if (value !== null && parts !== null) {
      return { value, parts };
    }
  }
  return null;
}

/**
 * What the source itself settled each hole to, or where to look its name
 * up, such as `{table}`. `@suss/sql` uses it only where the statement
 * writes the hole as a name. An evaluated statement has fewer holes than
 * the source writes, so nothing says which of them is which.
 */
function settledHoles({ value, parts }: Statement): (string | null)[] {
  const holes = value.interpolated?.() ?? [];
  return holes.length === parts.length - 1
    ? holes.map((hole) => hole.name("reference"))
    : [];
}

/**
 * The table name each hole in the statement gives, in source order. A
 * chain without an interpolates link leaves every hole as a parameter,
 * the same as any interpolated value.
 */
function namesInHoles(
  chain: Chain<MethodMeaning>,
  stated: ValueOps,
): (string | null)[] {
  const link: InterpolatesLink | null = linkIn(chain, "interpolates");
  if (link === null) {
    return [];
  }
  return stated.holes().map((hole) => nameInHole(hole, link));
}

/** The name one hole gives, or null for a hole the pack does not read. */
function nameInHole(
  hole: CallOps | null,
  link: InterpolatesLink,
): string | null {
  if (hole === null || (link.from !== undefined && !hole.isFrom(link.from))) {
    return null;
  }
  return namesAt(hole, link.named, "nothing")[0] ?? null;
}
