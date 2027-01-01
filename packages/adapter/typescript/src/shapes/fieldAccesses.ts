// fieldAccesses.ts: the response fields a client reads on each branch,
// with each value's place in the response asked of the resolution store.
// The README beside this file says which reads count.

import { type CallExpression, Node, SyntaxKind } from "ts-morph";

import {
  decidesResponse,
  everyPlaceInResponse,
  placesInResponse,
  readShapeOf,
  readsAfterTests,
  readsOn,
  resolvedFieldWrites,
  withoutFieldsSetBefore,
} from "@suss/extractor";
import { literalOf, settledConstantOf } from "@suss/values";

import { factKeyOf, literalIndexOf, nodeId } from "../facts/extract.js";
import { declaringFunctionOf } from "../facts/localUses.js";
import {
  callbackReturnExpression,
  thenLikeCall,
  thenParameterLink,
} from "../promiseThen.js";
import { symbolBehind } from "../resolve/functionBehind.js";
import { siteOf } from "../resolve/invocationEffects.js";
import { evaluatedValue } from "../values/evaluator.js";
import { propertyTakenBy } from "../walk/bindingPattern.js";
import { isDescentStop, runsInline } from "../walk/descent.js";
import { bodyRunBefore } from "../walk/loopBody.js";
import { membersOff } from "../walk/presence.js";
import { propertyNameOf } from "../walk/propertyName.js";
import { climbSyntax, peelValue } from "../walk/unwrap.js";
import { PRESENCE, withoutValue } from "./missingFields.js";

import type {
  HttpMetadata,
  StatusMembers,
  TypeShape,
} from "@suss/behavioral-ir";
import type {
  BranchEnding,
  EffectSite,
  PlaceInResponse,
  RawFieldWrite,
  ReadHop,
  ReadStop,
  ResponsePropertyMapping,
  ResponseRead,
  ResponseReading,
  UnitSyntax,
  WhenMissing,
  WrittenRead,
  WrittenReads,
} from "@suss/extractor";
import type { SourceQuestion } from "@suss/resolution";
import type { BinaryExpression, ParameterDeclaration } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

// ---------------------------------------------------------------------------
// Find the response binding at the call site
// ---------------------------------------------------------------------------

/**
 * How the consumer binds the response at the call site.
 *
 * - `identifier`: `const res = await fetch(...)`.
 * - `destructured`: `const { data, status: code } = await axios.get(...)`.
 *   `bindings` maps each local name to the response property it reads.
 */
export type ResponseAccessor =
  | { kind: "identifier"; name: string }
  | { kind: "destructured"; bindings: Map<string, string> };

/**
 * Given a call expression like `fetch(url)` or `client.getUser(params)`,
 * find how the consumer captures the result. Returns null if the call
 * result isn't bound to anything we can trace.
 */
export function findResponseAccessor(
  callExpr: CallExpression,
): ResponseAccessor | null {
  // Walk up: CallExpression → (AwaitExpression →) VariableDeclaration
  let current: Node = callExpr;
  const parent1 = current.getParent();
  if (parent1 !== undefined && Node.isAwaitExpression(parent1)) {
    current = parent1;
  }
  const parent2 = current.getParent();
  if (parent2 === undefined || !Node.isVariableDeclaration(parent2)) {
    return null;
  }
  const nameNode = parent2.getNameNode();
  if (Node.isIdentifier(nameNode)) {
    return { kind: "identifier", name: nameNode.getText() };
  }
  if (Node.isObjectBindingPattern(nameNode)) {
    const bindings = new Map<string, string>();
    for (const element of nameNode.getElements()) {
      const property = propertyTakenBy(element);
      if (property !== null) {
        bindings.set(element.getName(), property);
      }
    }
    if (bindings.size === 0) {
      return null;
    }
    return { kind: "destructured", bindings };
  }
  return null;
}

/**
 * @deprecated Kept for compatibility: prefer `findResponseAccessor`.
 * Returns the simple identifier name when the consumer assigns the call to
 * one; null for destructured assignments and other shapes.
 */
export function findResponseVariable(callExpr: CallExpression): string | null {
  const accessor = findResponseAccessor(callExpr);
  return accessor?.kind === "identifier" ? accessor.name : null;
}

// ---------------------------------------------------------------------------
// Where a value is in the response
// ---------------------------------------------------------------------------

/**
 * How the store's walk is read for one response. `isResponse` says which
 * node is the response: the request call, or the parameter a helper was
 * handed it in. A call of one of the pack's body methods is the body of
 * the value it is called on, and a `.then` callback's parameter is what
 * the promise it is chained on resolves to. `question` says whether the
 * walk goes on into the functions a value is returned by.
 */
function responseReading(
  isResponse: (node: Node) => boolean,
  bodyMethods: ReadonlySet<string>,
  resolution: ResolutionStore,
  question: SourceQuestion = "wantedInputRead",
): ResponseReading<Node> {
  return {
    idOf: (node) => nodeId(factKeyOf(node)),
    stopsOf: (values, endsAt) => {
      const found = resolution.sourcesOf(values, question, endsAt);
      const stops = new Map<string, ReadStop<Node>[]>();
      for (const value of values) {
        const defaulted = hasDefaultInPattern(value);
        stops.set(
          nodeId(factKeyOf(value)),
          (found.get(value) ?? []).map(({ leaf, node }) => ({
            // A key computed on the way is missing from the path, so the
            // place the path gives would be wrong.
            node: leaf.computedAt === null ? node : null,
            path: leaf.path,
            written:
              leaf.end.is === "written" ||
              (defaulted && (leaf.path.length === 0 || isPatternDefault(node))),
          })),
        );
      }
      return stops;
    },
    isRequest: (node) => isResponse(peeledNode(node)),
    hopOf: (node) => hopOf(peeledNode(node), bodyMethods),
    writtenAfter: (stop, read) =>
      stop.getSourceFile() === read.getSourceFile() &&
      stop.getStart() > (bodyRunBefore(read) ?? read).getEnd(),
  };
}

/**
 * Whether a value is a name its own pattern gives a default to, as `items`
 * has in `const { items = [] } = body`. A walk that ends with no property
 * read ended at that default, since the pattern reads one off the body.
 */
function hasDefaultInPattern(value: Node): boolean {
  const declared = Node.isIdentifier(value)
    ? value.getSymbol()?.getValueDeclaration()
    : undefined;
  return (
    Node.isBindingElement(declared) && declared.getInitializer() !== undefined
  );
}

/** The `{}` of `const { page: { items = [] } = {} } = body`. */
function isPatternDefault(node: Node | null): boolean {
  const parent = node?.getParent();
  return Node.isBindingElement(parent) && parent.getInitializer() === node;
}

function peeledNode(node: Node): Node {
  return Node.isExpression(node) ? peelValue(node) : node;
}

function hopOf(
  node: Node,
  bodyMethods: ReadonlySet<string>,
): ReadHop<Node> | null {
  if (Node.isCallExpression(node)) {
    return callHop(node, bodyMethods);
  }
  const parameter = parameterDeclarationOf(node);
  if (parameter === null) {
    return null;
  }
  const link = thenParameterLink(parameter);
  return link === null || link.method === "catch"
    ? null
    : { from: link.upstream, segments: [] };
}

/** `res.json()` is the `json` of `res`, and `p.then(cb)` is what `cb` returns. */
function callHop(
  call: CallExpression,
  bodyMethods: ReadonlySet<string>,
): ReadHop<Node> | null {
  const chained = thenLikeCall(call);
  if (chained !== null) {
    const returned =
      chained.method === "then"
        ? callbackReturnExpression(call.getArguments()[0])
        : null;
    return returned === null ? null : { from: returned, segments: [] };
  }
  const callee = call.getExpression();
  if (
    !Node.isPropertyAccessExpression(callee) ||
    !bodyMethods.has(callee.getName())
  ) {
    return null;
  }
  return { from: callee.getExpression(), segments: [callee.getName()] };
}

function parameterDeclarationOf(node: Node): ParameterDeclaration | null {
  if (Node.isParameterDeclaration(node)) {
    return node;
  }
  const parent = node.getParent();
  return Node.isIdentifier(node) &&
    parent !== undefined &&
    Node.isParameterDeclaration(parent)
    ? parent
    : null;
}

// ---------------------------------------------------------------------------
// The reads a function makes
// ---------------------------------------------------------------------------

/** A value read in the body, and the properties read off it, outermost first. */
interface ValueRead {
  root: Node;
  /** The whole read, `data.page.next`. */
  top: Node;
  segments: string[];
  /** Which of `segments` are read with `?.`, by index. */
  nullSafe: number[];
  /** Whether the last property is called as a method rather than read. */
  called: boolean;
  /** What the code does without the value, or null when it needs it. */
  whenMissing: WhenMissing | null;
}

/**
 * Every read in `subtree` that could be a read of the response: a name
 * the function declares, or a parenthesized call such as
 * `(await res.json())`, with the properties read off it.
 */
function valueReadsIn(
  subtree: Node,
  declared: ReadonlySet<string>,
): ValueRead[] {
  const reads: ValueRead[] = [];
  for (const node of ownDescendants(subtree)) {
    if (isReadRoot(node, declared)) {
      const read = readOff(node);
      if (read !== null) {
        reads.push(read);
      }
    }
  }
  return reads;
}

function isReadRoot(node: Node, declared: ReadonlySet<string>): boolean {
  if (Node.isIdentifier(node)) {
    return declared.has(node.getText()) && isNameRead(node);
  }
  const parent = node.getParent();
  if (
    parent === undefined ||
    !(
      (Node.isPropertyAccessExpression(parent) ||
        Node.isElementAccessExpression(parent)) &&
      parent.getExpression() === node
    )
  ) {
    return false;
  }
  return (
    Node.isCallExpression(node) ||
    (Node.isParenthesizedExpression(node) &&
      Node.isCallExpression(peelValue(node)))
  );
}

/** Whether a name is read here, rather than declared, written or used as a property name. */
function isNameRead(node: Node): boolean {
  const parent = node.getParent();
  if (
    parent === undefined ||
    isBindingDeclarationSite(node) ||
    (isAssignment(parent) && parent.getLeft() === node)
  ) {
    return false;
  }
  if (
    Node.isPropertyAccessExpression(parent) ||
    Node.isVariableDeclaration(parent) ||
    Node.isPropertyAssignment(parent)
  ) {
    return parent.getNameNode() !== node;
  }
  return true;
}

function readOff(root: Node): ValueRead | null {
  const segments: string[] = [];
  const nullSafe: number[] = [];
  let top: Node = root;
  let parent = top.getParent();
  while (parent !== undefined) {
    if (
      Node.isPropertyAccessExpression(parent) &&
      parent.getExpression() === top
    ) {
      if (parent.hasQuestionDotToken()) {
        nullSafe.push(segments.length);
      }
      segments.push(parent.getName());
      top = parent;
      parent = top.getParent();
      continue;
    }
    if (
      Node.isElementAccessExpression(parent) &&
      parent.getExpression() === top
    ) {
      const key = literalIndexOf(parent.getArgumentExpression());
      if (key === null) {
        break;
      }
      if (parent.hasQuestionDotToken()) {
        nullSafe.push(segments.length);
      }
      segments.push(key);
      top = parent;
      parent = top.getParent();
      continue;
    }
    break;
  }
  if (
    segments.length > 0 &&
    isFieldWriteAssignment(parent) &&
    parent.getLeft() === top
  ) {
    return null;
  }
  const called =
    segments.length > 0 &&
    parent !== undefined &&
    Node.isCallExpression(parent) &&
    parent.getExpression() === top;
  const whenMissing = called ? null : withoutValue(top);
  return { root, top, segments, nullSafe, called, whenMissing };
}

/**
 * The response members a read takes. A method called on the response
 * itself, such as `res.json()`, is one of its members. A method called
 * on anything inside it, such as `items.map(...)`, is not a field.
 */
function fieldsOfRead(
  read: ValueRead,
  place: readonly string[],
  throwsWithoutRoot: boolean,
  keepRootMethods: boolean,
): ResponseRead {
  const onResponse =
    keepRootMethods && place.length === 0 && read.segments.length === 1;
  const segments =
    read.called && !onResponse ? read.segments.slice(0, -1) : read.segments;
  return {
    path: [...place, ...segments],
    nullSafeAt: new Set(
      read.nullSafe
        .filter((step) => step < segments.length)
        .map((step) => place.length + step),
    ),
    readElsewhere:
      throwsWithoutRoot || isBoundByPattern(read.root) ? 0 : place.length,
    whenMissing: read.whenMissing,
  };
}

/** Whether a read goes on when its name has no value: `page` and `page?.id` do, and `page.id` throws. */
function copesWithoutRoot({ segments, nullSafe }: ValueRead): boolean {
  return segments.length === 0 || nullSafe.includes(0);
}

/** Whether a name comes out of `const { page: { next } } = body`, which reads the properties without an expression for each. */
function isBoundByPattern(root: Node): boolean {
  return (
    Node.isIdentifier(root) &&
    Node.isBindingElement(root.getSymbol()?.getValueDeclaration())
  );
}

/** The names a function declares for values: its variables, destructured names and parameters. */
function declaredNamesIn(func: Node): Set<string> {
  const names = new Set<string>();
  const visit = (node: Node): void => {
    if (
      Node.isVariableDeclaration(node) ||
      Node.isParameterDeclaration(node) ||
      Node.isBindingElement(node)
    ) {
      const name = node.getNameNode();
      if (Node.isIdentifier(name)) {
        names.add(name.getText());
      }
    }
  };
  visit(func);
  for (const node of ownDescendants(func)) {
    visit(node);
  }
  return names;
}

/** A response field `func` reads, as the members read off the response, and where the read is written. */
interface FieldRead extends WrittenRead<Node> {
  site: EffectSite;
}

function storeReads(
  func: Node,
  isResponse: (node: Node) => boolean,
  bodyMethods: ReadonlySet<string>,
  resolution: ResolutionStore,
  bodyDepth: number,
): FieldRead[] {
  const declared = declaredNamesIn(func);
  const reads = valueReadsIn(func, declared);
  const writes = fieldWritesIn(func, declared);
  const reading = responseReading(isResponse, bodyMethods, resolution);
  const orWritten = new Set<string | number>();
  const placesOf = everyPlaceInResponse(
    [...reads.map((read) => read.root), ...writes.map((write) => write.target)],
    {
      ...reading,
      stopsOf: (values, endsAt) => {
        const found = reading.stopsOf(values, endsAt);
        for (const [id, stops] of found) {
          if (stops.some((stop) => stop.written === true)) {
            orWritten.add(id);
          }
        }

        return found;
      },
    },
  );
  const placesOfRoot = new Map(
    reads.map(({ root }) => [root, placesOf(root)] as const),
  );
  const resolvedWrites = resolvedFieldWrites(writes, placesOf);
  const onlyPlaceOf = (root: Node): PlaceInResponse | null => {
    const [place, another] = placesOfRoot.get(root) ?? [];
    return another !== undefined || orWritten.has(reading.idOf(root))
      ? null
      : (place ?? null);
  };
  const written = reads.map((one): WrittenReads<Node> => {
    const read = isLeftToName(one, reads, onlyPlaceOf)
      ? { ...one, whenMissing: { is: "named" } as const }
      : one;
    const id = reading.idOf(read.root);
    const readsAt = (place: PlaceInResponse): ResponseRead[] => {
      const throwsWithoutRoot = !orWritten.has(id) && !copesWithoutRoot(read);
      const fields = fieldsOfRead(
        read,
        place,
        throwsWithoutRoot,
        bodyDepth > 0,
      );
      return orWritten.has(id)
        ? readsWithDefault(fields, place, id)
        : [whereSet(fields, { place, bodyDepth, name: read.root })];
    };
    const places = placesOfRoot.get(read.root) ?? [];
    return { node: read.top, of: id, atEach: places.map(readsAt) };
  });
  const afterTests = readsAfterTests(written, PRESENCE, {
    placesOf: (expression) => {
      const { root, read } = membersOff(expression);
      const places = placesOfRoot.get(root) ?? [];
      return places.map((place) => [...place, ...read]);
    },
    bodyDepth,
  });
  return withoutFieldsSetBefore(
    afterTests,
    resolvedWrites,
    TS_UNIT_SYNTAX,
    func,
    bodyDepth,
  ).map((one) => ({ ...one, site: siteOf(one.node, func) }));
}

/**
 * Whether the reads of a name say what happens without this value, as
 * the test does in `user = body.user; if (user) { ... }`. They can't when
 * one of them may have another value, because the test may be of that one.
 * `whereSet` covers a name that may have none, declared as `let user;`.
 */
function isLeftToName(
  read: ValueRead,
  reads: readonly ValueRead[],
  onlyPlaceOf: (root: Node) => PlaceInResponse | null,
): boolean {
  const name = assignedTo(read);
  const from = name === null ? null : onlyPlaceOf(read.root);
  if (name === null || from === null || isDeclaredWithoutValue(name)) {
    return false;
  }
  const given = [...from, ...read.segments].join(".");
  const uses = reads
    .filter(({ root }) => root.getText() === name.getText())
    .map(({ root }) => onlyPlaceOf(root)?.join(".") ?? null);
  return !uses.includes(null) && uses.includes(given);
}

/** The name that `user = body.user;` gives a read to. */
function assignedTo({ top, called }: ValueRead): Node | null {
  const written = climbSyntax(top).getParent();
  return !called &&
    isAssignment(written) &&
    Node.isExpressionStatement(written.getParent()) &&
    Node.isIdentifier(written.getLeft())
    ? written.getLeft()
    : null;
}

function isAssignment(node: Node | undefined): node is BinaryExpression {
  return (
    Node.isBinaryExpression(node) &&
    node.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  );
}

/** Operators that set a field without requiring the provider to have sent it. */
const DEFAULTING_WRITE_OPS = new Set<SyntaxKind>([
  SyntaxKind.QuestionQuestionEqualsToken,
  SyntaxKind.BarBarEqualsToken,
]);

function isFieldWriteAssignment(
  node: Node | undefined,
): node is BinaryExpression {
  if (!Node.isBinaryExpression(node)) {
    return false;
  }
  const kind = node.getOperatorToken().getKind();
  return kind === SyntaxKind.EqualsToken || DEFAULTING_WRITE_OPS.has(kind);
}

/**
 * Every write in `func` that sets a property on a local value:
 * `body.tag = 1`, `body["tag"] = 1`, `body.count ??= 0`, `body.count ||= 0`,
 * and `Object.assign(body, { tag: 1 })`.
 */
function fieldWritesIn(
  func: Node,
  declared: ReadonlySet<string>,
): RawFieldWrite<Node>[] {
  const writes: RawFieldWrite<Node>[] = [];
  for (const node of ownDescendants(func)) {
    if (isFieldWriteAssignment(node)) {
      const chain = memberChainOf(node.getLeft(), declared);
      if (chain !== null && chain.segments.length > 0) {
        writes.push({
          node,
          target: chain.root,
          segments: [chain.segments],
          onlyWhenMissing: DEFAULTING_WRITE_OPS.has(
            node.getOperatorToken().getKind(),
          ),
        });
      }
      continue;
    }
    if (
      Node.isCallExpression(node) &&
      node.getExpression().getText() === "Object.assign"
    ) {
      const [target, ...sources] = node.getArguments();
      if (target === undefined || sources.length === 0) {
        continue;
      }
      const chain = memberChainOf(target, declared);
      if (chain === null) {
        continue;
      }
      const keys = sources.flatMap((src) => {
        const peeled = peelValue(src);
        if (!Node.isObjectLiteralExpression(peeled)) {
          return [];
        }
        return peeled
          .getProperties()
          .flatMap((prop) => propertyNameOf(prop) ?? []);
      });
      if (keys.length > 0) {
        writes.push({
          node,
          target: chain.root,
          segments: keys.map((key) => [...chain.segments, key]),
          onlyWhenMissing: false,
        });
      }
    }
  }
  return writes;
}

/** Peel `body.a["b"]` into `{ root: body, segments: ["a", "b"] }` when the base is a declared name. */
function memberChainOf(
  node: Node,
  declared: ReadonlySet<string>,
): { root: Node; segments: string[] } | null {
  const segments: string[] = [];
  let current = peelValue(node);
  for (;;) {
    if (Node.isPropertyAccessExpression(current)) {
      segments.unshift(current.getName());
      current = peelValue(current.getExpression());
      continue;
    }
    if (Node.isElementAccessExpression(current)) {
      const key = literalIndexOf(current.getArgumentExpression());
      if (key === null) {
        return null;
      }
      segments.unshift(key);
      current = peelValue(current.getExpression());
      continue;
    }
    break;
  }
  return Node.isIdentifier(current) && declared.has(current.getText())
    ? { root: current, segments }
    : null;
}

const TS_UNIT_SYNTAX: UnitSyntax<Node> = {
  parentOf: (node) => node.getParent() ?? null,
  idOf: (node) => node,
  startOf: (node) => node.getStart(),
  endOf: (node) => node.getEnd(),
  isLoop: (node) =>
    Node.isForStatement(node) ||
    Node.isForInStatement(node) ||
    Node.isForOfStatement(node) ||
    Node.isWhileStatement(node) ||
    Node.isDoStatement(node),
  runsLater: runsInline,
};

/**
 * A read through a name declared without a value, as in
 *
 *   let message;
 *   if (body.error) { message = body.error; }
 *   show(message);
 *
 * The read that set the name says whether the code needs the field, and
 * the name is `undefined` where that read didn't run. A read off it with
 * no `?.` throws there, so that one still needs the field.
 */
function whereSet(
  read: ResponseRead,
  {
    place,
    bodyDepth,
    name,
  }: { place: readonly string[]; bodyDepth: number; name: Node },
): ResponseRead {
  const whole = read.path.length === place.length;
  const copes = whole || read.nullSafeAt?.has(place.length) === true;
  if (place.length <= bodyDepth || !copes || !isDeclaredWithoutValue(name)) {
    return read;
  }
  return {
    ...read,
    shownAt: new Set([...place.keys()].filter((step) => step >= bodyDepth)),
    whenMissing: whole ? { is: "tested" } : (read.whenMissing ?? null),
  };
}

/** Whether a name is declared as `let x;`, and not by a loop that gives it a value. */
function isDeclaredWithoutValue(name: Node): boolean {
  const declaration = Node.isIdentifier(name)
    ? symbolBehind(name)?.getValueDeclaration()
    : undefined;
  return (
    Node.isVariableDeclaration(declaration) &&
    declaration.getInitializer() === undefined &&
    declaration.getVariableStatement() !== undefined
  );
}

/**
 * The reads made through a name that has a value whether or not the body
 * sends one, as `items` has after `const items = body.items ?? []`.
 */
function readsWithDefault(
  read: ResponseRead,
  place: readonly string[],
  id: string | number,
): ResponseRead[] {
  const whenMissing: WhenMissing = { is: "another", of: id, among: 2 };
  return read.path.length === place.length
    ? [{ ...read, whenMissing: read.whenMissing ?? whenMissing }]
    : [read, { path: place, readElsewhere: read.readElsewhere, whenMissing }];
}

/**
 * Whether `node` is the declaration site of a local binding rather than a
 * read of it: a destructured element (inside an object binding pattern)
 * or a callback parameter's own name node.
 */
function isBindingDeclarationSite(node: Node): boolean {
  if (isInsideObjectBindingPattern(node)) {
    return true;
  }
  const parent = node.getParent();
  return (
    parent !== undefined &&
    Node.isParameterDeclaration(parent) &&
    parent.getNameNode() === node
  );
}

function isInsideObjectBindingPattern(node: Node): boolean {
  let current: Node | undefined = node.getParent();
  while (current !== undefined) {
    if (Node.isObjectBindingPattern(current)) {
      return true;
    }
    if (
      Node.isFunctionLikeDeclaration(current) ||
      Node.isVariableStatement(current)
    ) {
      // We've walked past anything that could plausibly be the LHS of the
      // declaration we're skipping; keep going up only inside binding nodes.
      break;
    }
    current = current.getParent();
  }
  return false;
}

/**
 * Every descendant of `root` that belongs to the same unit. A function
 * declared inside it is a unit of its own, with its own client calls, so
 * a read in there is never this unit's read of its response.
 */
function ownDescendants(root: Node): Node[] {
  const found: Node[] = [];
  root.forEachDescendant((node, traversal) => {
    if (isDescentStop(node, root)) {
      traversal.skip();
      return;
    }
    found.push(node);
  });
  return found;
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/** What the pack says about the response a client reads. */
export interface ResponseMembers {
  responseSemantics?: ResponsePropertyMapping[] | undefined;
  /**
   * The members that give the body, and none when the call resolves to
   * the body itself. Absent when the pack doesn't say which ones do.
   */
  body?: ReadonlySet<string>;
  /**
   * Where in the body the call's value is, when the call runs a project
   * helper. Null when suss can't tell what the helper returns, and then
   * no read counts.
   */
  placeInBody?: readonly string[] | null | undefined;
  /** The members a test on which decides which response a branch sees. */
  statusMembers: StatusMembers;
}

/**
 * What a call of a project helper gives, as the place in the response of
 * the requests the helper makes: `[]` for the response itself, `["json"]`
 * for the parsed body. Null when the helper returns something else, or a
 * different place on another path.
 */
export function placeOfHelperCall(
  call: CallExpression,
  requests: ReadonlySet<Node>,
  members: ResponseMembers,
  resolution: ResolutionStore,
): readonly string[] | null {
  const reading = responseReading(
    (node) => requests.has(node),
    bodyMethodsOf(members.responseSemantics),
    resolution,
    "wantedSource",
  );
  return placesInResponse([call], reading)(call);
}

/**
 * The fields the enclosing function reads off an already-decoded value
 * (such as `JSON.parse(record.body)`), as a `TypeShape` record with the
 * same optionality and `requiredAnyOf` rules HTTP response reads use.
 */
export function collectValueReadShape(
  value: Node,
  resolution: ResolutionStore,
): TypeShape | null {
  const func = declaringFunctionOf(value);
  if (func === null) {
    return null;
  }
  const target = peelValue(value);
  const reads = storeReads(
    func,
    (node) => node === target,
    new Set(),
    resolution,
    0,
  );
  return readShapeOf(reads.map(({ read }) => read));
}

export type ClientValueTests = NonNullable<HttpMetadata["valueTests"]>;

export interface ClientResponseReads {
  fieldAccesses: (TypeShape | null)[];
  valueTests: ClientValueTests;
}

export interface ClientResponseReadsOptions {
  callExpr: CallExpression;
  func: Node;
  branches: readonly BranchEnding[];
  members: ResponseMembers;
  resolution?: ResolutionStore | undefined;
}

/**
 * For a client function, the fields each branch reads off the response, and
 * every comparison of a response body field with a fixed value, in a branch
 * condition or anywhere else.
 */
export function collectClientResponseReads(
  options: ClientResponseReadsOptions,
): ClientResponseReads {
  const { callExpr, func, branches, members, resolution } = options;
  if (resolution === undefined) {
    return { fieldAccesses: branches.map(() => null), valueTests: [] };
  }
  const bodyDepth = membersToBody(members);
  const reads = storeReads(
    func,
    (node) => node === callExpr,
    bodyMethodsOf(members.responseSemantics),
    resolution,
    bodyDepth,
  );
  return {
    fieldAccesses: readsPerBranch(reads, [], branches, members),
    valueTests: valueTestsInReads(reads, members, resolution),
  };
}

/**
 * For a client function, the fields each branch reads off the response,
 * in the order the branches were given. A read goes on the branches
 * `readsOn` puts it on. Without a store nothing says where a value came
 * from, so no branch reads anything.
 */
export function collectClientFieldAccesses(
  callExpr: CallExpression,
  func: Node,
  branches: readonly BranchEnding[],
  members: ResponseMembers,
  resolution?: ResolutionStore,
): (TypeShape | null)[] {
  return collectClientResponseReads({
    callExpr,
    func,
    branches,
    members,
    resolution,
  }).fieldAccesses;
}

function comparedLiteralOf(
  node: Node | undefined,
  resolution: ResolutionStore,
): string | number | boolean | null {
  if (node === undefined) {
    return null;
  }
  const evaluated = evaluatedValue(node, resolution);
  const str = literalOf(evaluated);
  if (str !== null) {
    return str;
  }
  const constant = settledConstantOf(evaluated);
  return typeof constant === "number" || typeof constant === "boolean"
    ? constant
    : null;
}

function equalityOpOf(kind: SyntaxKind): "eq" | "neq" | null {
  if (
    kind === SyntaxKind.EqualsEqualsEqualsToken ||
    kind === SyntaxKind.EqualsEqualsToken
  ) {
    return "eq";
  }
  return kind === SyntaxKind.ExclamationEqualsEqualsToken ||
    kind === SyntaxKind.ExclamationEqualsToken
    ? "neq"
    : null;
}

function valueTestsInReads(
  reads: readonly FieldRead[],
  members: ResponseMembers,
  resolution: ResolutionStore,
): ClientValueTests {
  if (members.placeInBody === null) {
    return [];
  }
  const bodyDepth = membersToBody(members);
  const prefix = members.placeInBody ?? [];
  const seen = new Set<string>();
  const out: ClientValueTests = [];
  const recordTest = (
    path: string[],
    op: "eq" | "neq",
    value: string | number | boolean,
  ): void => {
    const key = JSON.stringify([path, op, value]);
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ path, op, value });
    }
  };

  for (const { node, read } of reads) {
    const inBody =
      read.path.length > bodyDepth &&
      (bodyDepth === 0 ||
        (read.path[0] !== undefined && isBodyMember(read.path[0], members)));
    if (!inBody) {
      continue;
    }
    const bodyPath = [...prefix, ...read.path.slice(bodyDepth)];
    const expr = climbSyntax(node);
    const parent = expr.getParent();
    if (parent !== undefined && Node.isBinaryExpression(parent)) {
      const op = equalityOpOf(parent.getOperatorToken().getKind());
      if (op !== null) {
        const other =
          climbSyntax(parent.getLeft()) === expr
            ? parent.getRight()
            : climbSyntax(parent.getRight()) === expr
              ? parent.getLeft()
              : undefined;
        const value = comparedLiteralOf(other, resolution);
        if (value !== null) {
          recordTest(bodyPath, op, value);
        }
      }
      continue;
    }
    if (
      parent !== undefined &&
      Node.isCallExpression(parent) &&
      parent.getArguments().length === 1 &&
      climbSyntax(parent.getArguments()[0] as Node) === expr
    ) {
      const callee = parent.getExpression();
      if (
        Node.isPropertyAccessExpression(callee) &&
        callee.getName() === "includes"
      ) {
        const receiver = peelValue(callee.getExpression());
        if (Node.isArrayLiteralExpression(receiver)) {
          for (const element of receiver.getElements()) {
            const value = comparedLiteralOf(element, resolution);
            if (value !== null) {
              recordTest(bodyPath, "eq", value);
            }
          }
        }
      }
    }
  }
  return out;
}

/** How many members lead to the body: none when the call resolves to the body itself. */
function membersToBody({ body }: ResponseMembers): number {
  return body?.size === 0 ? 0 : 1;
}

/**
 * The fields a helper reads off the parameter it was handed the response
 * in, for each of its branches. `prefix` says where that value is in the
 * response: empty for the response itself, `["json"]` for the body
 * `res.json()` parsed.
 */
export function collectParameterFieldAccesses(
  parameter: string,
  prefix: readonly string[],
  func: Node,
  branches: readonly BranchEnding[],
  resolution: ResolutionStore,
  members: ResponseMembers,
): (TypeShape | null)[] {
  const handed = (node: Node): boolean => {
    const declaration = parameterDeclarationOf(node);
    return (
      declaration !== null &&
      declaration.getParent() === func &&
      declaration.getName() === parameter
    );
  };
  const bodyMethods =
    prefix.length === 0
      ? bodyMethodsOf(members.responseSemantics)
      : new Set<string>();
  const reads = storeReads(
    func,
    handed,
    bodyMethods,
    resolution,
    prefix.length === 0 ? membersToBody(members) : 0,
  );
  return readsPerBranch(reads, prefix, branches, members);
}

function bodyMethodsOf(semantics?: ResponsePropertyMapping[]): Set<string> {
  return new Set(
    (semantics ?? [])
      .filter((m) => m.access === "method" && m.semantics.type === "body")
      .map((m) => m.name),
  );
}

function readsPerBranch(
  reads: readonly FieldRead[],
  prefix: readonly string[],
  branches: readonly BranchEnding[],
  members: ResponseMembers,
): (TypeShape | null)[] {
  if (members.placeInBody === null) {
    return branches.map(() => null);
  }
  const start = [...(members.placeInBody ?? []), ...prefix];
  // Off the parsed body, every name is a field of it. A read of the whole
  // response stays, because a default made from it isn't a fixed value.
  const bodyReads = reads.filter(
    ({ read: { path } }) =>
      prefix.length > 0 ||
      path[0] === undefined ||
      isBodyMember(path[0], members),
  );
  const decides = decidesResponse(members.statusMembers);
  return branches.map((branch) =>
    readShapeOf(
      bodyReads
        .filter(({ site }) => readsOn(site, branch, decides))
        .map(({ read }) => ({
          ...read,
          path: [...start, ...read.path],
          nullSafeAt: stepsPast(start.length, read.nullSafeAt),
          shownAt: stepsPast(start.length, read.shownAt),
          thrownWithoutAt: stepsPast(start.length, read.thrownWithoutAt),
          readElsewhere: start.length + (read.readElsewhere ?? 0),
        })),
      branch,
    ),
  );
}

/** A read's steps, once `members` are in front of its path. */
function stepsPast(
  members: number,
  steps: ReadonlySet<number> | undefined,
): ReadonlySet<number> {
  return new Set([...(steps ?? [])].map((step) => members + step));
}

/** What a response is assumed to say about itself when its pack doesn't tell. */
const NOT_BODY = new Set(["status", "statusCode", "ok", "headers"]);

/**
 * Whether a member read off the response gives the body. Libraries add
 * members to their response, such as fetch's `statusText`, so one the
 * pack doesn't list as the body's isn't a field of the body.
 */
export function isBodyMember(
  member: string,
  { body, responseSemantics = [] }: ResponseMembers,
): boolean {
  if (body === undefined) {
    return (
      !NOT_BODY.has(member) &&
      !responseSemantics.some((listed) => listed.name === member)
    );
  }
  return body.size === 0 || body.has(member);
}
