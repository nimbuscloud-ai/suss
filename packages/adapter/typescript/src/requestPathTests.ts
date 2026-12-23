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
import { classifyStop, declarationsBehind } from "./resolve/unfollowedCall.js";
import { projectFunctionCalled } from "./terminals/helperResolution.js";
import { peelValue } from "./walk/unwrap.js";

import type { UnfollowedReason } from "@suss/behavioral-ir";
import type { RawBranch } from "@suss/extractor";
import type { CallExpression, NewExpression } from "ts-morph";
import type { ConditionNode, FunctionRoot } from "./conditions.js";
import type { ResolutionStore, SourceFound } from "./facts/store.js";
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
    const test =
      branch.conditions
        .map(conditionNodeOf)
        .find((node) => node !== null && reader.conditionReadsPath(node)) ??
      helperTestingPath(terminalAt.get(branch.location), reader);
    return test === null || test === undefined
      ? branch
      : { ...branch, testsRequestPath: textOf(test) };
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
  return returned !== undefined && reader.readsPath(returned, reader.unit)
    ? returned
    : null;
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
  private readonly resolution: ResolutionStore;
  private readonly resolveCallee: ResolveCallee | undefined;
  private readonly helpers = new Map<string, boolean>();

  constructor(reading: PathReading) {
    this.unit = { func: reading.func, position: 0 };
    this.paths = reading.requestPath.map((one) => one.split("."));
    this.resolution = reading.resolution;
    this.resolveCallee = reading.resolveCallee;
  }

  conditionReadsPath(node: ConditionNode): boolean {
    if (!Node.isCaseClause(node)) {
      return this.readsPath(node, this.unit);
    }
    const subject = node.getFirstAncestor(Node.isSwitchStatement);
    return [node.getExpression(), subject?.getExpression()].some(
      (part) => part !== undefined && this.readsPath(part, this.unit),
    );
  }

  readsPath(node: Node, within: GivenRequest): boolean {
    return this.pathIn(node, within) === "path";
  }

  private pathIn(written: Node, within: GivenRequest): PathIn {
    const node = peelValue(written);
    if (isCall(node)) {
      return this.callReadsPath(node, [], within) ? "path" : "no";
    }
    if (
      Node.isIdentifier(node) ||
      Node.isPropertyAccessExpression(node) ||
      Node.isElementAccessExpression(node)
    ) {
      return this.valueRead(node, within);
    }
    if (Node.isPropertyAssignment(node)) {
      const value = node.getInitializer();
      return value === undefined ? "no" : this.pathIn(value, within);
    }
    const parts = node.forEachChildAsArray().map((c) => this.pathIn(c, within));
    if (parts.includes("path")) {
      return "path";
    }
    return Node.isObjectLiteralExpression(node) && parts.includes("whole")
      ? "whole"
      : "no";
  }

  private valueRead(node: Node, within: GivenRequest): PathIn {
    const found =
      this.resolution.sourcesOf([node], "wantedInputRead").get(node) ?? [];
    const reads = found.map((source): PathIn => {
      const ended = source.node === null ? undefined : peelValue(source.node);
      if (isCall(ended)) {
        return this.callReadsPath(ended, source.leaf.path, within)
          ? "path"
          : "no";
      }
      const properties = propertiesOfRequest(source, within);
      return properties === null ? "no" : this.pathUnder(properties);
    });
    return reads.find((one) => one !== "no") ?? "no";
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
      : undefined;
    const on = receiver === undefined ? "no" : this.pathIn(receiver, within);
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
    const { func, position } = helper;
    const key = `${func.getSourceFile().getFilePath()}:${func.getPos()}:${position}`;
    const known = this.helpers.get(key);
    if (known !== undefined) {
      return known;
    }
    // A function that calls itself adds nothing on the inner call.
    this.helpers.set(key, false);
    const body = (func as FunctionRoot).getBody();
    const reads = body !== undefined && this.readsPath(body, helper);
    this.helpers.set(key, reads);
    return reads;
  }
}

/** `new URL("/login", request.url)` takes the host from its base and not the path. */
function argumentsRead(call: Call): Node[] {
  const args = call.getArguments();
  return Node.isNewExpression(call) && call.getExpression().getText() === "URL"
    ? args.slice(0, args.length > 1 ? 1 : undefined)
    : args;
}

/** The properties read off the request on the way to a value, or null when the value isn't the request's. */
function propertiesOfRequest(
  { leaf, node, parameterOf }: SourceFound,
  { func, position }: GivenRequest,
): string[] | null {
  let at = node ?? undefined;
  if (parameterOf === func && Node.isParameterDeclaration(at)) {
    return parameterAt(at) === position ? leaf.path : null;
  }
  const names: string[] = [];
  while (Node.isBindingElement(at)) {
    names.unshift((at.getPropertyNameNode() ?? at.getNameNode()).getText());
    at = at.getParent().getParent();
  }
  return names.length > 0 &&
    Node.isParameterDeclaration(at) &&
    at.getParent() === func &&
    parameterAt(at) === position
    ? [...names, ...leaf.path]
    : null;
}

function parameterAt(node: Node): number {
  const owner = node.getParent();
  return Node.isParametered(owner)
    ? owner.getParameters().findIndex((one) => one === node)
    : -1;
}
