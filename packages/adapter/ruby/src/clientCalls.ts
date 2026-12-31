/**
 * Finds methods that call out over the network. Each becomes a client of
 * the boundary its call reaches.
 *
 * A pack declares the requests its library sends with `@suss/recognize`,
 * and this module hands every call in each method body to those hooks,
 * with the ops over the run's facts. Each request a hook finds makes the
 * enclosing method a client of that method and path, so a method that
 * makes two calls gets two units. A call at the top level of a file has
 * no unit to belong to. A URL that says nothing about where it goes
 * gives a client with no path. What the caller does with the response is
 * read off the method's body here.
 */

import {
  refEndsInMember,
  restBinding,
  statusMembersOf,
  testsStatus,
} from "@suss/behavioral-ir";
import {
  requestBindingFrom,
  requestFieldsOf,
  runPackHook,
  sharedGatingConditions,
  splitAtHandOffs,
} from "@suss/extractor";
import { factCallOps } from "@suss/recognize/ops";
import { answersFor, askResolution } from "@suss/resolution";
import { writtenRefOf } from "@suss/values";

import { children, field, rangeOf, spanOf } from "./ast.js";
import { callsUnder, claimedIn, claimsNamedAfter } from "./claims.js";
import { factSourceOf } from "./factSource.js";
import { RUBY_PROGRAM } from "./facts/resolve.js";
import { nodeId } from "./facts/values.js";
import { invocationSites, pathsToCall } from "./paths/effects.js";
import { operandsOf, predicateOf } from "./paths/predicates.js";
import { placeOfTest } from "./paths/testPlaces.js";
import {
  askSourcesOfValues,
  guardInputs,
  sourcesOfValues,
} from "./provenance.js";
import { positionalParameters } from "./reach/closure.js";
import {
  type HandOffOptions,
  type RaisesByStatus,
  type ResponseInHand,
  raiseEndings,
  raisesOnFailure,
  responseHandOffs,
} from "./responseHandOff.js";
import { type ResponseReads, withResponseReads } from "./responseReads.js";
import { returnPathBranches } from "./responseStatus.js";
import { statusReadsIn } from "./statusReads.js";
import {
  askWrittenValues,
  evaluatedValue,
  nodeOfResolutionKey,
  parameterDefaults,
} from "./values/evaluator.js";
import { forkArmCondition } from "./values/forks.js";

import type { Predicate, StatusMembers, ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  CallOps,
  ClientResponse,
  ConditionInfo,
  ForkArm,
  PackTally,
  RawBranch,
  RawCodeStructure,
  RawCondition,
  RawEffect,
  RequestClaim,
  RequestRecognizer,
  ValueOps,
} from "@suss/extractor";
import type { Range } from "./ast.js";
import type { RunExceptions } from "./exceptionClasses.js";
import type { RubyPack } from "./pack.js";
import type { RbNode } from "./parser.js";

export interface ClientCallOptions {
  filePath: string;
  /** The path the facts key this file's nodes under, when it differs from `filePath`. */
  factsPath?: string | undefined;
  facts?: Database | undefined;
  /** Reads the classes a caller raises and rescues. */
  exceptions?: RunExceptions | undefined;
  /** Each pack's tally, which a hook that throws is charged to. */
  tallies?: ReadonlyMap<string, PackTally> | undefined;
}

/** One pack's request hooks, with the units its hooks found so far. */
interface Requesting {
  readonly pack: RubyPack;
  readonly hooks: readonly RequestRecognizer[];
  readonly units: FoundUnit[];
}

/**
 * One unit per request a method in this file makes. A request in a
 * block a pack claims is made by that block, so the block is the
 * client, under the name its own unit has. Each pack's units come
 * together, in pack order, with each in the order the file writes it.
 */
export function clientCallUnits(
  root: RbNode,
  packs: readonly RubyPack[],
  options: ClientCallOptions,
): RawCodeStructure[] {
  const { facts } = options;
  const requesting: Requesting[] = packs.flatMap((pack) => {
    const hooks = pack.requestRecognizers ?? [];
    return hooks.length === 0 ? [] : [{ pack, hooks, units: [] }];
  });
  if (facts === undefined || requesting.length === 0) {
    return [];
  }
  const source = factSourceOf(facts);
  const factsPath = options.factsPath ?? options.filePath;
  const requestsBy = (caller: RbNode, name: string, calls: RbNode[]) => {
    for (const call of calls) {
      const ops = factCallOps(nodeId(factsPath, call), source);
      if (ops === null) {
        continue;
      }
      for (const { pack, hooks, units } of requesting) {
        for (const hook of hooks) {
          for (const claim of claimsAt(hook, call, ops, pack, options)) {
            units.push({
              caller,
              name,
              request: { claim, call },
              response: hook.response,
              pack,
            });
          }
        }
      }
    }
  };
  for (const method of methodDefinitions(root)) {
    const name = field(method, "name")?.text;
    if (name === undefined) {
      continue;
    }
    const claimed = claimedIn(method, facts);
    requestsBy(method, name, callsUnder(method, claimed));
    for (const claim of claimsNamedAfter(method, name, facts)) {
      requestsBy(claim.node, claim.name, callsUnder(claim.node, claimed));
    }
  }
  const found = requesting.flatMap(({ units }) => units);
  askRequestSources(
    found.flatMap((one) =>
      takesParameters(one.caller)
        ? [
            {
              unit: one.caller,
              call: one.request.call,
              claim: one.request.claim,
            },
          ]
        : [],
    ),
    facts,
  );
  // What each caller returns, asked once for the file.
  askResolution(
    facts,
    found.map(({ caller }) => nodeId(factsPath, caller)),
    "wanted",
    RUBY_PROGRAM,
  );
  return found.map((one) =>
    clientUnit(one.caller, one.name, one.request, one.response, one.pack, {
      ...options,
      facts,
    }),
  );
}

/** A request a hook found, before its unit is built. */
interface FoundUnit {
  readonly caller: RbNode;
  readonly name: string;
  readonly request: FoundRequest;
  readonly response: ClientResponse;
  readonly pack: RubyPack;
}

/** Only a method with parameters can take its request's method or host from one. */
function takesParameters(method: RbNode): boolean {
  return positionalParameters(method).length > 0;
}

/**
 * Asks where every request's values and the subjects of its conditions
 * came from, in one question each, so building each unit finds them
 * settled.
 */
function askRequestSources(
  requests: ReadonlyArray<{ unit: RbNode; call: RbNode; claim: RequestClaim }>,
  facts: Database,
): void {
  const stated = requests.flatMap(({ claim }) =>
    [claim.read.stated?.method, claim.read.stated?.host?.value].filter(
      (value): value is ValueOps => value !== undefined,
    ),
  );
  const operands = requests.flatMap(({ unit, call }) =>
    gateOperands(pathsToCall(unit, call, facts) ?? []),
  );
  askSourcesOfValues(stated, operands, facts);
}

function gateOperands(
  paths: readonly (readonly ConditionInfo<RbNode>[])[],
): RbNode[] {
  return paths.flatMap((path) =>
    path.flatMap((condition) =>
      condition.expression === null ? [] : operandsOf(condition.expression),
    ),
  );
}

/** The requests one hook reads at the call. A hook that throws is charged to its pack, and the call makes none. */
function claimsAt(
  hook: RequestRecognizer,
  call: RbNode,
  ops: CallOps,
  pack: RubyPack,
  options: ClientCallOptions,
): readonly RequestClaim[] {
  return (
    runPackHook(
      options.tallies?.get(pack.name),
      {
        pack: pack.name,
        hook: "requestRecognizers",
        file: options.factsPath ?? options.filePath,
        line: rangeOf(call).start,
      },
      () => hook(call, { ops }),
      null,
    ) ?? []
  );
}

/**
 * Settles what the receivers of this file's calls to one of `methods`
 * were written as, before any request is read. Each question runs the
 * rules again, so asking per call site is slow on a large project, and a
 * receiver's origin is read off what it was written as.
 */
export function askClientCallReads(
  root: RbNode,
  facts: Database | undefined,
  methods: ReadonlySet<string>,
): void {
  if (facts === undefined) {
    return;
  }
  const receivers: RbNode[] = [];
  for (const method of methodDefinitions(root)) {
    // A request in a claimed block is read for the block's own unit.
    for (const call of callsUnder(method, undefined)) {
      const receiver = field(call, "receiver");
      const name = field(call, "method");
      if (receiver !== null && name !== null && methods.has(name.text)) {
        receivers.push(receiver);
      }
    }
  }
  askWrittenValues(receivers, facts);
}

/** Every method this file defines, in a class or outside one. */
function methodDefinitions(node: RbNode, found: RbNode[] = []): RbNode[] {
  for (const child of children(node)) {
    if (child.type === "method" || child.type === "singleton_method") {
      found.push(child);
    }
    methodDefinitions(child, found);
  }
  return found;
}

/** One request a hook found, and the call that makes it. */
interface FoundRequest {
  readonly claim: RequestClaim;
  readonly call: RbNode;
}

/** The unit for the method the call is written in. */
function clientUnit(
  method: RbNode,
  name: string,
  request: FoundRequest,
  response: ClientResponse,
  pack: RubyPack,
  options: ClientCallOptions & { facts: Database },
): RawCodeStructure {
  const range = rangeOf(method);
  const accessors = responseAccessors(response);
  const statusMembers = statusMembersOf(accessors);
  const { facts, exceptions } = options;
  const testing = {
    facts,
    exceptions,
    raises: raisesByStatusOf(response),
    statusMembers,
    statusCodes: {
      members: new Set(accessors.statusAccessors),
      body: statusMembers.body,
    },
  };
  const inHand: ResponseInHand = {
    request: request.call,
    bodyMethods: accessors.bodyAccessors ?? [],
    facts,
  };
  const reading: CallerReading = {
    ...testing,
    inHand,
    handOff: {
      ...inHand,
      readHelper: (helper, handed) =>
        callerBranches(helper, {
          ...testing,
          inHand: { ...inHand, handed },
        }),
    },
    reads: {
      request: request.call,
      bodyMembers: accessors.bodyAccessors ?? [],
      statusMembers,
      facts: options.facts,
    },
  };
  const { claim } = request;
  const bindingFrom = takesParameters(method)
    ? requestBindingFrom(
        claim.read.stated,
        requestGate(method, request.call, options.facts, claim.arms ?? []),
        sourcesOfValues({ facts: options.facts, unit: method }),
      )
    : undefined;
  return {
    identity: {
      name,
      nameKind: "binding",
      kind: "client",
      file: options.filePath,
      range,
      span: spanOf(method),
      exportName: name,
      exportPath: [name],
    },
    boundaryBinding: restBinding({
      transport: pack.protocol,
      method: claim.method,
      path: claim.path,
      host: claim.host,
      recognition: pack.name,
    }),
    // `bindingFrom` points at parameters by name, so the unit lists them.
    ...(bindingFrom === undefined
      ? { parameters: [] }
      : {
          bindingFrom,
          parameters: positionalParameters(
            method,
            parameterDefaults(method, options.facts),
          ),
        }),
    branches: callerBranches(method, reading),
    ...accessors,
    ...requestFieldsOf(claim),
    ...(handsResponseBack(method, request.call, options)
      ? { handsResponseToCaller: true }
      : {}),
    bodyContent: "statements",
    dependencyCalls: [],
    declaredContract: null,
  };
}

/**
 * Whether the method returns what its request call produced, as its
 * last expression or through a local, so its caller handles the status.
 */
function handsResponseBack(
  method: RbNode,
  call: RbNode,
  options: ClientCallOptions & { facts: Database },
): boolean {
  const factsPath = options.factsPath ?? options.filePath;
  const func = nodeId(factsPath, method);
  return answersFor(options.facts, "wantedReturnsCall", func).includes(
    nodeId(factsPath, call),
  );
}

/**
 * One branch per path the caller takes after the call, so a test it
 * writes on the response says which statuses it handles. Each arm of a
 * test on a status member stays a branch of its own, even when neither
 * arm returns.
 */
/**
 * The conditions every path to the request passes, and those of the arms
 * the request was read under, with a subject that is a parameter read
 * as that input and a written value read as the literal it comes to,
 * `:post` included, so a caller's argument can settle them.
 */
function requestGate(
  method: RbNode,
  call: RbNode,
  facts: Database,
  arms: readonly ForkArm[],
): RawCondition[] {
  const taken = arms.flatMap((one) => {
    const fork = nodeOfResolutionKey(one.at, facts);
    const condition = fork === null ? null : forkArmCondition(fork, one.arm);
    return condition === null ? [] : [condition];
  });
  // A path through the arm already tests what the arm does.
  const paths = (pathsToCall(method, call, facts) ?? [[]]).map((path) => [
    ...path,
    ...taken.filter(
      (one) =>
        !path.some(
          (written) =>
            written.sourceText === one.sourceText &&
            written.polarity === one.polarity,
        ),
    ),
  ]);
  const operands = gateOperands(paths);
  if (operands.length === 0) {
    return sharedGatingConditions(paths, placeOfTest);
  }
  const read = new Map(guardInputs(operands, { facts, unit: method }));
  for (const operand of operands) {
    // Read without the facts, which a literal does not need.
    const literal = writtenRefOf(evaluatedValue(operand));
    if (!read.has(operand.id) && literal !== null) {
      read.set(operand.id, literal);
    }
  }
  return sharedGatingConditions(paths, placeOfTest, (condition) =>
    predicateOf(condition, read, facts),
  );
}

function callerBranches(method: RbNode, reading: CallerReading): RawBranch[] {
  const sites = invocationSites(method, undefined, undefined, reading.facts);
  const effects = sites.map((site) => site.effect);
  const known = statusReadsIn(
    method,
    reading.statusMembers.members,
    reading.inHand,
  );
  const statusTest = (condition: RbNode): Predicate | null => {
    const test = predicateOf(condition, known, reading.facts);
    return testsStatus(test, reading.statusMembers) &&
      !asksForStatus(test, reading)
      ? test
      : null;
  };
  const handOffs =
    reading.handOff === undefined
      ? []
      : responseHandOffs(sites, reading.handOff);
  const paths = returnPathBranches(
    method,
    sites,
    [],
    reading.facts,
    (condition) => statusTest(condition) !== null,
    [
      ...raiseEndings(method, reading.facts, reading.exceptions),
      ...(reading.raises === undefined
        ? []
        : raisesOnFailure(
            method,
            reading.raises,
            reading.inHand,
            reading.exceptions,
          )),
    ],
    undefined,
    handOffs.map(({ call, site }) => ({ call, terminal: site.ending })),
    reading.exceptions,
    known,
  ) ?? [returnBranch(rangeOf(method), effects)];
  const found =
    reading.reads === undefined
      ? paths
      : withResponseReads(paths, method, { ...reading.reads, statusTest });
  return splitAtHandOffs(
    found.map((branch) => ({
      ...branch,
      conditions: branch.conditions.map((condition) => ({
        ...condition,
        structured:
          condition.structured === null
            ? null
            : withStatusAsNumber(condition.structured, reading.statusCodes),
      })),
    })),
    handOffs.map(({ site }) => site),
  );
}

/** Whether a condition is the status and nothing about it, as `r.status` is. Every status is truthy. */
function asksForStatus(test: Predicate, reading: CallerReading): boolean {
  return (
    test.type === "truthinessCheck" &&
    refEndsInMember(test.subject, reading.statusCodes)
  );
}

const STATUS_TEXT = /^[1-5]\d\d$/;

/** `r.code == "404"` as a comparison with 404, since a library such as Net::HTTP gives the status as a string. */
function withStatusAsNumber(
  test: Predicate,
  statusCodes: StatusMembers,
): Predicate {
  if (test.type === "compound") {
    return {
      ...test,
      operands: test.operands.map((one) =>
        withStatusAsNumber(one, statusCodes),
      ),
    };
  }
  if (test.type === "negation") {
    return { ...test, operand: withStatusAsNumber(test.operand, statusCodes) };
  }
  if (test.type !== "comparison") {
    return test;
  }
  const numberBeside = (side: ValueRef, other: ValueRef): ValueRef =>
    side.type === "literal" &&
    typeof side.value === "string" &&
    STATUS_TEXT.test(side.value) &&
    refEndsInMember(other, statusCodes)
      ? { type: "literal", value: Number(side.value) }
      : side;
  return {
    ...test,
    left: numberBeside(test.left, test.right),
    right: numberBeside(test.right, test.left),
  };
}

/** What reading a caller's paths needs beyond its body. */
interface CallerReading {
  /** The members that give the status itself, without the success flag. */
  statusCodes: StatusMembers;
  facts: Database | undefined;
  exceptions: RunExceptions | undefined;
  statusMembers: StatusMembers;
  inHand: ResponseInHand;
  /** The response's method that raises on a failure, when the pack lists one. */
  raises: RaisesByStatus | undefined;
  /** Unset for a helper, whose own hand-offs are not followed. */
  handOff?: HandOffOptions;
  /** Unset for a helper, which reads what it was handed rather than the response. */
  reads?: Omit<ResponseReads, "statusTest">;
}

/** The response members the pack declares for the body, the status and the success flag. */
function responseAccessors(response: ClientResponse): {
  bodyAccessors?: string[];
  statusAccessors?: string[];
  successAccessors?: string[];
  failureDelivery?: "response" | "exception" | "either";
  redirectDelivery?: "followed" | "response";
} {
  return {
    ...(response.body === undefined
      ? {}
      : { bodyAccessors: [...response.body] }),
    ...(response.statusCode === undefined
      ? {}
      : { statusAccessors: [...response.statusCode] }),
    ...(response.success === undefined
      ? {}
      : { successAccessors: [...response.success] }),
    ...(response.failureDelivery === undefined
      ? {}
      : { failureDelivery: response.failureDelivery }),
    ...(response.redirectDelivery === undefined
      ? {}
      : { redirectDelivery: response.redirectDelivery }),
  };
}

function raisesByStatusOf(
  response: ClientResponse,
): RaisesByStatus | undefined {
  const [statusMember] = response.statusCode ?? [];
  return response.raisesOnFailure === undefined || statusMember === undefined
    ? undefined
    : { ...response.raisesOnFailure, statusMember };
}

function returnBranch(
  range: Range,
  effects: RawEffect[],
): RawCodeStructure["branches"][number] {
  return {
    conditions: [],
    terminal: {
      kind: "return",
      statusCode: null,
      body: null,
      exceptionType: null,
      message: null,
      component: null,
      renderTree: null,
      delegateTarget: null,
      emitEvent: null,
      location: range,
    },
    effects,
    location: range,
    isDefault: true,
  };
}
