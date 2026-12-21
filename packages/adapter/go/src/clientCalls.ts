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
import { scalarOf } from "@suss/values";

import { FUNCTION_TYPES } from "./facts/names.js";
import { goReadSites, goRequestsAt } from "./pack.js";
import { bodyReadingIn, goBodyPaths } from "./paths/bodyPaths.js";
import { readAt, responsePlaces, withResponseReads } from "./responseReads.js";
import { evaluatedValue } from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type {
  ClientResponse,
  PackTally,
  RawBranch,
  RawCodeStructure,
  RawCondition,
  RawTerminal,
  RequestClaim,
} from "@suss/extractor";
import type { GoPack, GoPackFile } from "./pack.js";
import type { GoNode } from "./parser.js";
import type { GoBodyPaths, GoRun } from "./paths/bodyPaths.js";
import type { GoExit, GoExitKind } from "./paths/exits.js";
import type { ResponseReads } from "./responseReads.js";

export interface GoClientOptions {
  /** Each pack's tally, which a hook that throws is charged to. */
  readonly tallies?: ReadonlyMap<string, PackTally> | undefined;
}

/** A function of the file, with the name its unit takes. */
interface Caller {
  readonly fn: GoNode;
  readonly name: string;
}

/** A request a hook found, before its unit is built. */
interface FoundRequest {
  readonly caller: Caller;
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
  const found = callersIn(file.parsed.root).flatMap((caller) =>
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

/**
 * Every function the file writes, outermost first, with its name. A
 * function literal takes the name of the function around it and its
 * place among that function's own literals. A literal outside every
 * function counts among the file's.
 */
function callersIn(root: GoNode): Caller[] {
  const found: Caller[] = [];
  const visit = (node: GoNode, around: Caller | null, count: number[]) => {
    for (const child of node.namedChildren) {
      if (!FUNCTION_TYPES.has(child.type)) {
        visit(child, around, count);
        continue;
      }

      const caller = { fn: child, name: callerName(child, around, count) };
      found.push(caller);
      visit(child, caller, [0]);
    }
  };
  visit(root, null, [0]);
  return found;
}

/** `Sync.func1` for the first literal in `Sync`, and `Sync.func1.1` for the first literal inside that one. */
function callerName(
  fn: GoNode,
  around: Caller | null,
  count: number[],
): string {
  const declared = fn.childForFieldName("name");
  if (fn.type !== "func_literal" && declared !== null) {
    return declared.text;
  }
  count[0] = (count[0] ?? 0) + 1;
  if (around === null) {
    return `func${count[0]}`;
  }
  const joint = around.fn.type === "func_literal" ? "." : ".func";
  return `${around.name}${joint}${count[0]}`;
}

/** The lines a node spans, one-based. */
function linesOf(node: GoNode): { start: number; end: number } {
  return { start: node.startPosition.row + 1, end: node.endPosition.row + 1 };
}

const TERMINAL_KINDS: Record<GoExitKind, RawTerminal["kind"]> = {
  return: "return",
  panic: "throw",
  fatal: "exit",
  processExit: "exit",
};

/** The code a process exits with: 1 for a `log.Fatal` call, and what `os.Exit` is passed. */
const EXIT_CODES: Record<
  GoExitKind,
  (exit: GoExit, db: Database) => RawTerminal["statusCode"]
> = {
  return: () => null,
  panic: () => null,
  fatal: () => ({ type: "literal", value: 1 }),
  processExit: (exit, db) =>
    exit.code === null ? null : exitCodeOf(exit.code, db),
};

function exitCodeOf(code: GoNode, db: Database): RawTerminal["statusCode"] {
  const value = scalarOf(evaluatedValue(code, db));
  return typeof value === "number"
    ? { type: "literal", value }
    : { type: "dynamic", sourceText: code.text };
}

function terminalAt(
  kind: RawTerminal["kind"],
  location: { start: number; end: number },
  statusCode: RawTerminal["statusCode"] = null,
): RawTerminal {
  return {
    kind,
    statusCode,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location,
  };
}

function branchOf(
  terminal: RawTerminal,
  conditions: readonly RawCondition[],
): RawBranch {
  return {
    conditions: [...conditions],
    terminal,
    effects: [],
    location: terminal.location,
    isDefault: conditions.length === 0,
  };
}

/**
 * One branch per path to each place the function ends. A function with
 * no results also returns off the end of its body. Go compiles no path
 * off the end of a function with results, so for one of those such a
 * path is one the lowering could not rule out, and gives no branch.
 */
function callerBranches(
  fn: GoNode,
  paths: GoBodyPaths | null,
  db: Database,
): RawBranch[] {
  const whole = linesOf(fn);
  const ending = (paths?.exits ?? []).flatMap(({ exit, paths: each }) => {
    const terminal = terminalAt(
      TERMINAL_KINDS[exit.kind],
      linesOf(exit.statement),
      EXIT_CODES[exit.kind](exit, db),
    );
    return each.map((path) => branchOf(terminal, path.unitConditions));
  });
  const end = { start: whole.end, end: whole.end };
  const offTheEnd =
    paths === null || fn.childForFieldName("result") !== null
      ? []
      : paths.fallthroughConditions.map((conditions) =>
          branchOf(terminalAt("return", end), conditions),
        );
  const branches = [...ending, ...offTheEnd];
  return branches.length === 0
    ? [branchOf(terminalAt("return", whole), [])]
    : branches;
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
    callerBranches(caller.fn, paths, run.db),
    caller.fn,
    reads,
  );
  return {
    identity: {
      name: caller.name,
      nameKind: "binding",
      kind: "client",
      file: file.displayPath,
      range: linesOf(caller.fn),
      span: { start: caller.fn.startIndex, end: caller.fn.endIndex },
      exportName: caller.name,
      exportPath: [caller.name],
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
