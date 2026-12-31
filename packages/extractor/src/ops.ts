/**
 * The vocabulary a language adapter implements so that any declared pack
 * runs on it. A pack is data, so the adapter has to turn "did this module
 * declare the method" into a yes or no about a particular program, and
 * these interfaces are everything a pack can ask of it.
 *
 * They are in this package rather than beside the builders in
 * `@suss/recognize`, so an adapter imports the types without that
 * package's runtime code. The TypeScript adapter implements them over
 * its syntax tree, and every adapter through the ops over the facts in
 * `@suss/recognize/ops`.
 *
 * Nothing here mentions a syntax tree. A pack that needs the tree goes
 * through `@suss/recognize/ast`, a separate import so that reaching for
 * it shows up in a diff and in the pack health report.
 */

/**
 * How a pack pins down the receiver a call is on. The recognize package's
 * DESIGN.md lists the origins not built yet (#542) and the places a match
 * can start that are not receivers.
 */
export type ReceiverOrigin =
  | DeclaredBy
  | ConstructedFrom
  | AnyOf
  | AllOf
  | ReturnedBy
  | Typed
  | Inheriting
  | HandedBy
  | Imported
  | Global
  | Spelled
  | ReadOff;

/**
 * A receiver, or the callee of a call with no receiver, written with one
 * of these names, whatever the program binds the name to. `global` takes
 * only a name the program leaves to the runtime. `spelled("fetch")` also
 * takes a `fetch` a caller hands in or a module exports, which is almost
 * always a fetch implementation.
 */
export interface Spelled {
  readonly origin: "spelled";
  readonly names: readonly string[];
}

/**
 * A receiver, or the callee of a call with no receiver, spelled as one of
 * these paths: `console`, `process.stdout`, `sys.stdout`, `$stdout`,
 * `print`. The runtime provides it and nothing declares it, so how the
 * source spells it is all there is to match. Each adapter says what
 * spelled means in its language.
 */
export interface Global {
  readonly origin: "global";
  readonly paths: readonly string[];
}

/**
 * An object the runtime provides and nothing declares, which a read chain
 * reads entries off: a global the source spells, or a parameter the
 * platform fills when it calls a unit.
 */
export type RuntimeObject = Global | HandedIn;

/**
 * A parameter the platform fills when it calls a discovered unit: the
 * `env` a Worker's `fetch(request, env, ctx)` is handed. The pack that
 * discovers the unit says which parameter, under this name.
 */
export interface HandedIn {
  readonly origin: "handedIn";
  readonly name: string;
}

/**
 * A receiver whose method one of these modules declared.
 *
 * This is the origin for a client the source never spells out. `const
 * redis = await this.getClient()` says nothing about ioredis, and the
 * declaration behind `redis.get` says everything.
 */
export interface DeclaredBy {
  readonly origin: "declaredBy";
  /** The modules whose declarations settle the call. */
  readonly importedFrom: readonly string[];
}

/**
 * A client made from a module's export, however the program caches it.
 * Asked of the receiver itself, so it still works where the method is untyped
 * and `declaredBy` finds nothing to read. A call that reaches for no
 * receiver, `new GetObjectCommand(...)`, is made by its own callee.
 */
export interface ConstructedFrom {
  readonly origin: "constructed";
  /** The modules whose export the client was made from. */
  readonly importedFrom: readonly string[];
  /**
   * Which of those exports, when a pack has to tell two apart. Every
   * AWS SDK command comes from the one module and goes through the one
   * `send`, so the command class is what says which operation a call
   * performs. Unset matches whatever the module exports.
   */
  readonly named?: readonly string[];
}

/** A receiver any one of these origins accepts. */
export interface AnyOf {
  readonly origin: "anyOf";
  readonly of: readonly ReceiverOrigin[];
}

/** A receiver every one of these origins accepts, asked in the order listed. */
export interface AllOf {
  readonly origin: "allOf";
  readonly of: readonly ReceiverOrigin[];
}

/**
 * A receiver that is a member read off an object the runtime provides:
 * `env.SESSIONS` in `env.SESSIONS.get(key)`, where `env` is the
 * parameter a Worker is handed. A read put in a local first counts, the
 * way the member step reads one.
 */
export interface ReadOff {
  readonly origin: "readOff";
  readonly object: RuntimeObject;
}

/**
 * A receiver a library method returned, when it was called on a receiver
 * from `on`. The program never says what a library method gives back, so
 * the pack does: an Airflow hook's `get_client()` returns the BigQuery
 * client.
 */
export interface ReturnedBy {
  readonly origin: "returnedBy";
  readonly method: string;
  readonly on: ReceiverOrigin;
}

/**
 * A receiver the program declares as one of a module's types, such as a
 * parameter annotated `CommandDispatcher`. A project hands its own
 * dispatcher around this way, so where the value was made is often
 * nowhere in sight. In a language that declares no types, the receiver
 * is one made from one of those types.
 */
export interface Typed {
  readonly origin: "typed";
  /** The modules the type comes from. */
  readonly importedFrom: readonly string[];
  /**
   * The type names, as those modules export them. Unset takes any type
   * the modules declare. A client library types its client, the client a
   * transaction hands over and each of its delegates differently, and a
   * project reaches all of them through a type of its own.
   */
  readonly named?: readonly string[];
}

/**
 * A receiver that is one of a class whose ancestry reaches the base the
 * spec lists, through any of the project's own classes between. A NestJS
 * service is written `class PrismaService extends PrismaClient` and the
 * container hands it to whoever asks, so neither its type nor where it
 * was made says which library it is.
 */
export interface Inheriting extends Inherits {
  readonly origin: "inherits";
}

/**
 * A receiver that `method`, called on a receiver from `on`, hands the
 * callback it was called with, as the callback's parameter at
 * `parameter`. `db.$transaction(async (tx) => ...)` hands its callback a
 * client for the transaction, and nothing in the program says what `tx`
 * is. The callback is the call's first argument, or a Ruby call's block.
 */
export interface HandedBy {
  readonly origin: "handedBy";
  readonly method: string;
  readonly on: ReceiverOrigin;
  readonly parameter: number;
}

/**
 * A value the file brought in from one of these modules: a function it
 * calls bare, a namespace it calls a method on, or a class it calls a
 * static method on.
 */
export interface Imported {
  readonly origin: "imported";
  readonly importedFrom: readonly string[];
  /**
   * The names it was imported under, as the module exports them. `*` is
   * the module itself, as `import * as ledger` brings it in. Unset takes
   * any name.
   */
  readonly named?: readonly string[];
}

/** One function per kind of origin, each handed that kind and `A`. */
export type ByOrigin<T, A extends readonly unknown[] = []> = {
  readonly [K in ReceiverOrigin["origin"]]: (
    origin: Extract<ReceiverOrigin, { origin: K }>,
    ...rest: A
  ) => T;
};

/** The entry of a `ByOrigin` table for this origin, applied to it. */
export function byOrigin<T, A extends readonly unknown[] = []>(
  table: ByOrigin<T, A>,
  origin: ReceiverOrigin,
  ...rest: A
): T {
  const read = table[origin.origin] as (
    origin: ReceiverOrigin,
    ...rest: A
  ) => T;
  return read(origin, ...rest);
}

import type { Effect, TypeShape, UnreadReason } from "@suss/behavioral-ir";
import type { FieldReading } from "@suss/ir-core";
import type { CallerQuestions } from "@suss/resolution";
import type { DiscoveredSubUnitParent } from "./framework.js";
import type { EffectArg } from "./index.js";

/**
 * What a reader returns for a name nothing in the source settles.
 * `"nothing"` returns null, and `"reference"` returns the name of the
 * value to look up instead.
 */
export type UnsettledName = "nothing" | "reference";

/**
 * Where a URL goes, as `ValueOps.url` reads it. The path is undefined
 * when the value is not a string or has no path in it, and the host is
 * undefined for a relative URL.
 */
export interface UrlTarget {
  readonly path: string | undefined;
  readonly host: string | undefined;
  /** True for a URL the client reads without a request, such as a `data:` URL. */
  readonly local?: boolean;
  /** True when part of the URL is a fallback's default taken over a value that did not read. */
  readonly tookDefault?: boolean;
  /**
   * The name of a value that did not read, when the URL is that value, or
   * a string with exactly one default taken over such a value in it:
   * `BASE_PATH` for `process.env.BASE_PATH`, for
   * `process.env.BASE_PATH ?? ""` and for `${process.env.BASE_PATH ?? ""}/api`.
   * A URL with two such defaults has none.
   */
  readonly unreadName?: string;
  /** True for the empty string. It gives no path or host, the same as a URL suss could not read. */
  readonly empty?: boolean;
  /** The holes in the path that are environment variables, whose values may have slashes in them. */
  readonly fromEnvironment?: readonly string[];
}

export type { FieldReading };

/**
 * One value a call states, as the questions a pack can ask about it.
 *
 * `CallOps` reaches the calls around the one in hand, and this reaches the
 * values that are not calls. A library that takes one request object puts
 * everything the call does inside it, as a list or as a string in the
 * library's own query language. A pack that reads those gets this instead
 * of the adapter's node, so its rule runs on any adapter with the ops.
 */
export interface ValueOps {
  /** The text of the string the source wrote, or null for anything else. */
  text(): string | null;
  /**
   * The string, number or boolean the source writes at this spot, or
   * null for anything else. `text` follows a name to the value it was
   * set to, and this doesn't, so `KEY` in `os.environ.get(KEY)` is null.
   */
  literal?(): string | number | boolean | null;
  /**
   * The name of this value, when the source refers to it by name instead
   * of writing it out. A queue URL is nearly always
   * `process.env.ORDERS_QUEUE_URL`, so the value only exists at deploy
   * time and both sides of the boundary use the env var's name.
   * `"reference"` returns that name, and `"nothing"` returns null for
   * anything the source does not settle.
   */
  name(unsettled: UnsettledName): string | null;
  /**
   * Every string this value can be, when the source limits it to a
   * few. `` `record.${op}` `` with `op` typed `"a" | "b"` is
   * `record.a` and `record.b`. Null when part of it could be anything,
   * or when there are more than `cap`. An adapter that has not
   * implemented this leaves it out, and a reader has only `name`.
   */
  names?(cap: number): readonly string[] | null;
  /**
   * The yes or no the source wrote here, or null for anything else. A
   * library that asks which fields a call wants states them as a map of
   * flags, `{ name: 1, password: 0 }`, and a number and a boolean mean
   * the same thing in one of those.
   */
  flag(): boolean | null;
  /** What this object states, entry by entry. Empty for anything else. */
  entries(unsettled: UnsettledName): readonly ValueEntry[];
  /**
   * Whether this object is built with a spread that `entries` leaves
   * out, because what it unpacks does not come to an object written
   * out, such as a value a library call returns. Unset in an adapter
   * that cannot say, which a reader takes as yes.
   */
  spreadsUnread?(): boolean;
  /** What this list states, item by item. Empty for anything else. */
  items(): readonly ValueOps[];
  /** What one named property of this object states, or null for none. */
  property(name: string): ValueOps | null;
  /**
   * This value in the form an effect records an argument, or null when
   * the adapter cannot write one. A pack that wants a payload compared
   * across a boundary asks for this, since a body reduced to text
   * cannot be paired field by field.
   */
  asArg(): EffectArg | null;
  /**
   * The pieces of text the source wrote here, in order, with whatever
   * it interpolated between them left out. A string is one piece and a
   * template is one piece per hole plus one, so a reader that means to
   * put its own placeholders in the holes can. Null when the source
   * wrote neither.
   */
  parts(): readonly string[] | null;
  /**
   * What the source interpolated between those pieces, in order, each
   * as the call it was written as. There is one per gap, one fewer than
   * `parts` gives, and a hole the source wrote as something other than
   * a call is null rather than being dropped, so the two lists stay in
   * step.
   *
   * What a hole means is up to the pack. This only reports what was
   * written there, so a query that interpolates a table object can still
   * be read.
   */
  holes(): readonly (CallOps | null)[];
  /**
   * The same holes as values, in the same order, for a reader that
   * wants what the source settled a hole to rather than what call was
   * written there. A table name kept in a module constant needs this:
   * the hole is a name, so `holes` gives null for it and this gives the
   * constant.
   *
   * An adapter that has not implemented this leaves it out, and a
   * reader then has only the calls.
   */
  interpolated?(): readonly ValueOps[];
  /**
   * The one string, number or boolean this value comes to, with the
   * names and templates in it folded. Null when it comes to anything
   * else, or to more than one. `text` and `flag` read only what the
   * source wrote here, so a reader that wants a constant kept in another
   * file asks this.
   */
  evaluated?(): string | number | boolean | null;
  /**
   * What this value, read as the object a call passes, says for the
   * field `name`, or with a null name what the value itself is as text.
   * A library sends its default only for a field the object leaves out,
   * so a reader that applies the default needs to tell a field left out
   * from one set to something suss didn't read. An adapter that has not
   * implemented this leaves it out, and a reader takes every field as
   * unread.
   */
  fieldReading?(name: string | null): FieldReading;
  /**
   * What `evaluated` gives, with each name in `bindings` read as the
   * string it maps to, the way a loop variable is for one element of the
   * loop. An adapter with no evaluator to bind them in reads the value as
   * `name("nothing")` does.
   */
  evaluatedWith?(
    bindings: ReadonlyMap<string, string>,
  ): string | number | boolean | null;
  /**
   * What this value comes to read as a URL: its path in the IR's
   * template form, with a hole for each part the program works out, and
   * its host when it is absolute. With a site from
   * `CallOps.constructionSites`, it is read as the construction at that
   * site made the instance. Null when the adapter cannot read it.
   */
  url?(site?: string): UrlTarget | null;
  /**
   * What this value comes to read as a host, with `port` after it when
   * one is given, the way `hostOf` reads the host of
   * `http://host:port`. A port the source writes as the language's
   * literal for no value is left out. Undefined when it reads as no host,
   * or when the adapter cannot read it. `site` is read as `url` reads it.
   */
  host?(port: ValueOps | null, site?: string): string | undefined;
  /**
   * Whether this value comes to a string, whether or not every part of
   * it settles: `"/orders/#{id}"` does, and a hash or a value suss
   * cannot read does not. `site` is read as `url` reads it.
   */
  isString?(site?: string): boolean;
  /**
   * The calls written as statements of the body of the function, block,
   * class or file this value is, in source order, through the branches of
   * a conditional and not into a nested function or block. Empty for any
   * other value.
   */
  bodyCalls?(): readonly CallOps[];
  /**
   * Every call written in the function or block this value is, however
   * deep, through the blocks written inside it and not into a function
   * defined inside it, in source order. Empty for any other value, and
   * unset in an adapter that cannot say.
   */
  calls?(): readonly CallOps[];
  /** The call this block is written with, `test "x"` for its `do ... end`, or null for any other value. */
  blockCall?(): CallOps | null;
  /**
   * The text of a constant or a constant path the source writes at this
   * spot, as `Order` and `Billing::Order` are written in Ruby, or null
   * for anything else. A name for one is not read. Unset in a language
   * that writes no constants.
   */
  constantPath?(): string | null;
  /**
   * The object this value comes to, through names and through a call
   * that returns its argument, or null for anything else. A call into a
   * factory comes to nothing here.
   */
  object?(): ValueOps | null;
  /**
   * The function this value is: one written here, one a name comes to,
   * or the one a call into a factory gives back. Null for anything else.
   */
  function?(): ValueOps | null;
  /** The value as the source wrote it, before any name in it is followed. */
  source?(): string;
  /**
   * The value these ops are about, as a key that any two ops over the
   * same value share, the way `CallOps.site()` keys a call. A key that is
   * a node orders by `bySourceOrder`. Unset in an adapter that cannot say.
   */
  site?(): string;
  /**
   * The text of each item of a list written out at this spot, a spread
   * as written, or null when the source writes anything else here.
   */
  writtenItems?(): readonly string[] | null;
  /**
   * How the source wrote this value at this spot, without following
   * anything: a function written in place, a name, an object written
   * out, a JSX element, or anything else. A word the language keeps for
   * no value, such as `undefined`, is other.
   */
  form?(): ValueForm;
  /**
   * What the object written out here states under one of its own keys,
   * or null. A spread is not read. A name for an object gives null, since
   * only an object written at this spot is read.
   */
  ownProperty?(name: string): ValueOps | null;
  /**
   * The module this value was imported from, spelled as the import
   * statement spells it, when the value is a name the file imports.
   * Null for anything else.
   */
  importedFrom?(): string | null;
  /**
   * The value this one is an encoding of, and the encoding:
   * `JSON.stringify(x)` is `x` under `json`. Null when the source does
   * not write this value as a call of one of the language's encoders.
   * A producer serializes a message before it sends it, and a consumer
   * reads the fields back after decoding, so the value worth comparing
   * across a boundary is the one that went in.
   */
  encoded?(): Encoded | null;
  /**
   * The read this value is, `record.body` or `record["body"]` with the
   * key written out. A name set to one read, `const text = record.body`,
   * is that read, as a member read kept in a local is. Null for anything
   * else.
   */
  read?(): ValueRead | null;
  /**
   * The member read this value is written as in place: a read, as `read`
   * gives one but without following a name, or in a language that writes
   * a member read as a call with no arguments, that call, as Ruby writes
   * `Entry.id`. Null for anything else.
   */
  memberRead?(): ValueRead | null;
  /**
   * The collection this value is one element of, when it is a name a loop
   * or a callback is given one element at a time: `record` in
   * `for (const record of event.Records)`. Null for anything else.
   */
  element?(): ValueOps | null;
  /**
   * The collection whose elements a loop takes apart into names, when
   * this value is one of those names: `router` in `for name, router in
   * pairs`. Null for anything else.
   */
  elementPart?(): ValueOps | null;
  /** Whether the program declares this value as one of the origin's types, as `receiverIsFrom` asks of a receiver. */
  typed?(origin: Typed): boolean;
  /**
   * The keys the program reads off this value, `v.n`, `v["n"]` and a
   * destructure, at the value and through the one name it is kept in,
   * each once, in the order first read. A method called on the value, a
   * write to one of its keys, a rest element and a key worked out at run
   * time are not keys read.
   */
  keysRead?(): readonly string[];
  /**
   * The fields the program reads off this value as a `TypeShape` record,
   * marking optional fallbacks, presence guards and `requiredAnyOf` the
   * same way HTTP response reads do. Null when the adapter cannot say or
   * nothing is read off it.
   */
  readShape?(): TypeShape | null;
  /**
   * The shape the source writes this value in at this spot, without
   * following a name: a record for an object written out, a reference
   * for a name. Null when the adapter cannot say.
   */
  shape?(): TypeShape | null;
  /**
   * A member of this value by name: a method of a class, a class or
   * module nested in a Ruby module, a property of an object. `singleton`
   * asks for the class's own member, a Ruby class method or a TypeScript
   * static.
   */
  member?(name: string, singleton?: boolean): ValueOps | null;
  /** The values the function this value settles to returns. */
  returns?(): readonly ValueOps[];
  /**
   * Whether the function this value settles to returns a value on every
   * path without falling off the end or throwing, so `returns()` lists
   * every value it can give back.
   */
  alwaysReturns?(): boolean;
  /**
   * The calls outside test code that run the function this value is, or
   * null when nothing says which they are, or when one of them passes its
   * arguments in other positions, as one bound with `bind` does.
   */
  callers?(): readonly CallOps[] | null;
  /** The decorators written on the function this value settles to, in source order. */
  decorators?(): readonly Decorator[];
  /** Whether the body of the function this value settles to opens with the directive. */
  marked?(word: string): boolean;
  /** The tag a JSX element renders, which a component's name is written as. Null for any other value. */
  tag?(): ValueOps | null;
  /** On a function: the JSX elements it writes, or a function written inside it writes, whose tag is written `tag`, in source order. */
  elements?(tag: string): readonly ElementOps[];
  /** On a JSX element: the attributes it is written with, in source order, the first of each name. Empty for any other value. */
  attributes?(): readonly ValueEntry[];
  /**
   * On a JSX element written with children: the elements it is the
   * nearest such element around, in source order, wherever they are
   * written inside it. Empty for any other value.
   */
  elementsWithin?(): readonly ValueOps[];
  /**
   * The list this value comes to through names, without following a
   * call, with each entry the source writes in it. A spread is an entry
   * of its own. Null when the value comes to no list.
   */
  listed?(): ListedValues | null;
  /**
   * For a call, each value in the collection it returns, in order, when
   * the rules settle the call on one collection: `[items, users]` for
   * `load_routers()`. Null when they settle it on none.
   */
  returnedItems?(): readonly ValueOps[] | null;
  /**
   * The position of `fn`'s parameter this value is, named as the parameter
   * itself or as the rest of a destructure written for it. Null for any
   * other value.
   */
  parameterAt?(fn: ValueOps): number | null;
  /**
   * The name of `fn`'s parameter this value is, whether or not a call
   * can pass it by position, as Python's keyword-only parameters cannot.
   * Null for any other value.
   */
  parameterNamed?(fn: ValueOps): string | null;
  /** Whether this value is what the method `fn` is called on: `this`, `self`, or a Go method's receiver. */
  isReceiverOf?(fn: ValueOps): boolean;
  /** Whether the function this value is runs once for each object of its class, when the object is built. */
  isConstructor?(): boolean;
  /**
   * The parameter of a function handed in place that this value was kept
   * from, as `s.router` is after `r.Group(func(g chi.Router) { s.router =
   * g })`. Null when the value may be anything else.
   */
  callbackParameter?(): CallbackParameter | null;
  /**
   * Where this value is declared under a name: the file, and the name of
   * the variable, function or class, followed through imports, renames and
   * re-exports to the module that writes it. The name is null for a value
   * declared with no name of its own, such as an anonymous default export.
   * Null when no declaration in the run is behind it, such as an import
   * from a package that is not installed.
   */
  declaration?(): Declaration | null;
  /** The class this value settles to, as a discovery pattern asks about one. Null when it is not a class. */
  asClass?(): ClassValueOps | null;
  /**
   * The call the source writes at this spot, such as a list item
   * written `get("/x")`, or null when it writes anything else. A name
   * that refers to a call's result is not followed, unless `follow`
   * says `namesAndFields`: then a name or a field is read as the call it
   * was written as, `users.router` as the `APIRouter(...)` the module
   * assigns to `router`, the way `CallOps.receiver` reads a receiver.
   * `writtenAs` reads a call there as what the adapter's rules say it
   * was written as too, such as the construction a method returns, and
   * with a site, as the construction at that site made the instance.
   */
  asCall?(how?: AsCallFollowing): CallOps | null;
  /**
   * Each call a name or a field may have been written as, when it is
   * written as more than one, such as a name assigned twice, where
   * `asCall` with `follow` gives none, or a call to a function that returns
   * more than one. Empty where the adapter does not say.
   */
  asCalls?(): readonly CallOps[];
  /**
   * The other calls a name may have here, when each of its writes makes
   * the same call and `asCall` with `follow` gives the last one, such as a
   * router that a branch makes again. Empty where the adapter does not say.
   */
  earlierCalls?(): readonly CallOps[];
  /** Each call the source sets this name to, through other names alone. None when it is set to anything else as well. */
  callsNamed?(): readonly CallOps[];
  /** For a parameter, each value the function sets it to again, as `router = router.layer(auth)` does. Empty for any other value. */
  setAgainTo?(): readonly ValueOps[];
  /** Whether the source writes the language's literal for no value here: `None`, `nil`, `null` or `undefined`. */
  nothing?(): boolean;
  /**
   * The properties this value reads off `object`, through the calls,
   * comparisons, entries and template holes it is written from, each
   * once, in source order. `eq(users.id, id)` reads `id` off `users`,
   * and so does `User.id == user_id`. A function written in the value,
   * or a helper that builds it elsewhere, is not entered.
   */
  readsOff?(object: ValueOps): readonly string[];
  /**
   * The operands this value compares, one entry for each pair of
   * neighbouring operands with the operator between them, when the value
   * is a comparison: `User.id == x` is `User.id`, `==`, `x`. Empty for
   * any other value.
   */
  comparisons?(): readonly Comparison[];
  /**
   * The name of the class this value is, or is one of, as the adapter
   * reads it: `User` for `User`, and for a variable the class its
   * annotation or its assignment gives. A value declared as a type from
   * one of `notFrom`'s modules is no model, and gives null.
   */
  className?(notFrom: readonly string[]): string | null;
  /**
   * The string the class `className` reads assigns to `attribute` in its
   * own body: `recipes` for `__tablename__ = "recipes"`. Null when the
   * class assigns no string there.
   */
  classAttribute?(attribute: string, notFrom: readonly string[]): string | null;
  /** Whether the class `className` reads reaches one of the bases, as `ClassValueOps.inherits` says it of a class. */
  classInherits?(
    bases: readonly Inherits[],
    notFrom: readonly string[],
  ): boolean;
  /**
   * The path among the runtime object's that this value is: the one it
   * is spelled as, or the object's first path when the rules followed
   * the object into the value, as they do into a parameter that defaults
   * to `process.env`. Undefined when the value is not the object.
   */
  runtimePath?(object: RuntimeObject): string | undefined;
  /**
   * The one path among `paths` the value is, as `receiverGlobal` says it
   * of a receiver: spelled as it, `sys.stderr` or `stderr` after `from sys
   * import stderr`, or a value the rules followed that global into, such
   * as a parameter a caller passed it to. Null when two of them reach it,
   * and undefined when none does.
   */
  globalPath?(paths: readonly string[]): string | null | undefined;
  /**
   * Whether the value is written with a call to one of `calls` or sets
   * one of `options`: `z.string().default(8080)` calls `default`, and
   * `port({ default: 9100 })` sets it. The value's receivers, arguments,
   * entries and fallback branches count. A function written in the value
   * runs later, so nothing inside it does.
   */
  mentions?(words: CallsAndOptions): boolean;
  /**
   * The call this value is passed to as an argument, where the source
   * writes the value in place, and where it is passed: a function written
   * into `it("cancels", () => ...)` gives the `it` call at 1. Null when the
   * value is written anywhere else. A Ruby block is no argument. Unset in
   * an adapter that cannot say.
   */
  passedTo?(): PassedTo | null;
  /**
   * The innermost function, block or class body this function or block is
   * written in, or null for one written at the top of a file. A block, or
   * a function passed in place, is in the body its call is written in.
   * Unset in an adapter that cannot say.
   */
  enclosingBody?(): ValueOps | null;
}

/** The method names and option keys `ValueOps.mentions` looks for. */
export interface CallsAndOptions {
  readonly calls: readonly string[];
  readonly options: readonly string[];
}

/** A file, and the name a value is declared under there. */
export interface Declaration {
  readonly file: string;
  readonly name: string | null;
}

/** A JSX element a function writes, as a reader asks which props it passes. */
export interface ElementOps {
  /** The tag as the source writes it: `button`, `motion.div`. Empty when nothing states one. */
  tag(): string;
  /** The attributes the element writes, in source order, each with its value. */
  attributes(): readonly ElementAttribute[];
  /** The attributes the element writes, by name, in source order. */
  props(): readonly string[];
  /** The values the element spreads into its props, in source order. */
  spreads(): readonly ValueOps[];
  /** Whether anything between its tags reaches it as children. */
  hasChildren(): boolean;
}

/** One attribute an element writes. One written with no value is its own value. */
export interface ElementAttribute {
  readonly name: string;
  readonly value: ValueOps;
}

/**
 * A library base a class's ancestry reaches: one of `named`, as one of
 * the modules in `from` exports it. Ruby has no imports, so `from` lists
 * the library's own constant: `ViewComponent` for `ViewComponent::Preview`.
 * A declaration that says what a class extends lists these, and a class
 * matches when it reaches any one of them.
 */
export interface Inherits {
  readonly from: readonly string[];
  readonly named: readonly string[];
}

/** A class, as the facts answer the questions a discovery pattern asks it. */
export interface ClassValueOps {
  /** Whether the class's ancestry reaches any one of the bases, through any of the project's own classes between and every body written for the class. */
  inherits(bases: readonly Inherits[]): boolean;
  /**
   * Whether the class's declaration writes a base class: `class Account
   * < ApplicationRecord`, `class Item(Base)`, `class A extends B`. A Ruby
   * module writes none, and neither does a class reopened without one.
   */
  writesBase(): boolean;
  /** The methods the class writes itself, instance ones or the class's own, in source order. */
  members(kind: "instance" | "singleton"): readonly ModuleMember[];
  /**
   * The classes the class body writes as statements of its own, in source
   * order, each under the name the body declares it with: `class TestB:`
   * inside `class TestA:` in Python, a class or module inside a Ruby class
   * or module. `asClass()` on the value reads it as a class. A class
   * written inside a method, a block or a branch of the body is not one of
   * them. TypeScript writes no class declaration in a class body, so its
   * classes have none.
   */
  classes(): readonly ModuleMember[];
  /**
   * The method the class runs under the name: the first of that name it
   * writes, else the one the nearest project class it extends writes,
   * each base in the order the class writes them and through its own
   * bases before the next. Null when none of them writes one.
   */
  method(name: string, kind: "instance" | "singleton"): ValueOps | null;
  /** The string the class body assigns to the name, shared or the class's own, or null. */
  attribute?(name: string): string | null;
  /**
   * The name the class is declared under, with every namespace around it
   * in Ruby, as `Billing::Engine`. Null when the facts state none.
   */
  name(): string | null;
  /**
   * The calls the class body makes outside every method, in source
   * order: its statements, through the branches of a conditional, and in
   * Ruby the statements of each block one of them is written with, as
   * `included do`. A TypeScript class's statements are those of its
   * static blocks.
   */
  bodyCalls(): readonly CallOps[];
  /**
   * The calls the class body assigns to a name of its own, in source
   * order: `items = relationship("Item")` in Python, a field initialized
   * by a call in TypeScript, a constant in Ruby.
   */
  fieldCalls(): readonly FieldCall[];
}

/** A call a class body assigns to one of the class's own names. */
export interface FieldCall {
  readonly name: string;
  readonly call: CallOps;
}

/** A member asked for by name, `singleton` for the class's own member rather than an instance's. */
export interface ModuleMemberName {
  readonly name: string;
  readonly singleton: boolean;
}

/** One name a module or a class has, with the value behind it. */
export interface ModuleMember {
  readonly name: string;
  readonly value: ValueOps;
  /** The line the value's declaration starts on, or null when the adapter cannot say. */
  readonly line: number | null;
}

/** One file, as the questions a discovery pattern asks about it. */
export interface ModuleOps {
  /** The file's absolute path, for a file glob. */
  path(): string;
  /** Every name the file exports, with the value behind it. */
  exports(): readonly ModuleMember[];
  /**
   * The value at a path of names: the export, then a member of each value
   * in turn, then `member` of that when it is given. Null when a step
   * finds nothing. Where the path leads to two values, such as a class
   * written twice, the first that has the member is the answer.
   */
  export(path: readonly string[], member?: ModuleMemberName): ValueOps | null;
  /** The calls the module body runs outside every function, or every call the file writes for `file`, in source order. */
  calls(scope?: CallScope): readonly CallOps[];
  /**
   * The calls written as the file's own statements, in source order,
   * through the branches of a conditional and not into a function, a
   * block or a class. `calls` also lists the calls inside those, such as
   * an argument's.
   */
  bodyCalls(): readonly CallOps[];
  /** The classes and modules the file writes, nested ones included, in source order. */
  classes(): readonly ClassValueOps[];
  /** The JSX elements the file writes that no element written with children encloses, in source order. Empty in a language that writes no JSX. */
  elements(): readonly ValueOps[];
  /**
   * Each name the file imports by name from one of the modules, under the
   * name the file uses for it, mapped to the name the module exports:
   * `import { Route as R }` gives `R` to `Route`. Empty where the adapter
   * does not say.
   */
  importedNames(modules: readonly string[]): ReadonlyMap<string, string>;
  /**
   * The names the file binds to one of the modules imported whole, as
   * `import fastapi` binds `fastapi` and `import fastapi as fa` binds
   * `fa`. Empty where the adapter does not say.
   */
  importedWhole?(modules: readonly string[]): ReadonlySet<string>;
  /**
   * Whether the file binds the name at its top level: imports it, or
   * declares a variable, a function or a class under it there. A test
   * file that does is not using the runner's global of that name. Unset
   * where the adapter does not say.
   */
  bindsAtTopLevel?(name: string): boolean;
  /** Whether the file opens with the directive. */
  marked(word: string): boolean;
  /** The functions the file writes whose body opens with the directive, in source order. */
  markedFunctions(word: string): readonly MarkedFunction[];
  /**
   * The functions and classes the file writes under decorators, nested
   * ones included, in source order. Empty in a language that writes no
   * decorators.
   */
  decorated(): readonly DecoratedDefinition[];
  /**
   * Said by a reader before it asks what made the receiver of every
   * decorator, or every call, the file writes whose method is one of
   * `methods`. An adapter that asks a separate question for each receiver
   * can ask about all of them at once. Leaving it out changes only how
   * fast a run is.
   */
  readingReceivers?(
    methods: ReadonlySet<string>,
    of: "decorators" | "calls",
  ): void;
  /**
   * Whether the file's text has the word anywhere. A file whose adapter
   * cannot answer from the text says yes, so a reader that asks first
   * only ever skips a file that cannot match.
   */
  mentions(word: string): boolean;
}

/** A function or class written under decorators, with each decorator in source order, the top one first. */
export interface DecoratedDefinition {
  readonly definition: ValueOps;
  /** The name the function or class is declared under, or null where the adapter cannot say. */
  readonly name: string | null;
  readonly decorators: readonly Decorator[];
}

/** A decorator as the source writes it: a call, `@router.get("/x")`, or any other value, `@staticmethod`. */
export type Decorator =
  | { readonly form: "call"; readonly call: CallOps }
  | { readonly form: "value"; readonly value: ValueOps };

/**
 * Which calls a module's ops list: the ones the module body runs, outside
 * every function, or every call the file writes, the ones inside
 * functions too.
 */
export type CallScope = "moduleBody" | "file";

/** A function whose body opens with a directive, with the variable or property it is assigned to. */
export interface MarkedFunction {
  readonly value: ValueOps;
  readonly assignedName: string | null;
}

/** What an encoder was handed, and how it encoded it. */
export interface Encoded {
  /** The encoding, such as `json`. */
  readonly codec: string;
  /** The value that went in. */
  readonly value: ValueOps;
}

/** What a decoder was handed, and what it gives back. */
export interface Decoded {
  /** The encoding, such as `json`. */
  readonly codec: string;
  /** The encoded value the call was handed. */
  readonly value: ValueOps;
  /** What the call gives back, which the program reads the message's fields off. */
  readonly result: ValueOps;
}

/** A read of one key off an object, as the source writes it. */
export interface ValueRead {
  readonly key: string;
  readonly object: ValueOps;
}

/** How the source wrote a value where it is read. Only TypeScript writes an element. */
export type ValueForm = "function" | "name" | "object" | "element" | "other";

/** One entry of an object a call states. */
export interface ValueEntry {
  /**
   * What the entry is called. A key the source computes,
   * `{ [table]: ... }`, is read the way any other name is.
   */
  readonly key: string | null;
  /** What the entry says. */
  readonly value: ValueOps;
}

/** A list as the source writes it, which `ValueOps.listed` gives. */
export interface ListedValues {
  /** Which list it is, the same for every value that comes to it, so a reader can tell a list it is already inside. */
  readonly key: string;
  /** The entries in source order. */
  readonly entries: readonly ListedEntry[];
}

/** One entry of a list: a value written in place, or a spread of another collection, `...more`. */
export interface ListedEntry {
  readonly form: "value" | "spread";
  /** The value, or for a spread the collection it unpacks. */
  readonly value: ValueOps;
}

/**
 * An object's entries as they are once the object is built. A key
 * written twice, directly or through a spread, keeps the place it was
 * first written at and takes the value written last, which is what
 * JavaScript, Python and Ruby all do. An entry whose key nothing settles
 * stays where it is, since it cannot be matched against another.
 */
export function lastValueWins<T extends { readonly key: string | null }>(
  entries: readonly T[],
): T[] {
  const kept: T[] = [];
  const placeOf = new Map<string, number>();
  for (const entry of entries) {
    const place = entry.key === null ? undefined : placeOf.get(entry.key);
    if (place !== undefined) {
      kept[place] = entry;
      continue;
    }
    if (entry.key !== null) {
      placeOf.set(entry.key, kept.length);
    }
    kept.push(entry);
  }
  return kept;
}

/**
 * One call site, as the questions a chain asks about it.
 *
 * An adapter builds one of these per call and hands it to the
 * recognizer through its context. Every member is about the call in
 * hand, so there is no node to pass around and no place for a pack to
 * reach past what it declared.
 *
 * Two members give back another `CallOps`, which is how these questions
 * reach a call next to this one. A chain of calls and a command object
 * are both these same questions asked one step along, so neither needs
 * a question of its own.
 */
export interface CallOps {
  /** Which method the call reaches for, spelled as the source spells it. */
  method(): string | null;
  /**
   * The member reads the program writes the property at the end of
   * `path` through, anywhere in the run, each as ops whose callee is
   * the read of `path[0]`: `axios.defaults` for `axios.defaults.baseURL
   * = url` and `["defaults", "baseURL"]`. Only `defaultBase` and
   * `baseReset` paths are noted, a `baseReset` call counts, and unset
   * finds none.
   */
  propertyWrites?(path: readonly string[]): readonly CallOps[];
  /** Whether the receiver came from where the origin says. */
  receiverIsFrom(origin: ReceiverOrigin): boolean;
  /**
   * Whether the receiver's import statement and written value say it came
   * from the origin, or undefined when they leave it open. Asks no rules.
   */
  receiverSettledFrom?(origin: Imported | ConstructedFrom): boolean | undefined;
  /**
   * The one path among `paths` the receiver is: spelled as it, or a value
   * the rules followed that global into, such as a parameter a caller
   * passed `process.stdout` to. Null when two of them reach it, and
   * undefined when none does.
   */
  receiverGlobal?(paths: readonly string[]): string | null | undefined;
  /**
   * Whether the callee itself came from where the origin says. A pack
   * that steps to an argument such as `new GetCommand(...)` asks this
   * first, so it never reads a command from some other library.
   */
  isFrom(origin: ReceiverOrigin): boolean;
  /**
   * Whether the callee's import statement and written value say it was
   * imported as the origin asks, or undefined when they leave it open.
   * Asks no rules, as `receiverSettledFrom` asks none of a receiver.
   */
  calleeSettledFrom?(origin: Imported): boolean | undefined;
  /** How many arguments the call passes. */
  argumentCount(): number;
  /**
   * How many arguments the call passes by position, with splats and
   * keywords left out. Unset where `argumentCount` already counts only
   * those.
   */
  positionalCount?(): number;
  /**
   * What this call decodes, when it calls one of the language's decoders:
   * `JSON.parse(x)`, `json.loads(x)` and Ruby's `JSON.parse(x)` decode `x`
   * under `json`. Null for any other call.
   */
  decodes?(): Decoded | null;
  /** The name the argument in this position gives. */
  nameAt(index: number, unsettled: UnsettledName): string | null;
  /** The callee, as the source writes it. */
  calleeText(): string;
  /**
   * The call the receiver is, or null when the receiver is not a call.
   * A receiver the source wrote into a variable comes back as the call
   * it was written as.
   */
  receiver(): CallOps | null;
  /**
   * Each call the receiver may have been written as, for a receiver
   * written as more than one, such as a name assigned twice, where
   * `receiver` gives none. Empty where the adapter does not say.
   */
  receiverCalls?(): readonly CallOps[];
  /**
   * The value the method is called on, as the source writes it: `db` in
   * `db.query(User)`, and `Orders.query()` in `Orders.query().first()`.
   * Null for a call that is not a method call, and unset in an adapter
   * that cannot say.
   */
  receiverValue?(): ValueOps | null;
  /**
   * The call these ops are about, as a key that any two ops over the
   * same call share. A walk up the receivers keeps the keys it has
   * passed, since `x = x.next()` makes `x.next()` its own receiver.
   * Unset in an adapter that cannot say, and the walk then compares the
   * ops themselves.
   */
  site?(): string;
  /**
   * Whether the call, which `bodyCalls()` lists among a body's
   * statements, is written inside another statement of that body, such
   * as an `if` or a Ruby `begin`, rather than as one of its own.
   */
  nestedBodyCall?(): boolean;
  /**
   * The call made on what this call returns, when the source writes one
   * there: `.set(v)` for `db.update(t)` in `db.update(t).set(v)`. Null
   * when the result is stored, returned or passed instead, and unset in
   * an adapter that cannot say.
   */
  chainedOn?(): CallOps | null;
  /**
   * The receiver as the source wrote it, when it is a member read rather
   * than a call: `db.user` in `db.user.findMany()`. Its `method()` is the
   * member's name, `user`, and its receiver questions are about the
   * object the member is read off, `db`. Ruby writes `db.users` as a call
   * with no arguments, and then this is that call. Null when the
   * receiver is neither, and unset in an adapter that cannot say.
   */
  member?(): CallOps | null;
  /** The path of the file the call is written in, or null when the adapter cannot say. */
  file?(): string | null;
  /**
   * The call the argument in this position is, or null when that
   * argument is neither a call nor a construction. `new
   * GetObjectCommand(...)` comes back as a call whose callee is the
   * class, the same as any other call.
   */
  argument(index: number): CallOps | null;
  /**
   * Said by a chain that steps to the arguments of every call it sees,
   * before it reads the first one: at every call the walk visits, it
   * will read the arguments from `first` through `last`, or to the end
   * when `last` is left out. An adapter that asks a separate question
   * for each read can ask about all of them at once. Leaving it out
   * changes how fast a run is and nothing else.
   */
  readingArguments?(first: number, last?: number): void;
  /**
   * Said by a chain before it asks what made a receiver: at every call
   * the walk visits whose method is one of `methods`, spelled as the
   * source spells it, it will ask about the receiver. An adapter can
   * then ask about all of them at once, and leaving it out changes only
   * how fast a run is.
   */
  readingReceivers?(methods: ReadonlySet<string>): void;
  /**
   * The call the callee itself was written as, or null when nothing
   * wrote it as one. A class a factory made is the case: `new
   * User({...})` says nothing about what `User` is, and the
   * `model("User", schema)` call it was declared as says everything.
   */
  callee(): CallOps | null;
  /**
   * The constructions of the class whose method makes this call, each as
   * a site `ValueOps.url` can read a value under. A URL the class takes
   * in its constructor can differ between them. Empty outside a class,
   * or for a class nothing in the run constructs.
   */
  constructionSites?(): readonly string[];
  /**
   * The branches and `?:` in the function the call is written in whose
   * arm changes what the call's arguments come to, and which the
   * evaluator could not settle. Null, or unset, where the adapter has no
   * evaluator to ask.
   */
  forks?(): CallForks | null;
  /** The same call, with every value read as if each fork with a listed key took that arm. */
  takingArms?(arms: ReadonlyMap<string, number>): CallOps;
  /**
   * The same call once for each file of a folder that a loop around it
   * loads, with every value read as it is that time:
   * `app.include_router(module.router)` with each module's own router.
   * Null for a call that runs for no such file, and when suss can't read
   * which files those are.
   */
  eachTime?(): readonly CallOps[] | null;
  /**
   * The files whose code the call runs, such as `load file` in a loop over
   * a folder, or null for a call that runs none. `bound` has the loop
   * variables the reader has settled, by name.
   */
  filesRun?(bound: ReadonlyMap<string, string>): FilesRun | null;
  /** Where the call unpacks a collection into its arguments, or unset where the adapter cannot say. */
  splats?(): Splats;
  /**
   * Whether the call goes to a name the program bound, rather than to
   * an expression written in place. `useAppStore(...)` does;
   * `create()(...)` does not, even though both are bare calls.
   */
  namedCallee?(): boolean;
  /**
   * The one export of these modules an import binds the callee to, as
   * `GetCommand` for `new Get(...)` after `import { GetCommand as Get }`.
   * A parameter, or any other name no import binds, gives null.
   */
  calleeImportedAs?(modules: readonly string[]): string | null;
  /**
   * The one export of these modules that the file's own import statement
   * binds the callee to: `cleanEnv` for `load(...)` after `import {
   * cleanEnv as load } from "envalid"`. It reads the import and nothing
   * past it, so a project module that re-exports the name gives null,
   * and the store is asked nothing.
   */
  calleeImport?(modules: readonly string[]): string | null;
  /** The module the callee is imported from, as the import writes it, or null for a callee no import is known to bind. */
  calleeImportedFrom?(): string | null;
  /**
   * The calls written in the project function the call reaches, nested
   * functions included, in source order, or none for any other callee.
   */
  callsInCallee?(): readonly CallOps[];
  /**
   * The project function the call reaches, whose calls `callsInCallee`
   * lists. A call to a function that returns a closure reaches that
   * function and not the closure. Null for any other callee, and
   * undefined, or unset, in an adapter that cannot say.
   */
  functionCalled?(): ValueOps | null | undefined;
  /**
   * The call the project function this call reaches returns, when that
   * function hands it its own parameters in order and nothing else, as
   * `def api_route(path): return ns.route(path)` does for
   * `api_route("/x")`. The library then gets what this call passes.
   * Null for any other call.
   */
  returnedCall?(): CallOps | null;
  /**
   * Each call a call to a project function may give, when branches or
   * builds of that function give more than one. Empty for a call made on
   * another call, and where the adapter does not say.
   */
  returnedCalls?(): readonly CallOps[];
  /**
   * Whether what this call builds is dropped when the function that
   * builds it returns: it is written to one name of that function, which
   * nothing passes on or calls, and every method called on it is one of
   * `owned`. Something built at the top of a file never is. Unset in an
   * adapter that cannot say.
   */
  dropped?(owned: ReadonlySet<string>): boolean;
  /**
   * The function the call is written in, keyed the way `site()` keys a
   * call, or null for a call at the top of a file. Unset in an adapter
   * that cannot say.
   */
  callerSite?(): string | null;
  /**
   * The innermost function, block or class body the call is written in,
   * however deep inside an expression, or null for a call at the top of
   * a file. Unset in an adapter that cannot say.
   */
  enclosingBody?(): ValueOps | null;
  /**
   * Whether the text of the file the call is in contains the word, which
   * asks nothing of the store. Undefined means the adapter cannot say.
   */
  mentions?(word: string): boolean;
  /**
   * The properties the function argument in this position reads off
   * its first parameter, one per distinct first segment: `(s) =>
   * s.bears.count` reads `bears`, and a parameter used whole reads
   * `*`. Null when the argument is not a function of one plain
   * parameter.
   */
  parameterReadsAt?(index: number): readonly string[] | null;
  /**
   * One property of the object literal passed at this position. A
   * property bag is not a call, so nothing else here reaches into one.
   */
  propertyAt(
    index: number,
    property: string,
    unsettled: UnsettledName,
  ): string | null;
  /**
   * The value the argument in this position states, or null when the
   * call passes none. `propertyAt` reads one name out of a property
   * bag, which covers a pack that wants one; this hands the bag over
   * for a pack whose rule has to walk it.
   */
  valueAt(index: number): ValueOps | null;
  /**
   * The value the call passes under this keyword, `query=` in Python or
   * `query:` in Ruby, or null when it passes none. Unset in a language
   * whose calls take no keywords.
   */
  keywordAt?(name: string): ValueOps | null;
  /**
   * The keywords the call passes, in the order it writes them: `id` and
   * `name` for `filter_by(id=1, name=n)` in Python, and the keys of the
   * hash a Ruby call ends with. Unset in a language whose calls take no
   * keywords.
   */
  keywordNames?(): readonly string[];
  /**
   * The call this call's result is passed to as an argument, where the
   * source writes the two in place, and where it is passed: a position,
   * or a keyword. Null when the result is kept in a name, returned, or
   * not passed to a call at all, and unset in an adapter that cannot say.
   */
  passedTo?(): PassedTo | null;
  /**
   * The block the call is written with, as a function, or null when it
   * has none. Unset in a language whose calls take no blocks.
   */
  block?(): ValueOps | null;
  /**
   * The pairs the call passes whose key is a value rather than a keyword,
   * in the order the call writes them: `"status" => "health#show"` and
   * `Sidekiq::Web => "/sidekiq"` in Ruby. A pair keyed by a plain string
   * is read under `keywordAt` as well. Unset in a language whose calls
   * pass no such pairs.
   */
  pairArgs?(): readonly PairArg[];
  /**
   * The collection the call runs its block, or the function it is
   * handed, once per element of, with the variables that take each
   * element and its position: `%w[a b].each_with_index do |name, i|` in
   * Ruby, `xs.forEach((name, i) => ...)` in TypeScript. Null when the
   * call runs nothing once per element.
   */
  loopsOver?(): Loop | null;
  /**
   * The one call behind the receiver the origin accepts, however many
   * name, construction, or query hops separate them, such as Mongoose's
   * `model(...)` behind a document. Null when nothing
   * behind the receiver matches, when two distinct calls do (picking
   * one would depend on the order facts arrived), and for an origin
   * kind with no construction to hand back.
   */
  anchorCall?(origin: ReceiverOrigin): CallOps | null;
  /**
   * The class the argument in this position refers to, or null when it
   * refers to none the run declares. An ORM that takes an entity class,
   * `InjectRepository(Order)`, keeps the table on the class itself.
   */
  classAt?(index: number): ClassOps | null;
  /**
   * Said by a recognizer about an effect it built from this call: the
   * value the call states for each column the effect writes or picks
   * rows by. The adapter asks where each value came from and records it
   * on the transition. Leaving it out changes only that record.
   */
  statesSlots?(effect: Effect, slots: readonly StatedSlot[]): void;
}

/** Two neighbouring operands of a comparison and the operator between them. */
export interface Comparison {
  readonly left: ValueOps;
  readonly operator: string;
  readonly right: ValueOps;
}

/** The call a result is passed to, at a position or under a keyword. */
export interface PassedTo {
  readonly call: CallOps;
  readonly at: number | { readonly keyword: string };
}

/** A function handed in place, and the position of one of its parameters. */
export interface CallbackParameter {
  readonly fn: ValueOps;
  readonly at: number;
}

/** A pair a call passes, `key => value`, whose key is a value of its own. */
export interface PairArg {
  readonly key: ValueOps;
  readonly value: ValueOps;
}

/** A call that runs a function once per element of a collection. */
export interface Loop {
  /** The collection, as the call's receiver writes it. */
  readonly over: ValueOps;
  /** The variable each element is given. */
  readonly element: string;
  /** The variable each element's position is given, or null when none is. */
  readonly position: string | null;
}

/**
 * A read somewhere down a callee whose key the call decides, as
 * `requireEnv("TABLE")` decides what `process.env[name]` reads. When
 * several calls lead to the read, it belongs to the one that fills in
 * the last part of the key.
 */
export interface FilledRead {
  /** Every key the read can have when it runs from this call, or null when the call leaves the key unread. */
  readonly entries: readonly string[] | null;
  /** Why `entries` is null. */
  readonly unread?: UnreadReason | undefined;
  /** The read, for whether it copes with a missing value and which object it reads. */
  readonly site: ReadOps;
}

/**
 * One read site, `o.n`, `o["n"]`, `const { n } = o` or `o[k]`, as the
 * questions a runtime-read chain asks about it. An adapter hands one out
 * for each property read its walk visits, and for a call, since a read
 * through a helper is reported at the call.
 */
export interface ReadOps {
  /** Whether the object read off is the runtime object: spelled as one of its paths, or a value the rules followed one into. */
  isOff(object: RuntimeObject): boolean;
  /**
   * The one path among `paths` the object is, as `receiverGlobal` gives
   * it for a receiver: null when two reach it, undefined when none does.
   */
  objectPath(paths: readonly string[]): string | null | undefined;
  /**
   * The key the site reads as the source writes it, or null for a key
   * the program works out at run time. Undefined when the site reads no
   * entry at all, as a call does.
   */
  entry(): string | null | undefined;
  /**
   * Whether the site reads at a key, `o["n"]` or `o[k]`, rather than a
   * member, `o.n`. A chain over a mapping, such as Python's `os.environ`,
   * reads an entry only at a key, since its members are its methods.
   */
  byKey(): boolean;
  /**
   * What a key the program works out comes from: `name` in
   * `os.environ[name]`. Null where the source writes the key out, and
   * where the site doesn't read an entry.
   */
  computedKey(): ValueOps | null;
  /**
   * The reads off this site's own value that the adapter's walk hands no
   * site of its own: in TypeScript the element access and the binding
   * elements under `process.env`. Empty where the walk visits every read.
   */
  readsOff(): readonly ReadOps[];
  /** Whether the program copes with the read coming back empty, by the adapter's own rule. */
  defaulted(): boolean;
  /** The value the program uses when the read comes back empty, when the source writes one at the read. */
  fallback(): ValueOps | null;
  /** The value assigned to the site when it is the left side of an assignment, else null. */
  assigned(): ValueOps | null;
  /** The site as the source wrote it. */
  source(): string;
  /**
   * At a call, the reads off the object somewhere down the callee whose
   * key this call decides. Empty at any other site, and null when the
   * adapter can't say either way. It is asked here rather than of the
   * call's ops so that no adapter has to state a call's facts first.
   */
  readsFilledIn(object: RuntimeObject): readonly FilledRead[] | null;
  /**
   * At a read whose key the callers decide, why there may be more callers
   * than the ones that `readsFilledIn` gives the read at. Null when
   * nothing says that there are, and unset when the adapter can't say.
   */
  unreadCallers?(): UnreadReason | null;
  /**
   * The call the site is, or null at a property read. A chain asks its
   * name here first, since building a call's ops can state its facts.
   */
  call?(): CallOps | null;
}

/**
 * The property an adapter puts a site's read ops on, in the context it
 * hands an access recognizer.
 */
export interface ReadOpsCarrier {
  read?: ReadOps;
}

/** A column an effect writes or picks rows by, and the value stated for it. */
export interface StatedSlot {
  readonly slot: "field" | "selector";
  readonly name: string;
  readonly value: ValueOps;
}

/** One class a call refers to, as the questions a pack can ask about it. */
export interface ClassOps {
  /** The name the class is declared under, or null when it has none. */
  name(): string | null;
  /**
   * The one decorator call on the class that the origin accepts, such
   * as `@Entity("orders")`. Null when none does, or when two do.
   */
  decorator(origin: ReceiverOrigin): CallOps | null;
}

/** The rows of a fact database, as the ops over the facts read them. */
export interface FactRows {
  /** The rows of `relation` whose column `column` is `value`. */
  lookup(
    relation: string,
    column: number,
    value: string,
  ): readonly (readonly unknown[])[];
}

/**
 * What an adapter hands the ops in `@suss/recognize/ops`: its facts, and
 * the reads only it can make. The recognize package's DESIGN.md has the
 * fact behind each op.
 */
export interface FactSource {
  readonly db: FactRows;
  /** Make sure the facts about this key are in `db`. An adapter that states every fact up front does nothing. */
  read(key: string): void;
  /** The key a name or field was written as, by the adapter's own rules, or null. */
  writtenAs(key: string): string | null;
  /**
   * The keys of the member reads the program writes the property at the
   * end of `path` through, as `CallOps.propertyWrites` says. Unset finds
   * none.
   */
  propertyWritesOf?(path: readonly string[]): readonly string[];
  /** Every key a name or field was written as, for one written as more than one, where `writtenAs` gives none. Unset says nothing. */
  writtenAsEach?(key: string): readonly string[];
  /** The keys of the parameters a value passes on its way to what it was written as. Unset says nothing. */
  parametersBehind?(key: string): readonly string[];
  /** The other constructions a name may have, when its writes build the same thing and `writtenAs` gives the last of them. Unset says nothing. */
  builtEarlier?(key: string): readonly string[];
  /** The keys of the values in the collection a call returns, in order, or null when the rules settle the call on no one collection. Unset says nothing. */
  returnedItemsOf?(call: string): readonly string[] | null;
  /**
   * What `writtenAs` gives for the key when its object is the instance
   * the construction at `site` made, so a field each construction sets
   * differently settles.
   */
  writtenUnder?(key: string, site: string): string | null;
  /**
   * Every call the anchor rules reach behind a value. An adapter may leave
   * out the calls its own check of the origin turns down; the ops check
   * each one that comes back against the origin as well.
   */
  anchorCalls(key: string, origin: ReceiverOrigin): readonly string[];
  /** Whether the value at this key was imported from the module. */
  importedFrom(key: string, module: string): boolean;
  /**
   * The names the value at this key was imported under from the module,
   * as the module exports them: `*` for the module itself. Empty when it
   * came from somewhere else.
   */
  importedAs(key: string, module: string): readonly string[];
  /** Whether a written-out value is an object, a list, or neither. */
  shapeOf(key: string): "object" | "list" | null;
  /**
   * The method a stated member read spells, for an adapter that states a
   * class's own method under a spelling of its own. Null leaves the read
   * out. Unset takes every name as it is stated.
   */
  memberName?(stated: string): string | null;
  /**
   * Whether the language writes a member read as a call with no
   * arguments, as Ruby writes `user.name`. Unset reads such a call as a
   * call.
   */
  readsMembersAsCalls?: boolean;
  /**
   * The class a callee makes one of, for a language that makes one by
   * calling a method on the class: `Connection` for the `new` in
   * `PG::Connection.new`. Null for any other callee, and unset where
   * calling the class itself makes one.
   */
  constructedClass?(callee: string): string | null;
  /** The source text at the key. */
  textOf(key: string): string;
  /**
   * What the source calls the value at the key, when all reads of a local
   * have the key of its value: `rows` for the call in `rows =
   * db.query(User)`, which `rows.first()` then reads a member off. Null
   * for a value written where it's used, and unset in an adapter that
   * gives every local a key of its own.
   */
  localOf?(key: string): string | null;
  /** The line the node at the key starts on, or null when the key has no node. */
  lineOf?(key: string): number | null;
  /**
   * The JSX elements the function at the key writes, in source order,
   * with their `writesElement`, `jsxElement`, `jsxAttribute`, `jsxSpread`
   * and `jsxChild` rows stated. Unset in a language that writes no JSX.
   */
  elementsOf?(func: string): readonly string[];
  /**
   * Where the value at the key is declared, as `ValueOps.declaration`
   * says, for an adapter that states a module's exports on demand. Unset
   * reads it from `imports`, `exportsAs` and `binds`, which an adapter
   * that states every fact up front has already stated.
   */
  declarationOf?(key: string): Declaration | null;
  /** The text of each item of the list written at the key, or null when it is not a list. Unset reads none. */
  writtenItemsOf?(key: string): readonly string[] | null;
  /** How the source wrote the value at the key, as `ValueOps.form` says. Unset reads every value as other. */
  formOf?(key: string): ValueForm;
  /**
   * The text of the constant or constant path written at the key, or at
   * the argument `at` says the value was read off, as
   * `ValueOps.constantPath` says. Unset reads none.
   */
  constantPathOf?(key: string, at?: ArgumentRead): string | null;
  /** The string, number or boolean written at the key, or null when it is not one. */
  literalOf(key: string): string | number | boolean | null;
  /** Whether the language's literal for no value is written at the key. Unset reads none. */
  writesNothing?(key: string): boolean;
  /**
   * Whether what the call at the key builds is dropped when its function
   * returns, as `CallOps.dropped` says. Unset drops nothing.
   */
  dropped?(call: string, owned: ReadonlySet<string>): boolean;
  /** The name the value gives, read the adapter's way. A key the source computes, `{ [table]: ... }`, is read through this too. */
  nameOf(key: string, unsettled: UnsettledName): string | null;
  /** Every string the value can be, when the adapter limits it to a few. */
  namesOf?(key: string, cap: number): readonly string[] | null;
  /** The value as an effect argument. */
  argOf(key: string): EffectArg | null;
  /**
   * The key of the value the call at `key` encodes, and the encoding,
   * when the call is one of the language's encoders. Each adapter keeps
   * its encoders in one table beside its other language words.
   */
  encodedOf?(key: string): { codec: string; value: string } | null;
  /**
   * The key of the value the call at `key` decodes, and the encoding,
   * when the call is one of the language's decoders. Each adapter keeps
   * its decoders in one table beside its encoders.
   */
  decodedOf?(key: string): { codec: string; value: string } | null;
  /**
   * Whether the value at the key is declared as one of the origin's
   * types, as `typedAs` asks of a call's receiver. Unset in a language
   * that declares none, where the ops check what the value was made by.
   */
  valueTypedAs?(key: string, origin: Typed): boolean;
  /**
   * The read sites on the value at the key and on each reference to the
   * one name it is kept in, `v.n`, `v["n"]` and the elements of a pattern
   * it initializes, each stated, with a call's callee and an assignment's
   * target left out. An adapter that states a read only when something
   * asks about it lists them here. Unset, the ops read the sites off the
   * rows: off the value, off each name `binds` takes to it, and off each
   * reference `binds` takes to that name.
   */
  readSitesOf?(key: string): readonly string[];
  /** The fields read off the value at the key, as `ValueOps.readShape` says. */
  readShapeOf?(key: string): TypeShape | null;
  /** The shape the value at the key is written in there, as `ValueOps.shape` says. */
  typeShapeOf?(key: string): TypeShape | null;
  /** Whether the function at the key returns a value on every path, as `ValueOps.alwaysReturns` says. */
  alwaysReturns?(key: string): boolean;
  /** Whether the value at the key is spelled as this global path, the language's way. */
  spellsGlobal?(key: string, path: string): boolean;
  /**
   * Whether the call at the key goes to this global with no receiver, as
   * `print(x)` or `puts x` does. Python keys a bare name by its scope,
   * so the call is what can say whether the name is the builtin.
   */
  callsGlobal?(call: string, path: string): boolean;
  /**
   * How many arguments the call at the key passes by position, with
   * splats and keywords left out. Unset where the ops' `argumentCount`
   * already counts only those.
   */
  positionalCount?(call: string): number;
  /**
   * The global paths whose value the rules followed into the value at the
   * key, through names and the parameters callers passed it to. Every
   * adapter follows the output streams, and TypeScript the environment
   * objects too.
   */
  globalsReaching?(key: string): readonly string[];
  /**
   * The names of the handed-in parameters whose value the rules followed
   * into the value at the key: a helper's parameter a unit passes its
   * bindings to, or a local set to one.
   */
  handedReaching?(key: string): readonly string[];
  /** The one string, number or boolean the evaluator settles the value at the key to, or null. */
  evaluatedOf?(key: string): string | number | boolean | null;
  /** `evaluatedOf`, with each name in `bindings` read as the string it maps to. */
  evaluatedWith?(
    key: string,
    bindings: ReadonlyMap<string, string>,
  ): string | number | boolean | null;
  /**
   * The value at the key read as a URL, under the construction at `site`
   * when one is given. A name in Python or Ruby has a key and no node,
   * so `at` says which argument of which call the value was read off,
   * and the adapter reads that argument where the call writes it.
   */
  urlOf?(key: string, site?: string, at?: ArgumentRead): UrlTarget | null;
  /** What `ValueOps.fieldReading` gives for the value at the key, read where `urlOf` reads it. */
  fieldReadingOf?(
    key: string,
    name: string | null,
    at?: ArgumentRead,
  ): FieldReading;
  /** What `ValueOps.host` gives for the value at `host`, with the value at `port` after it. */
  hostOf?(
    host: ValueAt,
    port: ValueAt | null,
    site?: string,
  ): string | undefined;
  /** What `ValueOps.isString` gives for the value at the key, read where `urlOf` reads it. */
  isStringOf?(key: string, site?: string, at?: ArgumentRead): boolean;
  /** What `CallOps.constructionSites` gives for the call at the key. */
  constructionSitesOf?(call: string): readonly string[];
  /** What `CallOps.forks` gives for the call at the key. */
  forksOf?(call: string): CallForks | null;
  /** This source, with every value it evaluates read as `CallOps.takingArms` says. */
  takingArms?(arms: ReadonlyMap<string, number>): FactSource;
  /** One source for each time `CallOps.eachTime` gives the call at the key, which reads the call's values as they are then. */
  eachTimeOf?(call: string): readonly FactSource[] | null;
  /** What `CallOps.filesRun` gives for the call at the key. */
  filesRunBy?(
    call: string,
    bound: ReadonlyMap<string, string>,
  ): FilesRun | null;
  /** What `CallOps.splats` gives for the call at the key. */
  splatsOf?(call: string): Splats;
  /**
   * The text the evaluator settles a string to, split where a piece of
   * it does not settle, for a value the facts write as neither a literal
   * nor a template: `"SELECT id" + " FROM users"`. Null when the value is
   * not a string. Unset leaves such a value with no parts.
   */
  partsOf?(key: string): readonly string[] | null;
  /**
   * The name of the class the value at the key is, or is one of, by the
   * adapter's own reading of its language, or null. Unset reads the
   * class the facts settle the value to.
   */
  classNameOf?(key: string, notFrom: readonly string[]): string | null;
  /**
   * The key of the class `classNameOf` reads for the value at the key,
   * or null. Unset takes the class the facts settle the value to.
   */
  classKeyOf?(key: string, notFrom: readonly string[]): string | null;
  /**
   * The calls the class at the key makes in its body, in source order:
   * what the rules' `classBodyCall` gives. Unset reads the body's own
   * statements alone.
   */
  classBodyCalls?(key: string): readonly string[];
  /**
   * Whether a name spells the spec: a base a class writes by name, as
   * `ActiveRecord::Base`, or the full name of a project class the
   * ancestry reaches, as `Types::BaseObject`. Ruby states no import for
   * either, when the project reopens the base class or wrote it itself.
   */
  spellsBase?(written: string, spec: Inherits): boolean;
  /**
   * The other keys the class at the key is declared under, in a language
   * that reopens a class. Ruby runs every body written for one class
   * against the same class, so a base one body writes is every body's.
   * Unset where a class is declared once.
   */
  otherDeclarationsOf?(key: string): readonly string[];
  /**
   * Every function and object the value at the key comes to, through
   * names and through a call that returns its argument. The ops pick the
   * one they want from these, so an adapter keeps every answer.
   */
  comesTo?(key: string): readonly string[];
  /**
   * The one function the value at the key gives back when it is a call
   * into a factory, or a name written as one.
   */
  givesBack?(key: string): string | null;
  /** From a function to the calls that run it. Unset in an adapter that can't say. */
  readonly callers?: CallerQuestions;
  /** The module specifier as written, when the value at the key is a name the file imports. */
  importSpecifierOf?(key: string): string | null;
  /** Whether the call goes to a method the project wrote, which no library made. */
  callsProjectMethod?(call: string): boolean;
  /** What a call into one of the project's own functions returns, as written. */
  returnedBy?(call: string): string | null;
  /** Whether a library declared the method the call reaches for, when the adapter can tell. */
  declares?(call: string, module: string): boolean;
  /**
   * The function a parameter belongs to, and its position, for a
   * parameter the facts state no `paramOf` row for. Ruby states none for
   * a block's variable, since the rules would then read every block as a
   * function a caller passes arguments to. Unset where every parameter
   * has its row.
   */
  parameterOf?(
    key: string,
  ): { readonly func: string; readonly position: number } | null;
  /**
   * Whether the call's receiver is declared as one of the origin's types,
   * or as any type its modules declare when it lists none. Unset in a
   * language that declares none, where the ops check what made the
   * receiver instead.
   */
  typedAs?(call: string, origin: Typed): boolean;
  /**
   * Whether the call's receiver is declared as one of a class whose
   * ancestry reaches the spec's base. Unset in a language that declares
   * no types, where the ops read the class the receiver was made from.
   */
  typedInherits?(call: string, spec: Inherits): boolean;
  /**
   * The ops for a call with the adapter's own members added, such as the
   * class an argument refers to. Every call the fact ops reach goes
   * through this, a receiver or an argument as much as the call in hand.
   */
  extend?(call: string, ops: CallOps): CallOps;
  /**
   * The ops for a value with the adapter's own members added, after it
   * has noted which of its own nodes they read, so a slot a pack states
   * can be traced back.
   */
  extendValue?(value: string, ops: ValueOps): ValueOps;
  /**
   * The key of the object a read site reads off, by the adapter's own
   * syntax, without stating the site's facts. An adapter that states facts
   * on demand checks the object first, so a site that cannot be off any
   * runtime object is never stated. Unset reads the object off the site's
   * own read rows.
   */
  objectOf?(site: string): string | null;
  /** The sites that read entries off the value at the key and that the adapter's walk does not visit, stated. */
  readsOff?(key: string): readonly string[];
  /** Whether the program copes with the read at the key coming back empty. */
  defaultedAt?(key: string): boolean;
  /** The key of the value the program falls back to when the read at the key comes back empty, or null. */
  fallbackOf?(key: string): string | null;
  /** What `ReadOps.readsFilledIn` gives for the call at the key, with each read site by its key. Unset for an adapter that can't say. */
  readsFilledIn?(
    call: string,
    object: RuntimeObject,
  ): readonly ReadFilledIn[] | null;
  /** What `ReadOps.unreadCallers` gives for the read at the key. */
  unreadCallersOf?(site: string): UnreadReason | null;
  /**
   * The ops for the call at the key, for an adapter that reads a call's
   * name without stating its facts. Unset uses the ops over the facts.
   */
  callAt?(key: string): CallOps | null;
  /** The calls the callee of the call at the key writes, worked out the adapter's own way. Unset reads them off the facts. */
  callsInCallee?(call: string): readonly CallOps[];
  /** The path `ValueOps.runtimePath` gives for the value at the key, worked out the adapter's own way. */
  runtimePathOf?(key: string, object: RuntimeObject): string | undefined;
  /**
   * The exports of the modules that the file's own import statements bind
   * the name at the key to, for an adapter that reads them off the
   * statement. Unset reads the `imports` rows.
   */
  importedUnder?(key: string, modules: readonly string[]): readonly string[];
  /**
   * Whether the module in an `imports` row is a file of the project, whose
   * own exports the rules follow, for an adapter that states no
   * `importsFile` rows. Unset reads the `importsFile` rows.
   */
  importsProjectFile?(module: string): boolean;
}

/**
 * The collections a call unpacks into its arguments. `positionalFrom` is
 * the position a `*args` takes, so it fills that position and every one
 * after it, or null for none. `keywords` says whether a `**kwargs` passes
 * keywords nobody can list.
 */
export interface Splats {
  readonly positionalFrom: number | null;
  readonly keywords: boolean;
}

/** The files whose code a call runs, over every time that it runs. */
export interface FilesRun {
  /** Absolute paths, or null when suss can't read which files those are. */
  readonly files: readonly string[] | null;
}

/**
 * The forks reading a call's arguments met, as `Evaluator.forksIn` gives
 * them, with each fork's node as the source's key. `reached` is false
 * when an arm the read took returns before the call, and `exhausted`
 * true when the read stopped early, so it may have missed a fork.
 */
export interface CallForks {
  readonly forks: readonly CallFork[];
  readonly reached: boolean;
  readonly exhausted: boolean;
}

/** One fork a read of a call's arguments met. */
export interface CallFork {
  /** What the fork tests, the same for two forks that test the same thing. */
  readonly key: string;
  /** The fork's node, as the source keys it. */
  readonly at: string;
  readonly arms: number;
  /** Whether the key's arm 0 is this fork's arm 1. */
  readonly negated: boolean;
  /** The key of the taken fork whose arm this one is in, or null at the top of the function. */
  readonly under: string | null;
}

/** The argument of one call a value was read off, by position or keyword. */
export interface ArgumentRead {
  readonly call: string;
  readonly at: number | { readonly keyword: string };
}

/** How `ValueOps.asCall` follows a value to the call it was written as. */
export type AsCallFollowing =
  /** Through names alone, so `a` after `a := New()` is that call and not what `New` returns. */
  | { readonly follow: "names" }
  | { readonly follow: "namesAndFields" }
  | { readonly follow: "writtenAs"; readonly site?: string };

/** A value the ops handed out: its key, and the argument it was read off when it was. */
export interface ValueAt {
  readonly key: string;
  readonly at?: ArgumentRead | undefined;
}

/** A `FilledRead` as a fact source states it. */
export interface ReadFilledIn {
  readonly entries: readonly string[] | null;
  readonly unread?: UnreadReason | undefined;
  readonly site: string;
}

/**
 * The property an adapter puts its ops on, in the context it hands a
 * recognizer. A context without it belongs to an adapter that has not
 * implemented the ops, and a declared pack matches nothing there.
 */
export interface OpsCarrier {
  ops?: CallOps;
}

/**
 * What an adapter puts in the context a `subUnits` hook gets, so a
 * declared pack can claim a callback without walking the parent's tree.
 */
export interface SubUnitOpsCarrier {
  /**
   * The calls the parent's body runs, the ones written in functions it
   * runs inline included, in the order the source writes them. A call
   * inside a function some pack claims is still listed, so a callback
   * written inside another one belongs to the same parent.
   */
  calls?(parent: DiscoveredSubUnitParent): readonly CallOps[];
  /**
   * Whether the text of the parent's file contains the word, which asks
   * nothing of the store. Undefined means the adapter cannot say.
   */
  mentions?(parent: DiscoveredSubUnitParent, word: string): boolean;
  /**
   * The JSX elements the parent renders, the ones written in functions it
   * runs inline included, in the order the source writes them. Unset in a
   * language that writes no JSX.
   */
  elements?(parent: DiscoveredSubUnitParent): readonly ElementOps[];
  /** Whether the parent's body writes the function, at any depth. Unset where nothing can say. */
  writes?(parent: DiscoveredSubUnitParent, fn: ValueOps): boolean;
}

/**
 * The ops an adapter implements when it can hand out its own nodes. The
 * extra member is here rather than on `CallOps` so that a pack reaching
 * for a node has to import this module first.
 */
export interface AstCapableOps extends CallOps {
  /** The adapter's own node for the call in hand. */
  ast(): unknown;
}

/**
 * The value ops an adapter implements when it can hand out the node a
 * value was read at, for a reader the value ops cannot serve yet. Kept
 * off `ValueOps` for the same reason `AstCapableOps` is kept off
 * `CallOps`.
 */
export interface AstCapableValueOps extends ValueOps {
  /** The adapter's own node for the value in hand. */
  ast(): unknown;
}
