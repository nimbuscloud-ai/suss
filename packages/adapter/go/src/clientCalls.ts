/**
 * Makes a Go function that sends a request a client of the method and
 * path the request states. The pack runner hands each call of a
 * function's own body to the packs' request hooks, and each request they
 * find gives the function one unit. A request `http.NewRequest` builds
 * belongs to the call that sends it, as `client.Do(req)`, since that call
 * returns the response. A request in a function literal belongs to the
 * literal, named the way Go names it in a stack trace: the first literal
 * in `Sync` is `Sync.func1`.
 *
 * A unit has a branch per path to each place the function ends, so a
 * test of `resp.StatusCode` says which statuses it handles. A method suss
 * can't read stays unread.
 */

import { restBinding, statusMembersOf } from "@suss/behavioral-ir";
import { requestFieldsOf, requestKey } from "@suss/extractor";

import { FUNCTION_TYPES } from "./facts/names.js";
import { declaredPathOf, functionsIn } from "./functionNames.js";
import { namedFunctionAround } from "./handlerReads.js";
import { goReadSites, goRequestsAt } from "./pack.js";
import { bodyReadingIn, goBodyPaths } from "./paths/bodyPaths.js";
import { linesOf } from "./paths/syntax.js";
import { functionBranches } from "./paths/unitBranches.js";
import { readAt, responsePlaces, withResponseReads } from "./responseReads.js";

import type {
  ClientResponse,
  PackTally,
  RawCodeStructure,
  RequestClaim,
} from "@suss/extractor";
import type { NamedFunction } from "./functionNames.js";
import type { GoPack, GoPackFile } from "./pack.js";
import type { GoNode } from "./parser.js";
import type { GoBodyPaths, GoRun } from "./paths/bodyPaths.js";
import type { ResponseReads } from "./responseReads.js";

export interface GoClientOptions {
  /** Each pack's tally, which a hook that throws is charged to. */
  readonly tallies?: ReadonlyMap<string, PackTally> | undefined;
}

/** A request a hook found, before its unit is built. */
interface FoundRequest {
  readonly caller: NamedFunction;
  readonly call: GoNode;
  readonly claim: RequestClaim;
  readonly response: ClientResponse;
  readonly pack: GoPack;
}

/**
 * One unit per request a function in this file makes, with each pack's
 * units in the order the packs come, and each in the order the file
 * writes it.
 */
export function goClientUnits(
  file: GoPackFile,
  packs: readonly GoPack[],
  run: GoRun,
  options: GoClientOptions = {},
): RawCodeStructure[] {
  if (!packs.some((pack) => (pack.requestRecognizers ?? []).length > 0)) {
    return [];
  }
  const path = file.parsed.path;
  const found = functionsIn(file.parsed.root).flatMap((caller) =>
    goReadSites(caller.fn)
      .filter((site) => site.type === "call_expression")
      .flatMap((call) =>
        goRequestsAt(call, path, packs, run.db, options.tallies).flatMap(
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
  const ordered = packs.flatMap((pack) =>
    found.filter((one) => one.pack === pack),
  );
  const pathsOf = pathsReader(run, path);
  return firstPerRequest(ordered).map((request) =>
    clientUnit(request, file, run, pathsOf(request.caller.fn)),
  );
}

/** One unit per request a function makes with one pack, from the first call that makes it. */
function firstPerRequest(found: readonly FoundRequest[]): FoundRequest[] {
  const seen = new Set<string>();
  return found.filter((one) => {
    const key = `${one.pack.name} ${one.caller.fn.id} ${requestKey(one.claim)}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** A function's paths, read once however many requests it makes. Null for a file the run did not read. */
function pathsReader(
  run: GoRun,
  path: string,
): (fn: GoNode) => GoBodyPaths | null {
  const reading = bodyReadingIn(run, path);
  const known = new Map<number, GoBodyPaths | null>();
  return (fn) => {
    if (!known.has(fn.id)) {
      known.set(fn.id, reading === null ? null : goBodyPaths(fn, reading));
    }
    return known.get(fn.id) ?? null;
  };
}

/** The response members the pack declares for the body, the status and the success flag. */
function responseAccessors(
  response: ClientResponse,
): Pick<
  RawCodeStructure,
  | "bodyAccessors"
  | "statusAccessors"
  | "successAccessors"
  | "failureDelivery"
  | "redirectDelivery"
> {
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
 * A method's client has its type in the path and leaves it out of the
 * name, `health` under `["Server", "health"]`, as in the other languages.
 * A `.sussignore` rule matches the name, and the path tells two types'
 * methods apart. A literal in a method is `health.func1` under `Server`.
 */
function listedAs(
  caller: NamedFunction,
): Pick<RawCodeStructure["identity"], "name" | "exportName" | "exportPath"> {
  const around = namedFunctionAround(caller.fn);
  const declared = around === null ? null : declaredPathOf(around);
  const type = declared !== null && declared.length > 1 ? declared[0] : null;
  if (type === null || type === undefined) {
    return {
      name: caller.name,
      exportName: caller.name,
      exportPath: [caller.name],
    };
  }

  const name = caller.name.slice(`${type}.`.length);
  return { name, exportName: name, exportPath: [type, name] };
}

function clientUnit(
  request: FoundRequest,
  file: GoPackFile,
  run: GoRun,
  paths: GoBodyPaths | null,
): RawCodeStructure {
  const { caller, claim, pack, call } = request;
  const accessors = responseAccessors(request.response);
  const reads: ResponseReads = {
    request: call,
    file: file.parsed.path,
    bodyMembers: accessors.bodyAccessors ?? [],
    statusMembers: statusMembersOf(accessors),
    run,
  };
  const branches = withResponseReads(
    functionBranches(caller.fn, paths, run.db),
    caller.fn,
    reads,
  );
  return {
    identity: {
      ...listedAs(caller),
      nameKind: "binding",
      kind: "client",
      file: file.displayPath,
      range: linesOf(caller.fn),
      span: { start: caller.fn.startIndex, end: caller.fn.endIndex },
    },
    boundaryBinding: restBinding({
      transport: pack.protocol,
      method: claim.method,
      path: claim.path,
      host: claim.host,
      recognition: pack.name,
    }),
    parameters: [],
    branches,
    ...accessors,
    ...requestFieldsOf(claim),
    ...(handsResponseBack(caller.fn, reads)
      ? { handsResponseToCaller: true }
      : {}),
    bodyContent: "statements",
    dependencyCalls: [],
    declaredContract: null,
  };
}

/** The return statements of `fn`'s own body. A function literal's returns are its own. */
function ownReturns(fn: GoNode): GoNode[] {
  const found: GoNode[] = [];
  const visit = (node: GoNode): void => {
    for (const child of node.namedChildren) {
      if (child.type === "return_statement") {
        found.push(child);
      }
      if (!FUNCTION_TYPES.has(child.type)) {
        visit(child);
      }
    }
  };
  visit(fn);
  return found;
}

/**
 * Whether the function returns the response its request produced, so its
 * caller handles the status. Go returns the response before the error,
 * so a return hands it back when its first value is the response, as in
 * `return client.Do(req)` or `return resp, nil`.
 */
function handsResponseBack(fn: GoNode, reads: ResponseReads): boolean {
  const firsts = ownReturns(fn).flatMap((statement) => {
    const first = statement.namedChildren.find(
      (child) => child.type === "expression_list",
    )?.namedChildren[0];
    const read = first === undefined ? null : readAt(reads, first);
    return read === null ? [] : [read];
  });
  const placeOf = responsePlaces(firsts, reads);
  return firsts.some((first) => placeOf(first)?.length === 0);
}
