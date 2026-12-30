/**
 * Reads the handlers around each call and raise in one method, as
 * composition needs them: which classes each `rescue` catches, and which
 * paths through it raise the error again.
 */

import {
  catchMatch,
  handlersCatching,
  leavesOnEveryPath,
  raisesAgainOf,
  raisesOnceKept,
} from "@suss/extractor";

import {
  BLOCK_TYPES,
  children,
  enclosingDefinition,
  field,
  isRaiseCall,
  LAMBDA_TYPE,
  NodeMap,
  OWN_BODY_TYPES,
  readCallArgs,
  statementsOf,
} from "./ast.js";
import { decidesPresence } from "./defaulted.js";
import {
  classesOf,
  RUBY_EXCEPTIONS,
  runExceptionsOf,
} from "./exceptionClasses.js";
import { handlersOver, jumpedOverIn, rescuesAround } from "./handlers.js";
import { classesListedIn } from "./listedClasses.js";
import { isBareMethodCall, localsVisibleIn } from "./paths/bareCalls.js";
import { caseArmOf } from "./paths/caseArms.js";
import {
  type Catchers,
  lowerRubyBody,
  runsBlockOnce,
} from "./paths/lowering.js";
import { presenceMethodsIn } from "./presence.js";
import { constructedClass, raisedClassRef } from "./raises.js";
import { nestingAt } from "./scope.js";
import { suppressingNamesIn, suppressionAt } from "./suppressingCalls.js";
import { writtenNodesOf } from "./values/evaluator.js";

import type {
  CatchClause,
  CaughtBy,
  CaughtClasses,
  ClassLibraries,
  RaisedClass,
} from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  CaughtIn,
  CaughtTest,
  ExceptionRead,
  RaiseAfter,
  RawBranch,
} from "@suss/extractor";
import type { Catching as Takes } from "@suss/values";
import type {
  ExceptionClass,
  RaisedException,
  RunExceptions,
} from "./exceptionClasses.js";
import type { RbNode } from "./parser.js";
import type { PatternTest } from "./paths/caseArms.js";
import type { InvocationSite } from "./paths/effects.js";
import type { HandlerClasses } from "./raisedStatuses.js";

/** What a `rescue` without a class list catches. */
const DEFAULT_RESCUED = "StandardError";

/** Reads the handlers around a node of one method, innermost first. */
export type HandlersIn = (node: RbNode) => CaughtBy[];

const NO_HANDLERS: HandlersIn = () => [];

/** The words a method with a handler has in it, beside the suppressing calls' names, so one without them is not walked. */
const HANDLER_WORDS = /\b(?:rescue|ensure)\b/;

/** The handlers written in a method, or in a block or lambda a pack claims. */
export function handlersIn(
  method: RbNode,
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
  facts?: Database,
): HandlersIn {
  const reading = readingOf(method, exceptions, facts);
  return reading === null
    ? NO_HANDLERS
    : (node) => handlersAt(node, method, reading);
}

/**
 * Which handlers may catch each raise in a method, for the lowering: the
 * `rescue` clauses around it, by the class the raise is written with,
 * and the calls that rescue what their block raises. The raise goes no
 * further out than a handler that surely catches it, so a `rescue`
 * outside a call that surely stops it never sees it. `raisedAt` says what
 * a library's call raises, which nothing in the source does.
 */
export function catchersIn(
  method: RbNode,
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
  facts?: Database,
  raisedAt?: (raise: RbNode) => RaisedClass | undefined,
): Catchers | undefined {
  const reading = readingOf(method, exceptions, facts);
  if (reading === null) {
    return undefined;
  }
  const suppresses = (call: RbNode): boolean =>
    suppressionAt(call, facts) !== null;
  return (raise) => {
    const ref = raisedClassRef(raise, reading.nesting, facts);
    const exception =
      raisedAt?.(raise) ??
      (ref === null ? UNREAD_CLASS : raisedClassOf(exceptions.read(ref)));
    const caught: CaughtIn[] = [];
    const around = handlersOver(
      raise,
      (one) => one.id === method.id,
      suppresses,
    );
    for (const { at, clauses } of around) {
      if (runsLater(raise, at)) {
        continue;
      }
      const into =
        at.type === "call"
          ? stoppedBy(raise, at, method, reading)
          : rescuedBy(clauses, exception, reading);
      if (into === null) {
        continue;
      }
      caught.push({
        site: at.id,
        ...into,
        ...jumpedOverIn(raise, at, (block) => runsOnce(block, facts)),
      });
      if (into.surely) {
        break;
      }
    }
    return caught;
  };
}

const UNREAD_CLASS: ExceptionRead = { exceptionType: null };

type Catching = Pick<CaughtIn, "handlers" | "surely">;

/** The `rescue` clauses of a body that may catch a raise of this class, or null when none may. */
function rescuedBy(
  clauses: readonly RbNode[],
  exception: ExceptionRead,
  reading: Reading,
): Catching | null {
  const rescues = clauses.filter((one) => one.type !== "ensure");
  const { handlers, surely } = handlersCatching(
    rescues.map((clause) => clauseOf(clause, reading)),
    exception,
  );
  return handlers.length === 0 ? null : { handlers, surely };
}

/**
 * Whether a call that rescues what its block raises may stop the raise,
 * as the empty handler the lowering gives it: surely when it rescues
 * every class the raise may raise and the run knows the call applies.
 */
function stoppedBy(
  raise: RbNode,
  call: RbNode,
  method: RbNode,
  reading: Reading,
): Catching | null {
  const rescued = clauseOf(call, reading);
  const matches = classesRaisedAt(
    raise,
    method,
    reading.exceptions,
    reading.facts,
  ).map((one) =>
    catchMatch(rescued, one === null ? UNREAD_CLASS : raisedClassOf(one)),
  );
  if (matches.every((one) => one === "no")) {
    return null;
  }
  const applies = mayNotSee(raise, call, reading).thrown === undefined;
  return {
    handlers: [0],
    surely: applies && matches.every((one) => one === "yes"),
  };
}

/** Whether a block is one a suppressing call runs at most once, as the lowering reads it. */
function runsOnce(block: RbNode, facts: Database | undefined): boolean {
  const suppression =
    block.parent === null ? null : suppressionAt(block.parent, facts);
  return suppression !== null && runsBlockOnce(suppression, block);
}

function readingOf(
  method: RbNode,
  exceptions: RunExceptions,
  facts: Database | undefined,
): Reading | null {
  const body = statementsOf(method);
  if (body === null || !mentionsHandler(body.text, facts)) {
    return null;
  }
  return {
    exceptions,
    nesting: nestingAt(method),
    locals: localsVisibleIn(method),
    read: new NodeMap(),
    body,
    facts,
  };
}

function mentionsHandler(text: string, facts: Database | undefined): boolean {
  if (HANDLER_WORDS.test(text)) {
    return true;
  }
  for (const method of suppressingNamesIn(facts)) {
    if (text.includes(method)) {
      return true;
    }
  }
  return false;
}

/** Each call, its effect saying which handlers the call is under. */
export function withHandlers(
  sites: readonly InvocationSite[],
  around: HandlersIn,
): InvocationSite[] {
  return sites.map((site) => {
    const caughtBy = around(site.call);
    return caughtBy.length === 0
      ? site
      : { ...site, effect: { ...site.effect, caughtBy } };
  });
}

interface Reading {
  exceptions: RunExceptions;
  nesting: readonly string[];
  locals: ReadonlySet<string>;
  /** Each clause once it has been read, since many calls are under the same one. */
  read: NodeMap<CatchClause>;
  /** The statements of the method the handlers are written in. */
  body: RbNode;
  facts: Database | undefined;
}

function handlersAt(
  node: RbNode,
  method: RbNode,
  reading: Reading,
): CaughtBy[] {
  const around = handlersOver(
    node,
    (one) => one.id === method.id,
    (call) => suppressionAt(call, reading.facts) !== null,
  );
  return around.flatMap(({ at, clauses }): CaughtBy[] => {
    const late = mayNotSee(node, at, reading);
    // An `ensure` runs after the rescues of its body, whichever of them ran.
    const cleanup = clauses.filter((one) => one.type === "ensure");
    const rescues = clauses.filter((one) => one.type !== "ensure");
    return [rescues, cleanup.filter((one) => exitsFrom(one).length > 0)]
      .filter((group) => group.length > 0)
      .map((group) => ({
        clauses: group.map((clause) => clauseOf(clause, reading)),
        ...late,
      }));
  });
}

/** Whether the handler at `at` may not see what `node` raises, and why when the run can say. */
function mayNotSee(
  node: RbNode,
  at: RbNode,
  reading: Reading,
): Pick<CaughtBy, "thrown" | "reason"> {
  const doubt = suppressionAt(at, reading.facts)?.doubt;
  if (doubt !== undefined) {
    return { thrown: "may", reason: doubt };
  }
  return runsLater(node, at) ? { thrown: "may" } : {};
}

/** Whether a lambda is between the two, so the code may run once the handler is over. */
function runsLater(node: RbNode, handled: RbNode): boolean {
  let parent = node.parent;
  while (parent !== null && parent.id !== handled.id) {
    if (parent.type === LAMBDA_TYPE) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

/** The classes a handler catches, as a summary records them. */
export function caughtClassesOf(caught: HandlerClasses): CaughtClasses {
  return {
    catches: caught.classes.map((one) => one.name),
    ...(caught.classes.some((one) => one.subclassesFrom !== null)
      ? { mayCatchUnreadClasses: true }
      : {}),
    ...(caught.someUnread ? { mayCatchAny: true } : {}),
    ...(caught.classes.length === 0
      ? {}
      : {
          catchesAncestry: Object.fromEntries(
            caught.classes.map((one) => [
              one.name,
              {
                ancestors: one.ancestors,
                ...(one.incomplete ? { incomplete: true } : {}),
                ...librariesOf(one),
              },
            ]),
          ),
        }),
  };
}

/** The libraries a class's unread subclasses and unread parents come from, as composition matches them. */
export function librariesOf(exception: ExceptionClass): ClassLibraries {
  return {
    ...(exception.subclassesFrom === null
      ? {}
      : { subclassesFrom: exception.subclassesFrom }),
    ...(exception.incomplete ? { unreadFrom: exception.unreadFrom } : {}),
  };
}

/** What a branch that ends at a raise says about the handlers it is written under. */
export type UnderHandlers = Pick<RawBranch, "raised" | "caughtBy">;

/** What a branch for a raise says when it is written at each of these places, under the handlers around each. */
export function underHandlers(
  places: CaughtBy[][],
  exception: RaisedException | null,
): UnderHandlers {
  if (places.every((around) => around.length === 0)) {
    return {};
  }
  return {
    caughtBy: places,
    ...(exception === null ? {} : { raised: raisedClassOf(exception) }),
  };
}

/** The class of what a raise raises, as a summary records it. */
export function raisedClassOf(exception: RaisedException): RaisedClass {
  const [name, ...ancestors] = classesOf(exception);
  return {
    exceptionType: name ?? exception.name,
    exceptionAncestors: ancestors,
    ...(exception.incomplete ? { ancestryIncomplete: true } : {}),
    ...(exception.orSubclass === true
      ? { mayBeSubclass: subclassesUnder(exception) }
      : {}),
    ...librariesOf(exception),
  };
}

/**
 * Which classes may be under the one a raise raises. A gem's class may
 * inherit from any class but the project's own.
 */
export function subclassesUnder(
  exception: ExceptionClass,
): NonNullable<RaisedClass["mayBeSubclass"]> {
  return exception.subclassesFrom === null ? "read" : "any";
}

/**
 * The classes a raise raises when it raises again what a `rescue` caught:
 * `raise e` after `rescue A, *ERRORS => e`, `raise $!` in the clause, or
 * a new error of the same class, `raise e.class, "why"`. The error may be
 * of any class under one of these. Null for a raise of anything else.
 */
export function classesRaisedAgain(
  raise: RbNode,
  method: RbNode,
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
  facts?: Database,
): HandlerClasses | null {
  const reading: ListReading = {
    exceptions,
    nesting: nestingAt(method),
    facts,
  };
  if (raisesCurrent(raise)) {
    const clause = clauseRaisedIn(raise);
    return clause === null ? null : rescuedClasses(clause, reading);
  }
  const name = raisedName(raise);
  if (name === null) {
    return null;
  }
  // The facts mix every clause that catches into a local, but in a clause's own handler the local is that clause's error.
  const binding = clauseRaisedIn(raise, name.text);
  if (binding !== null) {
    return rebindsCaught(binding) ? null : rescuedClasses(binding, reading);
  }
  const written = writtenNodesOf(name, facts);
  // The facts don't know `e = wrap(e)` replaces what the clause caught, so a clause that writes its own name is left out.
  const clauses = written.filter(
    (one): one is RbNode => one?.type === "rescue" && !rebindsCaught(one),
  );
  if (clauses.length === 0) {
    return null;
  }
  const read = clauses.map((clause) => rescuedClasses(clause, reading));
  return {
    classes: read.flatMap((one) => one.classes),
    someUnread:
      read.some((one) => one.someUnread) ||
      written.some(
        (one) =>
          one?.type !== "nil" && !clauses.some((clause) => clause === one),
      ),
  };
}

/**
 * Each class a raise may raise, with a null for one the run can't read:
 * what a `rescue` caught when the raise raises that again, and otherwise
 * the class written after `raise`, read in the modules around `at`. What a
 * call of a method that always raises gives is on that method's summary.
 */
export function classesRaisedAt(
  raise: RbNode,
  at: RbNode,
  exceptions: RunExceptions,
  facts: Database | undefined,
  rescueFacts: Database | undefined = facts,
): Array<RaisedException | null> {
  if (!isRaiseCall(raise)) {
    return [null];
  }
  const again = classesRaisedAgain(raise, at, exceptions, rescueFacts);
  if (again !== null) {
    return classesOrUnread(again);
  }
  const ref = raisedClassRef(raise, nestingAt(at), facts);
  return [ref === null ? null : exceptions.read(ref)];
}

/** Each class once, as one the error may be under, and a null for a class the run couldn't read. */
function classesOrUnread(read: HandlerClasses): Array<RaisedException | null> {
  const byName = new Map(
    read.classes.map((one) => [
      one.name,
      { ...one, orSubclass: true as const },
    ]),
  );
  return [
    ...byName.values(),
    ...(read.someUnread || byName.size === 0 ? [null] : []),
  ];
}

/** The classes whose `rescue` takes what a call usually raises. */
const TAKES_ORDINARY = new Set([DEFAULT_RESCUED, "Exception"]);

/**
 * Whether a `rescue` for these classes takes what `raise` raises, or any
 * error a call may give when it's null. A `rescue` without a class list
 * has an empty one.
 */
export function rescueTakes(
  raise: RbNode | null,
  classes: readonly RbNode[],
  db: Database,
): Takes {
  const exceptions = runExceptionsOf(db);
  const reading = {
    exceptions,
    nesting: classes[0] === undefined ? [] : nestingAt(classes[0]),
    facts: db,
  };
  const rescued = caughtClassesOf(
    classes.length === 0
      ? defaultRescued(reading)
      : classesListed(classes, reading),
  );
  const ordinary = rescued.catches?.some((name) => TAKES_ORDINARY.has(name))
    ? "yes"
    : catchMatch(rescued, UNREAD_CLASS);
  const raised =
    raise === null
      ? [null]
      : classesRaisedAt(
          raise,
          enclosingDefinition(raise) ?? raise.tree.rootNode,
          exceptions,
          db,
        );
  const takes = raised.map((one) =>
    one === null ? ordinary : catchMatch(rescued, raisedClassOf(one)),
  );
  const [first = "maybe"] = takes;
  return takes.every((one) => one === first) ? first : "maybe";
}

/**
 * Whether a suppressing call may rescue what one of these raises in its
 * block raises: a class it lists or one under it, or a class the run
 * can't read.
 */
export function mayRescueAny(
  call: RbNode,
  raises: readonly RbNode[],
  facts: Database | undefined,
): boolean {
  const exceptions = runExceptionsOf(facts);
  const rescued = caughtClassesOf(
    suppressedClasses(call, { exceptions, nesting: nestingAt(call), facts }),
  );
  return raises.some((raise) =>
    classesRaisedAt(raise, call, exceptions, facts).some(
      (exception) =>
        catchMatch(
          rescued,
          exception === null ? UNREAD_CLASS : raisedClassOf(exception),
        ) !== "no",
    ),
  );
}

/** Whether a clause writes the name it gives what it caught, by assigning it or through a clause inside that catches into the same name. */
function rebindsCaught(clause: RbNode): boolean {
  const caught = caughtName(clause);
  const body = field(clause, "body");
  return (
    caught !== null &&
    body !== null &&
    (assigns(body, caught) || catchesInto(body, caught))
  );
}

function catchesInto(node: RbNode, name: string): boolean {
  return (
    (node.type === "rescue" && caughtName(node) === name) ||
    children(node).some((child) => catchesInto(child, name))
  );
}

/** The field of each kind of clause with the code it runs once it has caught. */
const HANDLER_FIELDS: Readonly<Record<string, string>> = {
  rescue: "body",
  rescue_modifier: "handler",
};

/**
 * The clause whose handler a raise is written in: the nearest one, whose
 * error `raise $!` or `raise()` raises again, or with `caught` the nearest
 * that gives its error that name. Null outside one.
 */
function clauseRaisedIn(raise: RbNode, caught?: string): RbNode | null {
  let child = raise;
  for (
    let at = raise.parent;
    at !== null && !OWN_BODY_TYPES.has(at.type);
    at = at.parent
  ) {
    const handler = HANDLER_FIELDS[at.type];
    if (
      handler !== undefined &&
      field(at, handler)?.id === child.id &&
      (caught === undefined || caughtName(at) === caught)
    ) {
      return at;
    }
    child = at;
  }
  return null;
}

/** The name a raise raises a rescued error through: `e` in `raise e`, `raise e.class, "why"` and `raise e.class.new("why")`. */
function raisedName(raise: RbNode): RbNode | null {
  const first = firstArgument(raise);
  if (first === undefined) {
    return null;
  }
  const raised = constructedClass(first) ?? first;
  const named = isClassRead(raised) ? field(raised, "receiver") : raised;
  return named !== null && NAMES_HOLDING_AN_ERROR.has(named.type)
    ? named
    : null;
}

/** What a rescued error can be raised again through. A constant refers to a class instead. */
const NAMES_HOLDING_AN_ERROR = new Set(["identifier", "instance_variable"]);

/** `e.class` */
function isClassRead(node: RbNode): boolean {
  return (
    node.type === "call" &&
    field(node, "method")?.text === "class" &&
    field(node, "arguments") === null
  );
}

function clauseOf(clause: RbNode, reading: Reading): CatchClause {
  const known = reading.read.get(clause);
  if (known !== undefined) {
    return known;
  }
  const read = CLAUSES[clause.type]?.(clause, reading) ?? {};
  reading.read.set(clause, read);
  return read;
}

const CLAUSES: Record<
  string,
  (clause: RbNode, reading: Reading) => CatchClause
> = {
  ensure: ensureClause,
  rescue: (clause, reading) => ({
    ...caughtClassesOf(rescuedClasses(clause, reading)),
    ...raisedAgainIn(clause, field(clause, "body"), reading),
  }),
  rescue_modifier: (clause, reading) => ({
    ...caughtClassesOf(rescuedClasses(clause, reading)),
    ...raisedAgainIn(clause, field(clause, "handler"), reading),
  }),
  call: (clause, reading) =>
    caughtClassesOf(suppressedClasses(clause, reading)),
};

/** The classes a suppressing call rescues from its block: those a pack lists, and those `suppress(KeyError)` takes as arguments. */
function suppressedClasses(call: RbNode, reading: ListReading): HandlerClasses {
  const runs = (suppressionAt(call, reading.facts)?.everyOf ?? []).map(
    (run) => {
      const listed = run.listedBy.map((one) =>
        classesListed(classArguments(one), {
          ...reading,
          nesting: nestingAt(one),
        }),
      );
      return {
        classes: [
          ...run.classes.map((name) =>
            reading.exceptions.read({ text: name, candidates: [name] }),
          ),
          ...listed.flatMap((one) => one.classes),
        ],
        someUnread: listed.some((one) => one.someUnread),
      };
    },
  );
  return caughtByEvery(runs);
}

const NOTHING_CAUGHT: HandlerClasses = { classes: [], someUnread: false };

/** The classes each of these lists catches, whether as written or under a class another list has. */
function caughtByEvery(lists: readonly HandlerClasses[]): HandlerClasses {
  const [first, ...rest] = lists;
  return rest.reduce(caughtByBoth, first ?? NOTHING_CAUGHT);
}

function caughtByBoth(
  kept: HandlerClasses,
  list: HandlerClasses,
): HandlerClasses {
  return {
    classes: [
      ...kept.classes.filter((one) =>
        list.classes.some((other) => isUnder(one, other)),
      ),
      ...list.classes.filter((one) =>
        kept.classes.some(
          (other) => isUnder(one, other) && !isUnder(other, one),
        ),
      ),
    ],
    someUnread: kept.someUnread || list.someUnread,
  };
}

function isUnder(one: ExceptionClass, other: ExceptionClass): boolean {
  return one.name === other.name || one.ancestors.includes(other.name);
}

/** A call's positional arguments, without the block it hands on, as `suppress(KeyError, &block)` does. */
function classArguments(call: RbNode): RbNode[] {
  return readCallArgs(field(call, "arguments")).positional.filter(
    (argument) =>
      argument.type !== "block_argument" &&
      argument.type !== "forward_argument",
  );
}

/** What reading the classes a clause lists takes. */
type ListReading = Pick<Reading, "exceptions" | "nesting" | "facts">;

/** The classes a `rescue` clause or a `rescue` modifier catches. */
function rescuedClasses(clause: RbNode, reading: ListReading): HandlerClasses {
  const listed = clause.type === "rescue" ? field(clause, "exceptions") : null;
  return listed === null
    ? defaultRescued(reading)
    : classesListed(children(listed), reading);
}

function defaultRescued(reading: ListReading): HandlerClasses {
  const standard = { text: DEFAULT_RESCUED, candidates: [DEFAULT_RESCUED] };
  return { classes: [reading.exceptions.read(standard)], someUnread: false };
}

function classesListed(
  nodes: readonly RbNode[],
  reading: ListReading,
): HandlerClasses {
  const listed = classesListedIn(nodes, reading.nesting, reading.facts);
  return {
    classes: listed.refs.map((ref) => reading.exceptions.read(ref)),
    someUnread: listed.someUnread,
  };
}

/** An `ensure` that leaves the method drops whatever was raised, on the paths where it does. */
function ensureClause(clause: RbNode, reading: Reading): CatchClause {
  const { statements } = lowerRubyBody(clause, exitsFrom(clause), {
    endings: true,
    facts: reading.facts,
  });
  return leavesOnEveryPath(statements)
    ? {}
    : { raisesAgain: [{ tests: [], conditional: true }] };
}

function raisedAgainIn(
  clause: RbNode,
  body: RbNode | null,
  reading: Reading,
): Pick<CatchClause, "raisesAgain"> {
  if (body === null) {
    return {};
  }
  const caught = caughtName(clause);
  const rebound = caught !== null && assigns(body, caught);
  const derived = rebound && assignsFromItself(body, caught);
  const name = rebound ? null : caught;
  const raises = within(body, (one) => isRaise(one, reading));
  const spelled = raises.filter(
    (raise) =>
      raisesByName(raise, derived ? caught : name) ||
      (raisesCurrent(raise) && !inOtherClause(raise, clause)),
  );
  // The facts don't know a later write replaces the caught name, so its own raises are left to the reading above.
  const throughValue = raises.filter(
    (raise) =>
      !raisesByName(raise, caught) &&
      heldIn(raise, clause, reading) !== "never",
  );
  const again = raises.filter(
    (raise) => spelled.includes(raise) || throughValue.includes(raise),
  );
  const kept = caught === null ? undefined : keptFor(clause, body, reading);
  if (again.length === 0 && kept === undefined) {
    return {};
  }
  if (again.length > 0 && isRaise(body, reading)) {
    return { raisesAgain: true };
  }
  const otherEnds = [
    ...raises.filter((raise) => !again.includes(raise)),
    ...exitsFrom(body),
  ];
  const raisesAgain = raisesAgainOf({
    ...lowerRubyBody(body, [...again, ...otherEnds], {
      endings: true,
      facts: reading.facts,
    }),
    again,
    otherEnds,
    goesOn: (end) => LOOP_EXITS.has(end.type),
    // After `e = wrap(e)`, a `raise e` may or may not raise what was rescued.
    unsure: (raise) =>
      rescuesAround(raise, (one) => one.id === clause.id).length > 0 ||
      (derived && raisesByName(raise, caught)) ||
      (!spelled.includes(raise) &&
        throughValue.includes(raise) &&
        heldIn(raise, clause, reading) === "sometimes"),
    testOf: (condition) => testOf(condition, name, reading),
    kept,
  });
  return raisesAgain === undefined ? {} : { raisesAgain };
}

/** Whether a raise raises what a clause rescued: surely, sometimes among other values, or never. */
type Held = "surely" | "sometimes" | "never";

/** Reads a raise's argument through the facts, which give `rescue => e` the clause as the value of `e`. */
function heldIn(
  raise: RbNode,
  clause: RbNode,
  reading: Pick<Reading, "facts">,
): Held {
  const first = firstArgument(raise);
  const written =
    first === undefined ? [] : writtenNodesOf(first, reading.facts);
  if (!written.some((one) => one?.id === clause.id)) {
    return "never";
  }
  return written.every((one) => one?.id === clause.id || one?.type === "nil")
    ? "surely"
    : "sometimes";
}

/**
 * Whether a clause keeps what it rescued for a later raise, `error ||= e`
 * then `raise error if error`. Sure when one of the body's own statements
 * keeps it and only tests of whether it was kept come before the raise.
 */
function keptFor(
  clause: RbNode,
  body: RbNode,
  reading: Reading,
): { unsure: boolean } | undefined {
  const raises = within(reading.body, (one) => isRaise(one, reading)).filter(
    (raise) => !isWithin(raise, clause),
  );
  const later = raises.filter(
    (raise) => heldIn(raise, clause, reading) !== "never",
  );
  if (later.length === 0) {
    return undefined;
  }
  const sure =
    keepsAtTopLevel(body, clause, reading) &&
    later.some(
      (raise) =>
        heldIn(raise, clause, reading) === "surely" &&
        raisesOnceKept(raiseAfter(raise, raises, clause, reading)),
    );
  return { unsure: !sure };
}

function isWithin(node: RbNode, outer: RbNode): boolean {
  return node.startIndex >= outer.startIndex && node.endIndex <= outer.endIndex;
}

const WRITES = new Set(["assignment", "operator_assignment"]);

/** Whether one of the body's own statements writes what the clause rescued, so every path leaving by the body's end has kept it. */
function keepsAtTopLevel(
  body: RbNode,
  clause: RbNode,
  reading: Reading,
): boolean {
  return children(body).some((statement) => {
    const right = WRITES.has(statement.type) ? field(statement, "right") : null;
    return right !== null && holdsCaught(right, clause, reading);
  });
}

function holdsCaught(node: RbNode, clause: RbNode, reading: Reading): boolean {
  return writtenNodesOf(node, reading.facts).some(
    (one) => one?.id === clause.id,
  );
}

function raiseAfter(
  raise: RbNode,
  raises: readonly RbNode[],
  clause: RbNode,
  reading: Reading,
): RaiseAfter<RbNode, RbNode> {
  const otherEnds = [
    ...raises.filter((one) => one.id !== raise.id),
    ...exitsFrom(reading.body),
  ];
  const over = clause.parent?.endIndex ?? clause.endIndex;
  const presence = presenceMethodsIn(reading.facts);
  return {
    ...lowerRubyBody(reading.body, [raise, ...otherEnds], {
      endings: true,
      facts: reading.facts,
    }),
    raise,
    otherEnds,
    afterHandler: (condition) => condition.startIndex >= over,
    keptPasses: (condition, positive) =>
      decidesPresence(
        condition,
        positive,
        (expression) => holdsCaught(expression, clause, reading),
        presence,
      ),
  };
}

/** The name the clause gives what it caught. */
function caughtName(clause: RbNode): string | null {
  const variable = field(clause, "variable");
  return (variable === null ? undefined : children(variable)[0]?.text) ?? null;
}

function assigns(node: RbNode, name: string): boolean {
  const left = node.type === "assignment" ? field(node, "left") : null;
  const written = left === null ? [] : [left, ...children(left)];
  return (
    written.some((one) => one.text === name) ||
    children(node).some((child) => assigns(child, name))
  );
}

/** `e = wrap(e)`: an assignment of the name to a value made from what it was. */
function assignsFromItself(node: RbNode, name: string): boolean {
  const assigned =
    node.type === "assignment" &&
    field(node, "left")?.text === name &&
    mentions(field(node, "right"), name);
  return (
    assigned || children(node).some((child) => assignsFromItself(child, name))
  );
}

function mentions(node: RbNode | null, name: string): boolean {
  if (node === null) {
    return false;
  }
  return (
    (node.type === "identifier" && node.text === name) ||
    children(node).some((child) => mentions(child, name))
  );
}

/**
 * The id of the body whose `rescue` caught what this raise raises, when it
 * surely raises that: a bare `raise`, or `raise e` for the name the clause
 * gave it.
 */
export function rethrownBegin(
  raise: RbNode,
  facts: Database | undefined,
): number | undefined {
  if (!isRaiseCall(raise)) {
    return undefined;
  }
  const current = raisesCurrent(raise);
  let child = raise;
  for (
    let parent = raise.parent;
    parent !== null && !OWN_BODY_TYPES.has(child.type);
    parent = parent.parent
  ) {
    const clause = rescueOver(child, parent);
    const rethrown =
      clause !== null &&
      (current || heldIn(raise, clause, { facts }) === "surely");
    if (rethrown) {
      return parent.id;
    }
    child = parent;
  }
  return undefined;
}

/** The clause a node is the handler of, as a child of the body or modifier the clause belongs to. */
function rescueOver(child: RbNode, parent: RbNode): RbNode | null {
  if (child.type === "rescue") {
    return child;
  }
  return parent.type === "rescue_modifier" &&
    field(parent, "handler")?.id === child.id
    ? parent
    : null;
}

/** `raise` or `raise $!`, which raise whatever is being rescued there. */
function raisesCurrent(raise: RbNode): boolean {
  const first = firstArgument(raise);
  return first === undefined || first.text === "$!";
}

/** `raise e`, or a new error of its class: `raise e.class, "why"`. */
function raisesByName(raise: RbNode, name: string | null): boolean {
  const first = firstArgument(raise);
  if (first === undefined || name === null) {
    return false;
  }
  const raised = constructedClass(first) ?? first;
  return raised.text === name || raised.text === `${name}.class`;
}

function firstArgument(raise: RbNode): RbNode | undefined {
  return readCallArgs(field(raise, "arguments")).positional[0];
}

/** Whether a `rescue` written inside this clause is the one whose error a bare `raise` raises. */
function inOtherClause(raise: RbNode, clause: RbNode): boolean {
  let child = raise;
  let parent = raise.parent;
  while (parent !== null && child.id !== clause.id) {
    const handler =
      child.type === "rescue" ||
      (parent.type === "rescue_modifier" &&
        field(parent, "handler")?.id === child.id);
    if (handler && parent.id !== clause.id) {
      return true;
    }
    child = parent;
    parent = parent.parent;
  }
  return false;
}

function isRaise(node: RbNode, reading: Pick<Reading, "locals">): boolean {
  return (
    isRaiseCall(node) &&
    (node.type === "call" || isBareMethodCall(node, reading.locals))
  );
}

/** Every node that matches, the node itself included, outside the bodies written in it. */
function within(node: RbNode, matches: (node: RbNode) => boolean): RbNode[] {
  if (OWN_BODY_TYPES.has(node.type)) {
    return [];
  }
  return [
    ...(matches(node) ? [node] : []),
    ...children(node).flatMap((child) => within(child, matches)),
  ];
}

const LOOP_EXITS = new Set(["break", "next", "redo"]);

/** What each of these leaves with `break` or `next` is itself. */
const LOOPS = new Set(["while", "until", "for", ...BLOCK_TYPES]);

/** The statements that leave a clause without raising, its own loops left out. */
function exitsFrom(node: RbNode, inLoop = false): RbNode[] {
  if (OWN_BODY_TYPES.has(node.type)) {
    return [];
  }
  const leaves =
    node.type === "return" || (!inLoop && LOOP_EXITS.has(node.type));
  return [
    ...(leaves ? [node] : []),
    ...children(node).flatMap((child) =>
      exitsFrom(child, inLoop || LOOPS.has(node.type)),
    ),
  ];
}

/** `instance_of?` is left out, since it is false for a subclass. */
const CLASS_TEST_METHODS = new Set(["is_a?", "kind_of?"]);

const JOINS: Record<string, "and" | "or"> = {
  "&&": "and",
  and: "and",
  "||": "or",
  or: "or",
};

/** What a condition in a clause tests about the error it caught, or null for anything else. */
function testOf(
  condition: RbNode,
  name: string | null,
  reading: Reading,
): CaughtTest<RbNode> | null {
  if (name === null) {
    return null;
  }
  return TESTS[condition.type]?.(condition, name, reading) ?? null;
}

type ReadTest = (
  node: RbNode,
  name: string,
  reading: Reading,
) => CaughtTest<RbNode> | null;

const TESTS: Record<string, ReadTest> = {
  parenthesized_statements: (node, name, reading) => {
    const [inner, ...rest] = children(node);
    return inner === undefined || rest.length > 0
      ? null
      : testOf(inner, name, reading);
  },
  unary: (node) => {
    const operand = field(node, "operand");
    const operator = field(node, "operator")?.text;
    return operand !== null && (operator === "!" || operator === "not")
      ? { kind: "not", operand }
      : null;
  },
  // `e.is_a?(NotFound) && x`, or `NotFound === e`
  binary: (node, name, reading) => {
    const left = field(node, "left");
    const right = field(node, "right");
    const operator = field(node, "operator")?.text ?? "";
    if (left === null || right === null) {
      return null;
    }
    const join = JOINS[operator];
    if (join !== undefined) {
      return { kind: join, operands: [left, right] };
    }
    return operator === "===" && right.text === name
      ? classTest([left], reading)
      : null;
  },
  call: (node, name, reading) =>
    CLASS_TEST_METHODS.has(field(node, "method")?.text ?? "") &&
    field(node, "receiver")?.text === name
      ? classTest(readCallArgs(field(node, "arguments")).positional, reading)
      : null,
  when: armTest,
  in_clause: armTest,
};

/** An arm of `case e` tests a class with each pattern, and an arm of a bare `case` tests conditions. */
function armTest(
  node: RbNode,
  name: string,
  reading: Reading,
): CaughtTest<RbNode> | null {
  const arm = caseArmOf(node);
  if (arm === null || arm.guard !== null || arm.tests.length === 0) {
    return null;
  }
  const operands = arm.tests.flatMap((test) =>
    test.kind === "condition" ? [test.test] : [],
  );
  if (operands.length === arm.tests.length) {
    return { kind: "or", operands };
  }
  const patterns = arm.tests.flatMap((test) => patternOn(test, name));
  return patterns.length === arm.tests.length
    ? classTest(patterns, reading)
    : null;
}

function patternOn(test: PatternTest, name: string): RbNode[] {
  return test.kind !== "condition" && test.subject.text === name
    ? [test.pattern]
    : [];
}

function classTest(
  nodes: readonly RbNode[],
  reading: Reading,
): CaughtTest<RbNode> | null {
  const listed = classesListed(nodes, reading);
  return nodes.length === 0 || listed.someUnread
    ? null
    : { kind: "class", listed: caughtClassesOf(listed) };
}
