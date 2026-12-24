/**
 * requestPathTests.ts: which outcomes of a function that runs in front
 * of many routes depend on the path the request is for.
 *
 *   if (request.nextUrl.pathname.startsWith("/admin") && !session) {
 *     return NextResponse.json({ error: "no" }, { status: 401 });
 *   }
 *
 * That 401 happens on `/admin/users` and never on `/health`, though the
 * function runs in front of both. Each condition on the way to an outcome
 * is followed back to what it reads, through names, through the project's
 * own functions, and through the calls whose arguments include the path.
 */

import { Node } from "ts-morph";

import { conditionNodeOf } from "./conditions.js";
import { isFunctionRoot } from "./discovery/shared.js";
import {
  declaresALocal,
  isWrittenAgain,
  writeNodesOf,
  writesThroughLocal,
} from "./facts/assignments.js";
import { nodeId } from "./facts/extract.js";
import { classifyStop, declarationsBehind } from "./resolve/unfollowedCall.js";
import { projectFunctionCalled } from "./terminals/helperResolution.js";
import { bindingStepsOf, takenApartBy } from "./walk/bindingPattern.js";
import { keyNameOf, propertyNameOf } from "./walk/propertyName.js";
import { testsAround, testsIn } from "./walk/testsAround.js";
import { peelValue } from "./walk/unwrap.js";

import type { UnfollowedReason } from "@suss/behavioral-ir";
import type { RawBranch } from "@suss/extractor";
import type {
  CallExpression,
  ElementAccessExpression,
  Expression,
  NewExpression,
  ObjectLiteralElementLike,
  ObjectLiteralExpression,
  ParameterDeclaration,
  PropertyAccessExpression,
} from "ts-morph";
import type { ConditionNode, FunctionRoot } from "./conditions.js";
import type { LocalDeclaration } from "./facts/assignments.js";
import type { ResolutionStore } from "./facts/store.js";
import type { ResolveCallee } from "./terminals/helperResolution.js";
import type { FoundTerminal } from "./terminals/shared.js";

export interface PathReading {
  func: FunctionRoot;
  terminals: readonly FoundTerminal[];
  /** What `func` reads the path from, as properties of its first parameter. */
  requestPath: readonly string[];
  resolution: ResolutionStore;
  resolveCallee: ResolveCallee | undefined;
}

/** The branches, with the first test of the request's path each one depends on. */
export function withRequestPathTests(
  branches: readonly RawBranch[],
  reading: PathReading,
): RawBranch[] {
  const reader = new PathReader(reading);
  // The location object is the one thing a branch shares with its terminal.
  const terminalAt = new Map(
    reading.terminals.map((one) => [one.terminal.location, one]),
  );
  return branches.map((branch) => {
    const terminal = terminalAt.get(branch.location);
    const test =
      testsOf(branch, terminal, reading.func).find((one) =>
        reader.conditionReadsPath(one),
      ) ?? helperTestingPath(terminal, reader);
    return test === null
      ? branch
      : { ...branch, testsRequestPath: textOf(test) };
  });
}

/**
 * What each condition of a branch tests. "The loop above ended" and "the
 * `try` failed" have no expression. For those it's every test in a loop
 * or a `try` that begins before the branch's own code, and every call in
 * the `try`, since a call can throw for some paths.
 */
function testsOf(
  branch: RawBranch,
  terminal: FoundTerminal | undefined,
  func: FunctionRoot,
): ConditionNode[] {
  const written = branch.conditions
    .map(conditionNodeOf)
    .filter((node) => node !== null);
  const isUnread = branch.conditions.some(
    (one) => one.structured === null && conditionNodeOf(one) === null,
  );
  return isUnread && terminal !== undefined
    ? [...written, ...testsLeavingBefore(terminal.node, func)]
    : written;
}

function testsLeavingBefore(node: Node, func: FunctionRoot): Expression[] {
  return func
    .getDescendants()
    .filter((one) => one.getStart() < node.getStart())
    .flatMap((one) => {
      if (Node.isTryStatement(one)) {
        const calls = one.getTryBlock().getDescendants().filter(isCall);
        return [...testsIn(one), ...calls];
      }
      return Node.isIterationStatement(one) || Node.isLabeledStatement(one)
        ? testsIn(one)
        : [];
    });
}

/**
 * The call a response is returned through, when the function it calls
 * reads the path. That function's own conditions aren't on the branch.
 */
function helperTestingPath(
  terminal: FoundTerminal | undefined,
  reader: PathReader,
): Node | null {
  const node = terminal?.node;
  const returned = Node.isReturnStatement(node)
    ? node.getExpression()
    : Node.isArrowFunction(node)
      ? node.getBody()
      : undefined;
  return returned !== undefined && reader.readsPath(returned) ? returned : null;
}

const LONGEST_TEXT = 100;

function textOf(node: Node): string {
  const written = Node.isCaseClause(node)
    ? node.getExpression().getText()
    : node.getText();
  const text = written.replace(/\s+/g, " ");
  return text.length > LONGEST_TEXT
    ? `${text.slice(0, LONGEST_TEXT)}...`
    : text;
}

/** A function being read, and which of its parameters is the request. */
interface GivenRequest {
  func: Node;
  position: number;
}

/** Whether a value is the request's path, an object the path can be read off, or neither. */
type PathIn = "path" | "whole" | "no";

/** What a value comes to when any of these may be the one it has. */
function mostOf(reads: readonly PathIn[]): PathIn {
  if (reads.includes("path")) {
    return "path";
  }
  return reads.includes("whole") ? "whole" : "no";
}

const pathIfAny = (reads: PathIn): PathIn => (reads === "no" ? "no" : "path");

/** Some property that a URL doesn't have, when it no longer matters which. */
const ANOTHER = "*";

const mayBe = (read: string, written: string): boolean =>
  read === written || read === ANOTHER;

/** The parts of a URL other than its path, so `url.searchParams` says nothing about it. */
const BESIDE_THE_PATH: ReadonlySet<string> = new Set([
  "searchParams",
  "search",
  "origin",
  "host",
  "hostname",
  "protocol",
  "port",
  "hash",
]);

/** Why suss stops at a call to a function that a library declares. */
const FROM_A_LIBRARY: ReadonlySet<UnfollowedReason> = new Set([
  "outsideRun",
  "noDeclaration",
]);

type Call = CallExpression | NewExpression;

const isCall = (node: Node | undefined): node is Call =>
  Node.isCallExpression(node) || Node.isNewExpression(node);

class PathReader {
  readonly unit: GivenRequest;
  private readonly paths: readonly string[][];
  /** How many properties the longest way to the path reads. */
  private readonly depth: number;
  private readonly resolution: ResolutionStore;
  private readonly resolveCallee: ResolveCallee | undefined;
  /**
   * What has been read already, by the function it was read in. While a
   * value is being read, this has what is known of it so far, so
   * `path = path.trim()` and a function that calls itself come to an end.
   */
  private readonly known = new Map<string, PathIn>();
  /** The names in the middle of being read, with the properties each was first read for. */
  private readonly beingRead = new Map<LocalDeclaration, readonly string[]>();
  private readonly ofUrl: ReadonlySet<string>;

  constructor(reading: PathReading) {
    this.unit = { func: reading.func, position: 0 };
    this.paths = reading.requestPath.map((one) => one.split("."));
    this.depth = Math.max(0, ...this.paths.map((path) => path.length));
    this.ofUrl = new Set([...this.paths.flat(), ...BESIDE_THE_PATH]);
    this.resolution = reading.resolution;
    this.resolveCallee = reading.resolveCallee;
  }

  conditionReadsPath(node: ConditionNode): boolean {
    if (!Node.isCaseClause(node)) {
      return this.readsPath(node);
    }
    const subject = node.getFirstAncestor(Node.isSwitchStatement);
    return [node.getExpression(), subject?.getExpression()].some(
      (part) => part !== undefined && this.readsPath(part),
    );
  }

  /** Whether a node of the function in front of the routes depends on the path. */
  readsPath(node: Node): boolean {
    const reads = this.pathIn(node, this.unit) === "path";
    if (reads) {
      this.forgetUnfinished();
    }
    return reads;
  }

  /** Something read halfway through another value may have missed the path that value came to. */
  private forgetUnfinished(): void {
    for (const [key, reads] of this.known) {
      if (reads !== "path") {
        this.known.delete(key);
      }
    }
  }

  /** What an expression comes to, or the properties `taken` off it. */
  private pathIn(
    written: Node,
    within: GivenRequest,
    taken: readonly string[] = [],
  ): PathIn {
    const node = peelValue(written);
    if (isCall(node)) {
      return this.callReadsPath(node, taken, within) ? "path" : "no";
    }
    if (
      Node.isIdentifier(node) ||
      Node.isPropertyAccessExpression(node) ||
      Node.isElementAccessExpression(node)
    ) {
      return this.valueRead(node, within, taken);
    }
    if (Node.isObjectLiteralExpression(node)) {
      return this.objectRead(node, within, taken);
    }
    const parts = node.forEachChildAsArray();
    return parts.some((part) => this.pathIn(part, within, taken) === "path")
      ? "path"
      : "no";
  }

  private objectRead(
    node: ObjectLiteralExpression,
    within: GivenRequest,
    taken: readonly string[],
  ): PathIn {
    const [first, ...rest] = taken;
    const reads = node.getProperties().map((member) => {
      const name = propertyNameOf(member);
      if (first !== undefined && name !== null && !mayBe(first, name)) {
        return "no";
      }
      return Node.isSpreadAssignment(member)
        ? this.pathIn(member.getExpression(), within, taken)
        : this.pathIn(valueOfMember(member), within, rest);
    });
    return mostOf(reads);
  }

  private valueRead(
    node: Node,
    within: GivenRequest,
    taken: readonly string[],
  ): PathIn {
    // After `at = at.nextUrl`, the store can still take `at.pathname` for
    // a property of what `at` was first.
    const read = readOffLocal(node);
    if (read !== null && isSetLater(read.local)) {
      const { local, properties } = read;
      return this.sourceRead(local, within, [...properties, ...taken]);
    }

    const found =
      this.resolution.sourcesOf([node], "wantedInputRead").get(node) ?? [];
    return mostOf(
      found.map(({ node: source, leaf }) =>
        source === null
          ? "no"
          : this.sourceRead(source, within, [...leaf.path, ...taken]),
      ),
    );
  }

  private sourceRead(
    source: Node,
    within: GivenRequest,
    properties: readonly string[],
  ): PathIn {
    const name = localBehind(source);
    if (name !== null) {
      return this.nameRead(name, within, this.nearby(name, properties));
    }
    if (!mayReadRequest(source, within)) {
      return "no";
    }

    const key = [keyOf(within), nodeId(source), ...properties].join(" ");
    const known = this.known.get(key);
    if (known !== undefined) {
      return known;
    }
    this.known.set(key, "no");
    const reads = this.pathIn(source, within, properties);
    this.known.set(key, reads);
    return reads;
  }

  /**
   * The properties worth telling apart. `at = at.next; at = at.child`
   * reads one more each time round, and would go on for every order of
   * them. So a name that's being read already keeps the ones a URL has
   * and the ones it was first read for.
   */
  private nearby(
    name: LocalDeclaration,
    properties: readonly string[],
  ): readonly string[] {
    const near = properties.slice(0, this.depth);
    const asked = this.beingRead.get(name);
    return asked === undefined
      ? near
      : near.map((one) =>
          this.ofUrl.has(one) || asked.includes(one) ? one : ANOTHER,
        );
  }

  private nameRead(
    name: LocalDeclaration,
    within: GivenRequest,
    taken: readonly string[],
  ): PathIn {
    const key = [keyOf(within), nodeId(name), ...taken].join(" ");
    const known = this.known.get(key);
    if (known !== undefined) {
      return known;
    }

    this.known.set(key, "no");
    const isOutermost = !this.beingRead.has(name);
    if (isOutermost) {
      this.beingRead.set(name, taken);
    }
    const start = this.startRead(name, within, taken);
    this.known.set(key, start);
    const reads = mostOf([start, this.writesRead(name, within, taken)]);
    this.known.set(key, reads);
    if (isOutermost) {
      this.beingRead.delete(name);
    }
    return reads;
  }

  /** What a local is declared with. */
  private startRead(
    name: LocalDeclaration,
    within: GivenRequest,
    taken: readonly string[],
  ): PathIn {
    const declared = Node.isBindingElement(name) ? takenApartBy(name) : name;
    const properties = [...propertiesTo(name), ...taken];
    if (Node.isParameterDeclaration(declared)) {
      return isRequest(declared, within) ? this.pathUnder(properties) : "no";
    }
    const value = valueWrittenBy(declared);
    return value === undefined ? "no" : this.pathIn(value, within, properties);
  }

  /** What a local is set to after its declaration, as in `path += "/"`. */
  private writesRead(
    name: LocalDeclaration,
    within: GivenRequest,
    taken: readonly string[],
  ): PathIn {
    const writes = [...writeNodesOf(name), ...writesThroughLocal(name)];
    const reads = writes.map((write) => {
      const rest = takenOffWrite(write, taken);
      if (rest === null) {
        return "no";
      }
      return this.isUnderPathTest(write, within)
        ? "path"
        : this.writeRead(write, within, rest);
    });
    return mostOf(reads);
  }

  private writeRead(
    write: Node,
    within: GivenRequest,
    taken: readonly string[],
  ): PathIn {
    const value = valueWrittenBy(write);
    if (value === undefined) {
      return "no";
    }
    // Which part of `request` a pattern gives the name isn't followed.
    return writesPattern(write)
      ? pathIfAny(this.pathIn(value, within))
      : this.pathIn(value, within, taken);
  }

  /** Whether the path decides if a write runs, as in `if (path === "/admin") { refuse = true; }`. */
  private isUnderPathTest(write: Node, within: GivenRequest): boolean {
    return testsAround(write, within.func).some(
      (test) => this.pathIn(test, within) === "path",
    );
  }

  private pathUnder(properties: readonly string[]): PathIn {
    const agreeing = this.paths.filter((path) =>
      path.every(
        (name, at) => at >= properties.length || properties[at] === name,
      ),
    );
    if (agreeing.length === 0) {
      return "no";
    }
    return agreeing.some((path) => path.length <= properties.length)
      ? "path"
      : "whole";
  }

  /** Whether what a call gives back, or the property `taken` off it, depends on the path. */
  private callReadsPath(
    call: Call,
    taken: readonly string[],
    within: GivenRequest,
  ): boolean {
    if (taken.some((name) => BESIDE_THE_PATH.has(name))) {
      return false;
    }
    const callee = call.getExpression();
    const args = argumentsRead(call).map((arg) => this.pathIn(arg, within));
    const receiver = Node.isPropertyAccessExpression(callee)
      ? callee.getExpression()
      : callee;
    const on = this.pathIn(receiver, within);
    if (on === "path" || args.includes("path")) {
      return true;
    }
    // `request.json()` reads the body, and `request.nextUrl.clone()` is
    // another URL with the same path.
    if (on === "whole" && Node.isPropertyAccessExpression(receiver)) {
      return true;
    }
    return (
      args.includes("whole") &&
      (this.pathUnder(taken) === "path" || this.calledWithRequest(call, args))
    );
  }

  /**
   * Whether a function given the whole request reads its path. One of the
   * project's is read. A function imported from a library is taken to read
   * something else, as `getToken({ req })` reads a cookie, and any other,
   * such as one a library's factory built, may read the path.
   */
  private calledWithRequest(call: Call, args: readonly PathIn[]): boolean {
    const helper = Node.isCallExpression(call)
      ? projectFunctionCalled(call, this.resolveCallee)
      : null;
    if (helper === null) {
      const callee = call.getExpression().getSymbol();
      return !FROM_A_LIBRARY.has(classifyStop(declarationsBehind(callee)));
    }
    return args.some(
      (arg, position) =>
        arg === "whole" && this.helperReadsPath({ func: helper, position }),
    );
  }

  private helperReadsPath(helper: GivenRequest): boolean {
    const key = keyOf(helper);
    const known = this.known.get(key);
    if (known !== undefined) {
      return known === "path";
    }
    this.known.set(key, "no");
    const body = (helper.func as FunctionRoot).getBody();
    const reads = body === undefined ? "no" : this.pathIn(body, helper);
    this.known.set(key, reads);
    return reads === "path";
  }
}

function keyOf({ func, position }: GivenRequest): string {
  return `${nodeId(func)}:${position}`;
}

/** `new URL("/login", request.url)` takes the host from its base and not the path. */
function argumentsRead(call: Call): Node[] {
  const args = call.getArguments();
  return Node.isNewExpression(call) && call.getExpression().getText() === "URL"
    ? args.slice(0, args.length > 1 ? 1 : undefined)
    : args;
}

/** The local a source is, or that it reads when suss didn't settle on one of its values. */
function localBehind(source: Node): LocalDeclaration | null {
  if (declaresALocal(source)) {
    return source;
  }
  const declarations = Node.isIdentifier(source)
    ? source.getSymbol()?.getDeclarations()
    : undefined;
  return declarations?.find(declaresALocal) ?? null;
}

const isSetLater = (local: LocalDeclaration): boolean =>
  isWrittenAgain(local) || writesThroughLocal(local).length > 0;

/**
 * What is still read off the value a write gives, or null when the write
 * sets another member. `at.url = request.nextUrl` leaves `pathname` of
 * `at.url.pathname`.
 */
function takenOffWrite(
  write: Node,
  taken: readonly string[],
): readonly string[] | null {
  const target = Node.isBinaryExpression(write)
    ? readOffLocal(peelValue(write.getLeft()))
    : null;
  const set = target?.properties ?? [];
  const isRead = set.every((name, at) => {
    const read = taken[at];
    return read === undefined || mayBe(read, name);
  });
  return isRead ? taken.slice(set.length) : null;
}

/** The local that `at.next.id` starts from, and the properties read off it. */
function readOffLocal(
  node: Node,
): { local: LocalDeclaration; properties: string[] } | null {
  if (
    Node.isPropertyAccessExpression(node) ||
    Node.isElementAccessExpression(node)
  ) {
    const read = readOffLocal(peelValue(node.getExpression()));
    const name = propertyRead(node);
    return read === null || name === null
      ? read
      : { local: read.local, properties: [...read.properties, name] };
  }
  const local = localBehind(node);
  return local === null ? null : { local, properties: [] };
}

function propertyRead(
  node: PropertyAccessExpression | ElementAccessExpression,
): string | null {
  const key = Node.isPropertyAccessExpression(node)
    ? node.getNameNode()
    : node.getArgumentExpression();
  return key === undefined ? null : keyNameOf(key);
}

/** A function reads the request it isn't given only when it's written where it can see it. */
function mayReadRequest(source: Node, { func }: GivenRequest): boolean {
  return isFunctionRoot(source)
    ? source.getFirstAncestor((outer) => outer === func) !== undefined
    : Node.isExpression(source);
}

function isRequest(
  parameter: ParameterDeclaration,
  { func, position }: GivenRequest,
): boolean {
  return (
    parameter.getParent() === func &&
    Node.isParametered(func) &&
    func.getParameters()[position] === parameter
  );
}

/** The properties a pattern reads on the way to a name. */
function propertiesTo(name: LocalDeclaration): string[] {
  const steps = Node.isBindingElement(name) ? bindingStepsOf(name) : null;
  return (steps ?? []).map((step) =>
    step.kind === "property" ? step.name : String(step.index),
  );
}

/** The expression a declaration, an assignment or a loop takes its value from. */
function valueWrittenBy(write: Node): Node | undefined {
  if (Node.isBinaryExpression(write)) {
    return write.getRight();
  }
  if (Node.isForOfStatement(write)) {
    return write.getExpression();
  }
  if (!Node.isVariableDeclaration(write)) {
    return undefined;
  }
  const loop = write.getParent().getParent();
  return Node.isForOfStatement(loop)
    ? loop.getExpression()
    : write.getInitializer();
}

function writesPattern(write: Node): boolean {
  const target = Node.isBinaryExpression(write) ? write.getLeft() : undefined;
  return (
    Node.isObjectLiteralExpression(target) ||
    Node.isArrayLiteralExpression(target)
  );
}

function valueOfMember(member: ObjectLiteralElementLike): Node {
  if (Node.isShorthandPropertyAssignment(member)) {
    return member.getNameNode();
  }
  return Node.isPropertyAssignment(member)
    ? member.getInitializerOrThrow()
    : member;
}
