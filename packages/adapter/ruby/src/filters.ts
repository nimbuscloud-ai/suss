/**
 * The methods a controller runs around its actions.
 *
 * `before_action :require_login` tells the library to call a method
 * before the action, and the request ends there when that method
 * responds. `rescue_from SomeError, with: :not_found` gives a method it
 * calls when the action raised. Either can take a block in place of the
 * method, which then runs instead. Both are written in the class body or
 * in a class method it calls, inherited by subclasses, narrowed by
 * `only:` and `except:`, and removed again by `skip_before_action`. Each
 * filter method gets a unit of its own, and each action it covers records
 * a reference to that unit.
 */

import { absentReading, writtenReading } from "@suss/extractor";
import { literalOf } from "@suss/values";

import {
  methodFileOf,
  methodInAncestry,
  methodOwnerOf,
  methodPastUnreadAncestors,
} from "./ancestry.js";
import {
  children,
  field,
  LAMBDA_TYPE,
  NodeMap,
  NodeSet,
  rangeOf,
  receiverlessCallName,
  spanOf,
} from "./ast.js";
import { withOptionsAtTheEnd } from "./callArguments.js";
import { caughtClassesOf } from "./caughtBy.js";
import { filterCallsOf } from "./filterCalls.js";
import { conditionsAfterSkip, conditionsToRun } from "./filterConditions.js";
import {
  actionsGiven,
  actionsSkipped,
  afterSkip,
  coverageOf,
  EVERY_ACTION,
  inDoubt,
} from "./filterCoverage.js";
import { classesListedIn } from "./listedClasses.js";
import { withSlotSources } from "./provenance.js";
import {
  checkedByLibrary,
  responseBranches,
  withEffectsThatRun,
} from "./responseStatus.js";
import { nestingAt } from "./scope.js";

import type { Effect, WrapperReference } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  PlacedEffect,
  RawBranch,
  RawCodeStructure,
} from "@suss/extractor";
import type {
  Ancestry,
  BodyReading,
  MethodLookup,
  ReachedBody,
} from "./ancestry.js";
import type { Range } from "./ast.js";
import type { PassedArgument, PassedArguments } from "./callArguments.js";
import type { ClassMethodReading } from "./classMethods.js";
import type { FilterCall } from "./filterCalls.js";
import type { ConditionReading } from "./filterConditions.js";
import type { Actions, Coverage, Running, Skip } from "./filterCoverage.js";
import type { ListedClasses } from "./listedClasses.js";
import type { ControllerActions, RbControllerFilter } from "./pack.js";
import type { RbNode } from "./parser.js";
import type { InvocationSite } from "./paths/effects.js";
import type { HandlerClasses, RaisesRead } from "./raisedStatuses.js";
import type { RespondingHelper } from "./responseStatus.js";

/** One filter the ancestry declares, resolved to its method. */
export interface ControllerFilter extends Coverage {
  readonly filter: RbControllerFilter;
  /** The method's name, or for a handler written as a block, a label made up from the declaration. */
  readonly methodName: string;
  readonly nameKind: "binding" | "label";
  /** The `def` of the filter's method, or the block a handler is written as. */
  readonly method: RbNode;
  /** Absolute path of the file that `def` is written in. */
  readonly file: string;
  readonly enclosingQualifiedName: string;
  /** `Module.nesting` inside the class body the method is written in. */
  readonly nesting: readonly string[];
  readonly rescues: Rescues;
}

/** For a handler the library runs after a raise, the exception classes it is declared for. */
export type Rescues = ListedClasses;

const RESCUES_NOTHING: Rescues = { refs: [], someUnread: false };

/**
 * A filter whose method the run found nowhere, such as a gem's
 * `authenticate_user!`, or whose name it couldn't read. It still runs
 * around the actions it covers, so they record it, with no summary
 * behind it.
 */
export interface UnreadFilter extends Coverage {
  readonly filter: RbControllerFilter;
  /** The method's name, or the argument as written when the name wasn't read. */
  readonly methodName: string;
  /** Absolute path of the file the declaration is written in. */
  readonly declaredIn: string;
}

/** One filter in the chain the library runs, read or not. */
export type FilterLink =
  | { readonly read: ControllerFilter }
  | { readonly unread: UnreadFilter };

/** A filter declaration, before its method has been looked up. */
interface Declaration {
  readonly filter: RbControllerFilter;
  readonly given: GivenMethod;
  readonly coverage: Coverage;
  readonly rescues: Rescues;
  /** The class or method body the declaration is written in. */
  readonly declaredIn: ReachedBody;
}

/** What a filter call gives the library to run, with what the chain calls it. */
type GivenMethod =
  | { readonly type: "method"; readonly name: string }
  /** A block or a lambda in place of a method, under a label. */
  | { readonly type: "block"; readonly name: string; readonly block: RbNode }
  /** A check the library makes itself, under a label. */
  | { readonly type: "library"; readonly name: string; readonly call: RbNode }
  /** An argument whose value couldn't be read, as written. */
  | { readonly type: "unread"; readonly name: string };

/** Every filter a controller runs whose method the run read, in the order `controllerFilterChain` gives. */
export function controllerFilters(
  pattern: ControllerActions,
  ancestry: Ancestry,
  read: ClassMethodReading = {},
): ControllerFilter[] {
  return controllerFilterChain(pattern, ancestry, read).flatMap((link) =>
    "read" in link ? [link.read] : [],
  );
}

/** What reading a controller's filters needs besides its ancestry. */
export interface FilterChainReading extends ClassMethodReading {
  /** How a reason writes the path of a file. */
  readonly displayPath?: (file: string) => string;
}

/** The same, with what the conditions on a filter call are read with. */
type DeclarationReading = FilterChainReading & ConditionReading;

/**
 * Every filter a controller runs, in the order the library runs them:
 * as declared, ancestors first. The ones that run only after a raise
 * come last, in the order the library tries them, last declared first.
 */
export function controllerFilterChain(
  pattern: ControllerActions,
  ancestry: Ancestry,
  read: FilterChainReading = {},
): FilterLink[] {
  const forms = pattern.filters ?? [];
  if (forms.length === 0) {
    return [];
  }

  const declaring = new Map(forms.map((form) => [form.name, form]));
  const skipping = new Map(
    forms.flatMap((form) =>
      form.skippedBy === undefined ? [] : [[form.skippedBy, form] as const],
    ),
  );
  const labels = blockLabels();
  const reading: DeclarationReading = {
    ...read,
    facts: read.facts,
    ownActionName: pattern.ownActionName,
    methodNamed: (name) => {
      const found = filterMethod(ancestry, name, read);
      return found.type === "found" ? found.method : null;
    },
  };

  // Built the way the library builds it, in declaration order with
  // ancestors first. A method declared again moves to the end with its
  // new options, and a skip changes only what is in the chain so far.
  let declared: Declaration[] = [];
  const names = new Set([...declaring.keys(), ...skipping.keys()]);
  for (const call of filterCallsOf(ancestry, names, read)) {
    if ("unfollowed" in call) {
      const [written] = call.unfollowed.text.split("\n");
      const reason = `\`${written}\` may change this filter, and what it runs wasn't read`;
      declared = declared.map((one) => doubted(one, [EVERY_ACTION], reason));
      continue;
    }
    const form = declaring.get(call.name);
    if (form !== undefined) {
      const given = withArgumentsAs(form, call);
      for (const one of declarationsOf(given, form, reading, labels)) {
        declared = withDeclaration(declared, one, call);
      }
      continue;
    }
    const skipped = skipping.get(call.name);
    if (skipped !== undefined && call.runs !== "never") {
      const given = withArgumentsAs(skipped, call);
      declared = applySkip(declared, given, skipped, reading);
    }
  }

  const resolved = declared.map((declaration) =>
    linkFor(declaration, writtenAt(declaration, ancestry, read)),
  );

  return [
    ...resolved.filter((one) => !runsAfterARaise(one)),
    ...resolved.filter(runsAfterARaise).reverse(),
  ];
}

/** The call with its arguments as the library reads them. A call that lists its methods can end in a hash of options. */
function withArgumentsAs(
  form: RbControllerFilter,
  call: FilterCall,
): FilterCall {
  return form.methodFrom === "argument"
    ? { ...call, passed: withOptionsAtTheEnd(call.passed) }
    : call;
}

/**
 * The chain with one more declaration. A handler named in a second
 * `rescue_from` keeps its first registration where it was, since the
 * library tries each in turn, and so does a filter that is declared
 * again under a condition.
 */
function withDeclaration(
  declared: readonly Declaration[],
  declaration: Declaration,
  call: FilterCall,
): Declaration[] {
  if (call.runs === "never") {
    return [...declared];
  }
  if (call.runs === "maybe") {
    const reason = `this filter is declared ${call.where}`;
    return [...declared, doubted(declaration, [declaration.coverage], reason)];
  }
  const kept =
    declaration.filter.onThrow === true
      ? declared
      : declared.filter((one) => !sameFilter(one, declaration));
  return [...kept, declaration];
}

/** The declaration as the chain keeps it: with its code when the run found it, or as an unread filter. */
function linkFor(
  declaration: Declaration,
  written: WrittenAt | null,
): FilterLink {
  const { filter, coverage, rescues, given } = declaration;
  if (written === null) {
    return {
      unread: {
        filter,
        methodName: given.name,
        declaredIn: declaration.declaredIn.file,
        ...coverage,
      },
    };
  }
  return { read: { filter, ...written, ...coverage, rescues } };
}

/** The declaration a link was made from, whichever kind it is. */
export function filterOf(link: FilterLink): ControllerFilter | UnreadFilter {
  return "read" in link ? link.read : link.unread;
}

function runsAfterARaise(link: FilterLink): boolean {
  return filterOf(link).filter.onThrow === true;
}

type WrittenAt = Pick<
  ControllerFilter,
  | "methodName"
  | "nameKind"
  | "method"
  | "file"
  | "enclosingQualifiedName"
  | "nesting"
>;

/**
 * Where the code a filter runs is written: the method the declaration
 * gives, or its block, unless the block only calls a method the project
 * defines. Null when neither was read.
 */
function writtenAt(
  { given, declaredIn }: Declaration,
  ancestry: Ancestry,
  read: BodyReading,
): WrittenAt | null {
  const methodName = methodRunBy(given);
  const found =
    methodName === null ? null : filterMethod(ancestry, methodName, read);
  if (methodName !== null && found?.type === "found") {
    return {
      methodName,
      nameKind: "binding",
      method: found.method,
      file: methodFileOf(found),
      enclosingQualifiedName:
        methodOwnerOf(found) ?? found.block.info.qualifiedName,
      nesting:
        found.file !== undefined
          ? nestingAt(found.method)
          : found.block.info.bodyNesting,
    };
  }

  if (given.type !== "block" && given.type !== "library") {
    return null;
  }
  return {
    methodName: given.name,
    nameKind: "label",
    method: given.type === "block" ? given.block : given.call,
    file: declaredIn.file,
    enclosingQualifiedName: declaredIn.info.qualifiedName,
    nesting: declaredIn.info.bodyNesting,
  };
}

/** The method a filter call gives by name, or the one its block does nothing but call. */
function methodRunBy(given: GivenMethod): string | null {
  if (given.type === "block") {
    return blockHandlerName(given.block);
  }
  return given.type === "method" ? given.name : null;
}

/**
 * The method a filter runs. A controller that includes a library module
 * would otherwise lose every filter its ancestors define, since the
 * module comes before them in the lookup.
 */
function filterMethod(
  ancestry: Ancestry,
  name: string,
  read: BodyReading,
): MethodLookup {
  const found = methodInAncestry(ancestry, name, read);
  if (found.type === "unsettled" && found.cause === "unreadAncestor") {
    return methodPastUnreadAncestors(ancestry, name, read);
  }
  return found;
}

/**
 * The reference an action records, which points at the filter's own
 * unit. `caught` gives a handler's exception classes as the run read
 * them, and `running` how the filter runs for the action.
 */
export function filterReference(
  filter: ControllerFilter,
  displayPath: string,
  caught?: HandlerClasses,
  running: Running = {},
): WrapperReference {
  return {
    file: displayPath,
    name: filter.methodName,
    ...(filter.filter.onThrow === true ? { onThrow: true } : {}),
    ...(caught === undefined ? {} : caughtClassesOf(caught)),
    ...running,
  };
}

/**
 * The reference an action records for a filter the run did not read. It
 * goes by the method's name in the file that declares the filter, where
 * no summary has that name, which is how the checker knows the filter
 * was not read.
 */
export function unreadFilterReference(
  filter: UnreadFilter,
  displayPath: string,
  running: Running = {},
): WrapperReference {
  return {
    file: displayPath,
    name: filter.methodName,
    ...(filter.filter.onThrow === true ? { onThrow: true } : {}),
    ...running,
  };
}

/** What the filter method's body does, as `bodyOfMethod` reports it. */
export interface FilterBody {
  effects?: readonly InvocationSite[] | undefined;
  extraEffects?: readonly PlacedEffect<Effect>[] | undefined;
  provenance?: RawBranch["provenance"];
  bodyContent?: RawCodeStructure["bodyContent"];
}

/** What reading a filter's body needs besides the body. */
export interface FilterReading {
  facts?: Database | undefined;
  respondingHelper?: RespondingHelper;
  /** What the raises written in the filter raise. */
  raises?: RaisesRead;
  /** The branches for exceptions the filter's model calls raise. */
  raised?: readonly RawBranch[];
}

/**
 * The unit for one filter method. A path that responds ends the
 * request, a path that raises ends it with what the raise ends with, and
 * every other path hands it on as a `delegate` branch.
 */
export function filterUnit(
  filter: ControllerFilter,
  pattern: ControllerActions,
  displayPath: string,
  body: FilterBody,
  reading: FilterReading = {},
): RawCodeStructure {
  const range = rangeOf(filter.method);
  const branches = filterBranches(filter, pattern, body, reading);
  return {
    identity: {
      name: filter.methodName,
      nameKind: filter.nameKind,
      kind: "middleware",
      file: displayPath,
      range,
      span: spanOf(filter.method),
      exportName: filter.nameKind === "binding" ? filter.methodName : null,
      exportPath: [filter.enclosingQualifiedName, filter.methodName],
    },
    boundaryBinding: null,
    parameters: [],
    branches: withSlotSources(
      [...(branches ?? [handsOn(range, body)]), ...(reading.raised ?? [])],
      body.provenance,
    ),
    bodyContent: body.bodyContent ?? "absent",
    dependencyCalls: [],
    declaredContract: null,
  };
}

/** Whether the library runs a check of its own for this filter, so the project has no body for it. */
export function isLibraryCheck(filter: ControllerFilter): boolean {
  return filter.filter.methodFrom === "library";
}

function filterBranches(
  filter: ControllerFilter,
  pattern: ControllerActions,
  body: FilterBody,
  { facts, respondingHelper, raises }: FilterReading,
): RawBranch[] | null {
  const { method } = filter;
  if (isLibraryCheck(filter)) {
    const { name, rejectsWith } = filter.filter;
    const status =
      rejectsWith === undefined
        ? absentReading
        : writtenReading(rejectsWith, rangeOf(method));
    return checkedByLibrary(method, name, status, pattern);
  }
  return responseBranches(
    method,
    pattern,
    body.effects ?? [],
    body.extraEffects,
    {
      fallthrough: "handOn",
      facts,
      ...(respondingHelper === undefined ? {} : { respondingHelper }),
      ...(raises === undefined ? {} : { raises }),
    },
  );
}

/** The one branch of a filter whose body writes no response at all. */
function handsOn(range: Range, body: FilterBody): RawBranch {
  return withEffectsThatRun(
    {
      conditions: [],
      terminal: {
        kind: "delegate",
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
      effects: [],
      location: range,
      isDefault: true,
    },
    { effects: body.effects ?? [], extraEffects: body.extraEffects },
  );
}

/** One declaration for each method or block, since `before_action :a, :b` registers two. */
function declarationsOf(
  call: FilterCall,
  filter: RbControllerFilter,
  reading: DeclarationReading,
  labelFor: BlockLabels,
): Declaration[] {
  const { passed } = call;
  const { facts } = reading;
  const conditions = conditionsToRun(passed, filter, reading);
  const covered = coverageOf(
    actionsGiven(passed, filter, facts),
    conditions.tests,
  );
  const [unreadTest] = conditions.unread;
  const coverage =
    unreadTest === undefined
      ? covered
      : inDoubt(
          covered,
          [EVERY_ACTION],
          `suss couldn't read \`${unreadTest}\` at ${placeOf(call, reading)}, so this filter may not run`,
        );
  const rescues =
    filter.onThrow === true
      ? rescuedClasses(passed, call.block.info.bodyNesting, facts)
      : RESCUES_NOTHING;
  return methodsGiven(call, filter, labelFor).map((given) => ({
    filter,
    given,
    coverage,
    rescues,
    declaredIn: call.block,
  }));
}

/** What a filter call gives the library to run, in order. */
function methodsGiven(
  call: FilterCall,
  filter: RbControllerFilter,
  labelFor: BlockLabels,
): GivenMethod[] {
  const { positional, unreadList, keyword } = call.passed;
  if (filter.methodFrom === "library") {
    const name = labelFor(call.call, call);
    return [{ type: "library", name, call: call.call }];
  }
  if (filter.methodFrom === "withKeyword") {
    const handler = keyword.with;
    return handler === undefined
      ? blockPassed(call, labelFor)
      : methodGivenBy(handler, call, labelFor);
  }
  return [
    ...positional.flatMap((arg) => methodGivenBy(arg, call, labelFor)),
    ...(unreadList === null ? [] : [unread(unreadList.node)]),
    ...blockPassed(call, labelFor),
  ];
}

function unread(argument: RbNode): GivenMethod {
  return { type: "unread", name: argument.text };
}

/** The block written after the call, or the `&block` it passes on. */
function blockPassed(call: FilterCall, labelFor: BlockLabels): GivenMethod[] {
  const written = field(call.call, "block");
  if (written !== null) {
    return blockGiven(written, call, labelFor);
  }
  const { block } = call.passed;
  return block === null ? [] : [unread(block)];
}

function methodGivenBy(
  arg: PassedArgument,
  call: FilterCall,
  labelFor: BlockLabels,
): GivenMethod[] {
  if (arg.node.type === LAMBDA_TYPE) {
    const block = field(arg.node, "body");
    return block === null ? [] : blockGiven(block, call, labelFor);
  }
  const name = literalOf(arg.value());
  return [name === null ? unread(arg.node) : { type: "method", name }];
}

/** A block with nothing in it runs nothing, so it isn't a filter. */
function blockGiven(
  block: RbNode,
  call: FilterCall,
  labelFor: BlockLabels,
): GivenMethod[] {
  return blockStatements(block).length === 0
    ? []
    : [{ type: "block", name: labelFor(block, call), block }];
}

type BlockLabels = (code: RbNode, call: FilterCall) => string;

/**
 * Labels the filters that have no method: a block, or a check the
 * library makes. The label counts the ones declared the same way in the
 * class, `rescue_from#0` for the first, and stays the same when the
 * classes it rescues are renamed. In a class method the count is the
 * method's, so every controller that calls it gets the same label.
 */
function blockLabels(): BlockLabels {
  const known = new NodeMap<string>();
  const seen = new Map<string, number>();
  return (code, call) => {
    const earlier = known.get(code);
    if (earlier !== undefined) {
      return earlier;
    }
    const { file, info } = call.block;
    const form =
      call.within === null ? call.name : `${call.within}.${call.name}`;
    const key = [file, info.qualifiedName, form].join("\u0000");
    const ordinal = seen.get(key) ?? 0;
    seen.set(key, ordinal + 1);
    const label = `${form}#${ordinal}`;
    known.set(code, label);
    return label;
  };
}

/**
 * The classes a handler is declared for, each written as a constant, a
 * splat of a list of them, or, as Rails also accepts, a string with the
 * class's name.
 */
function rescuedClasses(
  passed: PassedArguments,
  nesting: readonly string[],
  facts: Database | undefined,
): Rescues {
  // Every element of a `*LIST` has the splat for its node.
  const nodes = new NodeSet(passed.positional.map((arg) => arg.node));
  if (passed.unreadList !== null) {
    nodes.add(passed.unreadList.node);
  }
  const listed = [...nodes];
  if (listed.length === 0) {
    return { refs: [], someUnread: true };
  }
  return classesListedIn(listed, nesting, facts, { acceptStrings: true });
}

function blockStatements(block: RbNode): RbNode[] {
  return children(field(block, "body")).filter(
    (child) => child.type !== "comment",
  );
}

/**
 * The method a filter's block hands on to, when the block is one call
 * with no receiver: `{ |e| render_denied e }`. When no method by that
 * name is found, or the block does more, the block itself is read as the
 * filter.
 */
function blockHandlerName(block: RbNode): string | null {
  const statements = blockStatements(block);
  const only = statements.length === 1 ? statements[0] : undefined;
  if (only === undefined) {
    return null;
  }
  const parameters = new Set(
    children(field(block, "parameters")).map((parameter) => parameter.text),
  );
  const called = receiverlessCallName(only);
  return only.type === "identifier" && parameters.has(only.text)
    ? null
    : called;
}

/**
 * Whether two declarations register the same method through the same call.
 * Rails keys a callback by its symbol, so a block that calls the method is
 * a callback of its own, and declaring it neither moves nor replaces one.
 */
function sameFilter(one: Declaration, other: Declaration): boolean {
  return (
    one.given.type === "method" &&
    other.given.type === "method" &&
    one.filter.name === other.filter.name &&
    one.given.name === other.given.name
  );
}

/** Where a call is written, for a reason that points at it. */
function placeOf(
  { call, block }: FilterCall,
  { displayPath }: FilterChainReading,
): string {
  const file = displayPath === undefined ? block.file : displayPath(block.file);
  return `${file}:${call.startPosition.row + 1}`;
}

/** What is left once a skip has run. It finds the filters by the symbol they were declared with. */
function applySkip(
  declared: readonly Declaration[],
  call: FilterCall,
  filter: RbControllerFilter,
  reading: DeclarationReading,
): Declaration[] {
  const { passed } = call;
  const names = passed.positional.map((arg) => literalOf(arg.value()));
  const conditions = conditionsAfterSkip(passed, filter, reading);
  const unreadReason = `a \`${call.name}\` whose arguments weren't read may take this filter off`;
  const skip: Skip = {
    given: actionsGiven(passed, filter, reading.facts),
    conditions,
    unreadReason,
  };
  const everyNameRead = !names.includes(null) && passed.unreadList === null;

  return declared.flatMap((one) => {
    if (one.filter !== filter || one.given.type !== "method") {
      return [one];
    }
    const named = names.includes(one.given.name);
    if (!named && everyNameRead) {
      return [one];
    }
    if (!named || passed.unreadKeywords !== null) {
      return [doubted(one, actionsSkipped(skip), unreadReason)];
    }
    if (call.runs === "maybe") {
      const reason = `a \`${call.name}\` written ${call.where} may take this filter off`;
      return [doubted(one, actionsSkipped(skip), reason)];
    }
    const coverage = afterSkip(one.coverage, skip);
    if (coverage === null) {
      return [];
    }
    const [unreadTest] = conditions.unread;
    const left = { ...one, coverage };
    return unreadTest === undefined
      ? [left]
      : [
          doubted(
            left,
            [EVERY_ACTION],
            `suss couldn't read \`${unreadTest}\` at ${placeOf(call, reading)}, so a \`${call.name}\` may take this filter off`,
          ),
        ];
  });
}

function doubted(
  declaration: Declaration,
  actions: readonly Actions[],
  reason: string,
): Declaration {
  const coverage = inDoubt(declaration.coverage, actions, reason);
  return { ...declaration, coverage };
}
