/**
 * Makes a function that calls out over the network a client of the
 * method and path that call states.
 *
 * A pack declares the requests its library sends with `@suss/recognize`,
 * and this module hands every call in each function body to those hooks,
 * with the ops over the run's facts. Each request a hook finds makes the
 * enclosing function a client of that method and path, so a function
 * that makes two requests gets two units, and two calls that make the
 * same request get one. A call at module level has no function to
 * belong to, so it is skipped. A URL that says nothing about
 * where it goes makes its function a client with no path, which pairs
 * with nothing. What the caller does with the response is read off the
 * function's body here.
 */

import {
  DEFAULT_STATUS_ACCESSORS,
  restBinding,
  statusMembersOf,
  statusRangesTested,
  testsStatus,
} from "@suss/behavioral-ir";
import {
  reachingEnd,
  requestBindingFrom,
  requestFieldsOf,
  requestKey,
  runPackHook,
  splitAtHandOffs,
} from "@suss/extractor";
import { factCallOps } from "@suss/recognize/ops";
import { answersFor } from "@suss/resolution";

import { children, field, isFunction, rangeOf, spanOf } from "./ast.js";
import { factSourceOf } from "./factSource.js";
import { resolveCalls } from "./facts/resolve.js";
import { nodeId } from "./facts/values.js";
import { claimsNamedAfter } from "./lambdaClaims.js";
import { bodyTerminals, enumerateBodyBranches } from "./paths/bodyBranches.js";
import {
  bodyCalls,
  type InvocationSite,
  invocationSites,
  lambdaInvocationEffects,
  ownBodyCalls,
} from "./paths/effects.js";
import {
  operandsOf,
  predicateOf,
  predicateOfBothSides,
} from "./paths/predicates.js";
import { raisesIn } from "./paths/raisedResponses.js";
import {
  askSourcesOfValues,
  guardInputs,
  sourcesOfValues,
} from "./provenance.js";
import { positionalParameters } from "./reach/closure.js";
import { isMethod } from "./receivers.js";
import {
  type HandOffOptions,
  raisesOnFailure,
  responseHandOffs,
} from "./responseHandOff.js";
import { type ResponseReads, withResponseReads } from "./responseReads.js";
import { statusReadsIn } from "./statusReads.js";
import {
  moduleOf,
  nodeOfResolutionKey,
  parameterDefaults,
} from "./values/evaluator.js";
import { forkCondition } from "./values/forks.js";
import { originOf } from "./values/origin.js";

import type { Predicate, StatusMembers } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  ClientResponse,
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
import type { PythonPack } from "./pack.js";
import type { PyNode } from "./parser.js";
import type { TerminalBranch } from "./paths/bodyBranches.js";
import type { ModuleBinding } from "./scope.js";

export interface ClientCallOptions {
  filePath: string;
  /** The path the facts key this file's nodes under, when it differs from `filePath`. */
  factsPath?: string | undefined;
  facts?: Database | undefined;
  /** Each pack's tally, which a hook that throws is charged to. */
  tallies?: ReadonlyMap<string, PackTally> | undefined;
}

/** Where the status is read when a pack doesn't say, as aiohttp's `response.status`. */
const DEFAULT_STATUS_MEMBER = DEFAULT_STATUS_ACCESSORS[0] ?? "status";

/** One pack's request hooks, each with the units it found so far. */
interface Requesting {
  readonly pack: PythonPack;
  readonly hooks: readonly {
    readonly hook: RequestRecognizer;
    readonly units: FoundUnit[];
  }[];
}

/**
 * One unit per request a function in this file makes. A request in a
 * lambda a pack claims is made by that lambda, so the lambda is the
 * client, under the name its own unit has. Each hook's units come
 * together, in pack order, with each in the order the file writes it.
 */
export function clientCallUnits(
  root: PyNode,
  packs: readonly PythonPack[],
  options: ClientCallOptions,
): RawCodeStructure[] {
  const { facts } = options;
  const requesting: Requesting[] = packs.flatMap((pack) => {
    const hooks = pack.requestRecognizers ?? [];
    return hooks.length === 0
      ? []
      : [{ pack, hooks: hooks.map((hook) => ({ hook, units: [] })) }];
  });
  if (facts === undefined || requesting.length === 0) {
    return [];
  }
  const source = factSourceOf(facts);
  const factsPath = options.factsPath ?? options.filePath;
  const requestsBy = (caller: PyNode, name: string, calls: PyNode[]) => {
    for (const call of calls) {
      const ops = factCallOps(nodeId(factsPath, call), source);
      if (ops === null) {
        continue;
      }
      for (const { pack, hooks } of requesting) {
        for (const { hook, units } of hooks) {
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
  for (const definition of functionDefinitions(root)) {
    const name = field(definition, "name")?.text;
    if (name === undefined) {
      continue;
    }
    requestsBy(definition, name, bodyCalls(definition, facts));
    for (const claim of claimsNamedAfter(definition, name, facts)) {
      requestsBy(claim.lambda, claim.name, ownBodyCalls(claim.lambda, facts));
    }
  }
  const found = firstPerRequest(
    requesting.flatMap(({ hooks }) => hooks.flatMap(({ units }) => units)),
  );
  askSourcesOfValues(
    found.flatMap(({ caller, request }) =>
      takesParameters(caller) ? statedValues(request.claim) : [],
    ),
    facts,
  );
  // What each caller returns, asked once for the file.
  resolveCalls(
    facts,
    found.map(({ caller }) => nodeId(factsPath, caller)),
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
  readonly caller: PyNode;
  readonly name: string;
  readonly request: FoundRequest;
  readonly response: ClientResponse;
  readonly pack: PythonPack;
}

/** One unit per request a function makes with one pack, from the first call that makes it. */
function firstPerRequest(found: readonly FoundUnit[]): FoundUnit[] {
  const seen = new Set<string>();
  return found.filter((one) => {
    const key = `${one.pack.name} ${one.caller.id} ${one.name} ${requestKey(one.request.claim)}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** Only a function with parameters can take its request's method or host from one. */
function takesParameters(definition: PyNode): boolean {
  return positionalParameters(definition, isMethod(definition)).length > 0;
}

function statedValues(claim: RequestClaim): ValueOps[] {
  return [claim.read.stated?.method, claim.read.stated?.host?.value].filter(
    (value): value is ValueOps => value !== undefined,
  );
}

/** The requests one hook reads at the call. A hook that throws is charged to its pack, and the call makes none. */
function claimsAt(
  hook: RequestRecognizer,
  call: PyNode,
  ops: NonNullable<ReturnType<typeof factCallOps>>,
  pack: PythonPack,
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
 * Every receiver in this file's functions whose origin the request hooks
 * may ask about: those of the calls to one of `methods`. A caller settles
 * what each was written as in one round before reading any, because each
 * round runs over the whole project's facts.
 */
export function clientCallReceivers(
  root: PyNode,
  module: ModuleBinding,
  methods: ReadonlySet<string>,
): PyNode[] {
  if (methods.size === 0) {
    return [];
  }

  const found: PyNode[] = [];
  for (const definition of functionDefinitions(root)) {
    // Without facts the walk keeps a claimed lambda's requests, which its
    // own client unit asks about, and runs no pack's hook this early.
    for (const call of bodyCalls(definition, undefined)) {
      const callee = field(call, "function");
      const method = callee === null ? null : field(callee, "attribute");
      if (callee === null || method === null || !methods.has(method.text)) {
        continue;
      }
      const object = field(callee, "object");
      if (object !== null && originOf(callee, module) === null) {
        found.push(object);
      }
    }
  }
  return found;
}

/** Every function this file defines, methods included, outermost first. */
function functionDefinitions(node: PyNode, found: PyNode[] = []): PyNode[] {
  for (const child of children(node)) {
    if (isFunction(child)) {
      found.push(child);
    }
    functionDefinitions(child, found);
  }
  return found;
}

/**
 * One branch per path the caller takes after the call, so a test on the
 * response shows which statuses this caller handles. The conditions come
 * from the same walk as a route's, so the checker can read the status a
 * guard tests. Each arm of a test on a status member stays a branch of
 * its own, even in a body that never returns.
 */
function callerBranches(
  definition: PyNode,
  reading: CallerReading,
  read?: readonly InvocationSite[],
): RawBranch[] {
  const range = rangeOf(definition);
  // A lambda is one expression, so it takes one path and has no
  // statement to test a status in.
  if (definition.type === "lambda") {
    return [
      handsBack(range, lambdaInvocationEffects(definition, reading.facts)),
    ];
  }
  const body = field(definition, "body");
  const sites = read ?? invocationSites(definition, reading.facts);
  const effects = sites.map((site) => site.effect);
  if (body === null) {
    return [handsBack(range, effects)];
  }
  const raised = [
    ...raisesIn(body, {
      calls: [],
      module: moduleOf(definition),
      facts: reading.facts,
    }),
    ...raisesOnFailure(sites, reading.handOff),
  ];
  const handOffs = responseHandOffs(sites, reading.handOff);
  const known = statusReadsIn(
    body,
    reading.statusMembers.members,
    reading.handOff,
  );
  const statusTest = (condition: PyNode): Predicate | null => {
    const test = predicateOfBothSides(condition, reading.facts, known);
    return testsStatus(test, reading.statusMembers) ? test : null;
  };
  const branches = enumerateBodyBranches({
    body,
    terminals: bodyTerminals(body, raised),
    raised,
    effects: sites,
    branchOf: (found) =>
      found.type === "raise"
        ? { terminal: found.terminal, location: rangeOf(found.statement) }
        : handsBackAt(rangeOf(found.statement)),
    fallthrough: handsBackAt(range),
    facts: reading.facts,
    known,
    keepsArms: (condition) => statusTest(condition) !== null,
    // `return r.status_code` gives back the status and tests nothing. An
    // `r.ok and r.json()` is split on its left side already.
    splitsOnReturned: (value) =>
      value.type !== "boolean_operator" &&
      statusTest(value) !== null &&
      field(value, "attribute")?.text !== reading.statusMember,
    pathsToCalls: handOffs.map(({ call, site }) => ({
      call,
      ending: reachingEnd(site),
    })),
  });
  const paths = branches.length === 0 ? [handsBack(range, effects)] : branches;
  const found =
    reading.reads === undefined
      ? paths
      : withResponseReads(paths, body, { ...reading.reads, statusTest });
  return splitAtHandOffs(
    withRangesTested(found, reading),
    handOffs.map(({ site }) => site),
  );
}

/** The branches with each check of a member such as httpx's `is_error` read as a test of the status. */
function withRangesTested(
  branches: readonly RawBranch[],
  { ranges, statusMember }: CallerReading,
): RawBranch[] {
  return ranges === undefined
    ? [...branches]
    : branches.map((branch) => ({
        ...branch,
        conditions: branch.conditions.map((condition) => ({
          ...condition,
          structured:
            condition.structured === null
              ? null
              : statusRangesTested(condition.structured, ranges, statusMember),
        })),
      }));
}

/** What reading a caller's paths needs beyond its body. */
interface CallerReading {
  /** The member the status is read from, and the ones that say it is in a range. */
  statusMember: string;
  ranges: ClientResponse["statusRanges"];
  facts: Database | undefined;
  statusMembers: StatusMembers;
  handOff: HandOffOptions;
  /** Unset for a helper, which reads what it was handed rather than the response. */
  reads?: Omit<ResponseReads, "statusTest">;
}

/** What a caller does at the end of a path: it hands back whatever it got. */
function handsBackAt(range: ReturnType<typeof rangeOf>): TerminalBranch {
  return {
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
    location: range,
  };
}

/** The one branch of a caller whose body writes no exit of its own. */
function handsBack(
  range: ReturnType<typeof rangeOf>,
  effects: RawEffect[],
): RawBranch {
  return {
    ...handsBackAt(range),
    conditions: [],
    effects,
    isDefault: true,
  };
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

/**
 * The condition each arm a request was read under runs under, with a
 * parameter the condition tests read as that input, as a call's
 * preconditions are read.
 */
function armConditions(
  definition: PyNode,
  arms: readonly ForkArm[],
  facts: Database,
): RawCondition[] {
  return arms.flatMap((one) => {
    const fork = nodeOfResolutionKey(one.at, facts);
    const condition = fork === null ? null : forkCondition(fork);
    if (condition === null) {
      return [];
    }
    const inputs = guardInputs(operandsOf(condition), {
      facts,
      unit: definition,
    });
    return [
      {
        sourceText: condition.text,
        structured: predicateOf(condition, facts, inputs),
        polarity: one.arm === 0 ? "positive" : "negative",
        source: "explicit",
      },
    ];
  });
}

/** One request a hook found, and the call that makes it. */
interface FoundRequest {
  readonly claim: RequestClaim;
  readonly call: PyNode;
}

/** The unit for the function the call is written in. */
function clientUnit(
  definition: PyNode,
  name: string,
  request: FoundRequest,
  response: ClientResponse,
  pack: PythonPack,
  options: ClientCallOptions & { facts: Database },
): RawCodeStructure {
  const range = rangeOf(definition);
  const accessors = responseAccessors(response);
  const { members, body } = statusMembersOf(accessors);
  const statusMembers: StatusMembers = {
    members: new Set([...members, ...Object.keys(response.statusRanges ?? {})]),
    body,
  };
  const testing = {
    facts: options.facts,
    statusMembers,
    statusMember: response.statusCode?.[0] ?? DEFAULT_STATUS_MEMBER,
    ranges: response.statusRanges,
  };
  const handOff: HandOffOptions = {
    request: request.call,
    response,
    bodyMethods: accessors.bodyAccessors ?? [],
    raisesOnFailure: response.raisesOnFailure,
    statusMember: testing.statusMember,
    facts: options.facts,
    readHelper: (within) =>
      callerBranches(within.definition, {
        ...testing,
        handOff: { ...handOff, within },
      }),
  };
  const reading: CallerReading = {
    ...testing,
    handOff,
    reads: {
      request: request.call,
      bodyMembers: accessors.bodyAccessors ?? [],
      statusMembers,
      facts: options.facts,
    },
  };
  const { claim } = request;
  const sites =
    definition.type === "lambda"
      ? undefined
      : invocationSites(definition, options.facts);
  const bindingFrom = takesParameters(definition)
    ? requestBindingFrom(
        claim.read.stated,
        [
          ...(sites?.find((one) => one.call.id === request.call.id)?.effect
            .preconditions ?? []),
          ...armConditions(definition, claim.arms ?? [], options.facts),
        ],
        sourcesOfValues({ facts: options.facts, unit: definition }),
      )
    : undefined;
  return {
    identity: {
      name,
      nameKind: "binding",
      kind: "client",
      file: options.filePath,
      range,
      span: spanOf(definition),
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
            definition,
            isMethod(definition),
            parameterDefaults(definition, options.facts),
          ),
        }),
    branches: callerBranches(definition, reading, sites),
    ...accessors,
    ...requestFieldsOf(claim),
    ...(handsResponseBack(definition, request.call, options)
      ? { handsResponseToCaller: true }
      : {}),
    bodyContent: "statements",
    dependencyCalls: [],
    declaredContract: null,
  };
}

/**
 * Whether the function returns what its request call produced, so its
 * caller handles the status. The rules give what each return comes to,
 * and an `await` or parentheses around the call change nothing.
 */
function handsResponseBack(
  definition: PyNode,
  call: PyNode,
  options: ClientCallOptions & { facts: Database },
): boolean {
  const factsPath = options.factsPath ?? options.filePath;
  const func = nodeId(factsPath, definition);
  const returned = new Set(
    answersFor(options.facts, "wantedReturnsCall", func),
  );
  return writtenAround(call).some((node) =>
    returned.has(nodeId(factsPath, node)),
  );
}

/** The call, and each `await` or parenthesis written around it. */
function writtenAround(call: PyNode): PyNode[] {
  const around = [call];
  for (
    let at = call.parent;
    at !== null &&
    (at.type === "await" || at.type === "parenthesized_expression");
    at = at.parent
  ) {
    around.push(at);
  }
  return around;
}
