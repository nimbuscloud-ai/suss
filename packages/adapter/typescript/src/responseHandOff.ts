/**
 * Reads a project function a client caller hands its response to as part
 * of the caller.
 *
 *   const response = await fetch(`/api/orders/${id}`);
 *   return readOrder(response);
 *
 * `readOrder` throws on `!response.ok`. Read alone, the caller tests
 * nothing, so every failure looks unhandled. The helper's paths are read
 * the way the caller's were, with each parameter replaced by what the
 * caller passed, and each becomes a path of the caller. The helpers that
 * a helper hands the response to are read into it in the same way first,
 * however many there are. A helper is followed only when one of its paths
 * tests the response or its parsed body, so a call that logs the response
 * leaves the caller as it was.
 */

import { Node } from "ts-morph";

import { predicateRefs } from "@suss/behavioral-ir";
import { comesBack, mergeReadShapes, pathsForCaller } from "@suss/extractor";

import { recordFileDependency } from "./depTracking.js";
import { nodeId } from "./facts/extract.js";
import { namesTakenAgainIn } from "./helperArguments.js";
import { substitutePredicate } from "./predicates.js";
import { thenLikeCall } from "./promiseThen.js";
import { extractInvocationEffects } from "./resolve/invocationEffects.js";
import {
  collectParameterFieldAccesses,
  findResponseAccessor,
} from "./shapes/fieldAccesses.js";
import { sharedByUnits } from "./sharedByUnits.js";
import { resolveSubject } from "./subjects.js";
import { peelValue } from "./walk/unwrap.js";
import { writtenNameOf } from "./walk/writtenName.js";

import type { Predicate, TypeShape, ValueRef } from "@suss/behavioral-ir";
import type {
  RawBranch,
  ResponsePropertyMapping,
  TerminalPattern,
} from "@suss/extractor";
import type { CallExpression, Expression } from "ts-morph";
import type { FunctionRoot } from "./conditions.js";
import type { ResolutionStore } from "./facts/store.js";
import type { ResponseMembers } from "./shapes/fieldAccesses.js";

export interface ResponseHandOffOptions {
  /** The function that makes the request, or a helper that was handed the response. */
  caller: FunctionRoot;
  /** The request call whose response the caller has. Null in a helper. */
  responseCall: CallExpression | null;
  /** The callee text the caller's own conditions use for the response. Null in a helper. */
  responseCallee: string | null;
  /** The callee texts they use for its parsed body, such as `res.json`. */
  bodyCallees: readonly string[];
  /** For a helper, the parameters it was handed the response or its parsed body in. */
  handedIn?: readonly HandedPlace[];
  /** The pack's response members, to tell a body field from a status read. */
  members: ResponseMembers;
  resolution: ResolutionStore;
  /** The paths of the project wrapper the request call runs, which split the caller at that call as a helper's do. */
  responseCallPaths?: readonly RawBranch[];
}

/**
 * The callee texts the caller's conditions use for the parsed body of
 * the response this call returns: `res.json` for
 * `const res = await fetch(url)`.
 */
export function bodyCalleesOf(
  call: CallExpression,
  semantics: readonly ResponsePropertyMapping[] | undefined,
): string[] {
  const accessor = findResponseAccessor(call);
  if (accessor?.kind !== "identifier") {
    return [];
  }
  return bodyCalleesOn(accessor.name, semantics);
}

function bodyCalleesOn(
  response: string,
  semantics: readonly ResponsePropertyMapping[] | undefined,
): string[] {
  return (semantics ?? [])
    .filter((m) => m.access === "method" && m.semantics.type === "body")
    .map((m) => `${response}.${m.name}`);
}

/** A project function a call hands the response to, and what it passed for each parameter. */
export interface HandedResponse {
  helper: FunctionRoot;
  /** Parameter name to the caller's value for the argument written there. */
  passed: Map<string, ValueRef>;
}

/** The helper a call hands the response or its parsed body to; null for any other call. */
export function responseHandedAt(
  call: CallExpression,
  options: ResponseHandOffOptions,
): HandedResponse | null {
  return handedToCallback(call, options) ?? handedAsArgument(call, options);
}

/**
 * The function that `.then(handle)` runs with the response. One written
 * out there, `.then((res) => ...)`, is part of the caller already.
 */
function handedToCallback(
  call: CallExpression,
  options: ResponseHandOffOptions,
): HandedResponse | null {
  const chained = thenLikeCall(call);
  const callback = call.getArguments()[0];
  if (
    chained?.method !== "then" ||
    callback === undefined ||
    Node.isArrowFunction(callback) ||
    Node.isFunctionExpression(callback)
  ) {
    return null;
  }
  const response = handedValueOf(chained.receiver, options);
  if (!isResponseValue(response, options)) {
    return null;
  }
  const helper = projectFunction(options.resolution.resolveCallable(callback));
  const parameter = helper?.getParameters()[0]?.getNameNode();
  if (helper === null || !Node.isIdentifier(parameter)) {
    return null;
  }
  recordFileDependency(helper.getSourceFile().getFilePath());
  return { helper, passed: new Map([[parameter.getText(), response]]) };
}

function handedAsArgument(
  call: CallExpression,
  options: ResponseHandOffOptions,
): HandedResponse | null {
  const handsResponse = call
    .getArguments()
    .some(
      (argument) =>
        Node.isExpression(argument) &&
        isResponseValue(handedValueOf(argument, options), options),
    );
  if (!handsResponse) {
    return null;
  }
  const helper = projectFunction(
    options.resolution.resolveCallable(call.getExpression()),
  );
  if (helper === null) {
    return null;
  }
  const passed = parametersPassed(helper, call, options);
  if (![...passed.values()].some((ref) => isResponseValue(ref, options))) {
    return null;
  }
  recordFileDependency(helper.getSourceFile().getFilePath());
  return { helper, passed };
}

/** Reads a helper's body with the patterns that its caller is read with. */
export interface HelperReader {
  patterns: readonly TerminalPattern[];
  branchesOf(inHelper: ResponseHandOffOptions): RawBranch[];
}

/** What a helper does with the parameters that got the response, in its own terms. */
interface HelperRead {
  branches: RawBranch[];
  takenAgain: ReadonlySet<string>;
}

/**
 * The helper's paths in the caller's terms. Null when no path tests the
 * response.
 *
 * All the clients of an app may give their responses to one handler. Its
 * body is read once for the parameters that got the response, and callers
 * that pass the same values get the same paths.
 */
export function helperPathsFor(
  { helper, passed }: HandedResponse,
  reader: HelperReader,
  options: ResponseHandOffOptions,
): RawBranch[] | null {
  const { resolution, responseCallee, bodyCallees } = options;
  const places = placesHanded(passed, options);
  const readAs = [
    nodeId(helper),
    reader.patterns,
    places,
    declaredIn(options.members),
  ];
  const read = (): HelperRead => {
    const takenAgain = namesTakenAgainIn(helper);
    const inside = optionsInside(helper, options, places, takenAgain);
    return {
      branches: withFieldsRead(
        helper,
        reader.branchesOf(inside),
        places,
        options,
      ),
      takenAgain,
    };
  };
  const inTermsOfCaller = () => {
    const { branches, takenAgain } = sharedByUnits(
      resolution,
      JSON.stringify(["helper", readAs]),
      read,
    );
    return pathsForCaller(
      branches.map((branch) => inCallerTerms(branch, passed, takenAgain)),
      {
        file: helper.getSourceFile().getFilePath(),
        name: writtenNameOf(helper),
      },
      (test) => readsResponse(test, options),
    );
  };
  const calledAs = [[...passed], responseCallee, bodyCallees, options.handedIn];
  return sharedByUnits(
    resolution,
    JSON.stringify(["helper paths", readAs, calledAs]),
    inTermsOfCaller,
  );
}

/** How the helper's own calls hand on the response that it got at these places. */
function optionsInside(
  helper: FunctionRoot,
  { members, resolution }: ResponseHandOffOptions,
  places: readonly HandedPlace[],
  takenAgain: ReadonlySet<string> = namesTakenAgainIn(helper),
): ResponseHandOffOptions {
  const handedIn = places.filter(([parameter]) => !takenAgain.has(parameter));
  return {
    caller: helper,
    responseCall: null,
    responseCallee: null,
    bodyCallees: handedIn.flatMap(([parameter, prefix]) =>
      prefix.length === 0
        ? bodyCalleesOn(parameter, members.responseSemantics)
        : [],
    ),
    handedIn,
    members,
    resolution,
  };
}

/**
 * Whether the helper being read gets the response back from one that it
 * hands it to. Reading those two into each other wouldn't end.
 */
export function handsBack(
  handed: HandedResponse,
  options: ResponseHandOffOptions,
): boolean {
  if (options.handedIn === undefined) {
    return false;
  }

  const { resolution } = options;
  const keyOf = ({ caller, handedIn, members }: ResponseHandOffOptions) =>
    JSON.stringify([nodeId(caller), handedIn, declaredIn(members)]);
  const inside = (one: HandedResponse, from: ResponseHandOffOptions) =>
    optionsInside(one.helper, from, placesHanded(one.passed, from));
  return comesBack(options, inside(handed, options), {
    keyOf,
    passesTo: (helper) =>
      sharedByUnits(resolution, `helper hands to ${keyOf(helper)}`, () =>
        extractInvocationEffects(helper.caller).flatMap(({ node }) => {
          const next = Node.isCallExpression(node)
            ? responseHandedAt(node, helper)
            : null;
          return next === null ? [] : [inside(next, helper)];
        }),
      ),
  });
}

/**
 * What the pack and the call site say about the response, for a key. It
 * goes by what they say, since each caller of a request helper has a pack
 * made up for it. The other members all come from `responseSemantics`.
 */
function declaredIn(members: ResponseMembers): object {
  const { responseSemantics, body, placeInBody } = members;
  return { responseSemantics, body: body && [...body], placeInBody };
}

/** A parameter's name, and where in the response its value is. See `placeInResponse`. */
type HandedPlace = [parameter: string, prefix: string[]];

/** The parameters that got the response or its parsed body. */
function placesHanded(
  passed: ReadonlyMap<string, ValueRef>,
  options: ResponseHandOffOptions,
): HandedPlace[] {
  return [...passed].flatMap(([parameter, ref]): HandedPlace[] => {
    const prefix = placeInResponse(ref, options);
    return prefix === null ? [] : [[parameter, prefix]];
  });
}

/**
 * The helper's branches with the response fields each one reads off the
 * parameters that were handed the response or its parsed body, so the
 * caller's expected fields include them.
 */
function withFieldsRead(
  helper: FunctionRoot,
  branches: readonly RawBranch[],
  places: readonly HandedPlace[],
  options: ResponseHandOffOptions,
): RawBranch[] {
  let fields: (TypeShape | null)[] = branches.map(() => null);
  for (const [parameter, prefix] of places) {
    const read = collectParameterFieldAccesses(
      parameter,
      prefix,
      helper,
      branches,
      options.resolution,
      options.members,
    );
    fields = fields.map((known, index) =>
      mergeReadShapes(known, read[index] ?? null),
    );
  }
  return branches.map((branch, index) => {
    // A helper it handed the response to may have read fields on this path already.
    const expectedInput = mergeReadShapes(
      branch.expectedInput ?? null,
      fields[index] ?? null,
    );
    return expectedInput === null ? branch : { ...branch, expectedInput };
  });
}

/** Where a value handed to a helper is in the response: `[]` for the response, `["json"]` for `res.json()`. */
function placeInResponse(
  ref: ValueRef,
  options: ResponseHandOffOptions,
): string[] | null {
  if (ref.type === "input" && ref.path.length === 0) {
    return handedPlaceOf(ref.inputRef, options);
  }

  if (ref.type !== "dependency" || ref.accessChain.length > 0) {
    return null;
  }
  if (ref.name === options.responseCallee) {
    return [];
  }
  if (!options.bodyCallees.includes(ref.name)) {
    return null;
  }
  const method = ref.name.split(".").pop();
  return method === undefined ? null : [method];
}

/** Where in the response this parameter's value is, or null for one that wasn't handed any of it. */
function handedPlaceOf(
  parameter: string,
  { handedIn = [] }: ResponseHandOffOptions,
): string[] | null {
  return handedIn.find(([name]) => name === parameter)?.[1] ?? null;
}

/** The function a callee resolved to, when its body is in the project. */
function projectFunction(target: Node | null): FunctionRoot | null {
  if (
    target === null ||
    target.getSourceFile().isFromExternalLibrary() ||
    target.getSourceFile().isDeclarationFile()
  ) {
    return null;
  }
  if (
    Node.isFunctionDeclaration(target) ||
    Node.isFunctionExpression(target) ||
    Node.isArrowFunction(target) ||
    Node.isMethodDeclaration(target)
  ) {
    return target.getBody() === undefined ? null : target;
  }
  return null;
}

/**
 * Each of the helper's parameters this call writes, by name, to the
 * caller's value for the argument written there.
 */
function parametersPassed(
  helper: FunctionRoot,
  call: CallExpression,
  options: ResponseHandOffOptions,
): Map<string, ValueRef> {
  const passed = new Map<string, ValueRef>();
  for (const parameter of helper.getParameters()) {
    const name = parameter.getNameNode();
    if (!Node.isIdentifier(name)) {
      continue;
    }
    for (const {
      call: through,
      argument,
    } of options.resolution.argumentsPassedTo(parameter)) {
      if (sameNode(through, call) && Node.isExpression(argument)) {
        passed.set(name.getText(), handedValueOf(argument, options));
      }
    }
  }
  return passed;
}

/**
 * An argument in the caller's terms. The request call written as the
 * argument, `settle(await api.GET(url))`, is the response, the same as a
 * name the caller wrote it into.
 */
function handedValueOf(
  argument: Expression,
  options: ResponseHandOffOptions,
): ValueRef {
  const { responseCall, responseCallee } = options;
  if (
    responseCall !== null &&
    responseCallee !== null &&
    sameNode(peelValue(argument), responseCall)
  ) {
    return { type: "dependency", name: responseCallee, accessChain: [] };
  }
  return resolveSubject(argument, options.caller);
}

function sameNode(a: Node, b: Node): boolean {
  return (
    a.getStart() === b.getStart() &&
    a.getEnd() === b.getEnd() &&
    a.getSourceFile() === b.getSourceFile()
  );
}

/**
 * A helper's branch with each test on a parameter turned into a test on
 * what the caller passed it. A test on a name taken again inside the helper keeps only its text.
 */
export function inCallerTerms(
  branch: RawBranch,
  passed: Map<string, ValueRef>,
  takenAgain: ReadonlySet<string>,
): RawBranch {
  return {
    ...branch,
    conditions: branch.conditions.map((condition) => ({
      ...condition,
      structured:
        condition.structured === null ||
        testsAnyOf(condition.structured, takenAgain)
          ? null
          : substitutePredicate(condition.structured, passed),
    })),
  };
}

function testsAnyOf(predicate: Predicate, names: ReadonlySet<string>): boolean {
  return predicateRefs(predicate).some((ref) => {
    const root = rootOf(ref);
    return root.type === "input" && names.has(root.inputRef);
  });
}

/** Whether a test reads the response or its parsed body. */
export function readsResponse(
  predicate: Predicate,
  options: ResponseHandOffOptions,
): boolean {
  return predicateRefs(predicate).some((ref) => isFromResponse(ref, options));
}

/**
 * Whether a value is the response or its parsed body itself. A field read
 * off one, such as a URL handed to a formatter, does not make the callee
 * a reader of the response.
 */
function isResponseValue(
  ref: ValueRef,
  options: ResponseHandOffOptions,
): boolean {
  return placeInResponse(ref, options) !== null;
}

/** Whether a value is the response or its parsed body, or read off one of them. */
function isFromResponse(
  ref: ValueRef,
  options: ResponseHandOffOptions,
): boolean {
  const root = rootOf(ref);
  if (root.type === "input") {
    return handedPlaceOf(root.inputRef, options) !== null;
  }

  return (
    root.type === "dependency" &&
    root.accessChain.length === 0 &&
    (root.name === options.responseCallee ||
      options.bodyCallees.includes(root.name))
  );
}

function rootOf(ref: ValueRef): ValueRef {
  return ref.type === "derived" ? rootOf(ref.from) : ref;
}
