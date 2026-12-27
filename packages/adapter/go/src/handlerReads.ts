/**
 * What a Go value that serves requests comes to: a function, or a router
 * the project builds, with the middleware written around it.
 *
 * A call that hands its argument on unchanged, as `http.HandlerFunc(list)`
 * does, is read through. A call that passes a handler to a parameter of a
 * handler type, `auth(list)`, is middleware around it. Any other call is
 * a factory, and what it returns runs. DESIGN.md's Routes section has the
 * cases.
 */

import { factValueOps } from "@suss/recognize/ops";

import { factSourceOf, goNodeAt } from "./factSource.js";
import { enclosingFunction, nameKey, nodeKey } from "./facts/names.js";
import { declaredPathOf } from "./functionNames.js";
import { functionCalled, writtenArgument } from "./handedValues.js";
import { parametersWritten } from "./handlerTypes.js";
import { namedReturns } from "./namedResults.js";
import { asReadHere, misreadName, readAt } from "./namesSetAgain.js";
import {
  everyValueOf,
  isMisreadByFacts,
  valuesBefore,
  writtenBefore as writesBefore,
} from "./valuesBefore.js";

import type { Database } from "@suss/datalog";
import type { CallOps, Imported, ValueOps } from "@suss/extractor";
import type { HandedValues } from "./handedValues.js";
import type {
  GoHandlerType,
  GoHandlerTypes,
  GoParameter,
} from "./handlerTypes.js";
import type { GoNode } from "./parser.js";
import type { HandlersBehind } from "./structHandlers.js";
import type { WhenUsed } from "./whenUsed.js";

/** How a library's middleware is written. */
export type GoWrapperForm =
  /** A handler that runs before the route's own, as gin's is. */
  | "handler"
  /** A function handed the next handler that returns the one that runs, as net/http's and chi's is. */
  | "takesNext";

/** A call that serves a handler with a prefix taken off the request's path, as `http.StripPrefix("/api", mux)` does. */
export interface GoPrefixStrip extends Omit<Imported, "origin"> {
  readonly prefix: { readonly at: number };
  readonly handler: { readonly at: number };
}

/** What a pack says about how its library's handlers are written. */
export interface GoHandlerWords {
  /** Calls that hand on the handler they are given, unchanged, as `http.HandlerFunc(list)` does. */
  readonly handlerPasses?: Omit<Imported, "origin">;
  /** The call that takes a prefix off the path before its handler runs. */
  readonly stripsPrefix?: GoPrefixStrip;
  /** The method a value of a type serves a request through, `ServeHTTP` for an `http.Handler`. */
  readonly servedThrough?: string;
  /** The library's own handler types. net/http's count without a pack saying so. */
  readonly handlerType?: GoHandlerType;
  /** How the library's middleware is written. Unset reads none of it. */
  readonly wrapperForm?: GoWrapperForm;
}

/** What reads a value given somewhere else in the program, one of each for a run. */
export interface ValuesElsewhere {
  /** What a parameter or a field was given, wherever the program gives it. Unset leaves both to the facts. */
  readonly handed?: HandedValues;
  /** The fields a struct serves requests through. Unset reads a struct's own method and nothing behind it. */
  readonly behind?: HandlersBehind;
  /** The library's own router, by the call stated for it, which a server with a nil handler serves. Unset or null when no table reads one. */
  readonly sharedRouter?: string | null;
  /** What tells whether a value may have changed since it was written. Unset takes each one as written. */
  readonly whenUsed?: WhenUsed;
}

/** What reading a route value takes. */
export interface HandlerReading extends ValuesElsewhere {
  readonly words: GoHandlerWords;
  readonly db: Database;
  readonly types: GoHandlerTypes;
  /** The calls that build a router some route is registered on. */
  readonly routers?: ReadonlySet<string>;
  /** For a route registered in a function called for several routers, what a value written there is at the call the route came through. */
  readonly handedAt?: ((value: ValueOps) => ValueOps) | undefined;
  /** The calls the route came through, outermost first. */
  readonly through?: readonly CallOps[] | undefined;
  /** The middleware whose body is being read. Its own parameters read as nothing, since each route hands it a different handler. */
  readonly inside?: ValueOps;
  /** The call whose result is being read, so a parameter of the function it runs is what that call passes. */
  readonly madeIn?: {
    readonly fn: ValueOps;
    readonly node: GoNode;
    readonly call: CallOps;
    readonly outer: HandlerReading;
  };
  /** Set while reading what a struct's field was given, which is what one call passed and not what each of them did. */
  readonly isInField?: boolean;
  /** The calls being read. One reached again from inside itself, as in a loop that sets `h = auth(h)`, reads as nothing. */
  readonly open?: ReadonlySet<string>;
  /** How many more values this read may look at. Set by `withBudget`, and shared by everything read on the way. */
  readonly budget?: { left: number };
}

/**
 * The function or the router a route value runs, and the middleware
 * written around it, outermost first. Both are null when the value is
 * middleware around a handler suss can't read, as
 * `auth(promhttp.Handler())` is.
 */
export interface HandlerRead {
  readonly fn: ValueOps | null;
  /** The call that built the router. */
  readonly router: string | null;
  readonly around: readonly AroundHandler[];
  /** Each prefix taken off the path on the way in, outermost first. */
  readonly stripped: readonly ValueOps[];
  /** Whether what runs is kept in a name or made by a call suss can't follow, so it may be a router the project builds. */
  readonly unfollowed: boolean;
  /** Set where a value is made from itself, as `h = auth(h)` in a loop is. What runs is another of the value's reads, so it is no router suss lost. */
  readonly repeats?: true;
  /** The routers a struct's field was set to, when more than one statement sets it and any may be what runs. */
  readonly mayRun?: ReadonlySet<string>;
}

/** A piece of middleware written around a handler: the function handed the handler, as `auth` is in `auth(list)`. */
export interface AroundHandler {
  /** The function, or null when it is a library's. */
  readonly fn: ValueOps | null;
  readonly written: string;
  /** Where the call is, or the function when the call isn't in sight. */
  readonly site: string | null;
  /** Set when it is around only some of the handlers the route may run. */
  readonly isOnSomeWays?: true;
}

/** A value with the expression that reads it, when that is known. */
export interface ReadAt {
  readonly value: ValueOps;
  readonly node: GoNode | null;
  /** Set for what a field was given. */
  readonly isInField?: true;
  /** Set for what one of several structs or calls gives, when nothing says which of them a read is of. */
  readonly isOfSeveral?: true;
}

/** How deep a handler can be wrapped in calls before suss stops looking. */
export const WRAPPING_DEPTH = 8;

/** How many values one read looks at. Eight functions that each call the next twelve times, with a call around the handler, would have millions. */
const READ_LIMIT = 5_000;

/** A reading whose reads stop once they have looked at `READ_LIMIT` values between them. */
export function withBudget(reading: HandlerReading): HandlerReading {
  return reading.budget === undefined
    ? { ...reading, budget: { left: READ_LIMIT } }
    : reading;
}

function takesFromBudget({ budget }: HandlerReading): boolean {
  if (budget === undefined) {
    return true;
  }
  budget.left -= 1;
  return budget.left >= 0;
}

const NOTHING: HandlerRead = {
  fn: null,
  router: null,
  around: [],
  stripped: [],
  unfollowed: false,
};

const UNFOLLOWED: HandlerRead = { ...NOTHING, unfollowed: true };

/** The one handler a route value runs, or null when suss reads none, or more than one. */
export function handlerOf(
  value: ValueOps,
  reading: HandlerReading,
): HandlerRead | null {
  return onlyRead(handlersOf({ value, node: null }, reading));
}

/** The one read of several, or null when they differ or nothing was read. */
export function onlyRead(reads: readonly HandlerRead[]): HandlerRead | null {
  const [only] = reads;
  return only === undefined || reads.length > 1 || sitesRead(only) === ""
    ? null
    : only;
}

/** The function every read comes to, whatever is around it in each, or null when they differ or one didn't read. */
export function sharedFunction(reads: readonly HandlerRead[]): ValueOps | null {
  const [first] = reads;
  const site = first?.fn?.site?.() ?? null;
  const isShared = reads.every(
    ({ fn, unfollowed }) => !unfollowed && fn?.site?.() === site,
  );
  return site !== null && isShared ? (first?.fn ?? null) : null;
}

/**
 * Every handler a route value may run, since a name can be set to one
 * handler or another. A value suss can't read is a read with nothing in it.
 */
export function handlersOf(
  { value, node: expression }: ReadAt,
  asked: HandlerReading,
  depth = 0,
): HandlerRead[] {
  const node = expression ?? misreadName(value);
  const reading = withBudget(asked);
  const { inside } = reading;
  const isOwnParameter =
    inside !== undefined && (value.parameterAt?.(inside) ?? null) !== null;
  if (isOwnParameter) {
    return [NOTHING];
  }
  const site = value.site?.() ?? "";
  if (reading.open?.has(site) === true) {
    return [{ ...UNFOLLOWED, repeats: true }];
  }
  if (depth > WRAPPING_DEPTH || !takesFromBudget(reading)) {
    return [UNFOLLOWED];
  }
  if (reading.routers?.has(site) === true) {
    return [{ ...NOTHING, router: site }];
  }
  const within = {
    ...reading,
    open: new Set([...(reading.open ?? []), site]),
  };
  if (node !== null && isMisreadByFacts(node)) {
    // With no order, `h = auth(h)` in a loop comes back to this read.
    const isKnown = writesBefore(node) !== null;
    return misreadReads(node, site, isKnown ? reading : within, depth);
  }
  const replaced = replacedWith(
    node ?? goNodeAt(reading.db, site),
    site,
    asked,
  );
  if (replaced !== null) {
    return [inDoubt(eachRead(replaced, within, depth))];
  }
  const call = value.asCall?.() ?? null;
  if (call !== null) {
    return handlersOfCall(call, { value, node }, within, depth);
  }
  const before = writtenBefore({ value, node }, reading.db);
  if (before !== null) {
    return eachRead(before, reading, depth);
  }
  // Those values are read where they were given, which the call the route came through says nothing about.
  const passed = passedIn(value, reading);
  if (passed !== null) {
    return handlersOf(passed.argument, passed.reading, depth + 1);
  }
  const elsewhere = eachOnce(reading.handed?.(value) ?? []);
  const isInField =
    reading.isInField === true || elsewhere.some((one) => one.isInField);
  const given = eachRead(
    elsewhere,
    { ...within, handedAt: undefined, isInField },
    depth,
  );
  if (given.some(isRead)) {
    const isOneOf =
      isInField &&
      given.length > 1 &&
      given.some(({ router }) => router !== null) &&
      elsewhere.some(({ isOfSeveral }) => isOfSeveral);
    return isOneOf ? [inDoubt(given)] : given;
  }
  const written = writtenBehind(value, reading.db);
  if (written.length > 0) {
    const reads = eachRead(written, reading, depth).map((read) =>
      withMiddlewareSeen(value, read, reading),
    );
    // Each call that makes the struct gives the field another value, and the facts give all of them.
    const isOneOf =
      reads.length > 1 &&
      reads.some(({ router }) => router !== null) &&
      reading.db.lookup("readsProperty", 0, site).length > 0;
    return isOneOf ? [inDoubt(reads)] : reads;
  }
  const fn = value.function?.() ?? null;
  if (fn !== null) {
    return [withMiddlewareSeen(value, { ...NOTHING, fn }, reading)];
  }
  const served = servedByMethod({ value, node }, reading, depth);
  const isLost =
    given.some((read) => read.unfollowed) ||
    isUnfollowedName(value, reading.db);
  return served.some((read) => isRead(read) || read.unfollowed) || !isLost
    ? served
    : [UNFOLLOWED];
}

/** What the call whose result is being read passes for a parameter of the function it runs, or null for any other value. */
function passedIn(
  value: ValueOps,
  { madeIn, budget }: HandlerReading,
): { argument: ReadAt; reading: HandlerReading } | null {
  const at = madeIn && value.parameterAt?.(madeIn.fn);
  if (
    madeIn === undefined ||
    typeof at !== "number" ||
    parametersWritten(madeIn.node)[at]?.variadic !== false
  ) {
    return null;
  }
  const { call, outer } = madeIn;
  const argument = argumentAt(call, at, outer);
  return argument === null
    ? null
    : {
        argument,
        reading: budget === undefined ? outer : { ...outer, budget },
      };
}

/** The handlers of a name the facts misread: each value it was set to, and what the caller passed when it may still be that. */
function misreadReads(
  node: GoNode,
  at: string,
  reading: HandlerReading,
  depth: number,
): HandlerRead[] {
  const { db, handedAt, handed, through } = reading;
  const known = writesBefore(node);
  const before = known ?? { values: everyValueOf(node), fromCaller: true };
  const file = fileOfKey(at.split("#")[0] ?? "");
  const { value } = readAt(node, file, db);
  const passed = handedAt?.(value) ?? value;
  const fromCaller =
    passed === value
      ? eachOnce(handed?.(value) ?? [])
      : [writtenThrough(passed, through, db)];
  const reads = [
    ...eachRead(
      before.values.map((one) => readAt(one, file, db)),
      reading,
      depth,
    ),
    ...(before.fromCaller ? eachRead(fromCaller, reading, depth) : []),
  ];
  // With no order, one of these may never be what is there, so none is a certain read.
  if (known === null) {
    return [inDoubt(reads)];
  }
  return before.fromCaller && fromCaller.length === 0
    ? [...reads, UNFOLLOWED]
    : reads;
}

/** One read for several of which none is certain, with every router among them. */
function inDoubt(reads: readonly HandlerRead[]): HandlerRead {
  const mayRun = reads.flatMap((read) => [
    ...(read.router === null ? [] : [read.router]),
    ...(read.mayRun ?? []),
  ]);
  return { ...UNFOLLOWED, mayRun: new Set(mayRun) };
}

/** Each value a field or a package's variable may have, when something may have replaced the first one, or null for any other expression. */
function replacedWith(
  node: GoNode | null,
  site: string,
  { whenUsed }: HandlerReading,
): readonly ReadAt[] | null {
  const [scope = ""] = site.split("#");
  // A package-level name's key has the package's directory where another has its file.
  const file = scope.includes(":") ? fileOfKey(scope) : `${scope}/`;
  return node !== null && whenUsed?.isReplaced(node, file) === true
    ? whenUsed.fieldValues(node, file)
    : null;
}

/** The values less any that is the same name again, unless that name was set to something else between the two. */
function eachOnce(values: readonly ReadAt[]): ReadAt[] {
  const keyOf = (one: ReadAt): string =>
    `${one.value.site?.()} ${isSetAgain(one) ? one.node?.startIndex : ""}`;
  return [...new Map(values.map((one) => [keyOf(one), one])).values()];
}

/** The handlers a call comes to: what it is handed, what it makes, or what the type of its result serves. */
function handlersOfCall(
  call: CallOps,
  at: ReadAt,
  reading: HandlerReading,
  depth: number,
): HandlerRead[] {
  const handed = handedThrough(call, reading, depth);
  if (handed !== null) {
    return ownRouters(call, handed, reading, depth) ?? handed;
  }
  const made = madeBy(call, reading, depth);
  if (made.some(isRead)) {
    return made;
  }
  const served = servedByMethod(at, reading, depth);
  const isLost =
    made.some((read) => read.unfollowed) ||
    isUnfollowedCall(call, reading.db) ||
    isOnInterface(call, reading);
  return served.some(isRead) || !isLost ? served : [UNFOLLOWED];
}

/**
 * What a function that is handed a handler comes to when it serves a
 * router it builds, as `NewAPI(admin)` does when it mounts `admin` on a
 * router of its own. Null for middleware, which serves what it is handed.
 */
function ownRouters(
  call: CallOps,
  handed: readonly HandlerRead[],
  reading: HandlerReading,
  depth: number,
): HandlerRead[] | null {
  const called = calledFunction(call, reading.db);
  if (called === null) {
    return null;
  }
  const made = madeBy(call, { ...reading, inside: called.fn }, depth);
  const built = made.filter(
    ({ router, mayRun }) => router !== null || (mayRun?.size ?? 0) > 0,
  );
  if (built.length === 0) {
    return null;
  }
  return built.length === made.length ? built : [...built, ...handed];
}

/** Whether a read found anything at all. */
function isRead(read: HandlerRead): boolean {
  return sitesRead(read) !== "";
}

/** Whether a value is kept in a name, a field or an element the project gives a value somewhere suss didn't find. */
function isUnfollowedName(value: ValueOps, db: Database): boolean {
  const key = value.site?.() ?? "";
  const node = goNodeAt(db, key);
  const isName = node === null ? key.includes("#") : NAMING.has(node.type);
  return isName && node?.text !== "nil" && !isOnImport(key, db);
}

const NAMING: ReadonlySet<string> = new Set([
  "identifier",
  "selector_expression",
  "index_expression",
]);

/** Whether a call that came to nothing may run another type's method, where the facts found the one that returns nil. */
function isOnInterface(
  call: CallOps,
  { db, whenUsed }: HandlerReading,
): boolean {
  const site = call.site?.() ?? "";
  const node = goNodeAt(db, site);
  return (
    node?.type === "call_expression" &&
    functionCalled(call, db) !== null &&
    whenUsed?.isOnInterface(node, fileOfKey(site)) === true
  );
}

/** Whether a call runs a project function suss can't find, as one through an interface does. */
function isUnfollowedCall(call: CallOps, db: Database): boolean {
  const callee = db.lookup("call", 0, call.site?.() ?? "")[0]?.[1];
  return (
    callee !== undefined &&
    functionCalled(call, db) === null &&
    !isOnImport(String(callee), db)
  );
}

/** Whether a key reads a member of an imported package. */
function isOnImport(key: string, db: Database): boolean {
  const on = db.lookup("readsProperty", 0, key)[0]?.[1];
  return on !== undefined && db.lookup("imports", 0, String(on)).length > 0;
}

/** The reads of each of these values, each one once. */
function eachRead(
  values: readonly ReadAt[],
  reading: HandlerReading,
  depth: number,
): HandlerRead[] {
  const reads = values.flatMap((one) => handlersOf(one, reading, depth + 1));
  return [
    ...new Map(
      reads.map((read) => [`${sitesRead(read)} ${read.unfollowed}`, read]),
    ).values(),
  ];
}

function sitesRead({ fn, router, around, stripped }: HandlerRead): string {
  const sites = [
    router,
    fn?.site?.(),
    ...around.map(({ site }) => site),
    ...stripped.map((prefix) => prefix.site?.() ?? prefix.source?.()),
  ];
  return sites.filter((site) => site !== null && site !== undefined).join(" ");
}

/**
 * A field or a parameter set to `auth(list)` reads as the function
 * literal `auth` returns, with the call passed over. That literal is the
 * middleware's own, so the handler is one suss can't read with `auth`
 * around it. A value written inside `auth` is the literal itself.
 */
function withMiddlewareSeen(
  value: ValueOps,
  read: HandlerRead,
  { db, types }: HandlerReading,
): HandlerRead {
  const literal = nodeOf(read.fn, db);
  const outer =
    literal?.type === "func_literal" ? enclosingFunction(literal) : null;
  if (
    outer === null ||
    handlerParameters(outer, types).length !== 1 ||
    isWithin(scopeNodeOf(value, db), outer)
  ) {
    return read;
  }
  const site = nodeKey(fileOfKey(read.fn?.site?.() ?? ""), outer);
  const fn = factValueOps(site, factSourceOf(db));
  const written = functionAt(fn, db)?.name ?? "middleware";
  return {
    ...read,
    fn: null,
    around: [...read.around, { fn, written, site }],
    unfollowed: true,
  };
}

/** The node a value is, or for a name, the block it is declared in. */
function scopeNodeOf(value: ValueOps, db: Database): GoNode | null {
  const [scope = ""] = (value.site?.() ?? "").split("#");
  return goNodeAt(db, scope);
}

export function isWithin(inner: GoNode | null, outer: GoNode): boolean {
  return (
    inner !== null &&
    inner.tree.rootNode.id === outer.tree.rootNode.id &&
    inner.startIndex >= outer.startIndex &&
    inner.endIndex <= outer.endIndex
  );
}

/** The method a value of a type serves a request through, or for that method read off a value, what the value serves. */
function servedByMethod(
  { value, node }: ReadAt,
  reading: HandlerReading,
  depth: number,
): HandlerRead[] {
  const { servedThrough } = reading.words;
  if (servedThrough === undefined) {
    return [NOTHING];
  }
  const method = value.member?.(servedThrough)?.function?.() ?? null;
  const behind = servedByField(value, method, reading, depth);
  if (behind.length > 0) {
    return behind;
  }
  if (method !== null) {
    return [{ ...NOTHING, fn: method }];
  }
  const [, on, member] =
    reading.db.lookup("readsProperty", 0, value.site?.() ?? "")[0] ?? [];
  return on === undefined || member !== servedThrough
    ? [NOTHING]
    : handlersOf(
        {
          value: factValueOps(String(on), factSourceOf(reading.db)),
          node: node?.childForFieldName("operand") ?? null,
        },
        reading,
        depth + 1,
      );
}

/** What the field a struct serves through comes to. When it isn't one handler, the struct's own method is all that is known to run. */
function servedByField(
  value: ValueOps,
  method: ValueOps | null,
  reading: HandlerReading,
  depth: number,
): HandlerRead[] {
  // The struct is built elsewhere, which the call the route came through says nothing about.
  const elsewhere = { ...reading, handedAt: undefined, through: undefined };
  const fields = reading.behind?.(value, method) ?? [];
  const lost: HandlerRead = { ...UNFOLLOWED, fn: method };
  return fields.flatMap(({ given, mayBe, serves }) => {
    const readsOf = (one: ReadAt) => handlersOf(one, elsewhere, depth + 1);
    const reads = given === null ? [] : readsOf(given);
    const only = onlyRead(reads);
    if (only !== null && !only.unfollowed) {
      return [only];
    }
    if (!serves && !reads.some(isRead)) {
      return [];
    }
    const routers = [...reads, ...mayBe.flatMap(readsOf)].flatMap(
      ({ router }) => router ?? [],
    );
    return [{ ...lost, mayRun: new Set(routers) }];
  });
}

/** What a name written more than once may be at the read, or null when the facts are what say. */
function writtenBefore({ value, node }: ReadAt, db: Database): ReadAt[] | null {
  const values = node === null ? null : valuesBefore(node);
  const [scope = ""] = (value.site?.() ?? "").split("#");
  return values?.map((one) => readAt(one, fileOfKey(scope), db)) ?? null;
}

/**
 * What a name set once is set to, or each value a field, a parameter or a
 * name set again comes to. None for a value written in place. The rules
 * behind `writtenAsEach` go through a call to what it returns, so a name
 * is asked for its own statement first.
 */
function writtenBehind(value: ValueOps, db: Database): ReadAt[] {
  const key = value.site?.();
  if (key === undefined || key === null) {
    return [];
  }
  const source = factSourceOf(db);
  const settled = ["binds", "endsHolding"].flatMap((relation) =>
    db.lookup(relation, 0, key).map((row) => String(row[1])),
  );
  const each =
    settled.length === 1 ? settled : (source.writtenAsEach?.(key) ?? []);
  return each
    .filter((one) => one !== key)
    .map((one) => ({ value: factValueOps(one, source), node: null }));
}

/**
 * The handlers a call is handed: through a call that hands one on, or
 * under a call that wraps the one argument that is a handler. A call
 * handed no handler, or more than one, is a factory, which is null here.
 */
function handedThrough(
  call: CallOps,
  reading: HandlerReading,
  depth: number,
): HandlerRead[] | null {
  if (call.argumentCount() === 0) {
    return null;
  }
  const { words, db } = reading;
  const handlersAt = (at: number): HandlerRead[] => {
    const argument = argumentAt(call, at, reading);
    return argument === null
      ? [NOTHING]
      : handlersOf(argument, reading, depth + 1);
  };
  // `gin.HandlerFunc(show)` converts to the library's own type, which runs nothing around it.
  if (
    isCallTo(call, words.handlerPasses) ||
    isCallTo(call, words.handlerType)
  ) {
    return handlersAt(0);
  }
  const strips = words.stripsPrefix;
  if (strips !== undefined && isCallTo(call, strips)) {
    const written = writtenArgument(call, strips.prefix.at, db);
    const file = fileOfKey(call.site?.() ?? "");
    const prefix =
      written === null
        ? null
        : asReadHere(written, file, reading.whenUsed, db).value;
    return handlersAt(strips.handler.at).map((read) => ({
      ...read,
      stripped: prefix === null ? read.stripped : [prefix, ...read.stripped],
    }));
  }
  const handed = handlerArguments(call, reading, handlersAt);
  const [only] = handed;
  if (only === undefined || handed.length > 1) {
    return handsUnfollowedHandler(call, handlersAt, reading)
      ? [UNFOLLOWED]
      : null;
  }
  const around: AroundHandler = {
    fn: calledFunction(call, db)?.fn ?? null,
    written: call.calleeText(),
    site: call.site?.() ?? null,
  };
  return only.map((read) => ({ ...read, around: [around, ...read.around] }));
}

/** An argument with the expression that writes it, or what the call the route came through hands over for it. */
export function argumentAt(
  call: CallOps,
  at: number,
  { db, handedAt, through }: HandlerReading,
): ReadAt | null {
  const written = writtenArgument(call, at, db);
  if (written === null || isSetAgain(written)) {
    return written;
  }
  const handed = handedAt?.(written.value) ?? written.value;
  return handed === written.value
    ? written
    : writtenThrough(handed, through, db);
}

/** A value one of these calls hands over, with the expression that writes it there, the innermost call's first. */
export function writtenThrough(
  value: ValueOps,
  through: readonly CallOps[] | undefined,
  db: Database,
): ReadAt {
  const site = value.site?.();
  const written = [...(through ?? [])]
    .reverse()
    .flatMap((call) => argumentsWritten(call, db))
    .find((one) => site !== undefined && one.value.site?.() === site);
  return written ?? { value, node: null };
}

/** Every argument a call writes, each with its expression. */
export function argumentsWritten(call: CallOps, db: Database): ReadAt[] {
  return Array.from(
    { length: call.argumentCount() },
    (_, at) => writtenArgument(call, at, db) ?? [],
  ).flat();
}

/** Whether a name has been set again by the time it is read, so a parameter is no longer what the caller handed over. */
export function isSetAgain({ node }: ReadAt): boolean {
  return (
    node !== null && (valuesBefore(node) !== null || isMisreadByFacts(node))
  );
}

/** Whether a library's function is handed something typed as a handler that suss can't follow. */
function handsUnfollowedHandler(
  call: CallOps,
  handlersAt: (at: number) => HandlerRead[],
  { types, db }: HandlerReading,
): boolean {
  return (
    functionCalled(call, db) === null &&
    Array.from({ length: call.argumentCount() }, (_, at) => at).some((at) => {
      const key = call.valueAt(at)?.site?.() ?? null;
      const type = key === null ? null : factSourceOf(db).declaredTypeOf(key);
      return (
        type !== null &&
        types.isHandler(type) &&
        handlersAt(at).some((read) => read.unfollowed)
      );
    })
  );
}

/**
 * The reads of each argument of a call that is a handler. For a project
 * function those are the ones its parameters take as handlers, read or
 * not. A library's function has no parameters to look at, so there an
 * argument counts when it may be a router, or a function that takes a
 * request.
 */
function handlerArguments(
  call: CallOps,
  reading: HandlerReading,
  handlersAt: (at: number) => HandlerRead[],
): HandlerRead[][] {
  const { types, db } = reading;
  const positions = Array.from({ length: call.argumentCount() }, (_, at) => at);
  const called = calledFunction(call, db);
  if (called !== null) {
    const parameters = parametersWritten(called.node);
    return positions
      .filter((at) => {
        const last = parameters[parameters.length - 1];
        const type = (parameters[at] ?? (last?.variadic ? last : null))?.type;
        return type !== null && type !== undefined && types.isHandler(type);
      })
      .map(handlersAt);
  }
  const serves = (read: HandlerRead): boolean => {
    const node = nodeOf(read.fn, db);
    return node === null
      ? read.router !== null || read.around.length > 0
      : types.takesRequest(node);
  };
  return positions.map(handlersAt).filter((reads) => reads.some(serves));
}

/** What a factory makes: the handlers the values it returns come to. */
function madeBy(
  call: CallOps,
  reading: HandlerReading,
  depth: number,
): HandlerRead[] {
  const called = calledFunction(call, reading.db);
  if (called === null) {
    return [];
  }
  const { db } = reading;
  const own = { ...reading, madeIn: { ...called, call, outer: reading } };
  const returned = called.fn.returns?.() ?? [];
  const site = called.fn.site?.() ?? "";
  const named = namedReturns(called.node, 0);
  const key = named === null ? null : nameKey(site, named.name.text);
  const written = returned.filter((value) => value.site?.() !== key);
  const reads = eachRead(
    written.map((value) => ({ value, node: null })),
    own,
    depth,
  );
  if (named === null || written.length === returned.length) {
    return reads;
  }
  const file = fileOfKey(site);
  const set = named.values.map((value) => readAt(value, file, db));
  const left = eachRead(set, own, depth);
  return [...reads, ...(named.isKnown ? left : [inDoubt(left)])];
}

function isCallTo(
  call: CallOps,
  to: Omit<Imported, "origin"> | undefined,
): boolean {
  return (
    to !== undefined &&
    call.isFrom({
      origin: "imported",
      importedFrom: to.importedFrom,
      ...(to.named === undefined ? {} : { named: to.named }),
    })
  );
}

/** The project function a call runs, with its node. */
function calledFunction(
  call: CallOps,
  db: Database,
): { fn: ValueOps; node: GoNode } | null {
  const fn = functionCalled(call, db);
  const node = nodeOf(fn, db);
  return fn === null || node === null ? null : { fn, node };
}

export function nodeOf(value: ValueOps | null, db: Database): GoNode | null {
  const site = value?.site?.() ?? null;
  return site === null ? null : goNodeAt(db, site);
}

/** The parameters a function takes a handler in. */
function handlerParameters(fn: GoNode, types: GoHandlerTypes): GoParameter[] {
  return parametersWritten(fn).filter(
    ({ type }) => type !== null && types.isHandler(type),
  );
}

/** A function a unit is built on: its node, the file it is written in, and its name. */
export interface GoFunctionAt {
  readonly node: GoNode;
  readonly file: string;
  /** What the unit goes by, or null for a function literal written outside any named function. */
  readonly name: string | null;
  /** For a declared function, its name, and for a method, its type's and its own. */
  readonly exportPath: readonly string[] | null;
}

/** The function a value's ops point at, as the node the facts were stated from. */
export function functionAt(fn: ValueOps, db: Database): GoFunctionAt | null {
  const node = nodeOf(fn, db);
  if (node === null) {
    return null;
  }
  const named = namedFunctionAround(node);
  return {
    node,
    file: fileOfKey(fn.site?.() ?? ""),
    name: named === null ? null : (declaredPathOf(named) ?? []).join("."),
    exportPath: node === named ? declaredPathOf(node) : null,
  };
}

/** The file part of a node's key, which is written `file:start-end`. */
export function fileOfKey(key: string): string {
  const at = key.lastIndexOf(":");
  return at < 0 ? key : key.slice(0, at);
}

const NAMED_FUNCTIONS: ReadonlySet<string> = new Set([
  "function_declaration",
  "method_declaration",
]);

/** The function or method declaration a node is, or is written in. */
export function namedFunctionAround(node: GoNode): GoNode | null {
  for (let at: GoNode | null = node; at !== null; at = at.parent) {
    if (NAMED_FUNCTIONS.has(at.type)) {
      return at;
    }
  }
  return null;
}
