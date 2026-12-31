/**
 * Reads a client caller's own `raise`, and a project method it hands its
 * response to, as part of the caller.
 *
 *   resp = Faraday.get(url)
 *   check_response(resp)
 *
 * `check_response` raises on a failed status. Read alone, the caller tests
 * nothing, so every failure looks unhandled. The rules settle which
 * method the call runs, the helper's paths are read the way the caller's
 * were, and a test on its parameter becomes a test on the caller's
 * variable. A helper that hands the response on is read with what the
 * next one does, however many there are. A helper that never tests what
 * it got is left alone.
 */

import { statusWithin } from "@suss/behavioral-ir";
import {
  handOffAt,
  handsBackTo,
  helperPathsOnVariables,
  pathsOfHelper,
  readsAnyOf,
} from "@suss/extractor";

import {
  field,
  isRaiseCall,
  rangeOf,
  readAsType,
  readCallArgs,
  stringLiteralValue,
} from "./ast.js";
import { handlersIn, raisedClassOf, underHandlers } from "./caughtBy.js";
import { RUBY_EXCEPTIONS } from "./exceptionClasses.js";
import { parametersOf, paramNameOf } from "./facts/locals.js";
import { nodeId } from "./facts/values.js";
import { bodyCalls, invocationSites, methodBody } from "./paths/effects.js";
import { endingsAtRaises } from "./raisedStatuses.js";
import { raisedClassRef } from "./raises.js";
import {
  boundFileOf,
  calledDefinition,
  writtenNodeOf,
} from "./values/evaluator.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  ClientResponse,
  HandedHelper,
  HandedHelperReading,
  HandOffCall,
  RaisesOnFailure,
  RawBranch,
  RawTerminal,
} from "@suss/extractor";
import type {
  ExceptionClass,
  RaisedException,
  RunExceptions,
} from "./exceptionClasses.js";
import type { RbNode } from "./parser.js";
import type { InvocationSite } from "./paths/effects.js";
import type { EndingCall } from "./responseStatus.js";

/** Every raise that leaves the method, or a block a pack claims, each ending it with a throw that claims no status. */
export function raiseEndings(
  method: RbNode,
  facts: Database | undefined,
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
): EndingCall[] {
  return endingsAtRaises(method, exceptions, facts, (call, exception) =>
    raiseTerminal(call, exception, facts),
  );
}

/**
 * `raise NotFound, "gone"` raises `NotFound`, and `raise "gone"` raises a
 * `RuntimeError`. A raise of what a rescue caught raises one of the
 * classes the reading found for it.
 */
function raiseTerminal(
  call: RbNode,
  exception: ExceptionClass | null,
  facts: Database | undefined,
): RawTerminal {
  const [first, second] = isRaiseCall(call)
    ? readCallArgs(field(call, "arguments")).positional
    : [];
  const message = first === undefined ? null : stringLiteralValue(first);
  return {
    kind: "throw",
    statusCode: null,
    body: null,
    exceptionType:
      raisedClassRef(call, [], facts)?.text ?? exception?.name ?? null,
    message:
      message ?? (second === undefined ? null : stringLiteralValue(second)),
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location: rangeOf(call),
  };
}

/** How to tell the response of one request from any other value. */
export interface ResponseInHand {
  /** The request call whose response the caller has. */
  request: RbNode;
  /** The response's members that parse its body, as the pack lists them. */
  bodyMethods: readonly string[];
  facts: Database | undefined;
  /** Set when the method read is itself a helper. */
  within?: HandedHelper<RbNode>;
}

export interface HandOffOptions extends ResponseInHand {
  /** What the pack says about the library's responses. */
  response: ClientResponse;
  /** The helper's paths, read the way the caller's are. */
  readHelper: (helper: HandedHelper<RbNode>) => RawBranch[];
}

/** The response's method that raises on a failure, with the member its status is read from. */
export interface RaisesByStatus extends RaisesOnFailure {
  readonly statusMember: string;
}

/** Each `response.value` on the response, as a raise that happens unless the status passes. */
export function raisesOnFailure(
  method: RbNode,
  declared: RaisesByStatus,
  inHand: ResponseInHand,
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
): EndingCall[] {
  const read = methodBody(method, { facts: inHand.facts });
  const calls = read === null ? [] : bodyCalls(read);
  const around = handlersIn(method, exceptions, inHand.facts);
  return calls.flatMap((call) => {
    const receiver =
      field(call, "method")?.text === declared.method
        ? field(call, "receiver")
        : null;
    const response =
      receiver === null ? null : responseNameOf(receiver, inHand);
    if (response === null) {
      return [];
    }
    // The library may raise a class under the one its pack lists.
    const exception: RaisedException = {
      ...exceptions.read({
        text: declared.raises,
        candidates: [declared.raises],
      }),
      orSubclass: true,
    };
    const status: ValueRef = {
      type: "dependency",
      name: response,
      accessChain: [declared.statusMember],
    };
    return [
      {
        call,
        terminal: raiseTerminal(call, exception, inHand.facts),
        under: underHandlers([around(call)], exception),
        sometimes: {
          unless: statusWithin(status, declared.passes),
          raises: raisedClassOf(exception),
        },
      },
    ];
  });
}

/** The calls among the caller's that hand the response to a helper that tests it. */
export function responseHandOffs(
  sites: readonly InvocationSite[],
  options: HandOffOptions,
): HandOffCall<RbNode>[] {
  const { within } = options;
  const reading = helperReading(options);
  return sites.flatMap(({ call, site }) => {
    const found = helperHandedAt(call, options);
    if (
      found === null ||
      (within !== undefined && handsBackTo(within, found.helper, reading))
    ) {
      return [];
    }

    const { helper, file, passed } = found;
    const own = pathsOfHelper(helper, reading);
    const paths = helperPathsOnVariables(own, passed, {
      file,
      name: field(helper.definition, "name")?.text ?? "<anon>",
    });
    const readsHanded = readsAnyOf(new Set(passed.values()));
    return paths === null
      ? []
      : [handOffAt(call, site, paths, rangeOf(call), readsHanded)];
  });
}

function helperReading(options: HandOffOptions): HandedHelperReading<RbNode> {
  const { facts, response, readHelper } = options;
  return {
    facts,
    dependsOn: () => response,
    read: readHelper,
    handsTo: (helper) =>
      invocationSites(helper.definition, undefined, undefined, facts).flatMap(
        ({ call }) => {
          const next = helperHandedAt(call, { ...options, within: helper });
          return next === null ? [] : [next.helper];
        },
      ),
  };
}

/** The helper a call hands the response to, and the caller's variable for each parameter it's in. */
function helperHandedAt(
  call: RbNode,
  options: HandOffOptions,
): {
  helper: HandedHelper<RbNode>;
  file: string;
  passed: ReadonlyMap<string, string>;
} | null {
  if (call.type !== "call") {
    return null;
  }
  const args = readCallArgs(field(call, "arguments"));
  const handedAt = args.positional.flatMap((argument, position) => {
    const variable = responseNameOf(argument, options);
    return variable === null ? [] : [{ position, variable }];
  });
  const handedAs = Object.entries(args.keyword).flatMap(([name, argument]) => {
    const variable = responseNameOf(argument, options);
    return variable === null ? [] : [{ name, variable }];
  });
  if (handedAt.length === 0 && handedAs.length === 0) {
    return null;
  }
  const helper = calledDefinition(call, options.facts);
  const file = helper === null ? undefined : boundFileOf(helper);
  if (helper === null || file === undefined) {
    return null;
  }

  // Parameter name to the caller's variable for what it was handed. The
  // facts count a parameter's position the same way.
  const passed = new Map<string, string>();
  const names = parametersOf(helper).map(
    (parameter) => paramNameOf(parameter)?.text ?? null,
  );
  for (const { position, variable } of handedAt) {
    const name = names[position];
    if (name !== undefined && name !== null) {
      passed.set(name, variable);
    }
  }
  for (const { name, variable } of handedAs) {
    if (names.includes(name)) {
      passed.set(name, variable);
    }
  }
  return passed.size === 0
    ? null
    : {
        helper: {
          key: nodeId(file, helper),
          definition: helper,
          handed: new Set(passed.keys()),
        },
        file,
        passed,
      };
}

/**
 * What the caller's tests call the value an argument hands over, when it
 * is the response or its parsed body. The request call written as the
 * argument, `check(Faraday.get(url))`, has no variable, so its tests
 * refer to it by its callee, the way the TypeScript adapter refers to a
 * call's result.
 */
export function responseNameOf(
  argument: RbNode,
  options: ResponseInHand,
): string | null {
  if (readAsType(argument) === "identifier") {
    return options.within?.handed.has(argument.text) === true ||
      refersToResponse(argument, options)
      ? argument.text
      : null;
  }
  if (!sameNode(argument, options.request)) {
    return null;
  }
  const receiver = field(argument, "receiver");
  const method = field(argument, "method");
  if (method === null) {
    return null;
  }
  return receiver === null ? method.text : `${receiver.text}.${method.text}`;
}

/** Whether a variable refers to the response, or to the body one of the pack's members parsed from it. */
function refersToResponse(name: RbNode, options: ResponseInHand): boolean {
  const written = writtenNodeOf(name, options.facts);
  if (written === null) {
    return false;
  }
  if (sameNode(written, options.request)) {
    return true;
  }
  const member = written.type === "call" ? field(written, "method") : null;
  const receiver = written.type === "call" ? field(written, "receiver") : null;
  if (
    member === null ||
    receiver?.type !== "identifier" ||
    !options.bodyMethods.includes(member.text)
  ) {
    return false;
  }
  const parsedFrom = writtenNodeOf(receiver, options.facts);
  return parsedFrom !== null && sameNode(parsedFrom, options.request);
}

function sameNode(a: RbNode, b: RbNode): boolean {
  return (
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.tree === b.tree
  );
}
