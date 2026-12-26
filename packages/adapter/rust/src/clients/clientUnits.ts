/**
 * Makes a Rust function that sends a request a client of the method and
 * path the request states. The pack runner hands each call of a
 * function's own body to the packs' request hooks, and each request they
 * find gives the function one unit. A request in a closure or an `async`
 * block belongs to that block.
 *
 * A unit has a branch per path to each place the function ends, so a
 * test of `resp.status()` says which statuses it handles. A method or a
 * path suss can't read stays unread.
 */

import { restBinding, statusMembersOf } from "@suss/behavioral-ir";
import { requestFieldsOf, requestKey } from "@suss/extractor";

import { inTestOnlyItem } from "../facts/values.js";
import { rustReadSites, rustRequestsAt } from "../pack.js";
import { bodyReadingIn, rustBodyPaths } from "../paths/bodyPaths.js";
import { conditionReader } from "../paths/predicates.js";
import { functionBranches, linesOf } from "../paths/unitBranches.js";
import { functionsIn } from "./functionNames.js";
import {
  insideVariant,
  responsePlaces,
  withResponseReads,
} from "./responseReads.js";

import type { ClientResponse, RawCodeStructure } from "@suss/extractor";
import type { PackTallies } from "@suss/recognize/ops";
import type { RustPack, RustPackFile, RustRequestRead } from "../pack.js";
import type { RustNode } from "../parser.js";
import type { RustBodyPaths, RustRun } from "../paths/bodyPaths.js";
import type { FailsOnStatus } from "../paths/predicates.js";
import type { NamedFunction } from "./functionNames.js";
import type { ResponseReads } from "./responseReads.js";

type Claim = RustRequestRead["claims"][number];

/** A request a hook found, before its unit is built. */
interface FoundRequest {
  readonly caller: NamedFunction;
  readonly call: RustNode;
  readonly claim: Claim;
  readonly response: ClientResponse;
  readonly pack: RustPack;
}

/**
 * One unit per request a function in this file makes, with each pack's
 * units in the order the packs come, and each in the order the file
 * writes it. Code that only a test build has gives none.
 */
export function rustClientUnits(
  file: RustPackFile,
  packs: readonly RustPack[],
  run: RustRun,
  tallies?: PackTallies,
): RawCodeStructure[] {
  const { path, root, testCode } = file.parsed;
  const asking = packs.filter(
    (pack) => (pack.requestRecognizers ?? []).length > 0,
  );
  const reading =
    asking.length === 0 || testCode !== null ? null : bodyReadingIn(run, path);
  if (reading === null) {
    return [];
  }
  const callers = functionsIn(root).filter(({ fn }) => !inTestOnlyItem(fn));
  const found = callers.flatMap((caller) =>
    rustReadSites(caller.fn)
      .filter((site) => site.type === "call_expression")
      .flatMap((call) =>
        rustRequestsAt(call, path, asking, run.db, tallies).flatMap(
          ({ pack, hook, claims }) =>
            claims.map(
              (claim): FoundRequest => ({
                caller,
                call,
                claim,
                response: hook.response,
                pack,
              }),
            ),
        ),
      ),
  );
  const known = new Map<number, RustBodyPaths>();
  const pathsOf = (fn: RustNode): RustBodyPaths => {
    const paths = known.get(fn.id) ?? rustBodyPaths(fn, reading);
    known.set(fn.id, paths);
    return paths;
  };
  return asking
    .flatMap((pack) =>
      firstPerRequest(found.filter((one) => one.pack === pack)),
    )
    .map((request) =>
      clientUnit(request, file, run, pathsOf(request.caller.fn)),
    );
}

/** One request per method and path a function calls, from the first call that makes it. */
function firstPerRequest(found: readonly FoundRequest[]): FoundRequest[] {
  const seen = new Set<string>();
  return found.filter(({ caller, claim }) => {
    const key = `${caller.fn.id} ${requestKey(claim)}`;
    const first = !seen.has(key);
    seen.add(key);
    return first;
  });
}

type Accessors = Pick<
  RawCodeStructure,
  | "bodyAccessors"
  | "statusAccessors"
  | "successAccessors"
  | "failureDelivery"
  | "redirectDelivery"
>;

/** The response members the pack declares for the body, the status and the success flag. */
function responseAccessors(response: ClientResponse): Accessors {
  const { body, statusCode, success, failureDelivery, redirectDelivery } =
    response;
  return {
    ...(body === undefined ? {} : { bodyAccessors: [...body] }),
    ...(statusCode === undefined ? {} : { statusAccessors: [...statusCode] }),
    ...(success === undefined ? {} : { successAccessors: [...success] }),
    ...(failureDelivery === undefined ? {} : { failureDelivery }),
    ...(redirectDelivery === undefined ? {} : { redirectDelivery }),
  };
}

/** The client's own check of a response's status, when its pack declares one. */
function failsOnStatus({
  raisesOnFailure,
  statusCode,
}: ClientResponse): FailsOnStatus | null {
  const [statusMember] = statusCode ?? [];
  return raisesOnFailure === undefined || statusMember === undefined
    ? null
    : {
        method: raisesOnFailure.method,
        passes: raisesOnFailure.passes,
        statusMember,
      };
}

function clientUnit(
  { caller, claim, pack, call, response }: FoundRequest,
  file: RustPackFile,
  run: RustRun,
  paths: RustBodyPaths,
): RawCodeStructure {
  const { fn, name } = caller;
  const accessors = responseAccessors(response);
  const fails = failsOnStatus(response);
  const predicateOf = conditionReader(run.db, fails);
  const reads: ResponseReads = {
    request: call,
    file: file.parsed.path,
    returned: paths.exits.flatMap(({ exit }) =>
      exit.kind === "return" && exit.value !== null ? [exit.value] : [],
    ),
    bodyMembers: accessors.bodyAccessors ?? [],
    statusMembers: statusMembersOf(accessors),
    failsMethod: fails?.method ?? null,
    predicateOf,
    run,
  };
  return {
    identity: {
      name,
      nameKind: "binding",
      kind: "client",
      file: file.displayPath,
      range: linesOf(fn),
      span: { start: fn.startIndex, end: fn.endIndex },
      exportName: name,
      exportPath: [...caller.path],
    },
    boundaryBinding: restBinding({
      transport: pack.protocol,
      method: claim.method,
      path: claim.path,
      host: claim.host,
      recognition: pack.name,
    }),
    parameters: [],
    branches: withResponseReads(
      functionBranches(fn, paths, predicateOf),
      fn,
      reads,
    ),
    ...accessors,
    ...requestFieldsOf(claim),
    ...(handsResponseBack(reads) ? { handsResponseToCaller: true } : {}),
    bodyContent: "statements",
    dependencyCalls: [],
    declaredContract: null,
  };
}

/** Whether the function gives back the response its request produced, bare or in an `Ok`, so its caller handles the status. */
function handsResponseBack(reads: ResponseReads): boolean {
  const values = reads.returned.map((value) => insideVariant(value) ?? value);
  const placeOf = responsePlaces(values, reads);
  return values.some((value) => placeOf(value)?.length === 0);
}
