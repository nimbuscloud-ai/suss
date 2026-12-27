/**
 * What an action or filter ends with when it raises: the response the
 * library sends for the exception, or a throw a handler catches.
 *
 * A raise is written in the body, or comes from a model call: a storage
 * pack says which of its methods raise which exception, such as
 * ActiveRecord's `find` raising `RecordNotFound`. The controller pack
 * says which status the library sends for each, Rails'
 * `rescue_responses`. A `rescue_from` for the exception, or for one of
 * its ancestors, replaces the library's response with its own handler.
 * The body then gets the throw, with the exception's ancestry and the
 * library's status. Composition adds the response of the handler that
 * catches it, or the library's status where no handler on the route does.
 */

import { catchMatch, raiseLeaves } from "@suss/extractor";

import { NodeSet, rangeOf } from "./ast.js";
import {
  caughtClassesOf,
  classesRaisedAt,
  handlersIn,
  librariesOf,
  raisedClassOf,
  subclassesUnder,
  underHandlers,
} from "./caughtBy.js";
import { claimedIn } from "./claims.js";
import {
  listedException,
  RUBY_EXCEPTIONS,
  unreadException,
} from "./exceptionClasses.js";
import { raisingCallsIn } from "./paths/callsThatRaise.js";
import { raisesIn } from "./raises.js";

import type { CaughtBy, Effect } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { RawBranch, RawTerminal } from "@suss/extractor";
import type { NodeMap, Range } from "./ast.js";
import type { UnderHandlers } from "./caughtBy.js";
import type {
  ExceptionClass,
  RaisedException,
  RunExceptions,
} from "./exceptionClasses.js";
import type {
  ControllerActions,
  LibraryException,
  RbStoragePattern,
} from "./pack.js";
import type { RbNode } from "./parser.js";
import type { Catchers } from "./paths/lowering.js";
import type { EndingCall } from "./responseStatus.js";

/**
 * The classes a handler is registered for, as the run read them.
 * `someUnread` says the run could not read one of them, so the handler
 * may catch anything.
 */
export interface HandlerClasses {
  classes: readonly ExceptionClass[];
  someUnread: boolean;
}

/**
 * The handlers covering a body. A filter has one unit however many
 * controllers inherit it, each with its own `rescue_from` list, so its
 * unit is read with `"eachRoute"` and composition picks the handler on
 * each route.
 */
export type CoveringHandlers = readonly HandlerClasses[] | "eachRoute";

/** What the raises in one body raise, and the handlers covering that body. */
export interface RaisesRead {
  /** Each raise read once for every class it may raise. */
  raised: NodeMap<readonly RaiseRead[]>;
  handlers: CoveringHandlers;
  /** Which `rescue` clauses in the body may catch each raise. */
  catchers?: Catchers | undefined;
  /** The ones in `raised` that are calls of a project method that always raises. */
  raisingCalls?: NodeSet | undefined;
}

/** Whether one of the handlers covering the code catches the exception, or may. */
export function rescuedBy(
  handlers: CoveringHandlers,
  exception: RaisedException,
): boolean {
  if (handlers === "eachRoute") {
    return true;
  }
  const raised = raisedClassOf(exception);
  return handlers.some(
    (caught) => catchMatch(caughtClassesOf(caught), raised) !== "no",
  );
}

/**
 * The library's response, when the library has one for the exception
 * and no handler covering the code may rescue it, or else the throw. A
 * throw keeps the library's status for composition to use on a route
 * where no handler catches it. A raise of an exception the source
 * computes throws with no class.
 */
export function raisedTerminal(
  pattern: Pick<ControllerActions, "libraryExceptions">,
  exception: RaisedException | null,
  handlers: CoveringHandlers,
  location: Range,
): RawTerminal {
  const libraryStatus =
    exception === null
      ? undefined
      : pattern.libraryExceptions?.[exception.name]?.status;
  const status =
    exception === null || rescuedBy(handlers, exception)
      ? undefined
      : libraryStatus;
  return {
    kind: status === undefined ? "throw" : "response",
    statusCode:
      status === undefined ? null : { type: "literal", value: status },
    body: null,
    exceptionType: status === undefined ? (exception?.name ?? null) : null,
    ...(status === undefined && exception !== null
      ? {
          exceptionAncestry: {
            ancestors: exception.ancestors,
            incomplete: exception.incomplete,
          },
          ...(exception.orSubclass === true
            ? { mayBeSubclass: subclassesUnder(exception) }
            : {}),
          libraries: librariesOf(exception),
        }
      : {}),
    ...(status === undefined && libraryStatus !== undefined
      ? { statusWhenUncaught: libraryStatus }
      : {}),
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location,
  };
}

/** An effect of a body, with the handlers written around the call that has it. */
export interface HandledEffect {
  effect: Effect;
  caughtBy?: CaughtBy[];
}

/**
 * One branch for each exception a model call in the body raises. A raise
 * the library has no response for, and that no handler may rescue, leaves
 * the run's reading of the body as it was.
 */
export function raisedStatusBranches(
  pattern: ControllerActions,
  storage: readonly RbStoragePattern[],
  effects: readonly HandledEffect[] | undefined,
  handlers: CoveringHandlers,
  location: Range,
): RawBranch[] {
  const raised = new Map<string, CaughtBy[][]>();
  for (const { effect, caughtBy = [] } of effects ?? []) {
    for (const name of raisedByCall(effect, storage)) {
      raised.set(name, [...(raised.get(name) ?? []), caughtBy]);
    }
  }
  return [...raised].flatMap(([name, caughtBy]): RawBranch[] => {
    const exception =
      listedException(name, pattern.libraryExceptions ?? {}) ??
      unreadException(name);
    const terminal = raisedTerminal(pattern, exception, handlers, location);
    if (terminal.kind === "throw" && !rescuedBy(handlers, exception)) {
      return [];
    }
    return [
      {
        ...underHandlers(caughtBy, exception),
        conditions: [
          {
            sourceText: `${name} raised`,
            structured: null,
            polarity: "positive",
            source: "earlyThrow",
          },
        ],
        terminal,
        effects: [],
        location,
        isDefault: false,
      },
    ];
  });
}

/** The exceptions a model call raises, as the storage packs list them. */
function raisedByCall(
  effect: Effect,
  storage: readonly RbStoragePattern[],
): string[] {
  const operation =
    effect.type === "interaction" &&
    effect.interaction.class === "storage-access"
      ? effect.interaction.operation
      : undefined;
  return operation === undefined
    ? []
    : storage.flatMap((one) =>
        (one.raises ?? []).flatMap((raise) =>
          raise.methods.includes(operation) ? [raise.exception] : [],
        ),
      );
}

/**
 * How each raise that leaves a method a route calls ends it. Each one
 * stays a throw of the class it raises, with the status the library
 * sends for that class when nothing rescues it, because which handler
 * catches it depends on the route that makes the call.
 */
export function helperRaiseEndings(
  method: RbNode,
  exceptions: RunExceptions | undefined,
  libraryExceptions: Readonly<Record<string, LibraryException>>,
  facts?: Database,
  rescueFacts: Database | undefined = facts,
): EndingCall[] {
  return endingsAtRaises(
    method,
    exceptions,
    facts,
    (call, exception) =>
      raisedTerminal(
        { libraryExceptions },
        exception,
        "eachRoute",
        rangeOf(call),
      ),
    rescueFacts,
  );
}

/** How each raise that leaves a method, or may leave it, ends it. `terminalOf` says what it ends it with. */
export function endingsAtRaises(
  method: RbNode,
  exceptions: RunExceptions | undefined,
  facts: Database | undefined,
  terminalOf: (call: RbNode, exception: RaisedException | null) => RawTerminal,
  rescueFacts: Database | undefined = facts,
): EndingCall[] {
  return raisesRead(method, exceptions, facts, rescueFacts)
    .map(({ call, exception, under, raisedAtCalls }) => ({
      call,
      terminal: terminalOf(call, exception),
      under,
      ...(raisedAtCalls === undefined ? {} : { raisedAtCalls }),
    }))
    .filter(
      // The path to a call has to end there, also where a handler surely catches what it raises.
      ({ terminal, under, raisedAtCalls }) =>
        raisedAtCalls === true || raiseLeaves({ terminal, ...under }) !== "no",
    );
}

/** A raise, one class it may raise, and what a branch that ends at it says about the handlers around it. */
export interface RaiseRead {
  call: RbNode;
  exception: RaisedException | null;
  under: UnderHandlers;
  /** Set for a call of a project method that always raises, whose own summary says what. */
  raisedAtCalls?: true;
}

/**
 * Every raise in a method, or in a block or lambda a pack claims, once
 * for each class it may raise, and every call of a project method that
 * always raises. The readers of a `rescue` and of what a call runs get the
 * facts in `rescueFacts`, which a reached method has even when it lacks
 * `facts`.
 */
export function raisesRead(
  method: RbNode,
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
  facts?: Database,
  rescueFacts: Database | undefined = facts,
): RaiseRead[] {
  const raisingCalls = raisingCallsIn(method, rescueFacts);
  const calls = raisesIn(method, claimedIn(method, facts), raisingCalls);
  if (calls.length === 0) {
    return [];
  }
  const around = handlersIn(method, exceptions, rescueFacts);
  return calls.flatMap((call) =>
    classesRaisedAt(call, method, exceptions, facts, rescueFacts).map(
      (exception) => ({
        call,
        exception,
        under: underHandlers([around(call)], exception),
        ...(raisingCalls.has(call) ? { raisedAtCalls: true as const } : {}),
      }),
    ),
  );
}

/** The calls among these raises, for the reader of the paths to end one there. */
export function raisingCallsAmong(
  raises: readonly Pick<RaiseRead, "call" | "raisedAtCalls">[],
): NodeSet {
  return new NodeSet(
    raises.flatMap(({ call, raisedAtCalls }) =>
      raisedAtCalls === true ? [call] : [],
    ),
  );
}
