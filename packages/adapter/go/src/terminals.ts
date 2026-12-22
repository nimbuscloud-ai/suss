/**
 * Which calls in a Go function send its response, as a pack's terminal
 * patterns describe them, and what each one sends. A pattern finds the
 * response object by a parameter's position or role. A function read as
 * a helper finds it in the parameter its caller passed the object to, or
 * in a field of a builder it was given, and leaves a status or a body
 * its caller passed for the reader to fill in at the call.
 *
 * The status comes from the innermost call of a chain and the body from
 * the outermost, as in the TypeScript adapter. A status the value engine
 * settles to a number is a literal, and any other status keeps the text
 * it was written with, unresolved. A body is the JSON shape of the value
 * passed, through the fact source. `responses.ts` puts these on paths.
 */

import { askResolution } from "@suss/resolution";
import { scalarOf } from "@suss/values";

import { heldAt } from "./builders.js";
import { nameKey, nodeKey, valueKeyOf } from "./facts/names.js";
import { goReadSites } from "./pack.js";
import { pathKeyOf } from "./paths/lowering.js";
import { openText, valueAt } from "./responses/values.js";
import { evaluatedValue } from "./values/evaluator.js";
import { argumentsOf } from "./values/expressions.js";

import type {
  EarlierStatusWrite,
  ParameterAddress,
  RawParameter,
  RawTerminal,
  StatusWritePattern,
  TerminalExtraction,
  TerminalMatch,
  TerminalPattern,
} from "@suss/extractor";
import type { Held, KeptValues } from "./builders.js";
import type { GoFactSource } from "./factSource.js";
import type { GoFileNames } from "./facts/names.js";
import type { GoNode } from "./parser.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { CalledFunction } from "./paths/deferred.js";
import type { SentValue } from "./responses/values.js";

/** What a Go pack says a handler sends its response through. */
export interface GoResponsePatterns {
  readonly terminals: readonly TerminalPattern[];
  /** Calls that set the status a later terminal sends, besides the ones a terminal's `statusFrom` points to. */
  readonly statusWrites?: readonly StatusWritePattern[];
  /** Library calls that take the response object and never send through it, as `http.MaxBytesReader` does. Any other call suss can't read may have sent. */
  readonly neverSends?: readonly QuietCallee[];
  /** Methods that send the status set so far. */
  readonly flushes?: readonly FlushPattern[];
}

/**
 * A method that sends the status set so far, or `otherwise` where the path
 * set none, as `w.(http.Flusher).Flush()` does. A status written after it
 * is too late, so this is for a library that keeps the first one.
 */
export interface FlushPattern {
  /** The role of the parameter it is called on, from the pack's input mapping. */
  readonly on: string;
  readonly method: string;
  readonly otherwise: number;
}

/** A library's function or method, in the form a `parameterArgumentCall` pattern gives it. */
export type LibraryCallee = Extract<
  TerminalMatch,
  { type: "parameterArgumentCall" }
>["callee"];

/**
 * A library call that takes the response object and sends nothing. Set
 * `returnsResponse` when a method called on the result acts on the
 * response, as `http.NewResponseController(w).Flush()` does. The result of
 * `http.MaxBytesReader` is a body to read, so it leaves the flag out.
 */
export type QuietCallee = LibraryCallee & { readonly returnsResponse?: true };

/**
 * Every call that sets a status a later terminal sends: the pack's own
 * status writes, and the earlier write each terminal's `statusFrom`
 * points to. A Go handler has no property to set a status on, so an
 * earlier write given as a property is left out.
 */
export function statusWritePatternsOf(
  patterns: GoResponsePatterns,
): StatusWritePattern[] {
  return statusWriteRulesOf(patterns).map((one) => one.pattern);
}

/** A pack's status write, and whether it sends the status there and then, which it does where the library keeps the first one. */
interface StatusWriteRule {
  readonly pattern: StatusWritePattern;
  readonly sends: boolean;
}

function statusWriteRulesOf(patterns: GoResponsePatterns): StatusWriteRule[] {
  const own = (patterns.statusWrites ?? []).map((pattern) => ({
    pattern,
    sends: false,
  }));
  const earlier = patterns.terminals.flatMap((pattern): StatusWriteRule[] => {
    const write = pattern.statusFrom?.earlier;
    return write?.method === undefined
      ? []
      : [
          {
            pattern: {
              type: "parameterMethodCall",
              parameterRole: write.on,
              method: write.method,
              statusArgument: write.at,
            },
            sends: write.keeps === "first",
          },
        ];
  });
  return [...own, ...earlier];
}

/** How a terminal that sends a status written earlier on its path picks it: which write wins, and the status where the path wrote none. */
export interface WrittenStatusRule {
  readonly keeps: EarlierStatusWrite["keeps"];
  readonly otherwise: StatusCode;
  /** Whether only a write that sent its status counts, as for a terminal with a status of its own. */
  readonly onlySent: boolean;
}

/**
 * The rule for a status written earlier on the path of a terminal whose
 * own status is `own`: from the pattern's `statusFrom`, or from
 * `sendsWrittenStatus`, which keeps the last write the way the TypeScript
 * adapter reads it. Any other terminal is too late once a write has sent
 * a status, as `http.Error(w, "no", 500)` is after `w.WriteHeader(201)`.
 * Null where the library has no such write.
 */
export function writtenStatusRule(
  { statusFrom, extraction }: TerminalPattern,
  own: StatusCode,
  patterns: GoResponsePatterns,
): WrittenStatusRule | null {
  if (own === null && statusFrom !== undefined) {
    return {
      keeps: statusFrom.earlier.keeps,
      otherwise: { type: "literal", value: statusFrom.otherwise },
      onlySent: false,
    };
  }
  const otherwise = own ?? defaultStatusOf(extraction);
  if (own === null && extraction.sendsWrittenStatus === true) {
    return { keeps: "last", otherwise, onlySent: false };
  }
  return statusWriteRulesOf(patterns).some((write) => write.sends)
    ? { keeps: "first", otherwise, onlySent: true }
    : null;
}

function defaultStatusOf(extraction: TerminalExtraction): StatusCode {
  return extraction.defaultStatusCode === undefined
    ? null
    : { type: "literal", value: extraction.defaultStatusCode };
}

/** The status a path's earlier writes give a terminal, and why it may be another one. */
export interface WrittenStatus {
  readonly status: StatusCode;
  readonly doubt?: string;
}

/** Why a status may be another one, when `handedTo` was given the response before it was sent. Worded as the TypeScript adapter words it. */
export function statusDoubtOf(handedTo: GoNode): string {
  return `${handedText(handedTo)} is handed the response before it is sent, and suss didn't read whether it sets the status`;
}

/** One function as the response reader reads it. */
export interface GoResponseScope {
  readonly run: GoRun;
  readonly fn: GoNode;
  readonly file: string;
  readonly names: GoFileNames;
  readonly source: GoFactSource;
  /** The functions of the run a call can go to. */
  readonly functionsOf: (call: GoNode) => readonly CalledFunction[];
  readonly patterns: GoResponsePatterns;
  /** The parameters and the receiver that have the response object, or a builder with it in a field, by their keys. */
  readonly given: ReadonlyMap<string, Held>;
  /** For a function read as a helper, the argument its caller passed for each parameter, by the parameter's key. */
  readonly passed: ReadonlyMap<string, PassedArgument>;
  /** For a function literal, the function it is written in. */
  readonly outer?: GoResponseScope;
  /** Which results of a call are the response object or a builder, or null for a call the reader doesn't follow. */
  readonly resultsOf?: (call: GoNode) => readonly (Held | null)[] | null;
  readonly kept: KeptValues;
}

/** An argument a caller passed, and the scope it is read in. */
export interface PassedArgument {
  readonly node: GoNode;
  readonly scope: GoResponseScope;
}

export type StatusCode = RawTerminal["statusCode"];

/** A call that sends the response, with what the pattern reads off it. */
export interface GoTerminalCall {
  /** The call that sends. For a stream encoder built on the writer, the call that encodes. */
  readonly call: GoNode;
  /** The call the pattern matched, which builds the encoder when that is a different call. */
  readonly matched: GoNode;
  /** The statement or header the lowering keys the call's paths on. */
  readonly statement: GoNode;
  readonly pattern: TerminalPattern;
  /** The status the call writes itself, or null for one it leaves to an earlier write or the pattern's default. */
  readonly status: StatusCode;
  readonly body: RawTerminal["body"];
}

/** A call that sets the status a later terminal sends. */
export interface GoStatusWrite {
  readonly call: GoNode;
  readonly status: StatusCode;
  /** Whether the call sends the status itself, so a path that ends after it has responded. */
  readonly sends: boolean;
}

const LATER: ReadonlySet<string> = new Set(["defer_statement", "go_statement"]);

/** Whether the call runs after the statements below it, or beside them. */
export function runsLater(call: GoNode): boolean {
  return LATER.has(call.parent?.type ?? "");
}

/** The key a parameter address is looked up by. Null for an address into a property of the parameter, which a Go handler has no form of. */
export function addressKey(address: ParameterAddress): string | null {
  if (address.parameterProperty !== undefined) {
    return null;
  }
  return address.parameterRole === undefined
    ? `position:${address.parameterPosition}`
    : `role:${address.parameterRole}`;
}

/** The name each parameter position declares, null for one written without a name. */
export function parameterSlots(fn: GoNode): (GoNode | null)[] {
  const list = fn.childForFieldName("parameters");
  return (list?.namedChildren ?? []).flatMap((declaration) => {
    const names = declaration.childrenForFieldName("name");
    return names.length === 0 ? [null] : names;
  });
}

/** The key a parameter is read by inside its function, which keys its scope on the function. */
export function parameterKey(
  file: string,
  fn: GoNode,
  name: GoNode | null,
): string | null {
  return name === null ? null : nameKey(nodeKey(file, fn), name.text);
}

/** The response objects of a unit by their parameters' keys, from the roles its route gave each parameter, at the addresses the pack's patterns use. */
export function unitObjects(
  fn: GoNode,
  file: string,
  parameters: readonly RawParameter[],
  addressed: ReadonlySet<string>,
): Map<string, Held> {
  const slots = parameterSlots(fn);
  const objects = new Map<string, Held>();
  for (const parameter of parameters) {
    const key = parameterKey(file, fn, slots[parameter.position] ?? null);
    const addresses = [
      `position:${parameter.position}`,
      `role:${parameter.role}`,
    ].filter((address) => addressed.has(address));
    if (key !== null && addresses.length > 0) {
      objects.set(key, { kind: "response", addresses });
    }
  }
  return objects;
}

/** The argument a caller passed for the parameter `node` reads, when `node` is one. */
export function passedFor(
  node: GoNode,
  scope: GoResponseScope,
): PassedArgument | null {
  const passed = scope.passed.get(valueKeyOf(scope.names, node));
  if (passed !== undefined) {
    return passed;
  }
  return scope.outer === undefined ? null : passedFor(node, scope.outer);
}

/** Whether `node` refers to the response object at the address. */
function refersToObjectAt(
  node: GoNode,
  address: ParameterAddress,
  scope: GoResponseScope,
): boolean {
  const wanted = addressKey(address);
  const held = heldAt(node, scope);
  return (
    held?.kind === "response" &&
    wanted !== null &&
    held.addresses.includes(wanted)
  );
}

/** The status a value gives, or its text where it settles to no number. */
export function statusOfValue(value: SentValue, run: GoRun): StatusCode {
  if (value.kind === "written") {
    const settled = scalarOf(evaluatedValue(value.node, run.db));
    return typeof settled === "number"
      ? { type: "literal", value: settled }
      : { type: "dynamic", sourceText: value.node.text };
  }
  return { type: "dynamic", sourceText: unsettledText(value) };
}

/** The text a terminal includes for a value with no expression here, which for an open one the call that fills it reads back. */
function unsettledText(value: Exclude<SentValue, { kind: "written" }>): string {
  return value.kind === "zero" || value.kind === "unsettled"
    ? value.text
    : openText(value);
}

/** The body a value gives, with the JSON shape of its type. */
export function bodyOfValue(
  value: SentValue,
  source: GoFactSource,
): RawTerminal["body"] {
  if (value.kind === "written") {
    const { node, file } = value;
    return {
      typeText: node.text,
      shape: source.typeShapeOf?.(valueKeyOf(file, node)) ?? null,
    };
  }
  return { typeText: unsettledText(value), shape: null };
}

function statusAt(node: GoNode, scope: GoResponseScope): StatusCode {
  return statusOfValue(valueAt(node, scope), scope.run);
}

function bodyAt(node: GoNode, scope: GoResponseScope): RawTerminal["body"] {
  return bodyOfValue(valueAt(node, scope), scope.source);
}

/** A method call made on a value through a chain, `c.Status(201).JSON(x)`, with its calls innermost first. */
interface MethodChain {
  readonly root: GoNode;
  readonly calls: readonly GoNode[];
  readonly methods: readonly string[];
}

function methodChainOf(call: GoNode): MethodChain | null {
  const callee = call.childForFieldName("function");
  const method = callee?.childForFieldName("field")?.text;
  const operand = callee?.childForFieldName("operand") ?? null;
  if (
    callee?.type !== "selector_expression" ||
    method === undefined ||
    operand === null
  ) {
    return null;
  }
  const inner =
    operand.type === "call_expression"
      ? methodChainOf(operand)
      : { root: operand, calls: [], methods: [] };
  return inner === null
    ? null
    : {
        root: inner.root,
        calls: [...inner.calls, call],
        methods: [...inner.methods, method],
      };
}

/** The calls of the chain the pattern lists, less the ones that pass the value through, or null for a different chain. */
function chainMatching(
  chain: MethodChain,
  wanted: readonly string[],
  passing: readonly string[] = [],
): GoNode[] | null {
  const kept = chain.calls.filter(
    (_, at) => !passing.includes(chain.methods[at] ?? ""),
  );
  const names = chain.methods.filter((method) => !passing.includes(method));
  return names.length === wanted.length &&
    names.every((method, at) => method === wanted[at])
    ? kept
    : null;
}

/** The calls a pattern reads its status and its body from, innermost first, or null when the call doesn't match. */
interface Matched {
  readonly statusCall: GoNode;
  readonly bodyCall: GoNode;
  /** The call that sends, when it is not the call matched. */
  readonly sends?: GoNode;
  /** The body, when the match reads it some other way than an argument. */
  readonly body?: RawTerminal["body"];
}

type CallMatcher<M extends TerminalMatch = TerminalMatch> = (
  call: GoNode,
  match: M,
  scope: GoResponseScope,
) => Matched | null;

/** A matcher for each kind of pattern, given the pattern of its own kind, or null for a kind a call can't match. */
type CallMatchers = {
  readonly [K in TerminalMatch["type"]]: CallMatcher<
    Extract<TerminalMatch, { type: K }>
  > | null;
};

function matcherFor(match: TerminalMatch): CallMatcher | null {
  // The table gives each kind the pattern of that kind, which TypeScript can't follow through the lookup.
  return MATCHERS[match.type] as CallMatcher | null;
}

/** The function a call goes to, by its import path and name, when it is one of `modules`. Any function of the name when `modules` is unset. */
function callsFunction(
  call: GoNode,
  name: string,
  modules: readonly string[] | undefined,
  scope: GoResponseScope,
): boolean {
  const callee = call.childForFieldName("function");
  const written =
    callee?.type === "selector_expression"
      ? callee.childForFieldName("field")?.text
      : callee?.text;
  if (callee === null || written !== name) {
    return false;
  }
  if (modules === undefined) {
    return true;
  }
  const key = nodeKey(scope.file, callee);
  return modules.some((module) =>
    scope.source.importedAs(key, module).includes(name),
  );
}

/** Whether the call goes to a function this run reads, which a caller follows as a helper instead. */
function callsProjectCode(call: GoNode, scope: GoResponseScope): boolean {
  return scope.functionsOf(call).length > 0;
}

/** Whether the call goes to the library's function or method, and not to one of the project's with the same name. */
function callsLibrary(
  call: GoNode,
  callee: LibraryCallee,
  scope: GoResponseScope,
): boolean {
  const isWanted =
    "functionName" in callee
      ? callsFunction(call, callee.functionName, callee.requiresImport, scope)
      : call.childForFieldName("function")?.childForFieldName("field")?.text ===
        callee.methodName;
  return isWanted && !callsProjectCode(call, scope);
}

/** The pack's entry for a call that never sends what it is passed, or null for any other call. */
export function quietCalleeOf(
  call: GoNode,
  scope: GoResponseScope,
): QuietCallee | null {
  const { neverSends = [] } = scope.patterns;
  return neverSends.find((callee) => callsLibrary(call, callee, scope)) ?? null;
}

/** The response object a quiet call was passed and gives back in another type, or null when it gives back something else. */
export function givenBackBy(call: GoNode, scope: GoResponseScope): Held | null {
  if (quietCalleeOf(call, scope)?.returnsResponse !== true) {
    return null;
  }
  const passed = argumentsOf(call).map((one) => heldAt(one, scope));
  return passed.find((held) => held !== null) ?? null;
}

const MATCHERS: CallMatchers = {
  parameterMethodCall: (call, match, scope) => {
    const chain = methodChainOf(call);
    const kept =
      chain === null
        ? null
        : chainMatching(chain, match.methodChain, match.passThroughMethods);
    const [first] = kept ?? [];
    const last = kept?.at(-1);
    if (
      chain === null ||
      first === undefined ||
      last === undefined ||
      !refersToObjectAt(chain.root, match, scope)
    ) {
      return null;
    }
    return { statusCall: first, bodyCall: last };
  },
  functionCall: (call, match, scope) =>
    callsFunction(call, match.functionName, match.requiresImport, scope)
      ? { statusCall: call, bodyCall: call }
      : null,
  parameterArgumentCall: (call, match, scope) => {
    const handed = argumentsOf(call).some((argument) =>
      refersToObjectAt(argument, match, scope),
    );
    if (!handed || !callsLibrary(call, match.callee, scope)) {
      return null;
    }
    const encoded = encodingThrough(call, scope);
    return {
      statusCall: call,
      bodyCall: call,
      ...(encoded === null
        ? { body: { typeText: null, shape: { type: "unknown" } } }
        : { sends: encoded.call, body: bodyAt(encoded.value, scope) }),
    };
  },
  returnShape: null,
  returnStatement: null,
  throwExpression: null,
  jsxReturn: null,
  functionFallthrough: null,
  parameterCall: null,
  parameterPropertyWrite: null,
};

/**
 * The call that encodes a value through a stream encoder built at
 * `builder`, as `json.NewEncoder(w).Encode(v)` encodes `v`, chained or
 * through the name the encoder is kept in, and the value it encodes.
 */
function encodingThrough(
  builder: GoNode,
  scope: GoResponseScope,
): { call: GoNode; value: GoNode } | null {
  const builderKey = nodeKey(scope.file, builder);
  const encodes = (call: GoNode): GoNode | null => {
    const found = scope.source.encodedOf?.(nodeKey(scope.file, call)) ?? null;
    const operand = call
      .childForFieldName("function")
      ?.childForFieldName("operand");
    const builtThere =
      operand?.id === builder.id ||
      (operand?.type === "identifier" &&
        scope.source.writtenAs(valueKeyOf(scope.names, operand)) ===
          builderKey);
    return found === null || !builtThere
      ? null
      : (argumentsOf(call)[0] ?? null);
  };
  for (const call of ownCalls(scope.fn)) {
    const value = encodes(call);
    if (value !== null) {
      return { call, value };
    }
  }
  return null;
}

/**
 * Asks the resolution rules about every function the function calls in
 * one evaluation, where reading the calls one at a time would run the
 * rules once for each.
 */
export function askAboutCallsOf(run: GoRun, file: string, fn: GoNode): void {
  const { db } = run;
  const callees = db
    .lookup("makesCall", 0, nodeKey(file, fn))
    .flatMap((made) => db.lookup("call", 0, String(made[1])))
    .map((row) => String(row[1]));
  askResolution(db, callees);
  askResolution(db, callees, "wantedNameOrigin");
}

/** The calls the function's own body makes, in source order, leaving out those in a function literal. */
export function ownCalls(fn: GoNode): GoNode[] {
  return goReadSites(fn).filter((site) => site.type === "call_expression");
}

function argumentAt(
  call: GoNode,
  position: number,
  minArgs: number | undefined,
): GoNode | null {
  const passed = argumentsOf(call);
  if (minArgs !== undefined && passed.length < minArgs) {
    return null;
  }
  return passed[position] ?? null;
}

function statusOf(
  extraction: TerminalExtraction,
  call: GoNode,
  scope: GoResponseScope,
): StatusCode {
  const status = extraction.statusCode;
  if (status?.from !== "argument") {
    return null;
  }
  const node = argumentAt(call, status.position, status.minArgs);
  return node === null ? null : statusAt(node, scope);
}

function bodyOf(
  extraction: TerminalExtraction,
  call: GoNode,
  scope: GoResponseScope,
): RawTerminal["body"] {
  const body = extraction.body;
  if (body?.from !== "argument") {
    return null;
  }
  const node = argumentAt(call, body.position, body.minArgs);
  return node === null ? null : bodyAt(node, scope);
}

/** Each call in the function's own body that a terminal pattern says sends the response. */
export function terminalCallsIn(scope: GoResponseScope): GoTerminalCall[] {
  const found: GoTerminalCall[] = [];
  for (const call of ownCalls(scope.fn)) {
    for (const pattern of scope.patterns.terminals) {
      const matched = matcherFor(pattern.match)?.(call, pattern.match, scope);
      const sends = matched?.sends ?? call;
      const statement = pathKeyOf(sends);
      if (matched === null || matched === undefined || statement === null) {
        continue;
      }

      found.push({
        call: sends,
        matched: call,
        statement,
        pattern,
        status: statusOf(pattern.extraction, matched.statusCall, scope),
        body:
          matched.body ?? bodyOf(pattern.extraction, matched.bodyCall, scope),
      });
      break;
    }
  }
  return found;
}

/** Each call in the function's own body that sets the status a later terminal sends, or sends the status itself. */
export function statusWritesIn(scope: GoResponseScope): GoStatusWrite[] {
  const writes = statusWriteRulesOf(scope.patterns);
  return ownCalls(scope.fn).flatMap((call) => {
    const flushed = flushedBy(call, scope);
    if (flushed !== null) {
      return [{ call, status: flushed, sends: true }];
    }
    const chain = methodChainOf(call);
    const written = writes.find(
      ({ pattern }) =>
        pattern.type === "parameterMethodCall" &&
        chain !== null &&
        chainMatching(chain, [pattern.method], pattern.passThroughMethods) !==
          null &&
        refersToObjectAt(chain.root, pattern, scope),
    );
    if (written?.pattern.type !== "parameterMethodCall") {
      return [];
    }
    const node = argumentsOf(call)[written.pattern.statusArgument];
    return [
      {
        call,
        status: node === undefined ? null : statusAt(node, scope),
        sends: written.sends,
      },
    ];
  });
}

/**
 * The status a call sends by flushing the response, or null when it
 * doesn't flush. A deferred flush comes after every response, so there is
 * nothing left for it to send.
 */
function flushedBy(call: GoNode, scope: GoResponseScope): StatusCode {
  const callee = call.childForFieldName("function");
  const method = callee?.childForFieldName("field")?.text;
  const on = callee?.childForFieldName("operand") ?? null;
  const flush = (scope.patterns.flushes ?? []).find(
    (one) =>
      one.method === method &&
      on !== null &&
      refersToObjectAt(on, { parameterRole: one.on }, scope),
  );
  return flush === undefined || runsLater(call)
    ? null
    : { type: "literal", value: flush.otherwise };
}

/** The whole chain a call is the start of,`NewBuilder(w).WithStatus(404).Write()` for `NewBuilder(w)`. */
export function chainFrom(call: GoNode): GoNode {
  const parent = call.parent;
  const outer = parent?.type === "selector_expression" ? parent.parent : null;
  return outer?.type === "call_expression" ? chainFrom(outer) : call;
}

/** The lines a node is written on. */
export function linesOf(node: GoNode): { start: number; end: number } {
  return { start: node.startPosition.row + 1, end: node.endPosition.row + 1 };
}

/** A terminal of `kind` with nothing read off it. */
export function bareTerminal(
  kind: RawTerminal["kind"],
  at: GoNode,
): RawTerminal {
  return {
    kind,
    statusCode: null,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location: linesOf(at),
  };
}

/**
 * What a pattern's terminal sends on a path: the status the path's
 * earlier writes give it, where the library has a rule for one, or its
 * own or the pattern's default.
 */
export function terminalOf(
  pattern: TerminalPattern,
  at: GoNode,
  own: { status: StatusCode; body: RawTerminal["body"] },
  written: WrittenStatus | null,
): RawTerminal {
  return {
    ...bareTerminal(pattern.kind, at),
    statusCode:
      written === null
        ? (own.status ?? defaultStatusOf(pattern.extraction))
        : written.status,
    body: own.body,
    ...(pattern.producesResponse === true ? { producesResponse: true } : {}),
    ...(written?.doubt === undefined ? {} : { statusDoubt: written.doubt }),
  };
}

/** A response code suss didn't read sends: the call that may send it was handed the response object. */
export function unreadSendTerminal(at: GoNode, handedTo: GoNode): RawTerminal {
  return {
    ...bareTerminal("response", at),
    statusCode: unreadStatusOf(handedTo),
    unreadSend: true,
  };
}

/** The status code suss didn't read that the code handed the response object may have set, with that code's text. */
export function unreadStatusOf(handedTo: GoNode): StatusCode {
  return { type: "dynamic", sourceText: handedText(handedTo) };
}

/** The text of the code the response object was handed to: the whole chain for a call, as `NewBuilder(w).WithStatus(500).Write()`. */
function handedText(handedTo: GoNode): string {
  return handedTo.type === "call_expression"
    ? chainFrom(handedTo).text
    : handedTo.text;
}

/** The pattern of the kind the pack declares for a return or for running off the end, or null. */
export function endingPattern(
  type: "returnStatement" | "functionFallthrough",
  patterns: GoResponsePatterns,
): TerminalPattern | null {
  return (
    patterns.terminals.find((pattern) => pattern.match.type === type) ?? null
  );
}
