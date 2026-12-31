/**
 * Turns a request chain into the hook an adapter's client walk calls on
 * every call it visits.
 *
 * The hook asks its questions in the order of their cost. A method call
 * is looked up in the methods table before anything asks where its
 * receiver came from, and a bare call by the name it is written with, or
 * the export its own import statement binds, before anything asks where
 * its callee came from. Most calls in a body are neither, so they cost a
 * lookup. Where the receiver came from is asked of what its own import
 * statement and the value it was written as say first, and of the rules
 * only for a receiver those leave open. DESIGN.md describes the reading.
 */

import { hasNameHole } from "@suss/behavioral-ir";
import {
  failureDeliveryWhenSet,
  redirectDeliveryWhenSet,
} from "@suss/extractor";
import {
  ABSENT_FIELD,
  statedRequestPath,
  textsWithFallback,
  UNREAD_FIELD,
} from "@suss/values";

import {
  callsReached,
  NOTHING_STATED,
  pickedIn,
  statedValue,
} from "./compile.js";
import { linkIn } from "./compileReads.js";
import {
  hostBase,
  NOWHERE,
  requestTargetPath,
  urlOrHostFirst,
  urlReadingOf,
} from "./httpRequestsHost.js";
import { modulesOf, opsIn } from "./ops.js";
import {
  alternativeClaims,
  lacking,
  type Reading,
} from "./requestAlternatives.js";

import type {
  ArgumentPlace,
  ClientResponse,
  FieldReading,
  RequestClaim,
  RequestPartRead,
  RequestRead,
  RequestRecognizer,
  StatedRequest,
  UrlTarget,
} from "@suss/extractor";
import type {
  BaseJoin,
  BaseUrlLink,
  CallsLink,
  Chain,
  HttpRequestEnding,
  MethodMeaning,
  MethodsLink,
  OneArgument,
  RequestEnd,
  RequestMethod,
  RequestPart,
  SentAsNamed,
  SentFromArgument,
  StartLink,
} from "./chain.js";
import type { UrlReading } from "./httpRequestsHost.js";
import type { CallOps, ReceiverOrigin, ValueOps } from "./ops.js";

/** A request chain's links, picked out once when it compiles. */
interface Requesting {
  readonly client: ReceiverOrigin;
  /** The modules the client comes from, which a bare call's import is read against. */
  readonly modules: readonly string[];
  readonly table: Readonly<Record<string, RequestMethod>>;
  readonly calls: RequestMethod | null;
  /** The table entry a call of the client itself reads as, when one has the same meaning. */
  readonly callsEntry: string | null;
  readonly base: BaseUrlLink | null;
  readonly response: ClientResponse;
  /** The later calls that send a request an entry built, by the method of that call. */
  readonly ends: ReadonlyMap<string, readonly RequestEnd[]>;
}

/** What the table says one call sends, and the entry that says it. */
interface Matched {
  readonly meaning: RequestMethod;
  readonly entry: string | null;
}

/** A request chain, as the hook an adapter's client walk dispatches to. */
export function compileRequests(
  chain: Chain<MethodMeaning>,
): RequestRecognizer {
  const requesting = requestingOf(chain);
  const hook = (_call: unknown, ctx: unknown): RequestClaim[] | null => {
    const ops = opsIn(ctx);
    return ops === null ? null : requestsAt(requesting, ops);
  };
  const defaultBase = requesting.base?.defaults;
  const baseReset = requesting.base?.resetBy;
  const entries = Object.keys(requesting.table);
  return Object.assign(hook, {
    response: requesting.response,
    entries: [
      ...entries,
      ...[...requesting.ends.keys()].filter((end) => !entries.includes(end)),
    ],
    ...(defaultBase === undefined ? {} : { defaultBase }),
    ...(baseReset === undefined ? {} : { baseReset }),
    ...(anyLeavesArgumentsAlone(requesting)
      ? {
          leavesArgumentsAlone: (_call: unknown, ctx: unknown): boolean => {
            const ops = opsIn(ctx);
            const matched = ops === null ? null : meaningAt(requesting, ops);
            return matched?.meaning.leavesArgumentsAlone === true;
          },
        }
      : {}),
  });
}

/**
 * Every method whose calls one of `hooks` reads. A hook looks a call's
 * method up before it asks where the receiver came from, so an adapter
 * that asks about a file's receivers together leaves out all others.
 */
export function methodsReadBy(
  hooks: readonly RequestRecognizer[],
): ReadonlySet<string> {
  return new Set(hooks.flatMap((hook) => hook.entries));
}

/**
 * Whether one of `hooks` says the call leaves its arguments alone. Only
 * a hook whose table lists `method` is asked, or every hook for a call
 * with no receiver, and the ops are built only when one is asked.
 */
export function leftAloneBy(
  hooks: readonly RequestRecognizer[],
  call: unknown,
  method: string | null,
  opsOf: () => CallOps | null,
): boolean {
  const asked = hooks.filter(
    (hook) =>
      hook.leavesArgumentsAlone !== undefined &&
      (method === null || hook.entries.includes(method)),
  );
  const ops = asked.length === 0 ? null : opsOf();
  return (
    ops !== null &&
    asked.some((hook) => hook.leavesArgumentsAlone?.(call, { ops }) === true)
  );
}

function anyLeavesArgumentsAlone(requesting: Requesting): boolean {
  return [...Object.values(requesting.table), requesting.calls].some(
    (meaning) => meaning?.leavesArgumentsAlone === true,
  );
}

function requestingOf(chain: Chain<MethodMeaning>): Requesting {
  const start = linkIn<StartLink>(chain.links, "start");
  if (start === null) {
    throw new Error("a request chain needs the client its calls are made on");
  }
  const methods = linkIn<MethodsLink<RequestMethod>>(chain.links, "methods");
  const calls = linkIn<CallsLink<RequestMethod>>(chain.links, "calls");
  const table = methods?.table ?? {};
  const meaning = calls?.meaning ?? null;
  return {
    client: start.at.origin,
    modules: modulesOf(start.at.origin),
    table,
    calls: meaning,
    callsEntry:
      Object.keys(table).find((entry) => table[entry] === meaning) ?? null,
    base: linkIn<BaseUrlLink>(chain.links, "baseUrl"),
    response: (chain.ending as HttpRequestEnding).response,
    ends: endsIn(table),
  };
}

/** Each distinct later call the entries say sends their request, by that call's method. */
function endsIn(
  table: Readonly<Record<string, RequestMethod>>,
): Map<string, RequestEnd[]> {
  const ends = new Map<string, RequestEnd[]>();
  for (const meaning of Object.values(table)) {
    const end = endOf(meaning);
    if (end === undefined) {
      continue;
    }
    const known = ends.get(endMethod(end)) ?? [];
    if (!known.some((one) => sameEnd(one, end))) {
      ends.set(endMethod(end), [...known, end]);
    }
  }
  return ends;
}

/** The later call that sends the request an entry builds, or undefined for an entry whose call sends it. */
function endOf(meaning: RequestMethod): RequestEnd | undefined {
  return "url" in meaning ? meaning.sentBy : undefined;
}

function endMethod(end: RequestEnd): string {
  return "chained" in end ? end.chained : end.passedTo;
}

function sameEnd(one: RequestEnd, other: RequestEnd): boolean {
  if ("chained" in one) {
    return "chained" in other && other.chained === one.chained;
  }
  return (
    "passedTo" in other &&
    other.passedTo === one.passedTo &&
    other.at === one.at
  );
}

/**
 * The requests the call makes: the ones it sends that earlier calls
 * built, and else the one its table entry reads, unless a later call
 * sends that one.
 */
function requestsAt(
  requesting: Requesting,
  ops: CallOps,
): RequestClaim[] | null {
  const sent = sentHere(requesting, ops);
  if (sent.length > 0) {
    return sent;
  }
  const matched = meaningAt(requesting, ops);
  if (matched === null || endOf(matched.meaning) !== undefined) {
    return null;
  }
  return withParts(claimsAt(requesting, matched, ops), matched, ops, null);
}

/** What the table says the call sends, once the client is known to have made it, or null. */
function meaningAt(requesting: Requesting, ops: CallOps): Matched | null {
  const method = ops.method();
  if (method === null) {
    return bareMeaning(requesting, ops);
  }
  const meaning = listedIn(requesting.table, method);
  return meaning !== null &&
    receiverFrom(requesting.client, partsMadeOn(meaning, ops))
    ? { meaning, entry: method }
    : null;
}

/**
 * The call whose receiver the request is made on: the first of the calls
 * that set parts before this one, as `SetBody(b)` in
 * `client.R().SetBody(b).Post(url)`, or else the call itself.
 */
function partsMadeOn(meaning: RequestMethod, ops: CallOps): CallOps {
  const named = partsNamed(meaning);
  return named === null ? ops : (partCallsBefore(named, ops).at(-1) ?? ops);
}

/** The parts table an entry declares, or null for none. */
function partsNamed(
  meaning: RequestMethod,
): Readonly<Record<string, RequestPart>> | null {
  return "url" in meaning && meaning.parts !== undefined ? meaning.parts : null;
}

/** The calls that set a part, up the receivers from this call to the first that sets none, nearest first. */
function partCallsBefore(
  named: Readonly<Record<string, RequestPart>>,
  ops: CallOps,
): CallOps[] {
  const found: CallOps[] = [];
  const passed = new Set<unknown>([ops.site?.() ?? ops]);
  for (let at = ops.receiver(); at !== null; at = at.receiver()) {
    const site = at.site?.() ?? at;
    if (passed.has(site) || partNamed(named, at.method()) === null) {
      break;
    }
    passed.add(site);
    found.push(at);
  }
  return found;
}

/** The part a call to the method sets, or null for a method the table doesn't list. */
function partNamed(
  named: Readonly<Record<string, RequestPart>>,
  method: string | null,
): RequestPart | null {
  return method !== null && Object.hasOwn(named, method)
    ? (named[method] ?? null)
    : null;
}

/**
 * The requests the call sends that earlier calls built, when it is a
 * call an entry says sends its request: one per request call the walk
 * back from it reaches.
 */
function sentHere(requesting: Requesting, ops: CallOps): RequestClaim[] {
  if (requesting.ends.size === 0) {
    return [];
  }
  const ends = requesting.ends.get(ops.method() ?? ops.calleeText()) ?? [];
  return ends.flatMap((end) => {
    const found = joinedByCall(builtFor(requesting, end, ops));
    if (found.length === 0) {
      return builtElsewhere(requesting, end, ops);
    }
    return found.flatMap(({ built, matched, between }) =>
      withParts(claimsAt(requesting, matched, built), matched, built, between),
    );
  });
}

/**
 * The request a call to a passed end sends when the walk reached no call
 * that built it, as `client.Do(req)` does with a `req` the function was
 * given: one with its method and URL unread, so the function is still a
 * client. Only an end called on the client says so, since a `send` on
 * anything else is no request.
 */
function builtElsewhere(
  requesting: Requesting,
  end: RequestEnd,
  ops: CallOps,
): RequestClaim[] {
  if ("chained" in end) {
    return [];
  }
  const onClient =
    ops.method() === null
      ? calleeFrom(requesting.client, ops)
      : receiverFrom(requesting.client, ops);
  if (!onClient) {
    return [];
  }
  const passed = { at: end.at };
  return [
    {
      method: null,
      path: null,
      host: undefined,
      read: {
        entry: null,
        url: passed,
        method: { at: passed },
        sentLater: true,
      },
    },
  ];
}

/**
 * One entry per call that built a request, with every call passed on
 * each way back to it from the end, once each. A request kept in a name
 * that one branch adds a query to is still one request.
 */
function joinedByCall(found: readonly Built[]): Built[] {
  const byCall = new Map<unknown, Built>();
  for (const one of found) {
    const key = one.built.site?.() ?? one.built;
    const known = byCall.get(key);
    byCall.set(
      key,
      known === undefined
        ? one
        : {
            ...known,
            between: [
              ...known.between,
              ...one.between.filter(
                (call) => !known.between.some((had) => sameSite(had, call)),
              ),
            ],
          },
    );
  }
  return [...byCall.values()];
}

function sameSite(one: CallOps, other: CallOps): boolean {
  return (one.site?.() ?? one) === (other.site?.() ?? other);
}

/** A call that built a request a later call sends, and the calls made on the request between the two. */
interface Built {
  readonly built: CallOps;
  readonly matched: Matched;
  /** In source order. */
  readonly between: readonly CallOps[];
}

/**
 * The calls that built the request the end sends: up the receivers from
 * a chained end, or from the call an argument was made by up its own
 * receivers, to a call whose entry says this end sends it.
 */
function builtFor(
  requesting: Requesting,
  end: RequestEnd,
  ops: CallOps,
): Built[] {
  if ("chained" in end) {
    const passed = new Set<unknown>([ops.site?.() ?? ops]);
    return receiversOf(ops).flatMap((receiver) =>
      builtUp(requesting, end, receiver, [], passed),
    );
  }
  const passed = madeBy(ops.valueAt(end.at), undefined, () =>
    ops.argument(end.at),
  );
  return passed === null ? [] : builtUp(requesting, end, passed, [], new Set());
}

/**
 * How many calls the walk back from an end passes before it gives up. A
 * request builder takes a header, a query and a body each in a call of
 * its own, so a chain of ten or more is ordinary.
 */
const MAX_CALLS_BETWEEN = 24;

/**
 * The request calls up the receivers from `at` whose entry says `end`
 * sends their request. A receiver kept in a name assigned more than
 * once is followed through each call it was written as, and a call the
 * walk has passed ends that way back, as `req = req.query(q)` does.
 */
function builtUp(
  requesting: Requesting,
  end: RequestEnd,
  at: CallOps,
  between: readonly CallOps[],
  passed: Set<unknown>,
): Built[] {
  const site = at.site?.() ?? at;
  if (passed.has(site) || between.length > MAX_CALLS_BETWEEN) {
    return [];
  }
  const matched = meaningAt(requesting, at);
  if (matched !== null) {
    const own = endOf(matched.meaning);
    return own !== undefined && sameEnd(own, end)
      ? [{ built: at, matched, between }]
      : [];
  }
  passed.add(site);
  return receiversOf(at).flatMap((receiver) =>
    builtUp(requesting, end, receiver, [at, ...between], passed),
  );
}

/** The call the receiver is, or each call a receiver kept in a name assigned more than once was written as. */
function receiversOf(ops: CallOps): readonly CallOps[] {
  const receiver = ops.receiver();
  return receiver === null ? (ops.receiverCalls?.() ?? []) : [receiver];
}

/**
 * The claims with the parts the entry says to read: calls that set one
 * before the request call, its own body argument, and calls that set one
 * after it, which are the calls between it and the later call that sends
 * it, or else the calls chained on it. A claim made where a later call
 * sends the request says so.
 */
function withParts(
  claims: readonly RequestClaim[],
  { meaning }: Matched,
  ops: CallOps,
  between: readonly CallOps[] | null,
): RequestClaim[] {
  const parts = "url" in meaning ? partsOf(meaning, ops, between) : [];
  const sentLater = between !== null;
  if (parts.length === 0 && !sentLater) {
    return [...claims];
  }
  return claims.map((claim) => ({
    ...claim,
    read: {
      ...claim.read,
      ...(sentLater ? { sentLater: true as const } : {}),
      ...(parts.length === 0 ? {} : { parts }),
    },
  }));
}

function partsOf(
  meaning: SentAsNamed | SentFromArgument,
  ops: CallOps,
  between: readonly CallOps[] | null,
): RequestPartRead[] {
  const named = meaning.parts ?? null;
  const setBy = (calls: readonly CallOps[]): RequestPartRead[] =>
    named === null
      ? []
      : calls.flatMap((call) => {
          const method = call.method();
          const part = partNamed(named, method);
          return part === null ? [] : [partRead(part, method, call.valueAt(0))];
        });
  const before = named === null ? [] : partCallsBefore(named, ops).reverse();
  const after =
    between ??
    (named === null
      ? []
      : callsReached(ops, { of: [{ to: "chained", every: true }] }));
  const passed =
    meaning.body === undefined ? null : statedValue(ops, meaning.body);
  const body = passed === null ? [] : [partRead("body", null, passed)];
  return [...setBy(before), ...body, ...setBy(after)];
}

/** A part and the value stated for it, a body through the encoder it was handed to. */
function partRead(
  part: RequestPart,
  setBy: string | null,
  value: ValueOps | null,
): RequestPartRead {
  const encoded = part === "body" ? (value?.encoded?.() ?? null) : null;
  return encoded === null
    ? { part, setBy, value }
    : { part, setBy, value: encoded.value, encoding: encoded.codec };
}

/**
 * A call with no receiver: one of the client's functions, imported by
 * name, or the client called as a function. A callee the table does not
 * list as written or as imported is asked about only when the chain says
 * what a call of the client itself sends.
 */
function bareMeaning(requesting: Requesting, ops: CallOps): Matched | null {
  const written = ops.calleeImport?.(requesting.modules) ?? ops.calleeText();
  if (
    listedIn(requesting.table, written) !== null &&
    calleeFrom(requesting.client, ops)
  ) {
    const exported =
      ops.calleeImportedAs?.(requesting.modules) ?? ops.calleeText();
    const listed = listedIn(requesting.table, exported);
    return listed === null
      ? callsMatched(requesting)
      : { meaning: listed, entry: exported };
  }
  return requesting.calls !== null && callsClient(requesting.client, ops)
    ? callsMatched(requesting)
    : null;
}

/** What a call of the client itself sends, or null for a chain that says nothing about one. */
function callsMatched(requesting: Requesting): Matched | null {
  return requesting.calls === null
    ? null
    : { meaning: requesting.calls, entry: requesting.callsEntry };
}

/** Whether the callee came from the client, or was written as a call that did, as `api` after `api = axios.create()`. */
function callsClient(client: ReceiverOrigin, ops: CallOps): boolean {
  return calleeFrom(client, ops) || ops.callee()?.isFrom(client) === true;
}

/**
 * Whether the receiver came from the client. Each origin is asked what
 * the receiver's import statement and written value say before any is
 * asked of the rules, since those settle most receivers, and the first
 * one that says yes stops the rest. An adapter that finds client calls
 * of its own asks this too, so both find the same receivers.
 */
export function receiverFrom(client: ReceiverOrigin, ops: CallOps): boolean {
  return settledFirst(
    client,
    (origin) => receiverSettled(origin, ops),
    (origin) => ops.receiverIsFrom(origin),
  );
}

/**
 * Whether a call with no receiver goes to the client, asked of the
 * callee the way `receiverFrom` asks of a receiver. A request walk asks
 * this of every such call in a file, and nearly every callee is settled
 * by its own import statement.
 */
function calleeFrom(client: ReceiverOrigin, ops: CallOps): boolean {
  return settledFirst(
    client,
    (origin) =>
      origin.origin === "imported"
        ? ops.calleeSettledFrom?.(origin)
        : undefined,
    (origin) => ops.isFrom(origin),
  );
}

/** Whether one of the client's origins says yes, the open ones asked of the rules only after every origin's statements are read. */
function settledFirst(
  client: ReceiverOrigin,
  settled: (origin: ReceiverOrigin) => boolean | undefined,
  asked: (origin: ReceiverOrigin) => boolean,
): boolean {
  const open: ReceiverOrigin[] = [];
  for (const origin of originsOf(client)) {
    const said = settled(origin);
    if (said === true) {
      return true;
    }
    if (said === undefined) {
      open.push(origin);
    }
  }
  return open.some(asked);
}

/** The origins a client lists, with an `anyOf` inside another read as its own origins. */
function originsOf(client: ReceiverOrigin): readonly ReceiverOrigin[] {
  return client.origin === "anyOf" ? client.of.flatMap(originsOf) : [client];
}

/** What the receiver's own import statement and written value say about the origin, or undefined when they leave it open. */
function receiverSettled(
  origin: ReceiverOrigin,
  ops: CallOps,
): boolean | undefined {
  return origin.origin === "imported" || origin.origin === "constructed"
    ? ops.receiverSettledFrom?.(origin)
    : undefined;
}

/** What the table lists under the name, and nothing an object inherits. */
function listedIn(
  table: Readonly<Record<string, RequestMethod>>,
  name: string,
): RequestMethod | null {
  return Object.hasOwn(table, name) ? (table[name] ?? null) : null;
}

/**
 * The requests the call makes. A URL the enclosing class takes in its
 * constructor can differ between constructions, so when the call's own
 * reading leaves a hole, each construction gives a request of its own.
 */
function claimsAt(
  requesting: Requesting,
  matched: Matched,
  ops: CallOps,
): RequestClaim[] {
  const reading = readingOf(requesting, matched, ops, undefined);
  const alternatives = lacking(reading)
    ? alternativeClaims(ops, reading, (under) =>
        readingOf(requesting, matched, under, undefined),
      )
    : null;
  if (alternatives !== null) {
    return alternatives;
  }
  const plain = reading?.claim ?? null;
  if (plain !== null && plain.path !== null && !hasNameHole(plain.path)) {
    return [plain];
  }
  // Two constructions with the same method and path give one request,
  // since the boundary is the same for both. The request with no path is
  // the one left when no construction says where it goes.
  const byBoundary = new Map<string, RequestClaim>();
  for (const site of ops.constructionSites?.() ?? []) {
    const stated = claimOf(requesting, matched, ops, site);
    if (stated === null || stated.path === null) {
      continue;
    }
    const key = `${stated.method} ${stated.host ?? ""} ${stated.path}`;
    if (!byBoundary.has(key)) {
      byBoundary.set(key, { ...stated, site });
    }
  }
  if (byBoundary.size > 0) {
    return [...byBoundary.values()];
  }
  return plain === null ? [] : [plain];
}

/**
 * The one request the call makes under the construction at `site`, or
 * null when the method or the URL argument is missing, or when the URL
 * is one the client reads without a request.
 */
function claimOf(
  requesting: Requesting,
  matched: Matched,
  ops: CallOps,
  site: string | undefined,
): RequestClaim | null {
  return readingOf(requesting, matched, ops, site)?.claim ?? null;
}

function readingOf(
  requesting: Requesting,
  { meaning, entry }: Matched,
  ops: CallOps,
  site: string | undefined,
): Reading | null {
  const sent = sentBy(meaning, ops, site);
  const own = sent === null ? null : sent.url(site);
  if (sent === null || own === null || own.local === true) {
    return null;
  }
  // The construction is looked for only when the chain reads a base off
  // it, or when the call leaves the redirect option to it.
  let built: CallOps | null | undefined;
  const construction = (): CallOps | null => {
    built ??=
      requesting.base?.on === "call"
        ? ops
        : constructionOf(partsMadeOn(meaning, ops));
    return built;
  };
  const based =
    requesting.base === null
      ? NO_BASE
      : baseOf(requesting.base, construction(), site);
  const { base } = based;
  const placed = underBase(base, own, sent.written);
  const made: Construction = { built: construction, link: requesting.base };
  const redirectDelivery =
    redirectAt(requesting.response, meaning, ops, made) ?? meaning.redirects;
  const failureDelivery = failureAt(requesting.response, meaning, ops, made);
  const stated = statedRequest(sent, own, base);
  // An absolute URL replaces the base, so only a relative one leaves part unread.
  const baseUnread =
    based.unread ||
    (own.host === undefined &&
      (takesWrittenDefault(requesting, base, ops) ||
        baseResetLater(requesting, ops)));
  const partUnread =
    own.tookDefault === true || (baseUnread && own.host === undefined);
  const claim: RequestClaim = {
    method: sent.method,
    path: placed.path,
    host: placed.host,
    ...(redirectDelivery === undefined ? {} : { redirectDelivery }),
    ...(failureDelivery === undefined ? {} : { failureDelivery }),
    ...(partUnread ? { urlPartUnread: true as const } : {}),
    ...environmentPartsUnder(base?.url, own),
    ...(sent.methodMayBeReplaced === true
      ? { methodMayBeReplaced: true as const }
      : {}),
    read: {
      entry,
      ...sent.read,
      ...("options" in meaning && meaning.options !== undefined
        ? { options: placeOf(meaning.options) }
        : {}),
      ...(base === null ? {} : { base: { ...base.url, joins: base.joins } }),
      ...(baseUnread ? { baseUnread: true as const } : {}),
      ...(stated === undefined ? {} : { stated }),
    },
  };
  return { claim };
}

/**
 * Whether the call's client takes a base the program writes to the
 * library's defaults, as `axios.defaults.baseURL = url` sets one. The
 * client was built with no base of its own, and the write is made
 * through something the client comes from, such as the library itself.
 */
function takesWrittenDefault(
  requesting: Requesting,
  base: Base | null,
  ops: CallOps,
): boolean {
  const path = requesting.base?.defaults;
  return (
    path !== undefined &&
    base === null &&
    writtenOnClient(requesting, ops, path)
  );
}

/**
 * Whether the program sets the client's base again after building it,
 * as `client.setConfig({ baseUrl })` does. The base suss read, if any,
 * is then not the one every call goes under.
 */
function baseResetLater(requesting: Requesting, ops: CallOps): boolean {
  const path = requesting.base?.resetBy;
  return path !== undefined && writtenOnClient(requesting, ops, path);
}

/** Whether the program writes the path through something the client comes from. */
function writtenOnClient(
  requesting: Requesting,
  ops: CallOps,
  path: readonly string[],
): boolean {
  return (ops.propertyWrites?.(path) ?? []).some((write) =>
    receiverFrom(requesting.client, write),
  );
}

/** The values the request's method and host came from, or undefined when the call states neither as a value. */
function statedRequest(
  sent: Sent,
  own: UrlTarget,
  base: Base | null,
): StatedRequest | undefined {
  const host = hostStated(sent, own, base);
  const { method } = sent.values;
  if (method === undefined && host === undefined) {
    return undefined;
  }
  return {
    ...(method === undefined ? {} : { method }),
    ...(host === undefined ? {} : { host }),
  };
}

/**
 * The value the host is read from: the call's own URL, unless the
 * request goes under the base its client was built with, as a path or a
 * URL suss cannot read does.
 */
function hostStated(
  sent: Sent,
  own: UrlTarget,
  base: Base | null,
): StatedRequest["host"] {
  if (base === null || own.host !== undefined) {
    const url = sent.values.url;
    return url === undefined ? undefined : { value: url, within: "url" };
  }
  return {
    value: base.stated,
    within: base.link.reads === "host" ? "host" : "url",
  };
}

/** What a call states its method and URL as, and where. */
interface Sent {
  readonly method: string | null;
  readonly url: UrlReading;
  /** The URL argument when it comes to one string, which shows a URL that starts with `//`. */
  readonly written: () => string | null;
  readonly read: Pick<RequestRead, "url" | "method">;
  /** The values the call states the method and a URL with a host in it as. */
  readonly values: { readonly method?: ValueOps; readonly url?: ValueOps };
  /** Something written after the method that suss couldn't read may replace it. */
  readonly methodMayBeReplaced?: true;
}

/**
 * The method the call sends and how it states the URL, or null when
 * either is missing. A method suss couldn't read, or one that can be
 * any of several, is null, and the request is still made. A request
 * object kept on a field can differ between the constructions at each
 * `site`.
 */
function sentBy(
  meaning: RequestMethod,
  ops: CallOps,
  site: string | undefined,
): Sent | null {
  if ("url" in meaning) {
    const urlValue = urlArgument(ops, meaning.url);
    const url = urlOrHostFirst(ops, urlValue, meaning.url.hostFirst);
    const written = writtenOf(urlValue);
    const { sends } = meaning;
    const urlPlace = placeOf(meaning.url);
    // A host passed on its own beside the path is not inside this URL.
    const hostIn = meaning.url.hostFirst === undefined ? urlValue : null;
    if (typeof sends === "string") {
      return withUrl(sends, url, written, {
        read: { url: urlPlace, method: sends },
        values: valuesOf(null, hostIn),
      });
    }
    const reading = methodReading(ops, sends.from);
    // An object a call built and passed as the whole URL argument, such
    // as a `Request`, may carry the method the options leave out.
    const urlObject =
      meaning.url.property === undefined &&
      builtObject(urlValue, site) &&
      mayCarry(urlValue, sends.from.property);
    const method = methodSent(
      leftOut(reading) && urlObject ? UNREAD_FIELD : reading,
      sends.default,
    );
    if (method === LEFT_OUT) {
      return null;
    }
    const replaced = method !== null && mayBeReplaced(reading);
    return withMethodAndUrl(method, url, written, {
      read: {
        url: urlPlace,
        method: {
          at: placeOf(sends.from),
          ...(sends.default === undefined ? {} : { default: sends.default }),
        },
      },
      values: valuesOf(statedValue(ops, sends.from), hostIn),
      ...(replaced ? { methodMayBeReplaced: true as const } : {}),
    });
  }
  const { sends } = meaning;
  const built = madeBy(ops.valueAt(sends.object), site, () =>
    ops.argument(sends.object),
  );
  if (built === null || built.method() !== "new") {
    return null;
  }
  const written = built.calleeText();
  const requestClass = written.slice(0, written.length - ".new".length);
  const method = sends.classes[requestClass] ?? null;
  const urlValue = urlArgument(built, sends.url);
  return withUrl(method, urlReadingOf(urlValue), writtenOf(urlValue), {
    read: { url: { at: sends.object }, method: method ?? "" },
    values: valuesOf(null, urlValue),
  });
}

/** A method the call leaves out where the library has no default, so the call makes no request. */
const LEFT_OUT = Symbol("left out");

function mayBeReplaced(reading: FieldReading): boolean {
  return reading.kind === "read" && reading.mayBeReplaced === true;
}

/**
 * The method a reading comes to. The library's default counts only for
 * a method the call leaves out. A method suss couldn't read, or one of
 * several, is null, and a split of the branch that picks one may still
 * give a request per arm.
 */
function methodSent(
  reading: FieldReading,
  fallback: string | undefined,
): string | null | typeof LEFT_OUT {
  const texts = textsWithFallback(reading, fallback);
  if (texts === null) {
    return null;
  }
  const [only, ...others] = new Set(texts.map((text) => text.toUpperCase()));
  if (only === undefined) {
    return LEFT_OUT;
  }
  return others.length === 0 ? only : null;
}

/**
 * What the call says for the method where the pick points: a field of
 * the options object it passes, or the argument itself. A call that
 * passes nothing there leaves the method out, unless a `*args` or a
 * `**kwargs` may pass it.
 */
function methodReading(ops: CallOps, pick: OneArgument): FieldReading {
  const call = statingCall(ops, pick);
  if (call === null) {
    return UNREAD_FIELD;
  }
  const passed = pickedIn(call, pick, pick.at);
  if (passed === null) {
    return splatMayFill(call, pick) ? UNREAD_FIELD : ABSENT_FIELD;
  }
  if (pick.property === undefined) {
    return passed.fieldReading?.(null) ?? UNREAD_FIELD;
  }
  for (const property of pick.property) {
    const reading = passed.fieldReading?.(property) ?? UNREAD_FIELD;
    if (!leftOut(reading)) {
      return reading;
    }
  }
  return ABSENT_FIELD;
}

/** Whether the value is something a call made that suss can't read as a string. */
function builtObject(
  value: ValueOps | null,
  site: string | undefined,
): boolean {
  return (
    value !== null &&
    value.isString?.(site) !== true &&
    madeBy(value, site, () => null) !== null
  );
}

/**
 * Whether the value may have one of the fields the options state the
 * method in. A `Request` may, and a string or a URL may not.
 */
function mayCarry(
  value: ValueOps | null,
  properties: readonly string[] | undefined,
): boolean {
  if (value === null || properties === undefined) {
    return false;
  }
  return properties.some(
    (property) => !leftOut(value.fieldReading?.(property) ?? UNREAD_FIELD),
  );
}

function leftOut(reading: FieldReading): boolean {
  return (
    reading.kind === "read" && reading.texts.length === 0 && reading.orAbsent
  );
}

/**
 * Whether the call passes the object the method is read from and suss
 * cannot read that object in full, so it may set a method suss did not
 * see.
 */
function optionsUnread(ops: CallOps, pick: OneArgument): boolean {
  if (pick.property === undefined) {
    return false;
  }
  const passed = statingCall(ops, pick)?.valueAt(pick.at) ?? null;
  return passed !== null && (passed.object?.() ?? null) === null;
}

/**
 * The first call a pick reads, which is where its argument is stated:
 * `createConfig()` states nothing inside `createClient(createConfig())`.
 */
function statingCall(ops: CallOps, pick: OneArgument): CallOps | null {
  const [first] = callsReached(ops, pick);
  return first ?? null;
}

function valuesOf(
  method: ValueOps | null,
  url: ValueOps | null,
): Sent["values"] {
  return {
    ...(method === null ? {} : { method }),
    ...(url === null ? {} : { url }),
  };
}

/** The string a URL argument comes to, read only when a base asks. */
function writtenOf(value: ValueOps | null): () => string | null {
  return () => (value === null ? null : stringOf(value));
}

/** Where a pick reads an argument, as a claim says it. */
function placeOf(pick: OneArgument): ArgumentPlace {
  return {
    at: pick.at,
    ...(pick.keyword === undefined ? {} : { keyword: pick.keyword }),
    ...(pick.property === undefined ? {} : { property: pick.property }),
  };
}

/**
 * The value the call states the URL as. A URL a `*args` fills, or one a
 * `**kwargs` could pass under its keyword, is a URL suss cannot read, so
 * the call still makes a request, with no path. So is the URL property
 * of an options object suss cannot read, as `api({ ...config })`.
 */
function urlArgument(ops: CallOps, pick: OneArgument): ValueOps | null {
  const stated = statedValue(ops, pick);
  if (stated !== null || pick.of !== undefined) {
    return stated;
  }
  if (pick.property !== undefined && ops.valueAt(pick.at) !== null) {
    return UNREAD;
  }
  return splatMayFill(ops, pick) ? UNREAD : null;
}

/** Whether a `*args` or a `**kwargs` the call passes can fill the place `pick` reads. */
function splatMayFill(ops: CallOps, pick: OneArgument): boolean {
  const splats = statingCall(ops, pick)?.splats?.();
  const from = splats?.positionalFrom ?? null;
  const positional = from !== null && from <= pick.at;
  const keyword = splats?.keywords === true && pick.keyword !== undefined;
  return positional || keyword;
}

/** A URL argument suss cannot read, which reads as no URL at all. */
const UNREAD: ValueOps = { ...NOTHING_STATED, url: () => NOWHERE };

/** What a call states, apart from its method and URL. */
type Stated = Pick<Sent, "read" | "values" | "methodMayBeReplaced">;

function withUrl(
  method: string | null,
  url: UrlReading | null,
  written: Sent["written"],
  stated: Stated,
): Sent | null {
  return method === null
    ? null
    : withMethodAndUrl(method, url, written, stated);
}

/** The request, with a null method when suss couldn't read the method. */
function withMethodAndUrl(
  method: string | null,
  url: UrlReading | null,
  written: Sent["written"],
  stated: Stated,
): Sent | null {
  return url === null ? null : { method, url, written, ...stated };
}

/**
 * The call a value was made by, through everything the adapter's rules
 * say it was written as, a call into one of the project's own methods
 * included, and under the construction at `site` when one is given.
 * `otherwise` reads it where the adapter cannot say.
 */
function madeBy(
  value: ValueOps | null,
  site: string | undefined,
  otherwise: () => CallOps | null,
): CallOps | null {
  if (value?.asCall === undefined) {
    return otherwise();
  }
  return value.asCall(
    site === undefined
      ? { follow: "writtenAs" }
      : { follow: "writtenAs", site },
  );
}

/** The string a value comes to, or null for anything else. */
function stringOf(value: ValueOps): string | null {
  const evaluated = value.evaluated?.() ?? null;
  return typeof evaluated === "string" ? evaluated : null;
}

/**
 * The construction the client the call is made on was made by, or null
 * when it is not one: the receiver's, or for the client called as a
 * function, the callee's, as `api(config)` after `api = axios.create()`.
 */
function constructionOf(ops: CallOps): CallOps | null {
  if (ops.method() === null) {
    return ops.callee();
  }
  return madeBy(ops.receiverValue?.() ?? null, undefined, () => ops.receiver());
}

/**
 * The base URL the receiver's construction states, or null when the
 * chain doesn't read one or the receiver is not a construction. A base
 * appended to has a hole only when the program works it out at runtime,
 * and a guess in front of every path would move each to a route nobody
 * serves, so its path is left out and its host kept.
 *
 * `unread` is set when the construction states a base suss did not read
 * in full and the call's path leaves it out: a base left out as above,
 * one that took a fallback's default, one refused because its path ends
 * in a hole, and one in an options object suss cannot read.
 */
function baseOf(
  link: BaseUrlLink,
  built: CallOps | null,
  site: string | undefined,
): BaseRead {
  if (built === null) {
    return NO_BASE;
  }
  const stated = statedValue(built, link.at);
  if (stated === null) {
    const unread =
      optionsUnread(built, link.at) || splatMayFill(built, link.at);
    return { base: null, unread };
  }
  const url = BASE_READ[link.reads ?? "url"](built, link, site, stated);
  if (url === null) {
    return NO_BASE;
  }
  if (refusedBase(link, url)) {
    return { base: null, unread: endsInHole(url.path) };
  }
  const guessed =
    link.joins === "appended" &&
    url.path !== undefined &&
    hasNameHole(url.path);
  return {
    base: {
      url: guessed ? { path: undefined, host: url.host } : url,
      joins: link.joins,
      link,
      stated,
    },
    unread: guessed || url.tookDefault === true || nothingRead(url),
  };
}

/**
 * Whether a base gave neither a path nor a host, and is not the empty
 * string, which gives neither too. The reading that gave the path
 * decides which. Reading the value again at its definition can find the
 * empty string where this reading found nothing.
 */
function nothingRead(url: UrlTarget): boolean {
  return url.path === undefined && url.host === undefined && url.empty !== true;
}

/** The base a construction gives its client, and whether suss left part of it out of the call's path. */
interface BaseRead {
  readonly base: Base | null;
  readonly unread: boolean;
}

const NO_BASE: BaseRead = { base: null, unread: false };

function endsInHole(path: string | undefined): boolean {
  return path?.endsWith("}") === true;
}

/** The base a client was built with, and the link that says how its library uses it. */
interface Base {
  readonly url: UrlTarget;
  readonly joins: BaseJoin;
  readonly link: BaseUrlLink;
  /** The value the construction states the base as. */
  readonly stated: ValueOps;
}

/**
 * Whether the library refuses the base, so the client is never built. A
 * path that ends in a hole may or may not end with `/` when it runs, and
 * it is refused too, since reading it either way would guess.
 */
function refusedBase(link: BaseUrlLink, url: UrlTarget): boolean {
  const path = url.path ?? "";
  return (
    link.trailingSlash === "required" && path !== "" && !path.endsWith("/")
  );
}

/** How a construction states its base: a URL, or a host with its port. */
const BASE_READ: Record<
  NonNullable<BaseUrlLink["reads"]> | "url",
  (
    built: CallOps,
    link: BaseUrlLink,
    site: string | undefined,
    stated: ValueOps,
  ) => UrlTarget | null
> = {
  url: (_built, _link, site, stated) => stated.url?.(site) ?? NOWHERE,
  host: hostBase,
};

/**
 * Where a call's own URL goes under its client's base. An absolute URL
 * replaces the base. A path that says nothing about where the request
 * goes is no path, and the base's path does not go in front of it.
 */
function underBase(
  base: Base | null,
  own: UrlTarget,
  written: Sent["written"],
): Pick<RequestClaim, "path" | "host"> {
  if (base === null) {
    return ownPlace(own);
  }
  if (own.host !== undefined) {
    const kept =
      base.link.schemeRelative === "path"
        ? schemeRelativeUnder(base, written())
        : null;
    return kept ?? ownPlace(own);
  }
  if (own.empty === true) {
    return { path: emptyPathUnder(base), host: base.url.host };
  }
  const ownPath =
    base.joins === "asWritten" ? requestTargetPath(own.path) : own.path;
  const path = statedRequestPath(ownPath, base.url.host);
  return {
    path:
      path === undefined ? null : JOINED[base.joins](base.url.path ?? "", path),
    host: base.url.host,
  };
}

/** Where a call's own URL goes when no base comes into it. */
function ownPlace(own: UrlTarget): Pick<RequestClaim, "path" | "host"> {
  return {
    path: statedRequestPath(own.path, own.host) ?? null,
    host: own.host,
  };
}

/**
 * Where a URL that starts with `//` goes on a library that reads it as
 * a path: after the base's path and a `/`, on the base's host. Null for
 * any other URL, which goes where it says.
 */
function schemeRelativeUnder(
  base: Base,
  written: string | null,
): Pick<RequestClaim, "path" | "host"> | null {
  if (written?.startsWith("//") !== true || base.url.path === undefined) {
    return null;
  }
  const directory = base.url.path.endsWith("/")
    ? base.url.path
    : `${base.url.path}/`;
  return {
    path: `${directory}${written.replace(/[?#].*$/, "")}`,
    host: base.url.host,
  };
}

/**
 * Where a call that passes an empty URL goes: to the base's path, ended
 * with `/` for a library that adds one. A client built on a host sends
 * the empty string as the request target, which Net::HTTP refuses.
 */
function emptyPathUnder(base: Base): string | null {
  if (base.link.reads === "host" || base.url.path === undefined) {
    return null;
  }
  const path = base.url.path === "" ? "/" : base.url.path;
  return base.link.trailingSlash === "added" && !path.endsWith("/")
    ? `${path}/`
    : path;
}

const JOINED: Record<BaseJoin, (base: string, path: string) => string> = {
  appended: appendedPath,
  resolved: resolvedPath,
  asWritten: asWrittenPath,
};

/**
 * `path` under `base` the way the library joins them, for an adapter
 * that puts a request it read again under the base a claim reports.
 */
export function joinedPath(
  joins: BaseJoin,
  base: string,
  path: string,
): string {
  return JOINED[joins](base, path);
}

/** The environment variables in the path a call sends to. An absolute URL replaces the base, and the variables in it. */
export function environmentPartsUnder(
  base: Pick<UrlTarget, "fromEnvironment"> | undefined,
  own: Partial<Pick<UrlTarget, "host" | "fromEnvironment">>,
): Pick<RequestClaim, "unreadPathParts"> {
  const ofBase = own.host === undefined ? base?.fromEnvironment : undefined;
  const unreadPathParts = [
    ...new Set([...(ofBase ?? []), ...(own.fromEnvironment ?? [])]),
  ];
  return unreadPathParts.length === 0 ? {} : { unreadPathParts };
}

/**
 * `path` after `base` with one slash between, under a base of `/` too,
 * with dot segments removed, since httpx and axios both parse the joined
 * URL. A path that starts with a hole under a base with no path keeps
 * the hole in front, since pairing reads it as the base URL.
 */
function appendedPath(base: string, path: string): string {
  const prefix = base.replace(/\/+$/, "");
  if (path.startsWith("/")) {
    return withoutDotSegmentsAfterHole(`${prefix}${path}`);
  }
  if (prefix === "" && OPENING_HOLE.test(path)) {
    return withoutDotSegmentsAfterHole(path);
  }
  return withoutDotSegmentsAfterHole(`${prefix}/${path}`);
}

/** The path the call writes, to the base's host, whatever the base's path. */
function asWrittenPath(_base: string, path: string): string {
  return path;
}

// Pairing reads a hole at the front of a path as the base URL.
const OPENING_HOLE = /^(\{[^{}]+\})(.*)$/;

const DOT_SEGMENT = /(^|\/)\.\.?(\/|$)/;

/** The path with its dot segments removed after any hole at its front, and as it is when it has none. */
function withoutDotSegmentsAfterHole(path: string): string {
  if (!DOT_SEGMENT.test(path)) {
    return path;
  }
  const opening = OPENING_HOLE.exec(path);
  if (opening !== null) {
    return `${opening[1]}${withoutDotSegmentsAfterHole(opening[2] ?? "")}`;
  }
  return withoutDotSegments(path);
}

/**
 * `path` resolved against `base` the way RFC 3986 resolves a reference:
 * a path that starts with `/` replaces the base's path, and any other
 * goes after the base's last segment. A hole at the front of the base is
 * the base URL, which stays in front either way.
 */
function resolvedPath(base: string, path: string): string {
  const opening = OPENING_HOLE.exec(base);
  if (opening !== null) {
    return `${opening[1]}${resolvedPath(opening[2] ?? "", path)}`;
  }
  if (path.startsWith("/")) {
    return withoutDotSegments(path);
  }
  const directory = base.endsWith("/") ? base : `${base}/`;
  return withoutDotSegments(directory + path);
}

/** The path with each `.` dropped and each `..` taken back one segment, as RFC 3986 does. */
function withoutDotSegments(path: string): string {
  const segments = path.replace(/^\//, "").split("/");
  const kept: string[] = [];
  for (const segment of segments) {
    if (segment === "..") {
      kept.pop();
    } else if (segment !== ".") {
      kept.push(segment);
    }
  }
  const last = segments.at(-1);
  if (last === "." || last === "..") {
    kept.push("");
  }
  return `/${kept.join("/")}`;
}

/** The construction the client was made by, looked for when asked, and where the chain reads its base off it. */
interface Construction {
  readonly built: () => CallOps | null;
  readonly link: BaseUrlLink | null;
}

/**
 * What the call does with a redirect when it, or else the construction
 * its client was made by, sets the client's redirect option to a value
 * that settles: `fetch(url, { redirect: "manual" })`, or
 * `axios.create({ maxRedirects: 0 })` for every call on the instance.
 */
function redirectAt(
  response: ClientResponse,
  meaning: RequestMethod,
  ops: CallOps,
  construction: Construction,
): RequestClaim["redirectDelivery"] {
  const option = response.redirectOption;
  if (option === undefined) {
    return undefined;
  }
  const reading = readOption(option.name, meaning, ops, construction);
  const value =
    reading.state === "set" ? (reading.value.evaluated?.() ?? null) : null;
  return value === null ? undefined : redirectDeliveryWhenSet(option, value);
}

/**
 * How a refused request reaches the caller: what the call, or else its
 * client's construction, sets the failure option to, as hey-api's
 * `createConfig({ throwOnError: true })` and axios's `validateStatus`
 * do, and otherwise what the chain says of every call.
 */
function failureAt(
  response: ClientResponse,
  meaning: RequestMethod,
  ops: CallOps,
  construction: Construction,
): RequestClaim["failureDelivery"] {
  const option = response.failureOption;
  if (option === undefined) {
    return response.failureDelivery;
  }
  if ("handsBackWhenSet" in option) {
    return handsBackFailureAt(
      option.name,
      response.failureDelivery,
      meaning,
      ops,
      construction,
    );
  }
  const reading = readOption(option.name, meaning, ops, construction);
  const value =
    reading.state === "set" ? (reading.value.evaluated?.() ?? null) : null;
  return value === null
    ? response.failureDelivery
    : failureDeliveryWhenSet(option, value);
}

/**
 * Whether an option value provably disables throwing on every status:
 * `null`, `false`, or a function that unconditionally returns `true`.
 */
function alwaysHandsBack(value: ValueOps): boolean {
  if (value.asArg()?.kind === "null" || value.evaluated?.() === false) {
    return true;
  }
  if (value.alwaysReturns?.() === true) {
    const returned = value.returns?.() ?? [];
    return (
      returned.length > 0 && returned.every((one) => one.evaluated?.() === true)
    );
  }
  return false;
}

/**
 * `failureDelivery` for a `handsBackWhenSet` option such as axios's
 * `validateStatus`. `null`, `false` and `() => true` always hand back
 * the response (`"response"`); any other value the call or construction
 * sets cannot be reduced to one side, so failures can arrive either way
 * (`"either"`). When the call's options object cannot be read over an
 * instance that did set the option, failures can also arrive either way.
 */
function handsBackFailureAt(
  name: string,
  fallback: RequestClaim["failureDelivery"],
  meaning: RequestMethod,
  ops: CallOps,
  construction: Construction,
): RequestClaim["failureDelivery"] {
  const atCall = optionAtCall(name, meaning, ops);
  if (atCall.state === "set") {
    return alwaysHandsBack(atCall.value) ? "response" : "either";
  }
  const atCreate = optionAtConstruction(name, meaning, construction);
  if (atCall.state === "unreadable") {
    return atCreate.state === "set" ? "either" : fallback;
  }
  if (atCreate.state === "set") {
    return alwaysHandsBack(atCreate.value) ? "response" : "either";
  }
  return fallback;
}

/**
 * What a call or construction says for one named option: left out
 * (`"absent"`, including an explicit `undefined`), in an options object
 * suss could not read in full (`"unreadable"`), or set to a value
 * (`"set"`).
 */
type OptionReading =
  | { readonly state: "absent" }
  | { readonly state: "unreadable" }
  | { readonly state: "set"; readonly value: ValueOps };

const ABSENT_OPTION: OptionReading = { state: "absent" };
const UNREADABLE_OPTION: OptionReading = { state: "unreadable" };

/** What the call itself says for `name`, without looking at its client's construction. */
function optionAtCall(
  name: string,
  meaning: RequestMethod,
  ops: CallOps,
): OptionReading {
  const keyword = ops.keywordAt?.(name) ?? null;
  if (keyword !== null) {
    return keyword.asArg()?.kind === "undefined"
      ? ABSENT_OPTION
      : { state: "set", value: keyword };
  }
  const pick = "options" in meaning ? meaning.options : undefined;
  return pick === undefined
    ? ABSENT_OPTION
    : optionIn(statedValue(ops, pick), name);
}

/** What the client's construction says for `name`, for a method that takes an options object. */
function optionAtConstruction(
  name: string,
  meaning: RequestMethod,
  { built, link }: Construction,
): OptionReading {
  if (!("options" in meaning) || meaning.options === undefined) {
    return ABSENT_OPTION;
  }
  const made = built();
  return made === null
    ? ABSENT_OPTION
    : optionIn(statedValue(made, baseObjectPlace(link)), name);
}

/**
 * What the call, or else the client's construction when the call leaves
 * the option out, says for `name`.
 */
function readOption(
  name: string,
  meaning: RequestMethod,
  ops: CallOps,
  construction: Construction,
): OptionReading {
  const atCall = optionAtCall(name, meaning, ops);
  return atCall.state === "absent"
    ? optionAtConstruction(name, meaning, construction)
    : atCall;
}

/**
 * Where a construction states the object its base is in: the base's own
 * argument, through the calls the link steps into, as `createConfig`
 * inside `createClient(createConfig({ ... }))`.
 */
function baseObjectPlace(link: BaseUrlLink | null): OneArgument {
  if (link === null) {
    return { at: 0 };
  }
  const { at, of, itself } = link.at;
  return {
    at,
    ...(of === undefined ? {} : { of }),
    ...(itself === undefined ? {} : { itself }),
  };
}

/** What an options object sets the option to, keeping absent, unreadable and set apart. */
function optionIn(options: ValueOps | null, name: string): OptionReading {
  if (options === null) {
    return ABSENT_OPTION;
  }
  const held = options.property(name);
  if (held !== null) {
    return held.asArg()?.kind === "undefined"
      ? ABSENT_OPTION
      : { state: "set", value: held };
  }
  // An object suss reads in full leaves the option out. Anything else,
  // a parameter or a call suss cannot follow, could set it.
  return options.object?.() === null ? UNREADABLE_OPTION : ABSENT_OPTION;
}
