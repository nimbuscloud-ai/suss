/**
 * Whether the library can refuse a request before the handler runs,
 * because an input the route or one of its dependencies declares doesn't
 * validate.
 *
 * A URL segment, a query value, a header and a cookie all arrive as text.
 * One can be refused when it may be missing and has no default, when its
 * type takes less than any text, or when a constraint narrows it. A body
 * can be refused whatever its type, because it may not parse.
 */

import { UNREAD_INPUT } from "@suss/behavioral-ir";

import {
  aliasValueOf,
  annotationTarget,
  callInAnnotation,
  genericFormOf,
  projectClassNamed,
  requestContextApart,
  shapeFromExpression,
} from "./annotations.js";
import { calledName, children, field } from "./ast.js";
import { readCallArguments } from "./decorators.js";
import { scopeAt } from "./scope.js";
import { constructionBehind, moduleOf } from "./values/evaluator.js";
import { originOf } from "./values/origin.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { AnnotationContext } from "./annotations.js";
import type { RequestChecks } from "./pack.js";
import type { PyNode } from "./parser.js";
import type { Scope } from "./scope.js";

/** One parameter the library fills from the request, as the route reading left it. */
export interface DeclaredInput {
  name: string;
  /** The part of the request it comes from, or null when the route's path wasn't read. */
  role: string | null;
  isBody: boolean;
  isPathParam: boolean;
  /** The converter the path gives the parameter, `int` in `{id:int}`. */
  converter: string | undefined;
  typeNode: PyNode | null;
  shape: TypeShape | null;
  /** What the parameter is assigned in the signature. */
  value: PyNode | null;
  /** The call that says where it comes from, `Query(...)`. */
  source: PyNode | null;
  scope: Scope;
  ctx: AnnotationContext;
}

export type Verdict =
  | { kind: "accepts" }
  | { kind: "refuses" }
  | { kind: "unread"; why: string };

/** Whether a request can be refused, and because of what. */
export interface RequestVerdict {
  verdict: Verdict;
  /** The parts of the request that can cause it, by the role an input has, and `unread` for whatever suss couldn't read. */
  inputs: string[];
}

const ACCEPTS: Verdict = { kind: "accepts" };
const REFUSES: Verdict = { kind: "refuses" };

/** One verdict for the whole request, out of one for each of its inputs. */
export function wholeRequest(
  verdicts: readonly RequestVerdict[],
): RequestVerdict {
  return {
    verdict: strictest(verdicts.map(({ verdict }) => verdict)),
    inputs: [...new Set(verdicts.flatMap(({ inputs }) => inputs))],
  };
}

/** The verdict on something the library fills from one part of the request, by the role that part has. */
function forInput(verdict: Verdict, role: string | null): RequestVerdict {
  if (verdict.kind === "accepts") {
    return { verdict, inputs: [] };
  }
  const known = verdict.kind === "refuses" ? role : null;
  return { verdict, inputs: [known ?? UNREAD_INPUT] };
}

/** Types outside the project whose constructor refuses some text. */
const NARROW_TYPES: ReadonlySet<string> = new Set([
  "datetime.date",
  "datetime.datetime",
  "datetime.time",
  "datetime.timedelta",
  "decimal.Decimal",
  "ipaddress.IPv4Address",
  "ipaddress.IPv6Address",
  "uuid.UUID",
]);

const ANY_TEXT_TYPES: ReadonlySet<string> = new Set([
  "builtins.object",
  "pathlib.Path",
  "typing.Any",
  "typing_extensions.Any",
]);

/** What the library fills one function's parameters from. */
export interface FilledParameters {
  inputs: DeclaredInput[];
  dependencies: DeclaredDependency[];
}

/** `user: User = Depends(f)`: the call, and the type the library calls when `Depends()` is handed nothing. */
export interface DeclaredDependency {
  call: PyNode;
  typeNode: PyNode | null;
  scope: Scope;
  ctx: AnnotationContext;
}

/** How the walk through a route's dependencies reads the functions they run. */
export interface DependencyLookup {
  parametersOf: (definition: PyNode) => FilledParameters;
  /** The project function an expression refers to, or null for anything else. */
  functionBehind: (written: PyNode) => PyNode | null;
  facts: Database | undefined;
}

/**
 * Whether the library can refuse a request to a route, from the route's
 * own inputs, then those of the dependencies registered around it and of
 * the ones each of them takes in turn. It reads all of them, so the
 * verdict has every part of the request that can cause a refusal.
 */
export function routeVerdict(
  route: FilledParameters,
  registered: readonly PyNode[],
  checks: RequestChecks,
  lookup: DependencyLookup,
): RequestVerdict {
  const seen = new Set<number>();
  const waiting = [...registered];
  const found: RequestVerdict[] = [];
  let read: FilledParameters | null = route;
  while (read !== null) {
    found.push(
      ...read.inputs.map((input) =>
        forInput(verdictOn(input, checks), input.role),
      ),
    );
    for (const dependency of read.dependencies) {
      const run = runBy(dependency, checks, lookup);
      if (run.kind === "function") {
        waiting.push(run.definition);
      }

      if (run.kind === "settled") {
        found.push(run.verdict);
      }
    }
    const next = nextUnseen(waiting, seen);
    read = next === null ? null : lookup.parametersOf(next);
  }
  return wholeRequest(found);
}

function nextUnseen(waiting: PyNode[], seen: Set<number>): PyNode | null {
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    if (!seen.has(next.id)) {
      seen.add(next.id);
      return next;
    }
  }
  return null;
}

type DependencyRun =
  | { kind: "function"; definition: PyNode }
  /** Nothing further to read: a dependency the library ships, a model's constructor, or one suss couldn't read. */
  | { kind: "settled"; verdict: RequestVerdict };

/** What a dependency runs: the function it's handed, or the constructor of the class. */
function runBy(
  dependency: DeclaredDependency,
  checks: RequestChecks,
  lookup: DependencyLookup,
): DependencyRun {
  const { call, typeNode, scope, ctx } = dependency;
  const { args, keywordArgs } = readCallArguments(field(call, "arguments"));
  const handed = args[0]?.node ?? keywordArgs[checks.dependencyKeyword]?.node;
  const written =
    handed ??
    (typeNode === null ? null : typeWrittenBehind(typeNode, scope, ctx));
  if (written === null) {
    return { kind: "settled", verdict: unreadDependency(call.text) };
  }
  const definition =
    lookup.functionBehind(written) ?? constructorOf(written, ctx);
  if (definition !== null) {
    return { kind: "function", definition };
  }
  return {
    kind: "settled",
    verdict:
      verdictOnLibraryCode(written, checks, lookup.facts) ??
      verdictOnModelBuilt(written, dependency) ??
      unreadDependency(written.text),
  };
}

/** A dependency suss couldn't read, as the source writes it, may take an input that can be refused. */
export function unreadDependency(written: string): RequestVerdict {
  const why = `suss couldn't read which inputs the dependency \`${written}\` takes from the request`;
  return forInput({ kind: "unread", why }, null);
}

function verdictOnLibraryCode(
  written: PyNode,
  checks: RequestChecks,
  facts: Database | undefined,
): RequestVerdict | null {
  const filledFrom = checks.checkedDependencies[originPath(written) ?? ""];
  if (filledFrom !== undefined) {
    return forInput(REFUSES, filledFrom);
  }
  const built = constructionBehind(written, facts);
  return built.type === "oneCall" &&
    checks.uncheckedDependencyModules.includes(built.construction.origin.module)
    ? forInput(ACCEPTS, null)
    : null;
}

/** `filters: Filters = Depends()` with a model fills each of its fields from the request. */
function verdictOnModelBuilt(
  written: PyNode,
  { call, scope, ctx }: DeclaredDependency,
): RequestVerdict | null {
  const apart = requestContextApart(ctx);
  const shape = shapeFromExpression(
    written,
    scopeAt(written, moduleOf(written)),
    apart,
  );
  const input: DeclaredInput = {
    name: written.text,
    role: "queryParams",
    isBody: false,
    isPathParam: false,
    converter: undefined,
    typeNode: null,
    shape,
    value: null,
    source: call,
    scope,
    ctx: apart,
  };
  return isModel(shape, input)
    ? forInput(verdictOnShape(shape, input), input.role)
    : null;
}

/** The type an annotation is for, `Paging` in `Annotated[Paging, Depends()]`, through a name for one. */
function typeWrittenBehind(
  annotation: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): PyNode | null {
  const target = annotationTarget(annotation);
  const alias =
    target?.type === "identifier"
      ? aliasValueOf(target.text, scope, ctx)
      : null;
  const behind = alias === null ? null : genericFormOf(alias.node);
  return behind?.args[0] ?? target;
}

function constructorOf(written: PyNode, ctx: AnnotationContext): PyNode | null {
  if (written.type !== "identifier") {
    return null;
  }
  const module = moduleOf(written);
  const cls = projectClassNamed(written.text, scopeAt(written, module), ctx);
  const init =
    cls === null
      ? undefined
      : moduleOf(cls).scopeFor.get(cls.id)?.bindings.get("__init__");
  return init?.kind === "functionDef" ? init.node : null;
}

function originPath(written: PyNode): string | null {
  const origin = originOf(written, moduleOf(written));
  return origin === null ? null : `${origin.module}.${origin.name}`;
}

/** One input that can be refused settles it, and one suss couldn't read leaves it open. */
export function strictest(verdicts: Iterable<Verdict>): Verdict {
  let open: Verdict = ACCEPTS;
  for (const verdict of verdicts) {
    if (verdict.kind === "refuses") {
      return verdict;
    }
    if (open.kind === "accepts") {
      open = verdict;
    }
  }
  return open;
}

function verdictOn(input: DeclaredInput, checks: RequestChecks): Verdict {
  if (input.isBody || isConstrained(input, checks)) {
    return REFUSES;
  }
  const absent = verdictOnAbsence(input, checks);
  return absent.kind === "refuses"
    ? absent
    : strictest([
        // Asked before the type, since `conlist(str)` written as one has
        // no type suss can read, and the call says why.
        unreadChecks(input),
        verdictOnType(input, checks),
        absent,
        verdictOnVersioned(input, checks),
      ]);
}

function verdictOnAbsence(
  input: DeclaredInput,
  checks: RequestChecks,
): Verdict {
  // A model is never missing as a whole. Each of its fields may be.
  if (
    input.isPathParam ||
    isModel(input.shape, input) ||
    hasDefault(input, checks)
  ) {
    return ACCEPTS;
  }
  return input.role === null
    ? unread(
        input,
        "may be a query parameter the request can leave out, or a part of the path, which suss couldn't read",
      )
    : REFUSES;
}

function hasDefault(input: DeclaredInput, checks: RequestChecks): boolean {
  const { source, value } = input;
  if (value !== null && value.id !== source?.id) {
    return value.type !== "ellipsis";
  }
  if (source === null) {
    return false;
  }
  const { args, keywordArgs } = readCallArguments(field(source, "arguments"));
  const written = [
    ...args.slice(0, 1),
    ...checks.defaultKeywords.flatMap((keyword) => keywordArgs[keyword] ?? []),
  ];
  return written.some((argument) => argument.node.type !== "ellipsis");
}

/** Whether a call on the parameter sets one of the library's constraints, as in `Query(max_length=3)` or `constr(pattern="...")`. */
function isConstrained(input: DeclaredInput, checks: RequestChecks): boolean {
  const constrains = (call: PyNode): boolean =>
    keywordSet(call, checks.constraintKeywords) !== undefined;
  return (
    (input.source !== null && constrains(input.source)) ||
    callInAnnotation(input.typeNode, constrains, input) !== null
  );
}

/** The first of these keywords a call gives a value other than None. */
function keywordSet(
  call: PyNode,
  keywords: readonly string[],
): string | undefined {
  const { keywordArgs } = readCallArguments(field(call, "arguments"));
  return keywords.find(
    (keyword) =>
      keywordArgs[keyword] !== undefined &&
      keywordArgs[keyword].kind !== "none",
  );
}

/** Whether the parameter sets a constraint that only some versions of the library enforce. */
function verdictOnVersioned(
  { name, source }: DeclaredInput,
  { versionedConstraints = {} }: RequestChecks,
): Verdict {
  const keyword =
    source === null
      ? undefined
      : keywordSet(source, Object.keys(versionedConstraints));
  return keyword === undefined
    ? ACCEPTS
    : {
        kind: "unread",
        why: `The input \`${name}\` sets \`${keyword}\`. ${versionedConstraints[keyword]}. suss doesn't know which version runs`,
      };
}

/** A spread that may set a constraint, or a call in the annotation, such as a validator, that suss doesn't know. */
function unreadChecks(input: DeclaredInput): Verdict {
  const { source } = input;
  const spreads =
    source !== null &&
    children(field(source, "arguments")).some(
      (argument) => argument.type === "dictionary_splat",
    );
  if (spreads) {
    return unread(input, "is declared with keywords suss couldn't read");
  }
  const unknown = callInAnnotation(
    input.typeNode,
    (call) => call.id !== source?.id && calledName(call) !== "NewType",
    input,
  );
  return unknown === null
    ? ACCEPTS
    : unread(
        input,
        `is checked by \`${calledName(unknown)}\`, and suss doesn't know what that refuses`,
      );
}

function verdictOnType(input: DeclaredInput, checks: RequestChecks): Verdict {
  const { shape, typeNode } = input;
  if (shape === null || typeNode === null) {
    return ACCEPTS;
  }
  const converted =
    input.converter === undefined
      ? undefined
      : checks.pathConverters[input.converter];
  const origin = originOfType(typeNode);
  if (converted !== undefined) {
    return ANY_TEXT_TYPES.has(origin ?? "") ||
      converted.includes(origin ?? "") ||
      converted.includes(shape.type)
      ? ACCEPTS
      : REFUSES;
  }
  if (origin !== null && ANY_TEXT_TYPES.has(origin)) {
    return ACCEPTS;
  }
  if (
    origin !== null &&
    (NARROW_TYPES.has(origin) || checks.narrowTypes.includes(origin))
  ) {
    return REFUSES;
  }
  return verdictOnShape(shape, input);
}

/** Where a type comes from, `uuid.UUID`, read past `Optional` and `Annotated`. */
function originOfType(typeNode: PyNode): string | null {
  const target = annotationTarget(typeNode);
  return target === null ? null : originPath(target);
}

function verdictOnShape(shape: TypeShape, input: DeclaredInput): Verdict {
  if (shape.type === "text") {
    return ACCEPTS;
  }
  // Without a call saying where it comes from, a list is a body.
  if (shape.type === "array" && input.source !== null) {
    return verdictOnShape(shape.items, input);
  }
  if (shape.type === "union") {
    return mostLenient(
      shape.variants.map((variant) => verdictOnShape(variant, input)),
    );
  }
  if (shape.type === "ref") {
    return verdictOnModel(shape, input);
  }
  return shape.type === "unknown" ? unreadType(input) : REFUSES;
}

/** A union takes a value any of its members takes. */
function mostLenient(verdicts: readonly Verdict[]): Verdict {
  return (
    verdicts.find((verdict) => verdict.kind === "accepts") ??
    verdicts.find((verdict) => verdict.kind === "unread") ??
    REFUSES
  );
}

/** A model whose fields are each read from the query or the headers, `filters: Annotated[Filters, Query()]`. */
function verdictOnModel(
  shape: Extract<TypeShape, { type: "ref" }>,
  input: DeclaredInput,
): Verdict {
  const model = definitionOf(shape, input);
  if (model === null) {
    return unreadType(input);
  }
  // An enum's definition is the union of its values.
  if (model.type !== "record") {
    return verdictOnShape(model, input);
  }
  if (!isModel(shape, input)) {
    return unreadType(input);
  }
  const mayBeAbsent = (value: TypeShape): boolean =>
    value.type === "union" &&
    value.variants.some((variant) => variant.type === "undefined");
  const refused =
    model.requiredAnyOf !== undefined ||
    Object.values(model.properties).some(
      (value) =>
        !mayBeAbsent(value) || verdictOnShape(value, input).kind === "refuses",
    );
  return refused
    ? REFUSES
    : unread(input, "is a model whose fields may have checks suss didn't read");
}

function definitionOf(
  shape: Extract<TypeShape, { type: "ref" }>,
  input: DeclaredInput,
): TypeShape | null {
  return shape.def === undefined
    ? null
    : (input.ctx.definitions.get(shape.def) ?? null);
}

function isModel(shape: TypeShape | null, input: DeclaredInput): boolean {
  return (
    shape?.type === "ref" &&
    shape.def !== undefined &&
    input.ctx.modelDefinitions.has(shape.def)
  );
}

function unreadType(input: DeclaredInput): Verdict {
  return unread(input, "has a type suss couldn't read");
}

function unread(input: DeclaredInput, what: string): Verdict {
  return { kind: "unread", why: `The input \`${input.name}\` ${what}` };
}
