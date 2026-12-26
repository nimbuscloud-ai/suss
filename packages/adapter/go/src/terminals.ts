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

import { heldAt, LOST } from "./builders.js";
import { nameKey, nodeKey, valueKeyOf } from "./facts/names.js";
import { goReadSites } from "./pack.js";
import { pathKeyOf } from "./paths/lowering.js";
import { sentByName } from "./responses/passedOn.js";
import { openText, settledScalar, valueAt } from "./responses/values.js";
import { writesToName } from "./responses/writes.js";
import { localDeclarationFor } from "./values/bindings.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";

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

/** A call that sets the status a later terminal sends, as a method on a parameter or a library function passed that parameter. */
export type GoStatusWritePattern =
  | StatusWritePattern
  | ({
      readonly type: "parameterArgumentCall";
      readonly callee: LibraryCallee;
      readonly statusArgument: number;
    } & ParameterAddress);

/** What a Go pack says a handler sends its response through. */
export interface GoResponsePatterns {
  readonly terminals: readonly TerminalPattern[];
  /** Calls that set the status a later terminal sends, besides the ones a terminal's `statusFrom` points to. */
  readonly statusWrites?: readonly GoStatusWritePattern[];
  /** Methods that send a status when they return a non-nil error and nothing when their error is nil, as gin's `c.BindJSON(&in)` sends 400 on error. */
  readonly sendsOnError?: readonly ErrorStatusPattern[];
  /**
   * A parameter role whose Go type belongs to this pack's library, as gin's
   * `*gin.Context` does, rather than `net/http`. An external package outside
   * `knownTo` can only take that parameter as a `context.Context` (or `any`),
   * so handing it to such a call doesn't send a response unless a method of
   * the run turns its context back.
   */
  readonly contextRole?: ContextRolePattern;
  /** Library calls that take the response object and never send through it, as `http.MaxBytesReader` does. Any other call suss can't read may have sent. */
  readonly neverSends?: readonly QuietCallee[];
  /** Methods that send the status set so far. */
  readonly flushes?: readonly FlushPattern[];
  /**
   * The methods that keep the handlers after this one from running, for a
   * library that runs them once middleware returns, as gin does unless it
   * called `c.Abort()`. Unset reads a return in middleware like any other.
   */
  readonly stopsChain?: readonly ResponseMethod[];
}

/** A method of the parameter with this role in the pack's input mapping. */
export interface ResponseMethod {
  readonly on: string;
  /** A field of that parameter the method is on, as `Writer` in `c.Writer.Flush()`. */
  readonly property?: string;
  readonly method: string;
}

export interface ErrorStatusPattern extends ResponseMethod {
  readonly status: number;
}

export interface ContextRolePattern {
  readonly role: string;
  /** Import-path tokens of external packages that know the library's context type, such as `["gin", "otelgin"]`. */
  readonly knownTo: readonly string[];
}

/**
 * A method that sends the status set so far, or `otherwise` where the path
 * set none, as `w.(http.Flusher).Flush()` does. A status written after it
 * is too late, so this is for a library that keeps the first one.
 */
export interface FlushPattern extends ResponseMethod {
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
): GoStatusWritePattern[] {
  return statusWriteRulesOf(patterns).map((one) => one.pattern);
}

/** A pack's status write, and whether it sends the status there and then, which it does where the library keeps the first one. */
export interface StatusWriteRule {
  readonly pattern: GoStatusWritePattern;
  readonly sends: boolean;
  readonly onError?: true;
  readonly fixedStatus?: StatusCode;
}

export function statusWriteRulesOf(
  patterns: GoResponsePatterns,
): StatusWriteRule[] {
  const own = (patterns.statusWrites ?? []).map((pattern) => ({
    pattern,
    sends: false,
  }));
  const onError = (patterns.sendsOnError ?? []).map(
    ({ on, method, status }): StatusWriteRule => ({
      pattern: {
        type: "parameterMethodCall",
        parameterRole: on,
        method,
        statusArgument: -1,
      },
      sends: true,
      onError: true,
      fixedStatus: { type: "literal", value: status },
    }),
  );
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
  return [...own, ...onError, ...earlier];
}

/** How a terminal that sends a status written earlier on its path picks it: which write wins, and the status where the path wrote none. */
export interface WrittenStatusRule {
  readonly keeps: EarlierStatusWrite["keeps"];
  readonly otherwise: StatusCode;
  /** Whether only a write that sent its status counts, as for a terminal with a status of its own. */
  readonly onlySent: boolean;
}

/** How a terminal whose own status is `own` picks the status its path sends. A status already sent makes one of its own too late. */
export function writtenStatusRule(
  { statusFrom, extraction }: TerminalPattern,
  own: StatusCode,
): WrittenStatusRule {
  if (own === null && statusFrom !== undefined) {
    return {
      keeps: statusFrom.earlier.keeps,
      otherwise: { type: "literal", value: statusFrom.otherwise },
      onlySent: statusFrom.earlier.keeps === "first",
    };
  }
  const otherwise = own ?? defaultStatusOf(extraction);
  if (own === null && extraction.sendsWrittenStatus === true) {
    return { keeps: "last", otherwise, onlySent: false };
  }
  return { keeps: "first", otherwise, onlySent: true };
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
  /** Added to while the function's body is read. */
  readonly readBack: FieldsReadBack;
  readonly errorsSent: ErrorsSent;
  /** False for the unit itself, whose tests of its parameters nothing can settle. */
  readonly hasCaller: boolean;
}

/** Whether an error a function returns gets back to the framework, which responds with it. */
export type ErrorsSent = "always" | "maybe" | "never";

/** The fields a function stored a value in and then read it back from, by their builder. */
export type FieldsReadBack = Map<string, Set<string>>;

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
  /** The statement or header the lowering keys the call's paths on. */
  readonly statement: GoNode;
  readonly pattern: TerminalPattern;
  /** The status the call writes itself, or null for one it leaves to an earlier write or the pattern's default. */
  readonly status: StatusCode;
  readonly body: RawTerminal["body"];
  /** Set for an error the function makes, which the framework responds with once the function returns it. */
  readonly isError?: boolean;
  /** Why the call may not send this response, for one that may not. Its paths also go on. */
  readonly unsure?: string;
}

/** A call that sets the status a later terminal sends. */
export interface GoStatusWrite {
  readonly call: GoNode;
  readonly status: StatusCode;
  /** Whether the call sends the status itself, so a path that ends after it has responded. */
  readonly sends: boolean;
  /** Set when the call only sends this status on paths where its returned error isn't nil. */
  readonly onError?: true;
  /** Set for a flush, which does nothing once the path has sent its header. */
  readonly isFlush?: true;
}

/** Where the object a pack's method is on is found. */
export function addressOfMethod({
  on,
  property,
}: ResponseMethod): ParameterAddress {
  return {
    parameterRole: on,
    ...(property === undefined ? {} : { parameterProperty: property }),
  };
}

/** The key a parameter address is looked up by, including a field read off it such as `c.Writer`. */
export function addressKey(address: ParameterAddress): string | null {
  const base =
    address.parameterRole === undefined
      ? `position:${address.parameterPosition}`
      : `role:${address.parameterRole}`;
  return address.parameterProperty === undefined
    ? base
    : `${base}.${address.parameterProperty}`;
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

/** Where a pack's patterns find the response object, and which of those can send it. */
export interface ResponseAddresses {
  readonly addressed: ReadonlySet<string>;
  readonly sending: ReadonlySet<string>;
}

/** The response objects of a unit by their parameters' keys, from the roles its route gave each parameter, at the addresses the pack's patterns use. */
export function unitObjects(
  fn: GoNode,
  file: string,
  parameters: readonly RawParameter[],
  { addressed, sending }: ResponseAddresses,
): Map<string, Held> {
  const slots = parameterSlots(fn);
  const objects = new Map<string, Held>();
  for (const parameter of parameters) {
    const key = parameterKey(file, fn, slots[parameter.position] ?? null);
    const bases = [`position:${parameter.position}`, `role:${parameter.role}`];
    const addresses = bases.filter((address) => addressed.has(address));
    const properties = propertiesUnder(bases, addressed);
    const reached = [...addresses, ...Object.values(properties ?? {}).flat()];
    if (key !== null && reached.length > 0) {
      const canSend = reached.some((address) => sending.has(address));
      objects.set(key, {
        kind: "response",
        addresses,
        ...(properties === undefined ? {} : { properties }),
        ...(canSend ? {} : { canSend }),
      });
    }
  }
  return objects;
}

function propertiesUnder(
  bases: readonly string[],
  addressed: ReadonlySet<string>,
): Readonly<Record<string, readonly string[]>> | undefined {
  const byField = new Map<string, string[]>();
  for (const base of bases) {
    const prefix = `${base}.`;
    for (const entry of addressed) {
      if (entry.startsWith(prefix)) {
        const field = entry.slice(prefix.length);
        if (field.length > 0 && !field.includes(".")) {
          byField.set(field, [...(byField.get(field) ?? []), entry]);
        }
      }
    }
  }
  return byField.size === 0 ? undefined : Object.fromEntries(byField);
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
    held.through?.by !== "wrapper" &&
    wanted !== null &&
    held.addresses.includes(wanted)
  );
}

/** The status a value gives, or its text where it settles to no number. */
export function statusOfValue(value: SentValue, run: GoRun): StatusCode {
  if (value.kind === "written") {
    const settled = settledScalar(value, run);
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

/** Whether a call goes to the project's code and gives back the response object, as `b.writer()` does, so a chain starts at it. */
function givesBackResponse(call: GoNode, scope: GoResponseScope): boolean {
  return (
    callsProjectCode(call, scope) && heldAt(call, scope)?.kind === "response"
  );
}

function methodChainOf(
  call: GoNode,
  scope: GoResponseScope,
): MethodChain | null {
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
    operand.type === "call_expression" && !givesBackResponse(operand, scope)
      ? methodChainOf(operand, scope)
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
  /** The body, when the match reads it some other way than an argument. */
  readonly body?: RawTerminal["body"];
  readonly isError?: boolean;
  readonly unsure?: string;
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

/** Go calls a function that builds something `NewEncoder`, and one that writes returns a count and an error, so it isn't one of these. */
const BUILDS = /^New[A-Z]/;

/**
 * The stream encoder a call builds on the response object, as
 * `json.NewEncoder(w)` does, for a pack that lists the call as one that
 * sends. The call that encodes is the one that sends.
 */
function encoderBuiltBy(call: GoNode, scope: GoResponseScope): Held | null {
  for (const pattern of scope.patterns.terminals) {
    const { match, extraction } = pattern;
    if (
      match.type === "parameterArgumentCall" &&
      "functionName" in match.callee &&
      BUILDS.test(match.callee.functionName) &&
      extraction.statusCode === undefined &&
      isPassedObjectAt(call, match, scope) &&
      callsLibrary(call, match.callee, scope)
    ) {
      const through = { by: "encoder", pattern } as const;
      return { kind: "response", addresses: [], through };
    }
  }
  return null;
}

function isPassedObjectAt(
  call: GoNode,
  address: ParameterAddress,
  scope: GoResponseScope,
): boolean {
  return argumentsOf(call).some((argument) =>
    refersToObjectAt(argument, address, scope),
  );
}

/** What a library call gives back that is still the response object: the encoder it built, or the wrapper a quiet call returned. Null for any other call. */
export function givenBackBy(call: GoNode, scope: GoResponseScope): Held | null {
  if (quietCalleeOf(call, scope)?.returnsResponse !== true) {
    return encoderBuiltBy(call, scope);
  }
  const held = argumentsOf(call)
    .map((one) => heldAt(one, scope))
    .find((one) => one !== null);
  if (held?.kind !== "response") {
    return held === undefined ? null : LOST;
  }
  return held.through?.by === "encoder"
    ? LOST
    : { ...held, through: { by: "wrapper" } };
}

/** An encoder's `SetIndent` and `SetEscapeHTML` change how it writes, and write nothing. */
const CONFIGURES = /^Set[A-Z]/;

/** Whether suss knows that a call sends nothing and sets no status: the pack lists it, or it builds or sets up an encoder. */
export function isQuiet(call: GoNode, scope: GoResponseScope): boolean {
  const callee = call.childForFieldName("function");
  const operand = callee?.childForFieldName("operand") ?? null;
  const method = callee?.childForFieldName("field")?.text ?? "";
  const isSetUp =
    CONFIGURES.test(method) &&
    operand !== null &&
    encoderAt(operand, scope) !== null;
  return (
    isSetUp ||
    quietCalleeOf(call, scope) !== null ||
    encoderBuiltBy(call, scope) !== null
  );
}

/** The pattern of the call that built the encoder a node gives, or null when it gives none. */
function encoderAt(
  node: GoNode,
  scope: GoResponseScope,
): TerminalPattern | null {
  const held = heldAt(node, scope);
  return held?.kind === "response" && held.through?.by === "encoder"
    ? held.through.pattern
    : null;
}

const MATCHERS: CallMatchers = {
  parameterMethodCall: (call, match, scope) => {
    const chain = methodChainOf(call, scope);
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
  functionCall: (call, match, scope) => {
    if (!callsFunction(call, match.functionName, match.requiresImport, scope)) {
      return null;
    }
    const matched = { statusCall: call, bodyCall: call };
    if (isPassedResponse(call, scope) || !isGivenResponse(scope)) {
      return matched;
    }
    const sent = errorSentBy(call, scope);
    if (sent !== "never") {
      const unsure = sent === "maybe" ? { unsure: DROPPED } : {};
      return { ...matched, isError: true, ...unsure };
    }
    return isRunForItsEffect(call) &&
      argumentsOf(call).some((one) => comesFromResponse(one, scope))
      ? { ...matched, unsure: OTHER_WRITER }
      : null;
  },
  parameterArgumentCall: (call, match, scope) =>
    isPassedObjectAt(call, match, scope) &&
    callsLibrary(call, match.callee, scope) &&
    encoderBuiltBy(call, scope) === null
      ? { statusCall: call, bodyCall: call, body: UNREAD_BODY }
      : null,
  returnShape: null,
  returnStatement: null,
  throwExpression: null,
  throwingCall: null,
  jsxReturn: null,
  functionFallthrough: null,
  parameterCall: null,
  parameterPropertyWrite: null,
  returnedDecision: null,
};

const UNREAD_BODY: RawTerminal["body"] = {
  typeText: null,
  shape: { type: "unknown" },
};

/**
 * A call a pack lists by its function sends this response when it is
 * passed the response object, as `http.Error(w, "no", 500)` is, and not
 * when it is passed another writer. One that is passed neither, such as
 * `web.NewHTTPError(400)`, makes an error, which the framework sends when
 * the function returns it. A function that was never given the response
 * object can't tell the two apart, and then the call counts.
 */
function isPassedResponse(call: GoNode, scope: GoResponseScope): boolean {
  return argumentsOf(call).some((argument) => {
    const held = heldAt(argument, scope);
    return (
      held?.kind === "response" &&
      held.canSend !== false &&
      held.through?.by !== "encoder"
    );
  });
}

const DROPPED =
  "the error can be replaced or left out before the framework gets it, and then this status isn't sent";

const OTHER_WRITER =
  "the call is passed something that comes from the response, and suss can't tell whether that is what sends it";

/** Whether nothing uses what a call gives back, so it isn't an error the function makes. */
function isRunForItsEffect(call: GoNode): boolean {
  return call.parent !== null && RUNS_A_CALL.has(call.parent.type);
}

const RUNS_A_CALL: ReadonlySet<string> = new Set([
  "expression_statement",
  "go_statement",
  "defer_statement",
]);

/** Whether an expression is a field or a method of the response object, as `c.Writer` and `c.Response()` are, itself or through a name it was given. */
function comesFromResponse(
  node: GoNode,
  scope: GoResponseScope,
  seen: ReadonlySet<number> = new Set(),
): boolean {
  const name = chainStart(node);
  const held = heldAt(name, scope);
  if (held?.kind === "response" && held.canSend !== false) {
    return true;
  }
  const declared = localDeclarationFor(name)?.name;
  return (
    declared !== undefined &&
    !seen.has(declared.id) &&
    writesToName(declared).some(
      ({ value }) =>
        value !== null &&
        comesFromResponse(value, scope, new Set([...seen, declared.id])),
    )
  );
}

/** What a chain of fields and methods starts at, as `c` in `c.Response().Writer`. */
function chainStart(node: GoNode): GoNode {
  const bare = peelParens(node);
  const before =
    bare.childForFieldName("operand") ?? bare.childForFieldName("function");
  return before === null ? bare : chainStart(before);
}

/** Whether the framework gets the error a call makes, or that a chain of calls on it does. */
function errorSentBy(call: GoNode, scope: GoResponseScope): ErrorsSent {
  const made = chainFrom(call);
  const list = made.parent;
  const isReturned =
    list?.type === "expression_list" &&
    list.parent?.type === "return_statement";
  return isReturned ? scope.errorsSent : sentByName(made, scope);
}

function isGivenResponse({ given, outer }: GoResponseScope): boolean {
  return given.size > 0 || (outer !== undefined && isGivenResponse(outer));
}

/** The call that encodes a value with an encoder built on the response object, as `Encode` does in `json.NewEncoder(w).Encode(v)`. */
function encodingAt(
  call: GoNode,
  scope: GoResponseScope,
): Omit<GoTerminalCall, "statement"> | null {
  const operand = call
    .childForFieldName("function")
    ?.childForFieldName("operand");
  const pattern =
    operand === undefined || operand === null
      ? null
      : encoderAt(operand, scope);
  const encoded = scope.source.encodedOf?.(nodeKey(scope.file, call)) ?? null;
  const [value] = argumentsOf(call);
  return pattern === null || encoded === null || value === undefined
    ? null
    : { call, pattern, status: null, body: bodyAt(value, scope) };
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

/** Each call in the function's own body that a terminal pattern says sends the response, and each one that hands the request on. */
export function terminalCallsIn(scope: GoResponseScope): GoTerminalCall[] {
  return ownCalls(scope.fn).flatMap((call) => {
    const statement = pathKeyOf(call);
    const found =
      handingOnAt(call, scope) ??
      encodingAt(call, scope) ??
      sendingAt(call, scope);
    return found === null || statement === null
      ? []
      : [{ ...found, statement }];
  });
}

/** The call of the next handler, as `next(w, r)` and `next.ServeHTTP(w, r)` are. */
function handingOnAt(
  call: GoNode,
  scope: GoResponseScope,
): Omit<GoTerminalCall, "statement"> | null {
  const callee = call.childForFieldName("function");
  const held = callee === null ? null : heldAt(callee, scope);
  if (held?.kind !== "next") {
    return null;
  }
  const pattern: TerminalPattern = {
    kind: "delegate",
    match: { type: "parameterCall", parameterPosition: held.position },
    extraction: {},
  };
  return { call, pattern, status: null, body: null };
}

function sendingAt(
  call: GoNode,
  scope: GoResponseScope,
): Omit<GoTerminalCall, "statement"> | null {
  for (const pattern of scope.patterns.terminals) {
    const { match, extraction } = pattern;
    const matched = matcherFor(match)?.(call, match, scope) ?? null;
    if (matched !== null) {
      const status = statusOf(extraction, matched.statusCall, scope);
      const body = matched.body ?? bodyOf(extraction, matched.bodyCall, scope);
      const { isError = false, unsure } = matched;
      const sends = { call, pattern, status, body, isError };
      return unsure === undefined ? sends : { ...sends, unsure };
    }
  }
  return null;
}

/** Each call in the function's own body that sets the status a later terminal sends, or sends the status itself. */
export function statusWritesIn(scope: GoResponseScope): GoStatusWrite[] {
  const writes = statusWriteRulesOf(scope.patterns);
  return ownCalls(scope.fn).flatMap((call): GoStatusWrite[] => {
    const flushed = flushedBy(call, scope);
    if (flushed !== null) {
      return [{ call, status: flushed, sends: true, isFlush: true }];
    }
    const chain = methodChainOf(call, scope);
    const written = writes.find(({ pattern }) =>
      pattern.type === "parameterMethodCall"
        ? chain !== null &&
          chainMatching(chain, [pattern.method], pattern.passThroughMethods) !==
            null &&
          refersToObjectAt(chain.root, pattern, scope)
        : pattern.type === "parameterArgumentCall" &&
          isPassedObjectAt(call, pattern, scope) &&
          callsLibrary(call, pattern.callee, scope),
    );
    if (
      written === undefined ||
      written.pattern.type === "parameterPropertyWrite"
    ) {
      return [];
    }
    const node =
      written.pattern.statusArgument < 0
        ? undefined
        : argumentsOf(call)[written.pattern.statusArgument];
    const status =
      written.fixedStatus ??
      (node === undefined ? null : statusAt(node, scope));
    return [
      {
        call,
        status,
        sends: written.sends,
        ...(written.onError === true ? { onError: true } : {}),
      },
    ];
  });
}

/**
 * The status a call sends by flushing the response, or null when it
 * doesn't flush. A flush through a wrapper, such as a response
 * controller, can fail and send nothing, so that one isn't read here.
 */
function flushedBy(call: GoNode, scope: GoResponseScope): StatusCode {
  const flush = methodCalled(call, scope.patterns.flushes, scope);
  return flush === null ? null : { type: "literal", value: flush.otherwise };
}

/** The calls that keep the handlers after this one from running. */
export function chainStopsIn(scope: GoResponseScope): GoNode[] {
  const { stopsChain } = scope.patterns;
  return stopsChain === undefined
    ? []
    : ownCalls(scope.fn).filter(
        (call) => methodCalled(call, stopsChain, scope) !== null,
      );
}

/** Which of these methods a call makes on the response object itself. */
function methodCalled<Listed extends ResponseMethod>(
  call: GoNode,
  listed: readonly Listed[] | undefined,
  scope: GoResponseScope,
): Listed | null {
  const callee = call.childForFieldName("function");
  const method = callee?.childForFieldName("field")?.text;
  const on = callee?.childForFieldName("operand") ?? null;
  const held = on === null ? null : heldAt(on, scope);
  if (held?.kind !== "response" || held.through?.by === "wrapper") {
    return null;
  }
  const found = listed?.find(
    (one) =>
      one.method === method &&
      held.addresses.includes(addressKey(addressOfMethod(one)) ?? ""),
  );
  return found ?? null;
}

const methodsListed = new WeakMap<GoResponsePatterns, ReadonlySet<string>>();

/** Every method of the response object that a pack lists as sending or setting a status. */
export function listedMethods(
  patterns: GoResponsePatterns,
): ReadonlySet<string> {
  const known = methodsListed.get(patterns);
  if (known !== undefined) {
    return known;
  }
  const listed = new Set([
    ...patterns.terminals.flatMap(({ match }) =>
      match.type === "parameterMethodCall" ? match.methodChain : [],
    ),
    ...statusWritePatternsOf(patterns).flatMap((pattern) =>
      pattern.type === "parameterMethodCall" ? [pattern.method] : [],
    ),
    ...(patterns.flushes ?? []).map(({ method }) => method),
  ]);
  methodsListed.set(patterns, listed);
  return listed;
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

/** What a pattern's terminal sends on a path, with the status the path gives it. */
export function terminalOf(
  pattern: TerminalPattern,
  at: GoNode,
  body: RawTerminal["body"],
  { status, doubt }: WrittenStatus,
): RawTerminal {
  return {
    ...bareTerminal(pattern.kind, at),
    statusCode: status,
    body,
    ...(pattern.producesResponse === true ? { producesResponse: true } : {}),
    ...(doubt === undefined ? {} : { statusDoubt: doubt }),
  };
}

/** A path that hands the request on by calling the next handler. */
export function handedOnTerminal(call: GoNode): RawTerminal {
  return {
    ...bareTerminal("delegate", call),
    delegateTarget: call.childForFieldName("function")?.text ?? null,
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
