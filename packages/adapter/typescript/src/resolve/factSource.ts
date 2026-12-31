/**
 * What this adapter hands the fact-based ops in `@suss/recognize/ops`:
 * the store's facts, and the reads only TypeScript can make. Each read
 * is the one `callOpsFor` makes, so the two answer alike wherever the
 * facts say what the nodes do.
 */

import path from "node:path";

import { Node, SyntaxKind } from "ts-morph";

import { factReadOps, factValueOps } from "@suss/recognize/ops";
import {
  ABSENT_FIELD,
  fieldReadingOf,
  isLocalUrl,
  literalsOf,
  requestUrlOf,
  scalarOf,
  UNREAD_FIELD,
} from "@suss/values";

import { resolvedModuleFile } from "../discovery/importScan.js";
import {
  scalarValueOf,
  stringValuesOf,
  writtenNodeOf,
} from "../discovery/resolveValue.js";
import { dottedPathOf, nodeId } from "../facts/extract.js";
import { loadsBehind } from "../facts/moduleLoads.js";
import { collectValueReadShape } from "../shapes/fieldAccesses.js";
import { declaredTypeLacks } from "../values/declaredType.js";
import { decodedIn, encodedIn } from "../values/encoded.js";
import { evaluatedValue, forksAt } from "../values/evaluator.js";
import { readSitesOf } from "../values/readSites.js";
import { typedAsExported, typedAsInheriting } from "../values/receiverType.js";
import { propertyTakenBy } from "../walk/bindingPattern.js";
import { copesWithMissing, fallbackOf } from "../walk/defaulted.js";
import { writesUndefined } from "../walk/undefinedValue.js";
import { climbSyntax, peelValue } from "../walk/unwrap.js";
import {
  anchorAccepts,
  type CallReading,
  globalCalleeName,
  literalFlag,
  literalText,
  noteValueNode,
  streamsReachingName,
  valueFormOf,
  writtenShapeOf,
} from "./callOps.js";
import { declarationBehind } from "./declarationBehind.js";
import { deferredCallOps } from "./deferredCallOps.js";
import { functionCalledAt } from "./functionBehind.js";
import {
  effectArgOf,
  isImportedFrom,
  methodDeclaredIn,
  type OriginatesFrom,
} from "./invocationEffects.js";
import { readName } from "./readName.js";

import type {
  AstCapableValueOps,
  CallForks,
  CallOps,
  FactSource,
  ReadFilledIn,
  ReadOps,
  RuntimeObject,
  ValueOps,
} from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";
import type { EncodedNode } from "../values/encoded.js";

/** What a caller can put in place of the store's own reads. */
export interface FactSourceOptions {
  /** What a name was written as, such as a walk's answers asked in one question for every call it visits. */
  readonly resolve?: (value: Node) => Node | null;
  /** The adapter's own members for the call at a node, added to the fact ops for it. */
  readonly extend?: (call: Node, ops: CallOps) => CallOps;
  /**
   * Nodes the caller has in hand that the store may not have stated yet,
   * by key: the read site a walk is at, which is stated only once a chain
   * finds it is off a runtime object.
   */
  readonly held?: Map<string, Node>;
  /** The arm each fork takes in every value the source evaluates, by the fork's key. */
  readonly arms?: ReadonlyMap<string, number>;
}

/** The read ops for one site a walk visits: a property read, an element read, a binding element or a call. */
export function readOpsAt(
  site: Node,
  store: ResolutionStore,
  originatesFrom?: OriginatesFrom,
): ReadOps {
  return new ReadSites(store, originatesFrom).at(site);
}

/**
 * The read ops for each site one walk visits, over one fact source. A
 * walk visits every property read and call in a unit, and a fact source
 * of its own for each would be most of what the walk allocates.
 */
export class ReadSites {
  private readonly held = new Map<string, Node>();
  private readonly source: FactSource;

  constructor(store: ResolutionStore, originatesFrom?: OriginatesFrom) {
    this.source = factSourceFor(store, originatesFrom, { held: this.held });
  }

  at(site: Node): ReadOps {
    const key = nodeId(site);
    this.held.set(key, site);
    return factReadOps(key, this.source);
  }
}

/** The fact source for one run's store. */
export function factSourceFor(
  store: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  options: FactSourceOptions = {},
): FactSource {
  const access = store.factAccess();
  const held = options.held ?? new Map<string, Node>();
  const nodeOf = (key: string): Node | null =>
    access.nodeOf(key) ?? held.get(key) ?? null;
  // The key of a node read without stating it, found again through `held`.
  const hold = (node: Node): string => {
    const key = nodeId(node);
    if (access.nodeOf(key) === undefined) {
      held.set(key, node);
    }
    return key;
  };
  const resolve =
    options.resolve ??
    ((value: Node): Node | null => store.resolveWrittenValue(value));
  const { extend, arms } = options;
  const reading: CallReading = { resolve, resolution: store, originatesFrom };
  const keyOf = (node: Node | null): string | null =>
    node === null ? null : nodeId(peelValue(node));
  const at = <T>(key: string, empty: T, read: (node: Node) => T): T => {
    const node = nodeOf(key);
    return node === null ? empty : read(node);
  };

  return {
    db: access.db,
    ...(extend === undefined
      ? {}
      : { extend: (key, ops) => at(key, ops, (node) => extend(node, ops)) }),
    extendValue: (key, ops) =>
      at(key, ops, (node) => noteValueNode(withNode(ops, node), node)),
    read: (key) => at(key, undefined, access.state),
    writtenAs: (key) => at(key, null, (node) => keyOf(resolve(node))),
    writtenAsEach: (key) =>
      at(key, [], (node) =>
        store.resolveEachWritten(node).map((one) => nodeId(peelValue(one))),
      ),
    builtEarlier: (key) =>
      at(key, [], (node) => store.builtEarlier(node).map(nodeId)),
    propertyWritesOf: (path) => store.watchedWritesThrough(path),
    anchorCalls: (key, origin) =>
      at(key, [], (node) =>
        store
          .anchorCallsOf(node, (candidate) =>
            anchorAccepts(candidate, origin, originatesFrom, store),
          )
          .map(nodeId),
      ),
    importedFrom: (key, module) =>
      at(key, false, (node) =>
        isImportedFrom(node, moduleKeyOf(node, module, store), originatesFrom),
      ),
    importedAs: (key, module) =>
      at(key, [], (node) =>
        store.importedAsOf(node, [moduleKeyOf(node, module, store)]),
      ),
    shapeOf: (key) => at(key, null, shapeOf),
    textOf: (key) => at(key, "", (node) => node.getText()),
    lineOf: (key) => at(key, null, (node) => node.getStartLineNumber()),
    elementsOf: (func) => at(func, [], (node) => store.elementsWrittenIn(node)),
    // `Slider.Root<number>` is declared where `Slider.Root` is, a member
    // the value ops follow themselves, so its expression is asked whole.
    declarationOf: (key) =>
      at(key, null, (node) =>
        Node.isExpressionWithTypeArguments(node)
          ? (factValueOps(
              hold(node.getExpression()),
              factSourceFor(store, originatesFrom, { ...options, held }),
            ).declaration?.() ?? null)
          : declarationBehind(node, store),
      ),
    writtenItemsOf: (key) => at(key, null, writtenItemsOf),
    formOf: (key) => at(key, "other", valueFormOf),
    literalOf: (key) => at(key, null, literalOf),
    writesNothing: (key) => at(key, false, writesNothing),
    nameOf: (key, unsettled) =>
      at(key, null, (node) => readName(node, { resolve, unsettled })),
    namesOf: (key, cap) =>
      at(key, null, (node) =>
        arms === undefined
          ? stringValuesOf(node, store, cap)
          : literalsOf(evaluatedValue(node, store, undefined, arms), cap),
      ),
    argOf: (key) => at(key, null, effectArgOf),
    encodedOf: (key) => at(key, null, (node) => codecKeyed(encodedIn(node))),
    decodedOf: (key) => at(key, null, (node) => codecKeyed(decodedIn(node))),
    valueTypedAs: (key, origin) =>
      at(key, false, (node) => typedAsExported(node, origin, store)),
    readSitesOf: (key) =>
      at(key, [], (node) =>
        readSitesOf(node).map((site) => {
          access.state(site);
          return nodeId(site);
        }),
      ),
    readShapeOf: (key) =>
      at(key, null, (node) => collectValueReadShape(node, store)),
    typeShapeOf: (key) => at(key, null, writtenShapeOf),
    alwaysReturns: (key) => at(key, false, functionAlwaysReturns),
    spellsGlobal: (key, path) =>
      at(key, false, (node) => dottedPathOf(node) === path),
    callsGlobal: (call, path) =>
      at(
        call,
        false,
        (node) =>
          Node.isCallExpression(node) &&
          globalCalleeName(node.getExpression()) === path,
      ),
    globalsReaching: (key) =>
      at(key, [], (node) => [
        ...streamsReachingName(node, store),
        ...store.environmentsReaching(node),
      ]),
    handedReaching: (key) =>
      at(key, [], (node) => [...store.handedReaching(node)]),
    evaluatedOf: (key) =>
      at(key, null, (node) =>
        arms === undefined
          ? scalarValueOf(node, store)
          : scalarOf(evaluatedValue(node, store, undefined, arms)),
      ),
    urlOf: (key, site) =>
      at(key, null, (node) => {
        const value = evaluatedValue(node, store, site, arms);
        return {
          ...requestUrlOf(value),
          ...(isLocalUrl(value) ? { local: true } : {}),
        };
      }),
    fieldReadingOf: (key, name) =>
      at(key, UNREAD_FIELD, (node) => {
        const reading = fieldReadingOf(
          evaluatedValue(node, store, undefined, arms),
          name,
        );
        // A value suss couldn't read still has no field its type lacks.
        return reading.kind === "unread" &&
          name !== null &&
          declaredTypeLacks(node, name)
          ? ABSENT_FIELD
          : reading;
      }),
    constructionSitesOf: (call) =>
      at(call, [], (node) => {
        const cls = node.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
        return cls === undefined ? [] : store.constructionSitesOf(cls);
      }),
    forksOf: (call) =>
      at(call, null, (node) =>
        Node.isCallExpression(node) || Node.isNewExpression(node)
          ? callForks(node.getArguments(), store, arms ?? new Map(), hold)
          : null,
      ),
    takingArms: (taken) =>
      factSourceFor(store, originatesFrom, { ...options, held, arms: taken }),
    comesTo: (key) =>
      at(key, [], (node) => store.resolveComesTo(node).map(nodeId)),
    classBodyCalls: (key) =>
      at(key, [], (node) => store.classBodyCallsOf(node)),
    givesBack: (key) =>
      at(key, null, (node) => keyOf(store.resolveReturnedCallable(node))),
    callers: {
      callersOf: (functions) =>
        store.callersOf(functions.flatMap((key) => nodeOf(key) ?? [])),
      mayHaveUnreadCallers: (key) =>
        at(key, true, (node) => store.mayHaveUnreadCallers(node)),
      calleeChecksAt: (calls) => store.calleeChecksAt(calls),
      calleesPassedAt: (questions) => store.calleesPassedAt(questions),
    },
    importSpecifierOf: (key) =>
      at(key, null, (node) =>
        Node.isIdentifier(node)
          ? specifierBound(
              access.db
                .lookup("binds", 0, key)
                .map((row) => nodeOf(String(row[1]))),
            )
          : null,
      ),
    callsProjectMethod: (call) =>
      at(
        call,
        false,
        (node) =>
          Node.isCallExpression(node) && functionCalledAt(node) !== null,
      ),
    returnedBy: (call) =>
      at(call, null, (node) =>
        Node.isCallExpression(node) ? keyOf(writtenNodeOf(node, store)) : null,
      ),
    declares: (call, module) =>
      at(call, false, (node) => {
        // A member read the ops reached through `member()` is its own callee.
        const callee =
          Node.isCallExpression(node) || Node.isNewExpression(node)
            ? node.getExpression()
            : Node.isPropertyAccessExpression(node)
              ? node
              : null;
        return (
          callee !== null &&
          methodDeclaredIn(
            callee,
            module,
            resolve,
            originatesFrom,
            store.generatedModules,
          )
        );
      }),
    typedAs: (call, origin) =>
      at(call, false, (node) => {
        const object = receiverWritten(node);
        return object !== null && typedAsExported(object, origin, store);
      }),
    typedInherits: (call, spec) =>
      at(call, false, (node) => {
        const object = receiverWritten(node);
        return object !== null && typedAsInheriting(object, spec, store);
      }),
    objectOf: (site) =>
      at(site, null, (node) => {
        const object = objectReadOff(node);
        return object === null ? null : hold(object);
      }),
    readsOff: (key) =>
      at(key, [], (node) =>
        readsUnvisitedOff(node).map((site) => {
          access.state(site);
          return nodeId(site);
        }),
      ),
    defaultedAt: (key) => at(key, false, copesWithMissing),
    fallbackOf: (key) =>
      at(key, null, (node) => {
        const fallback = fallbackOf(node);
        return fallback === null ? null : hold(fallback);
      }),
    readsFilledIn: (call, object) =>
      at(call, [], (node) => filledInAt(node, object, store)),
    unreadCallersOf: (site) =>
      at(site, null, (node) => store.unreadCallersOf(node)),
    callAt: (key) =>
      at(key, null, (node) =>
        Node.isCallExpression(node) ? deferredCallOps(node, reading) : null,
      ),
    callsInCallee: (call) =>
      at(call, [], (node) =>
        Node.isCallExpression(node)
          ? (deferredCallOps(node, reading).callsInCallee?.() ?? [])
          : [],
      ),
    runtimePathOf: (key, object) =>
      at(key, undefined, (node) => environmentPathOf(node, object, store)),
    importedUnder: (key, modules) =>
      at(key, [], (node) =>
        store.importNamesUnder(
          node,
          modules.map((module) => moduleKeyOf(node, module, store)),
        ),
      ),
    importsProjectFile: isProjectFile,
  };
}

/**
 * Whether a module the `imports` rows key is one of the project's own
 * files. The rows key a project file by its path, and a package by its
 * specifier or by a declaration file under node_modules.
 */
function isProjectFile(module: string): boolean {
  return (
    path.isAbsolute(module) &&
    !module.includes("/node_modules/") &&
    !module.endsWith(".d.ts")
  );
}

/**
 * The key the import questions take for a module. A pack's options can
 * say a project module by its path from the project root, which each
 * importing file writes its own way, so that path is asked as the file
 * it resolves to.
 */
function moduleKeyOf(
  node: Node,
  module: string,
  store: ResolutionStore,
): string {
  if (!module.startsWith(".") && !module.startsWith("/")) {
    return module;
  }
  return (
    resolvedModuleFile(node.getProject(), module, store)?.getFilePath() ??
    module
  );
}

/** An encoding or a decoding, with the value it was handed keyed as the facts key it. */
function codecKeyed(
  found: EncodedNode | null,
): { codec: string; value: string } | null {
  return found === null
    ? null
    : { codec: found.codec, value: nodeId(peelValue(found.value)) };
}

/**
 * The environment a value is, asked the way the helper reads ask it: the
 * object it is spelled as, or the first the packs declare when the rules
 * followed one into it. Undefined when the object does not list it.
 */
function environmentPathOf(
  value: Node,
  object: RuntimeObject,
  store: ResolutionStore,
): string | undefined {
  if (object.origin !== "global" || !store.isEnvironmentValue(value)) {
    return undefined;
  }
  const path = store.environmentReadOff(value);
  return object.paths.includes(path) ? path : undefined;
}

/**
 * The object a read site reads off, as the facts key it: past any cast
 * around it. A destructured read is off the value the pattern takes
 * apart. Null for a site that is not a read, such as a call.
 */
function objectReadOff(site: Node): Node | null {
  if (
    Node.isPropertyAccessExpression(site) ||
    Node.isElementAccessExpression(site)
  ) {
    return peelValue(site.getExpression());
  }
  if (!Node.isBindingElement(site)) {
    return null;
  }
  const declaration = site.getParent().getParent();
  const container = Node.isVariableDeclaration(declaration)
    ? declaration.getInitializer()
    : undefined;
  return container === undefined ? null : peelValue(container);
}

/**
 * The reads off a value that the access walk never visits, since it
 * visits property reads and calls only: the element read `o[k]` the value
 * is the object of, or each element of `const { A, B: b } = o`, with any
 * cast or parentheses between the two looked through. A rest element
 * takes the entries left over and a computed key cannot be read back, so
 * neither is one.
 */
function readsUnvisitedOff(value: Node): Node[] {
  const written = climbSyntax(value);
  const parent = written.getParent();
  if (
    Node.isElementAccessExpression(parent) &&
    parent.getExpression() === written
  ) {
    return [parent];
  }
  if (!Node.isVariableDeclaration(parent)) {
    return [];
  }
  const pattern = parent.getNameNode();
  if (!Node.isObjectBindingPattern(pattern)) {
    return [];
  }
  return pattern
    .getElements()
    .filter((element) => propertyTakenBy(element) !== null);
}

/**
 * The reads off the object whose key the call decides. A read whose
 * object is spelled as another environment is left to that one's chain.
 */
function filledInAt(
  call: Node,
  object: RuntimeObject,
  store: ResolutionStore,
): ReadFilledIn[] {
  if (object.origin !== "global") {
    return [];
  }
  const { nodeOf } = store.factAccess();
  return store.environmentReadsFilledIn(call).filter(({ site }) => {
    const read = nodeOf(site);
    const off = read === undefined ? null : objectReadOff(read);
    return object.paths.includes(store.environmentReadOff(off));
  });
}

/**
 * The receiver as the source wrote it: `db` in `db.find()`, and in the
 * member read `db.user` the ops reach `db.user.findMany()` through.
 */
function receiverWritten(node: Node): Node | null {
  const callee = Node.isCallExpression(node) ? node.getExpression() : node;
  return Node.isPropertyAccessExpression(callee)
    ? callee.getExpression()
    : null;
}

/** The key the facts give a call, with the call's own facts stated first. */
export function statedFactKey(call: Node, store: ResolutionStore): string {
  store.factAccess().state(call);
  return nodeId(call);
}

/** The value's ops with the node they were read at, for a reader that still walks the tree. */
function withNode(ops: ValueOps, node: Node): AstCapableValueOps {
  return Object.assign(ops, { ast: () => node });
}

/** The forks reading a call's arguments meets, each fork keyed the way the source keys its nodes. */
function callForks(
  args: readonly Node[],
  store: ResolutionStore,
  arms: ReadonlyMap<string, number>,
  hold: (node: Node) => string,
): CallForks | null {
  const met = forksAt(args, store, arms);
  if (met === null) {
    return null;
  }
  return {
    reached: met.reached,
    exhausted: met.exhausted,
    forks: met.forks.map((fork) => ({
      key: fork.key,
      at: hold(fork.at),
      arms: fork.arms,
      negated: fork.negated,
      under: fork.under,
    })),
  };
}

/**
 * The module a name is loaded from, as the file writes it. The `imports`
 * facts key a module by the file it resolved to, so the specifier is
 * read off the import or the `require` itself.
 */
function specifierBound(declarations: readonly (Node | null)[]): string | null {
  const specifiers = new Set(
    declarations
      .flatMap((one) => (one === null ? [] : loadsBehind(one)))
      .map(({ load }) => load.specifier),
  );
  const [one] = specifiers;
  return specifiers.size === 1 && one !== undefined ? one : null;
}

function writtenItemsOf(node: Node): string[] | null {
  return Node.isArrayLiteralExpression(node)
    ? node.getElements().map((element) => element.getText())
    : null;
}

function shapeOf(node: Node): "object" | "list" | null {
  if (Node.isObjectLiteralExpression(node)) {
    return "object";
  }
  return Node.isArrayLiteralExpression(node) ? "list" : null;
}

/**
 * A string, or a flag, the source writes out, read as `callOpsFor`
 * reads them. A number comes back as a flag, true unless it is zero,
 * since the ops read a number only as a flag.
 */
function literalOf(node: Node): string | boolean | null {
  return literalText(node) ?? literalFlag(node);
}

function writesNothing(node: Node): boolean {
  return Node.isNullLiteral(node) || writesUndefined(node);
}

function statementReturnsValue(statement: Node): boolean {
  if (Node.isReturnStatement(statement)) {
    return statement.getExpression() !== undefined;
  }
  if (Node.isBlock(statement)) {
    return statement.getStatements().some(statementReturnsValue);
  }
  if (Node.isIfStatement(statement)) {
    const elseBranch = statement.getElseStatement();
    return (
      elseBranch !== undefined &&
      statementReturnsValue(statement.getThenStatement()) &&
      statementReturnsValue(elseBranch)
    );
  }
  return false;
}

function hasBareReturnOrThrow(node: Node): boolean {
  if (
    (Node.isReturnStatement(node) && node.getExpression() === undefined) ||
    Node.isThrowStatement(node)
  ) {
    return true;
  }
  for (const child of node.getChildren()) {
    if (
      Node.isArrowFunction(child) ||
      Node.isFunctionExpression(child) ||
      Node.isFunctionDeclaration(child) ||
      Node.isMethodDeclaration(child) ||
      Node.isClassDeclaration(child) ||
      Node.isClassExpression(child)
    ) {
      continue;
    }
    if (hasBareReturnOrThrow(child)) {
      return true;
    }
  }
  return false;
}

/** Whether a function returns a value on every path without falling off the end or throwing. */
function functionAlwaysReturns(node: Node): boolean {
  const bare = peelValue(node);
  if (
    !Node.isArrowFunction(bare) &&
    !Node.isFunctionExpression(bare) &&
    !Node.isFunctionDeclaration(bare) &&
    !Node.isMethodDeclaration(bare)
  ) {
    return false;
  }
  const body = bare.getBody();
  if (body === undefined) {
    return false;
  }
  if (Node.isExpression(body)) {
    return true;
  }
  return (
    Node.isBlock(body) &&
    !hasBareReturnOrThrow(body) &&
    statementReturnsValue(body)
  );
}
