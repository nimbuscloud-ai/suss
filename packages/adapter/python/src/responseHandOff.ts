/**
 * Reads a project function a client caller hands its response to as part
 * of the caller.
 *
 *   resp = requests.get(url)
 *   return check_response(resp)
 *
 * `check_response` raises on a failed status. Read alone, the caller tests
 * nothing, so every failure looks unhandled. The rules settle which
 * function the call runs, the helper's paths are read the way the
 * caller's were, and a test on its parameter becomes a test on the
 * caller's variable. A helper that hands the response on is read with what
 * the next one does, however many there are. A helper that never tests
 * what it got is left alone.
 */

import { statusWithin } from "@suss/behavioral-ir";
import {
  handOffAt,
  handsBackTo,
  helperPathsOnVariables,
  pathsOfHelper,
  readsAnyOf,
} from "@suss/extractor";
import { fileOfKey } from "@suss/resolution";

import { field, rangeOf } from "./ast.js";
import { libraryClassRaised } from "./exceptionClasses.js";
import { callArguments, parameterShapes } from "./facts/values.js";
import { invocationSites } from "./paths/effects.js";
import { takesReceiver } from "./receivers.js";
import {
  calledDefinition,
  nodeOfResolutionKey,
  resolutionKeyOf,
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
} from "@suss/extractor";
import type { PyNode } from "./parser.js";
import type { InvocationSite } from "./paths/effects.js";
import type { RaisedResponse } from "./paths/raisedResponses.js";

export interface HandOffOptions {
  /** The request call whose response the caller has. */
  request: PyNode;
  /** What the pack says about the library's responses. */
  response: ClientResponse;
  /** The response's methods that parse its body, as the pack lists them. */
  bodyMethods: readonly string[];
  /** The response's method that raises on a failure, as the pack lists it. */
  raisesOnFailure: RaisesOnFailure | undefined;
  /** The member the status is read from. */
  statusMember: string;
  facts: Database | undefined;
  /** The helper's paths, read the way the caller's are. */
  readHelper: (helper: HandedHelper<PyNode>) => RawBranch[];
  /** Set when the body read is itself a helper. */
  within?: HandedHelper<PyNode>;
}

/** The calls among the caller's that hand the response to a helper that tests it. */
export function responseHandOffs(
  sites: readonly InvocationSite[],
  options: HandOffOptions,
): HandOffCall<PyNode>[] {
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

    const { helper, passed } = found;
    const own = pathsOfHelper(helper, reading);
    const paths = helperPathsOnVariables(own, passed, {
      file: fileOfKey(helper.key),
      name: field(helper.definition, "name")?.text ?? "<anon>",
    });
    const readsHanded = readsAnyOf(new Set(passed.values()));
    return paths === null
      ? []
      : [handOffAt(call, site, paths, rangeOf(call), readsHanded)];
  });
}

function helperReading(options: HandOffOptions): HandedHelperReading<PyNode> {
  const { facts, request, response, readHelper } = options;
  return {
    facts,
    // A function written inside another one can use the variable the
    // response is in without being handed it.
    dependsOn: ({ definition }) => [
      response,
      isNested(definition) ? resolutionKeyOf(request, facts) : null,
    ],
    read: readHelper,
    handsTo: (helper) =>
      invocationSites(helper.definition, facts).flatMap(({ call }) => {
        const next = helperHandedAt(call, { ...options, within: helper });
        return next === null ? [] : [next.helper];
      }),
  };
}

function isNested(definition: PyNode): boolean {
  let around = definition.parent;
  while (around !== null && around.type !== "function_definition") {
    around = around.parent;
  }
  return around !== null;
}

/** Each `r.raise_for_status()` on the response, as a raise that happens unless the status passes. */
export function raisesOnFailure(
  sites: readonly InvocationSite[],
  options: HandOffOptions,
): RaisedResponse[] {
  const declared = options.raisesOnFailure;
  if (declared === undefined) {
    return [];
  }
  return sites.flatMap(({ call }) => {
    const callee = field(call, "function");
    const object =
      callee === null || field(callee, "attribute")?.text !== declared.method
        ? null
        : field(callee, "object");
    const response = object === null ? null : responseNameOf(object, options);
    if (response === null) {
      return [];
    }

    const status: ValueRef = {
      type: "dependency",
      name: response,
      accessChain: [options.statusMember],
    };
    return [
      {
        statement: call,
        thrownByCall: true,
        unless: statusWithin(status, declared.passes),
        terminal: {
          kind: "throw",
          statusCode: null,
          body: null,
          exceptionType: declared.raises.split(".").at(-1) ?? declared.raises,
          message: null,
          component: null,
          renderTree: null,
          delegateTarget: null,
          emitEvent: null,
          location: rangeOf(call),
        },
        raised: libraryClassRaised(declared.raises, options.facts),
      },
    ];
  });
}

/** The helper a call hands the response to, and the caller's variable for each parameter it's in. */
function helperHandedAt(
  call: PyNode,
  options: HandOffOptions,
): {
  helper: HandedHelper<PyNode>;
  passed: ReadonlyMap<string, string>;
} | null {
  const handed = callArguments(call).flatMap((argument) => {
    const variable = responseNameOf(argument.node, options);
    return variable === null ? [] : [{ ...argument, variable }];
  });
  if (handed.length === 0) {
    return null;
  }
  const helper = calledDefinition(call, options.facts);
  const key = helper === null ? null : resolutionKeyOf(helper, options.facts);
  if (
    helper === null ||
    key === null ||
    helper.type !== "function_definition"
  ) {
    return null;
  }

  const passed = new Map<string, string>();
  const parameters = parameterShapes(helper, takesReceiver(helper) ? 1 : 0);
  for (const argument of handed) {
    const parameter = parameters.find((one) =>
      argument.kind === "positional"
        ? one.position === argument.position
        : one.name === argument.name,
    );
    if (parameter !== undefined) {
      passed.set(parameter.name, argument.variable);
    }
  }
  return passed.size === 0
    ? null
    : {
        helper: { key, definition: helper, handed: new Set(passed.keys()) },
        passed,
      };
}

/**
 * What the caller's tests call the value an argument hands over, when it
 * is the response or its parsed body. The request call written as the
 * argument, `check(requests.get(url))`, has no variable, so its tests
 * refer to it by its callee, the way the TypeScript adapter refers to a
 * call's result.
 */
export function responseNameOf(
  argument: PyNode,
  options: HandOffOptions,
): string | null {
  if (argument.type === "identifier") {
    return options.within?.handed.has(argument.text) === true ||
      refersToResponse(argument, options)
      ? argument.text
      : null;
  }
  const value = awaited(argument);
  if (value === null || !sameNode(value, options.request)) {
    return null;
  }
  return field(value, "function")?.text ?? null;
}

/** Whether a variable refers to the response, or to the body one of the pack's methods parsed from it. */
function refersToResponse(name: PyNode, options: HandOffOptions): boolean {
  const written = awaited(
    writtenNodeOf(name, options.facts) ?? openedAs(name, options.facts),
  );
  if (written === null) {
    return false;
  }
  if (sameNode(written, options.request)) {
    return true;
  }
  const callee = written.type === "call" ? field(written, "function") : null;
  const method = callee === null ? null : field(callee, "attribute");
  const receiver = callee === null ? null : field(callee, "object");
  if (
    method === null ||
    receiver?.type !== "identifier" ||
    !options.bodyMethods.includes(method.text)
  ) {
    return false;
  }
  const parsedFrom = awaited(writtenNodeOf(receiver, options.facts));
  return parsedFrom !== null && sameNode(parsedFrom, options.request);
}

/** The call a `with` opened under this name. A request's own call gives the response there. */
function openedAs(name: PyNode, facts: Database | undefined): PyNode | null {
  const key = facts === undefined ? null : resolutionKeyOf(name, facts);
  if (facts === undefined || key === null) {
    return null;
  }
  const [row, ...more] = facts.lookup("entersAs", 0, key);
  return row === undefined || more.length > 0
    ? null
    : nodeOfResolutionKey(String(row[1]), facts);
}

function awaited(node: PyNode | null): PyNode | null {
  return node?.type === "await" ? (node.namedChild(0) ?? null) : node;
}

function sameNode(a: PyNode, b: PyNode): boolean {
  return (
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.tree === b.tree
  );
}
