/**
 * invocationEffects.ts: capture every call in a unit's body as an
 * `invocation` RawEffect, wherever the call is written: a statement of
 * its own, an argument, an element of a literal, an arm of a ternary,
 * the receiver of a method chain. Which calls a summary keeps is
 * decided in assembly by node identity, so no position needs a rule of
 * its own here.
 *
 * The walk descends into nested arrows and function expressions, since
 * their calls are behavior of the enclosing unit, and stops at named
 * nested declarations, pack-declared sub-unit boundaries and
 * decorators. The README beside this file says how the effects are
 * ordered and what `async` means.
 */

import {
  type CallExpression,
  type NewExpression,
  Node,
  type PropertyAccessExpression,
  type SourceFile,
  SyntaxKind,
  type TaggedTemplateExpression,
  ts,
  VariableDeclarationKind,
} from "ts-morph";

import {
  numberRepeatedCallSites,
  rawConditionToPredicate,
  readFromConstant,
  recordPackFailure,
} from "@suss/extractor";

import { packOfRecognizer } from "../bodyWalks.js";
import { symbolOf } from "../checkerMemo.js";
import {
  collectAncestorConditionInfosBelow,
  conditionInfoToRawCondition,
  type FunctionRoot,
} from "../conditions.js";
import { declaredByPackage } from "../facts/generatedModules.js";
import { loadsBehind } from "../facts/moduleLoads.js";
import { endLineOf, lineRangeOf, startLineOf } from "../lines.js";
import { resolveAliasedSymbol } from "../moduleExports.js";
import {
  callsInUnitBody,
  type DescentBarriers,
  forEachInUnitBodyOfKinds,
  forEachInUnitBodyWhere,
  invokesFunctionInPlace,
  isDescentStop,
  isModuleScopeStop,
  NO_BARRIERS,
  withDescentStops,
} from "../walk/descent.js";
import { bodyRunBefore } from "../walk/loopBody.js";
import { writesUndefined } from "../walk/undefinedValue.js";
import { climbSyntax, peelSyntax } from "../walk/unwrap.js";
import { nodeOfValue, type WalkArguments, walkArguments } from "./callOps.js";
import { type HandlersIn, handlersIn } from "./caughtBy.js";
import { ReadSites, readOpsAt } from "./factSource.js";
import {
  constructionCallee,
  constructorCalledAt,
  defaultsRunBy,
} from "./functionBehind.js";
import { opsOverFacts } from "./opsOverFacts.js";
import { recordFilesThatCouldDeclare } from "./typeOrigins.js";

import type { Effect } from "@suss/behavioral-ir";
import type {
  AccessRecognizer,
  CallOps,
  EffectArg,
  EffectSite,
  InvocationRecognizer,
  LineRange,
  RawCondition,
  RawEffect,
  ReadOps,
  StatedSlot,
} from "@suss/extractor";
import type { GeneratedModules } from "../facts/generatedModules.js";
import type { ResolutionStore } from "../facts/store.js";

export interface InvocationEffectLocation {
  effect: RawEffect;
  /**
   * The call this came from, so the assembly pass can tell a call
   * apart from a terminal. A terminal built from a call,
   * `res.json(body)`, is that same node; a call whose result the
   * terminal describes, `return toView(row)`, is a different one.
   */
  node: CallExpression | NewExpression;
  /**
   * Start line of the statement enclosing the call. Used by the
   * assembly pass to assign effects to the right branch.
   */
  line: number;
  /**
   * For a call in a `finally` body, the first line of the try it cleans
   * up after. It runs on every path through that try, including the
   * ones that left before reaching it.
   */
  cleansUpFrom: number | undefined;
}

/**
 * Pre-typed `Effect` emitted by an `InvocationRecognizer`. The
 * `line` field mirrors `InvocationEffectLocation.line` so the
 * assembly pass can attribute it to the same branch as the
 * generic invocation effect that came from the same call site.
 */
export interface RecognizedEffectLocation {
  effect: Effect;
  line: number;
  /**
   * What has to be true before the call runs, in the form a branch
   * records its conditions, so the assembly pass can compare the two
   * without going back to the AST.
   */
  preconditions: RawCondition[];
  /** For a call in a `finally` body. See `InvocationEffectLocation`. */
  cleansUpFrom: number | undefined;
  /** The value the call states for each column the effect has, when known. */
  slots?: SlotValue[];
}

/** A column a recognized effect writes or picks rows by, and its value. */
export interface SlotValue {
  slot: StatedSlot["slot"];
  name: string;
  value: Node;
}

/**
 * What a recognizer says about each effect it built at one call, kept
 * until the dispatch loop knows which effects the recognizer returned.
 */
class SlotsStated {
  private readonly byEffect = new Map<Effect, SlotValue[]>();

  readonly listen = (effect: Effect, slots: readonly StatedSlot[]): void => {
    const already = this.byEffect.get(effect) ?? [];
    for (const one of slots) {
      const value = nodeOfValue(one.value);
      if (value !== null) {
        already.push({ slot: one.slot, name: one.name, value });
      }
    }
    this.byEffect.set(effect, already);
  };

  /** The slots stated for an effect, ready to spread onto its location. */
  of(effect: Effect): { slots?: SlotValue[] } {
    const slots = this.byEffect.get(effect) ?? [];
    return slots.length === 0 ? {} : { slots };
  }
}

/**
 * What a context passes on to the ops. A pack's test hands its own
 * listener here and hears the slots its recognizer states.
 */
type SlotsListener = Pick<SlotsStated, "listen">;

/**
 * Context handed to TypeScript-adapter access recognizers: sister
 * to TsInvocationRecognizerContext but for property-access nodes.
 * No `extractArgs` since property accesses don't take arguments.
 */
export interface TsAccessRecognizerContext {
  /** The property-access expression itself. */
  access: Node;
  /** Source file the access lives in. */
  sourceFile: SourceFile;
  /**
   * One-hop lookup from a written name to the value it was bound to,
   * from the run's facts (#300). Gives null when the run has no store,
   * and the recognizer's own pattern match runs on the raw node.
   */
  resolveWrittenValue: (value: Node) => Node | null;
  /**
   * The run's store, for a recognizer reading a value through the
   * adapter's shared resolvers rather than one hop at a time.
   * Undefined when the run has no store.
   */
  resolution?: ResolutionStore;
  /**
   * What a declared pack asks about this node, when the node is a call
   * or a tagged template. This walk visits property accesses as well,
   * and there is no call there to ask about, so a declared call chain
   * matches nothing at one.
   */
  ops?: CallOps;
  /**
   * What a declared read chain asks about this node as a read site.
   * Undefined when the run has no store, since the read ops are the facts'.
   */
  read?: ReadOps | undefined;
}

/**
 * Context handed to TypeScript-adapter recognizers. Recognizers in
 * `@suss/framework-prisma` (and other packs) receive this and use
 * the type-checker / source-file primitives to decide whether the
 * call site matches their semantics. `extractArgs` reuses the same
 * `EffectArg` builder the adapter uses for `invocation` effects, so
 * recognizers don't have to re-implement literal/object/identifier
 * shape extraction.
 */
export interface TsInvocationRecognizerContext {
  /** The call expression itself (also passed as the first arg). */
  call: CallExpression;
  /** Source file the call lives in. Useful for import resolution. */
  sourceFile: SourceFile;
  /**
   * Convert the call's arguments to `EffectArg[]` using the same
   * literal / object / identifier extraction the adapter applies to
   * `invocation` effects. Recognizers call this when they want
   * field-level shape (e.g. Prisma's `select: { id: true }`).
   */
  extractArgs(): EffectArg[];
  /**
   * Whether `identifier` was introduced by an import of
   * `expectedModule`. Recognizers use this to tell a library's export
   * apart from a local class that happens to share its name.
   *
   * Named, default, and namespace imports all match. So does an import
   * through a project-local barrel that re-exports the module: the
   * aliased symbol is still in the package that declared it.
   */
  isImportedFrom(identifier: Node, expectedModule: string): boolean;
  /**
   * The expression `value` is written as, followed through const
   * bindings, imports, and re-export barrels. A recognizer asks this
   * before claiming the source does not name something:
   *
   *   const url = "https://sqs/.../orders";
   *   client.send(new SendMessageCommand({ QueueUrl: url }));
   *
   * Resolving `url` gives back the string literal, and the recognizer's
   * own pattern match runs on that. Null when the value has no written
   * form (a parameter, a call result), which is exactly when null on the
   * binding is correct.
   */
  resolveWrittenValue(value: Node): Node | null;
  /**
   * The run's store, for a recognizer reading a value through the
   * adapter's shared resolvers rather than one hop at a time.
   * Undefined when the run has no store.
   */
  resolution?: ResolutionStore;
  /**
   * What a declared pack asks about this call, in the vocabulary
   * `@suss/extractor` defines. A pack written as a chain of data links
   * reads only this; the members above are what a pack written as code
   * reaches for.
   */
  ops: CallOps;
}

/**
 * Everything a recognizer may ask about one call site.
 *
 * A pack's tests build it here too, so a pack that passes them has run
 * against the context extraction gives it.
 */
export function invocationContextFor(
  call: CallExpression,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
  walk?: WalkArguments,
  stated?: SlotsListener,
): TsInvocationRecognizerContext {
  const resolveWrittenValue = writtenValueResolver(resolution);
  // Built on the first read rather than up front: most calls reach no
  // declared pack, and following a receiver costs more than the walk.
  let ops: CallOps | null = null;
  return {
    call,
    sourceFile: call.getSourceFile(),
    extractArgs: () => extractArgs(call),
    isImportedFrom: (identifier, expectedModule) =>
      isImportedFrom(identifier, expectedModule, originatesFrom),
    resolveWrittenValue,
    ...(resolution === undefined ? {} : { resolution }),
    get ops(): CallOps {
      ops ??= opsOverFacts(call, {
        resolve: resolveWrittenValue,
        resolution,
        originatesFrom,
        anchorCallsOf,
        walk,
        statesSlots: stated?.listen,
      });
      return ops;
    },
  };
}

const NO_WRITTEN_VALUE = (): null => null;

/**
 * One resolver per store, since a context is built for every node the
 * walk visits and they all ask the same store.
 */
const writtenValueResolvers = new WeakMap<
  ResolutionStore,
  (value: Node) => Node | null
>();

/**
 * A context built without a store gives null, and the recognizer's own
 * pattern match runs on the raw node.
 */
function writtenValueResolver(
  resolution: ResolutionStore | undefined,
): (value: Node) => Node | null {
  if (resolution === undefined) {
    return NO_WRITTEN_VALUE;
  }
  let resolve = writtenValueResolvers.get(resolution);
  if (resolve === undefined) {
    resolve = (value) => resolution.resolveWrittenValue(value);
    writtenValueResolvers.set(resolution, resolve);
  }
  return resolve;
}

/**
 * Whether a value's chain reaches the module, asked of the store. The
 * adapter binds it; a context built bare falls back to the checker's
 * alias resolution.
 */
export type OriginatesFrom = (value: Node, module: string) => boolean;

/** The calls behind a value that a caller's own check accepts, from the store. */
export type AnchorCallsOf = (
  value: Node,
  matches: (call: Node) => boolean,
) => Node[];

export function isImportedFrom(
  identifier: Node,
  expectedModule: string,
  originatesFrom?: OriginatesFrom,
): boolean {
  if (!Node.isIdentifier(identifier)) {
    return false;
  }
  const symbol = symbolOf(identifier);
  if (symbol === undefined) {
    return false;
  }

  for (const decl of symbol.getDeclarations()) {
    if (importSpecifierMatches(decl, expectedModule)) {
      return true;
    }
  }

  if (originatesFrom !== undefined) {
    return originatesFrom(identifier, expectedModule);
  }

  const aliased = resolveAliasedSymbol(symbol) ?? symbol;
  return aliased
    .getDeclarations()
    .some((decl) =>
      declaredByPackage(decl.getSourceFile().getFilePath(), expectedModule),
    );
}

/**
 * Whether `expectedModule` declares the method a call goes to. A pack
 * asks this when the receiver came from somewhere the source does not
 * spell out: `const redis = await this.getClient()` says nothing about
 * ioredis, and the type of `redis.get` says everything.
 *
 * A client cached on an untyped global, `global.x || new Redis()`,
 * types as `any`, so the method has no symbol. With `resolve` supplied,
 * what the receiver was written as still says which library: the value
 * comes down to a construction or a factory call of something imported
 * from it. A method declared in a copy of the module that the module's
 * generator wrote into the project counts as declared by the module.
 */
export function methodDeclaredIn(
  callee: Node,
  expectedModule: string,
  resolve?: (value: Node) => Node | null,
  originatesFrom?: OriginatesFrom,
  generated?: GeneratedModules,
): boolean {
  if (!Node.isPropertyAccessExpression(callee)) {
    return false;
  }
  const declarations = symbolOf(callee.getNameNode())?.getDeclarations();
  if (
    declarations?.some((declaration) =>
      declaredByPackage(
        declaration.getSourceFile().getFilePath(),
        expectedModule,
        generated,
      ),
    )
  ) {
    return true;
  }
  if (resolve === undefined) {
    return false;
  }
  const written = resolve(callee.getExpression());
  const made = maker(written);
  return (
    made !== null &&
    isImportedFrom(rootIdentifier(made), expectedModule, originatesFrom)
  );
}

/** The callee of a construction or call, which says which library it is. */
function maker(written: Node | null): Node | null {
  if (written === null) {
    return null;
  }
  if (Node.isNewExpression(written) || Node.isCallExpression(written)) {
    return written.getExpression();
  }
  return null;
}

/** `AWS.S3` and `S3` both come down to the identifier that was imported. */
function rootIdentifier(expression: Node): Node {
  let root = expression;
  while (Node.isPropertyAccessExpression(root)) {
    root = root.getExpression();
  }
  return root;
}

/** Whether a declaration's name is loaded from `expectedModule`. */
function importSpecifierMatches(decl: Node, expectedModule: string): boolean {
  return loadsBehind(decl).some(
    ({ load }) => load.specifier === expectedModule,
  );
}

export function extractInvocationEffects(
  func: FunctionRoot,
  barriers: DescentBarriers = NO_BARRIERS,
): InvocationEffectLocation[] {
  return invocationsUnder(
    func,
    (node) => isDescentStop(node, func, barriers) || Node.isDecorator(node),
  );
}

/**
 * The same capture over a module's own top-level statements, for the
 * calls a file makes while it loads rather than while a unit in it
 * runs. A job with no handler does all of its work through these.
 */
export function extractInvocationEffectsAtModuleScope(
  sourceFile: SourceFile,
): InvocationEffectLocation[] {
  return invocationsUnder(sourceFile, isModuleScopeStop).filter(
    (call) => !invokesFunctionInPlace(call.node),
  );
}

const ACCESSES_CONSTRUCTIONS_AND_STOPS = withDescentStops(
  SyntaxKind.PropertyAccessExpression,
  SyntaxKind.CallExpression,
  SyntaxKind.TaggedTemplateExpression,
  SyntaxKind.NewExpression,
);

const INVOCATIONS_AND_STOPS = withDescentStops(
  SyntaxKind.CallExpression,
  SyntaxKind.NewExpression,
);

const ACCESSES_AND_STOPS = withDescentStops(
  SyntaxKind.PropertyAccessExpression,
  SyntaxKind.CallExpression,
  SyntaxKind.TaggedTemplateExpression,
);

function invocationsUnder(
  root: Node,
  isStop: (node: Node) => boolean,
): InvocationEffectLocation[] {
  const calls: Array<CallExpression | NewExpression> = [];

  forEachInUnitBodyOfKinds(root, INVOCATIONS_AND_STOPS, (node) => {
    if (isStop(node)) {
      return true;
    }
    if (Node.isCallExpression(node) || runsProjectConstructor(node)) {
      calls.push(node);
    }
    return false;
  });

  // A call finishes after everything written inside it, so ordering by
  // end puts a call in argument position before the call it feeds.
  calls.sort((a, b) => a.getEnd() - b.getEnd());
  const handlers = handlersIn(root);
  return calls.map((call) => invocationAt(call, root, handlers));
}

/**
 * Whether this is a `new` that runs a constructor the project wrote. A
 * dependency's class, as `new Map()` or an SDK client, runs nothing the
 * walk can follow, and recording each one would add an effect per
 * `new Error()` that says nothing a reader can act on.
 */
function runsProjectConstructor(node: Node): node is NewExpression {
  return Node.isNewExpression(node) && constructorCalledAt(node) !== null;
}

/** The callee an invocation records: the call's own expression, or `new Client` for a constructor. */
export function invokedCallee(call: CallExpression | NewExpression): string {
  return Node.isNewExpression(call)
    ? constructionCallee(call)
    : call.getExpression().getText();
}

function invocationAt(
  call: CallExpression | NewExpression,
  func: Node,
  handlers: HandlersIn,
): InvocationEffectLocation {
  // Several readers look this callee up on their own, and any of them can
  // read the call differently once something declares it.
  recordFilesThatCouldDeclare(call.getExpression());
  const preconditions = collectPreconditions(call, func);
  const caughtBy = handlers.around(call);
  return {
    effect: {
      type: "invocation",
      callee: invokedCallee(call),
      args: extractArgs(call),
      async: isAwaited(call),
      ...(preconditions.length > 0 ? { preconditions } : {}),
      ...(caughtBy.length > 0 ? { caughtBy } : {}),
      location: lineRangeOf(call),
    },
    node: call,
    line: enclosingStatementLine(call, func),
    cleansUpFrom: cleanupStartLine(call, func),
  };
}

/** Whether the caller waits on the result: `await f()`, through any wrapper. */
function isAwaited(call: CallExpression | NewExpression): boolean {
  const consumer = climbSyntax(call).getParent();
  return consumer !== undefined && Node.isAwaitExpression(consumer);
}

/**
 * A recognizer that throws makes nothing of this node and the walk goes
 * on. The throw is printed with the place, and when the run knows the
 * recognizer's pack it goes on that pack's tally too, so pack health
 * does not mistake the pack for one that found nothing.
 */
function reportRecognizerThrow(
  recognizer: object,
  kind: string,
  at: { file: string; line: number; error: unknown },
): void {
  const owner = packOfRecognizer(recognizer);
  if (owner !== undefined) {
    process.stderr.write(
      recordPackFailure(owner.tally, {
        pack: owner.pack,
        hook: owner.hook,
        ...at,
      }),
    );
    return;
  }
  const message =
    at.error instanceof Error ? at.error.message : String(at.error);
  process.stderr.write(
    `[suss] ${kind} threw at ${at.file}:${at.line}: ${message}\n`,
  );
}

/**
 * Walk the function body for `InvocationRecognizer` dispatch only.
 * Visits every `CallExpression` in the body under the same descent
 * rule as `extractInvocationEffects`, so a recognizer fires inside a
 * Promise executor or `.then` callback as if the call were inline.
 *
 * Kept apart from the invocation walk because what it hands back is
 * different: a recognized effect is additive to the invocation effect
 * from the same call and skips assembly's terminal dedup, so it
 * records its own line and preconditions rather than a node.
 */
export function runInvocationRecognizers(
  func: FunctionRoot,
  recognizers: InvocationRecognizer[],
  barriers: DescentBarriers = NO_BARRIERS,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
): RecognizedEffectLocation[] {
  if (recognizers.length === 0) {
    return [];
  }
  const sites: RecognizedEffectLocation[][] = [];
  const sourceFile = func.getSourceFile();

  const calls = callsInUnitBody(func, barriers);
  const walk = walkArguments(calls, resolution);

  for (const node of calls) {
    const stated = resolution === undefined ? undefined : new SlotsStated();
    const ctx = invocationContextFor(
      node,
      resolution,
      originatesFrom,
      anchorCallsOf,
      walk,
      stated,
    );
    const line = enclosingStatementLine(node, func);
    const preconditions = collectPreconditions(node, func);
    const cleansUpFrom = cleanupStartLine(node, func);
    const site: RecognizedEffectLocation[] = [];
    for (const recognizer of recognizers) {
      let emitted: Effect[] | null = null;
      try {
        emitted = recognizer(node, ctx);
      } catch (err) {
        reportRecognizerThrow(recognizer, "invocationRecognizer", {
          file: sourceFile.getFilePath(),
          line,
          error: err,
        });
        emitted = null;
      }
      if (emitted === null || emitted.length === 0) {
        continue;
      }
      for (const eff of emitted) {
        site.push({
          effect: placedAt(withPreconditions(eff, preconditions), node),
          line,
          preconditions,
          cleansUpFrom,
          ...stated?.of(eff),
        });
      }
    }
    sites.push(site);
  }

  return numberRepeatedCallSites(sites).flat();
}

/**
 * Walk the function body for property-access recognizer dispatch.
 * Visits every PropertyAccessExpression in the body, descending through
 * nested function expressions / arrows the same way
 * `runInvocationRecognizers` does.
 *
 * Same scope contract: recognizers fire on every PropertyAccess in
 * the body, regardless of whether it's read as an arg, assigned to
 * a const, or evaluated for its side effect. Pack authors handle
 * dedup if they care about position.
 */
export function runAccessRecognizers(
  func: FunctionRoot,
  recognizers: AccessRecognizer[],
  barriers: DescentBarriers = NO_BARRIERS,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
): RecognizedEffectLocation[] {
  return dispatchAccessRecognizers(
    func,
    recognizers,
    (node) => isDescentStop(node, func, barriers),
    resolution,
    originatesFrom,
    anchorCallsOf,
  );
}

/**
 * The same dispatch over a module's own top-level statements, for
 * reads that happen when the module loads rather than when any unit
 * runs. `isModuleScopeStop` keeps the walk out of every function and
 * class, so nothing another pass summarizes is counted twice.
 */
export function runAccessRecognizersAtModuleScope(
  sourceFile: SourceFile,
  recognizers: AccessRecognizer[],
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
): RecognizedEffectLocation[] {
  return dispatchAccessRecognizers(
    sourceFile,
    recognizers,
    isModuleScopeStop,
    resolution,
    originatesFrom,
    anchorCallsOf,
  );
}

/** The nodes this walk stops at, which is every shape a pack can guard. */
export type Accessed =
  | PropertyAccessExpression
  | CallExpression
  | TaggedTemplateExpression;

/**
 * What one node is handed. The ops are built on the first read rather
 * than up front, the way the invocation walk builds them: most nodes
 * reach no declared pack, and a pack written as code never asks.
 *
 * A pack's tests build it here too, so a pack that passes them has run
 * against the context extraction gives it.
 */
export function accessContextFor(
  node: Accessed,
  sourceFile: SourceFile,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
  walk?: WalkArguments,
  stated?: SlotsListener,
  sites?: ReadSites,
): TsAccessRecognizerContext {
  const resolveWrittenValue = writtenValueResolver(resolution);
  const given = {
    access: node,
    sourceFile,
    resolveWrittenValue,
    ...(resolution === undefined ? {} : { resolution }),
  };
  let read: ReadOps | undefined;
  const readHere = (): ReadOps | undefined => {
    if (resolution !== undefined) {
      read ??=
        sites === undefined
          ? readOpsAt(node, resolution, originatesFrom)
          : sites.at(node);
    }
    return read;
  };
  if (Node.isPropertyAccessExpression(node)) {
    return {
      ...given,
      get read(): ReadOps | undefined {
        return readHere();
      },
    };
  }
  let ops: CallOps | undefined;
  return {
    ...given,
    get read(): ReadOps | undefined {
      return readHere();
    },
    get ops(): CallOps {
      ops ??= opsOverFacts(node, {
        resolve: resolveWrittenValue,
        resolution,
        originatesFrom,
        anchorCallsOf,
        walk,
        statesSlots: stated?.listen,
      });
      return ops;
    },
  };
}

function dispatchAccessRecognizers(
  root: Node,
  recognizers: AccessRecognizer[],
  isStop: (node: Node) => boolean,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
): RecognizedEffectLocation[] {
  if (recognizers.length === 0) {
    return [];
  }
  const out: RecognizedEffectLocation[] = [];
  const sourceFile = root.getSourceFile();
  // A helper call and the bracket read behind it resolve to the same
  // effect at the same line; stating it twice adds nothing.
  const seenEffects = new Set<string>();

  const visited = accessedIn(root, isStop);
  const walk = walkArguments(
    visited.flatMap(({ node }) =>
      Node.isPropertyAccessExpression(node) ? [] : [node],
    ),
    resolution,
  );
  const sites =
    resolution === undefined
      ? undefined
      : new ReadSites(resolution, originatesFrom);

  for (const { node, at } of visited) {
    const stated = resolution === undefined ? undefined : new SlotsStated();
    const ctx = accessContextFor(
      node,
      node.getSourceFile(),
      resolution,
      originatesFrom,
      anchorCallsOf,
      walk,
      stated,
      sites,
    );
    const line = enclosingStatementLine(at, root);
    const preconditions = collectPreconditions(at, root);
    const cleansUpFrom = cleanupStartLine(at, root);
    for (const recognizer of recognizers) {
      let emitted: Effect[] | null = null;
      try {
        emitted = recognizer(node, ctx);
      } catch (err) {
        reportRecognizerThrow(recognizer, "accessRecognizer", {
          file: sourceFile.getFilePath(),
          line,
          error: err,
        });
        emitted = null;
      }
      if (emitted === null || emitted.length === 0) {
        continue;
      }
      for (const eff of emitted) {
        const effect = withPreconditions(eff, preconditions);
        const key = `${line}:${JSON.stringify(effect)}`;
        if (seenEffects.has(key)) {
          continue;
        }
        seenEffects.add(key);
        out.push({
          effect: placedAt(effect, at),
          line,
          preconditions,
          cleansUpFrom,
          ...stated?.of(eff),
        });
      }
    }
  }

  return out;
}

/** A node a recognizer is handed, and the node in the unit's body it happens at. */
interface AccessSite {
  node: Accessed;
  at: Node;
}

/**
 * Every node in the unit's body a recognizer is handed. A parameter
 * default runs at the call that leaves its argument out, so the unit's
 * own defaults are left to its callers, and the defaults each call here
 * runs are visited as happening at that call.
 */
function accessedIn(root: Node, isStop: (node: Node) => boolean): AccessSite[] {
  const sites: AccessSite[] = [];
  const calls: Array<CallExpression | NewExpression> = [];
  const own = root.compilerNode;
  const accepts = (raw: ts.Node): boolean =>
    ACCESSES_CONSTRUCTIONS_AND_STOPS.has(raw.kind) ||
    (ts.isParameter(raw.parent) &&
      raw.parent.initializer === raw &&
      raw.parent.parent === own);
  forEachInUnitBodyWhere(root, accepts, (node) => {
    if (isStop(node) || isOwnParameterDefault(node, root)) {
      return true;
    }
    if (isAccessed(node)) {
      sites.push({ node, at: node });
    }
    if (Node.isCallExpression(node) || Node.isNewExpression(node)) {
      calls.push(node);
    }
    return false;
  });
  for (const call of calls) {
    for (const initializer of defaultsRunBy(call)) {
      forEachInUnitBodyOfKinds(initializer, ACCESSES_AND_STOPS, (node) => {
        if (isStop(node)) {
          return true;
        }
        if (isAccessed(node)) {
          sites.push({ node, at: call });
        }
        return false;
      });
      if (isAccessed(initializer)) {
        sites.push({ node: initializer, at: call });
      }
    }
  }
  return sites;
}

/**
 * Calls and tagged templates as well as property reads: `requireEnv("X")`
 * has no property access (#326), and a library can take its whole
 * argument as one template, as `prisma.$queryRaw` and `gql` do.
 */
function isAccessed(node: Node): node is Accessed {
  return (
    Node.isPropertyAccessExpression(node) ||
    Node.isCallExpression(node) ||
    Node.isTaggedTemplateExpression(node)
  );
}

/** Whether this is the default of one of the unit's own parameters. */
function isOwnParameterDefault(node: Node, root: Node): boolean {
  const parameter = node.getParent();
  return (
    parameter !== undefined &&
    Node.isParameterDeclaration(parameter) &&
    parameter.getInitializer() === node &&
    parameter.getParent() === root
  );
}

/**
 * Extract structured arguments from a CallExpression. Captures
 * literal values (strings, numbers, booleans), object literals
 * whose fields resolve to literals, and array literals whose
 * elements resolve to literals. Anything not a literal becomes
 * `null` in the positional slot: the caller retains the argument
 * count but the value is opaque.
 *
 * Depth is bounded to prevent runaway on pathological source, but
 * set high enough that realistic patterns (stage metadata, nested
 * event payloads, error objects with contexts) survive intact.
 */
const MAX_ARG_DEPTH = 8;

function extractArgs(call: CallExpression | NewExpression): EffectArg[] {
  return call.getArguments().map((arg) => extractArg(arg, MAX_ARG_DEPTH));
}

/**
 * One value in the form an effect records an argument, for ops handed
 * to a declared pack. The same reading a call's own arguments get, so
 * a body a pack asks for pairs the way an inline argument would.
 */
export function effectArgOf(node: Node): EffectArg {
  return extractArg(node, MAX_ARG_DEPTH);
}

function extractArg(node: Node, depth: number): EffectArg {
  // Unwrap type-cast wrappers: `value as Type`, `<Type>value`,
  // `value satisfies Type`, and the non-null assertion `value!`.
  // These are TS-only annotations that don't affect runtime shape;
  // recursing into the inner expression preserves field/argument
  // capture through `as any` casts in test code and in real-world
  // patterns (e.g. ts-rest body shapes coerced via `as`).
  {
    const bare = peelSyntax(node);
    if (bare !== node) {
      return extractArg(bare, depth);
    }
  }
  if (
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node)
  ) {
    return { kind: "string", value: node.getLiteralValue() };
  }
  if (Node.isNumericLiteral(node)) {
    return { kind: "number", value: node.getLiteralValue() };
  }
  if (Node.isTrueLiteral(node)) {
    return { kind: "boolean", value: true };
  }
  if (Node.isFalseLiteral(node)) {
    return { kind: "boolean", value: false };
  }
  if (Node.isNullLiteral(node)) {
    return { kind: "null" };
  }
  if (writesUndefined(node)) {
    return { kind: "undefined" };
  }
  // Template literals with substitutions (`Error: ${x}`): preserve
  // source text so the composition is visible even when runtime
  // value isn't resolvable. Simple template literals without
  // substitutions already match Node.isNoSubstitutionTemplateLiteral
  // above and flow through as `{ kind: "string" }`.
  if (Node.isTemplateExpression(node)) {
    return { kind: "template", sourceText: node.getText() };
  }
  // Identifier and access-chain references. Property/element access
  // chains (`user.profile.email`, `process.env.QUEUE_URL`, `config["host"]`)
  // are captured with their full source text as the identifier name.
  // Bare identifiers get an extra hop of resolution: if the identifier
  // is bound at module level to a simple initializer (literal, property
  // access, template, nested call), inline that initializer's EffectArg
  // form instead of the identifier name. That collapses the closure-
  // over-constants indirection: `const QUEUE_URL = process.env.QUEUE_URL;
  // send(QUEUE_URL)` reads the same as `send(process.env.QUEUE_URL)` at
  // the call site.
  if (Node.isIdentifier(node)) {
    const inlined = inlineModuleBinding(node, depth);
    if (inlined !== null) {
      return readFromConstant(inlined, node.getText());
    }
    return { kind: "identifier", name: node.getText() };
  }
  if (
    Node.isPropertyAccessExpression(node) ||
    Node.isElementAccessExpression(node)
  ) {
    return { kind: "identifier", name: node.getText() };
  }
  if (depth <= 0) {
    return null;
  }
  // Nested call: `log(formatError(e))`, `enqueue(buildPayload(ctx))`.
  // Recurse into the arguments with decremented depth so the shape of
  // the composition survives in the summary.
  if (Node.isCallExpression(node)) {
    const element = mapCallbackReturn(node);
    if (element !== null) {
      return { kind: "array", items: [extractArg(element, depth - 1)] };
    }
    return {
      kind: "call",
      callee: node.getExpression().getText(),
      args: node.getArguments().map((a) => extractArg(a, depth - 1)),
    };
  }
  // `new Foo(...)`: same shape as a call. Lets recognizers that
  // walk over command-pattern argument objects (AWS SDK v3
  // `client.send(new SendMessageCommand({...}))`) reach the inner
  // object-literal fields without re-implementing the unwrap.
  if (Node.isNewExpression(node)) {
    return {
      kind: "call",
      callee: node.getExpression().getText(),
      args: node.getArguments().map((a) => extractArg(a, depth - 1)),
    };
  }
  if (Node.isObjectLiteralExpression(node)) {
    const fields: Record<string, EffectArg> = {};
    for (const prop of node.getProperties()) {
      if (Node.isShorthandPropertyAssignment(prop)) {
        const nameNode = prop.getNameNode();
        if (Node.isIdentifier(nameNode)) {
          // `{ userId }`: shorthand expands to `{ userId: userId }`.
          fields[nameNode.getText()] = {
            kind: "identifier",
            name: nameNode.getText(),
          };
        }
        continue;
      }
      if (!Node.isPropertyAssignment(prop)) {
        continue;
      }
      const nameNode = prop.getNameNode();
      if (
        !Node.isIdentifier(nameNode) &&
        !Node.isStringLiteral(nameNode) &&
        !Node.isNoSubstitutionTemplateLiteral(nameNode)
      ) {
        continue;
      }
      const name = Node.isIdentifier(nameNode)
        ? nameNode.getText()
        : nameNode.getLiteralValue();
      const initializer = prop.getInitializer();
      if (initializer === undefined) {
        continue;
      }
      // Record every named field, even when the value is opaque: the
      // field *name* is information about the call's shape. Previously
      // null-valued fields were skipped and all-null objects collapsed
      // to null; that lost the shape itself.
      fields[name] = extractArg(initializer, depth - 1);
    }
    return { kind: "object", fields };
  }
  if (Node.isArrayLiteralExpression(node)) {
    // Preserve positional slots even when elements are opaque; keep the
    // array shape even when every slot is null so readers see a call
    // took an array argument rather than an unknown single value.
    const items = node.getElements().map((el) => extractArg(el, depth - 1));
    return { kind: "array", items };
  }
  return null;
}

/**
 * The expression a `.map(callback)` call builds each element from, when
 * the callback is written out at the call and comes down to one
 * expression. Every element it produces has that shape, so a pack
 * reading a payload written this way can tell which fields it sets
 * instead of giving up on the whole array (#537).
 *
 * A callback passed by name stays unread, and so does a body with more
 * than one return, since two returns are two shapes and picking one
 * would state a payload the code does not always build.
 */
function mapCallbackReturn(call: CallExpression): Node | null {
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "map") {
    return null;
  }
  const callback = call.getArguments()[0];
  if (
    callback === undefined ||
    !(Node.isArrowFunction(callback) || Node.isFunctionExpression(callback))
  ) {
    return null;
  }
  const body = callback.getBody();
  if (!Node.isBlock(body)) {
    return body;
  }
  const statements = body.getStatements();
  const only = statements.length === 1 ? statements[0] : undefined;
  return only !== undefined && Node.isReturnStatement(only)
    ? (only.getExpression() ?? null)
    : null;
}

/**
 * Collect the ancestor if/switch/ternary conditions that gate
 * reaching `node` within `root`. Reuses the same walker transitions
 * use for `conditions`; produces RawConditions that downstream
 * convert to Predicates in the IR.
 *
 * For a call inside `if (result === "nomatch") { findings.push(...) }`
 * this returns `[result === "nomatch"]` as a positive RawCondition.
 * For a call inside an else branch, the condition is negated.
 *
 * `root` is the function body for a call inside a unit, and the source
 * file for a read that happens when the module loads.
 */
function collectPreconditions(node: Node, root: Node): RawCondition[] {
  return collectAncestorConditionInfosBelow(node, root).map((info) =>
    conditionInfoToRawCondition(info, root),
  );
}

/** Where a node in `root` is written, for `firesOn` to place it on branches the way it places a call. */
export function siteOf(node: Node, root: Node): EffectSite {
  return {
    line: enclosingStatementLine(node, root),
    preconditions: collectPreconditions(node, root),
    cleansUpFrom: cleanupStartLine(node, root),
    triedIn: triesAround(node, root),
  };
}

/** The lines of each try below `root` that `node` is in the body of. */
function triesAround(node: Node, root: Node): LineRange[] {
  const found: LineRange[] = [];
  let current: Node | undefined = node;
  while (current !== undefined && current !== root) {
    const parent: Node | undefined = current.getParent();
    if (Node.isTryStatement(parent) && parent.getTryBlock() === current) {
      found.push(lineRangeOf(parent));
    }
    current = parent;
  }
  return found;
}

/**
 * For `node` inside a `finally` body below `root`, the first line of the
 * outermost try it cleans up after. Cleanup written there runs on the
 * paths that returned or threw inside that try, so its own line says
 * nothing about which of those branches reach it.
 */
function cleanupStartLine(node: Node, root: Node): number | undefined {
  let found: number | undefined;
  let current: Node | undefined = node;
  while (current !== undefined && current !== root) {
    const parent: Node | undefined = current.getParent();
    if (
      parent !== undefined &&
      Node.isTryStatement(parent) &&
      parent.getFinallyBlock() === current
    ) {
      found = startLineOf(parent);
    }
    current = parent;
  }
  return found;
}

/** The effect, with the lines of the node a recognizer built it from. */
function placedAt(effect: Effect, node: Node): Effect {
  return { ...effect, location: lineRangeOf(node) };
}

/**
 * The same effect, saying what had to be true for it to happen. Only
 * an invocation and an interaction have somewhere to put that, so
 * every other kind comes back as it went in, and a recognizer that
 * worked its own guards out keeps them.
 */
function withPreconditions(
  effect: Effect,
  preconditions: RawCondition[],
): Effect {
  if (preconditions.length === 0) {
    return effect;
  }
  if (effect.type !== "invocation" && effect.type !== "interaction") {
    return effect;
  }
  if (effect.preconditions !== undefined) {
    return effect;
  }
  return {
    ...effect,
    preconditions: preconditions.map(rawConditionToPredicate),
  };
}

/**
 * If `ident` resolves to a module-level `const X = <expr>` whose
 * initializer is something extractArg can produce directly (literal,
 * property/element access chain, template, nested call), return that
 * initializer's EffectArg form. Returns null when the identifier is a
 * function parameter, imported from another module, bound to something
 * with defaults / computation / ambiguous shape, or can't be resolved.
 *
 * This is the "closure-over-constants" fix: `const QUEUE_URL =
 * process.env.QUEUE_URL; send(QUEUE_URL, ...)` reads the same at the
 * call site as `send(process.env.QUEUE_URL, ...)`. Same for any
 * simple module-level binding: string literals, numeric constants,
 * aliased property chains. One hop only, same file only, so we don't
 * traverse arbitrary alias graphs.
 */
function inlineModuleBinding(ident: Node, depth: number): EffectArg {
  if (!Node.isIdentifier(ident)) {
    return null;
  }
  const symbol = symbolOf(ident);
  if (symbol === undefined) {
    return null;
  }
  for (const decl of symbol.getDeclarations()) {
    if (!Node.isVariableDeclaration(decl)) {
      continue;
    }
    // Only follow module-level declarations: local consts (inside a
    // function body) are already opaque-by-scope to this summary; the
    // closure-over pattern we're targeting is file-scope constants
    // aliased to runtime / platform values.
    if (!isModuleScoped(decl)) {
      continue;
    }
    // A `let client = null` is usually set later, so its initializer says nothing about the call.
    if (
      decl.getVariableStatement()?.getDeclarationKind() !==
      VariableDeclarationKind.Const
    ) {
      continue;
    }
    const init = decl.getInitializer();
    if (init === undefined) {
      continue;
    }
    const unwrapped = unwrapCasts(init);
    // Re-enter extractArg on the initializer: covers literals,
    // property access (`process.env.X`, `config.url`), templates,
    // nested calls, everything else extractArg knows about. Depth
    // is decremented so a chain of module-level aliases can't loop
    // forever through self-referential code.
    const captured = extractArg(unwrapped, depth - 1);
    if (captured !== null) {
      return captured;
    }
  }
  return null;
}

function isModuleScoped(decl: Node): boolean {
  // Module-level consts are inside a VariableDeclarationList → VariableStatement
  // whose parent is the SourceFile. Anything else (a VariableStatement nested
  // in a Block / function body / loop) is local scope.
  let current: Node | undefined = decl.getParent();
  while (current !== undefined) {
    if (Node.isSourceFile(current)) {
      return true;
    }
    if (
      Node.isVariableDeclarationList(current) ||
      Node.isVariableStatement(current)
    ) {
      current = current.getParent();
      continue;
    }
    return false;
  }
  return false;
}

function unwrapCasts(node: Node): Node {
  return peelSyntax(node);
}

/**
 * The line of the statement enclosing `node`, which is the line branch
 * attribution goes by. Assembly compares it against where each
 * terminal ends, and the statement is the smallest thing that has an
 * order relative to a terminal. What a loop runs after its body gets the
 * line the body ends on, so a path that returns in the body ends first.
 */
function enclosingStatementLine(node: Node, root: Node): number {
  const body = bodyRunBefore(node, root);
  if (body !== null) {
    return endLineOf(body);
  }

  let current: Node | undefined = node;
  while (current !== undefined) {
    if (Node.isStatement(current)) {
      return startLineOf(current);
    }
    current = current.getParent();
  }
  return startLineOf(node);
}
