/**
 * The fields of the response a Ruby client reads on each of its paths.
 *
 *   response = Faraday.get("#{BASE}/orders/#{id}")
 *   order = JSON.parse(response.body)
 *   order["customer_name"]
 *
 * A read is `value[key]`, `value.fetch(key)` or `value.dig(*keys)` with
 * keys the evaluator settles. `everyPlaceInResponse` follows the value it is
 * read off back to the request, through the pack's body members and the
 * standard library's decoders. Only a read under one of the body members
 * is a field of the body, and each read goes on the paths `readsOn` puts
 * it on.
 */

import {
  areInBody,
  decidesResponse,
  everyPlaceInResponse,
  namesInDefaults,
  readShapeOf,
  readsAtPlaces,
  readsOn,
  whenMissingAt,
} from "@suss/extractor";

import {
  children,
  field,
  isLambdaArgument,
  NodeSet,
  readCallArgs,
} from "./ast.js";
import { isClaimed } from "./claims.js";
import { decodedIn } from "./encoded.js";
import { sourcesOf } from "./facts/resolve.js";
import { implicitReturn } from "./facts/values.js";
import { effectSitesIn, methodBody } from "./paths/effects.js";
import {
  nodeOfResolutionKey,
  resolutionKeyOf,
  stringValueOf,
} from "./values/evaluator.js";
import { peelValue } from "./values/lowering.js";

import type { StatusMembers } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  DefaultNamesReading,
  Fallback,
  RawBranch,
  ReadHop,
  ResponseReading,
} from "@suss/extractor";
import type { RbNode } from "./parser.js";
import type { ReadableBody } from "./paths/effects.js";

/** What reading a caller's response needs. */
export interface ResponseReads {
  /** The request call whose response the caller has. */
  request: RbNode;
  /** The response's members that give its body, as the pack lists them. */
  bodyMembers: readonly string[];
  /** The members a test on which decides which response a read sees. */
  statusMembers: StatusMembers;
  facts: Database;
}

/** The branches, each with the body fields read on it. */
export function withResponseReads(
  branches: readonly RawBranch[],
  method: RbNode,
  reads: ResponseReads,
): RawBranch[] {
  const body = methodBody(method, { facts: reads.facts });
  const found = body === null ? [] : readsIn(body, reads.facts);
  if (body === null || found.length === 0) {
    return [...branches];
  }
  const placesOf = everyPlaceInResponse(found, responseReading(reads));
  const placed = found
    .map((node) => ({ node, paths: placesOf(node) }))
    .filter(({ paths }) => areInBody(paths, reads.bodyMembers));
  const fallbacks = fallbackReading(
    new NodeSet(placed.map(({ node }) => node)),
    reads.facts,
    (node) => ownChildren(node, body),
  );
  const inDefaults = namesInDefaults(body.body, fallbacks).map((node) => ({
    node,
    paths: placesOf(node),
  }));
  const taken = [...placed, ...inDefaults];
  const siteOf = effectSitesIn(
    body,
    taken.map(({ node }) => node),
  );
  const fieldReads = taken.flatMap(({ node, paths }) => {
    const whenMissing = whenMissingAt(node, fallbacks);
    const site = siteOf(node);
    return readsAtPlaces(
      paths.map((path) => [
        { path, nullSafeAt: stepsDug(node, path), whenMissing },
      ]),
      node.id,
    ).map((read) => ({ ...read, site }));
  });
  const decides = decidesResponse(reads.statusMembers);
  return branches.map((branch) => {
    const expectedInput = readShapeOf(
      fieldReads.filter((one) => readsOn(one.site, branch, decides)),
    );
    return expectedInput === null ? branch : { ...branch, expectedInput };
  });
}

/** The steps of `value.dig(:a, :b, :c)` after the first key, since `dig` gives nil where one is missing. */
function stepsDug(read: RbNode, path: readonly string[]): ReadonlySet<number> {
  if (methodOf(read) !== "dig") {
    return new Set();
  }
  const keys = readCallArgs(field(read, "arguments")).positional.length;
  const first = path.length - keys;
  return new Set(path.map((_, step) => step).filter((step) => step > first));
}

/**
 * How Ruby writes a fallback and a test, for the shared rule on what a
 * read does when the key is missing. `fieldReads` says which calls read a
 * field, since `client.fetch(url, body["id"])` gives no default.
 */
function fallbackReading(
  fieldReads: NodeSet,
  facts: Database,
  childrenOf: (node: RbNode) => readonly RbNode[],
): DefaultNamesReading<RbNode> {
  return {
    childrenOf,
    // In `body.fetch("id")` the parser calls `fetch` an identifier too.
    isName: (node) =>
      node.type === "identifier" &&
      (node.parent === null || field(node.parent, "method")?.id !== node.id),
    readOff: (node) =>
      fieldReads.has(node) ? (keyRead(node, facts)?.from ?? null) : null,
    idOf: (node) => node.id,
    around: ({ parent }) =>
      parent?.type === "argument_list" ? parent.parent : parent,
    peeled: peelValue,
    fallbackAt: (node) => {
      if (fieldReads.has(node)) {
        return defaultGivenTo(node);
      }
      const sides = operandsOf(node, OR);
      return sides === null
        ? null
        : { first: sides.left, otherwise: sides.right };
    },
    testedBy: (node) =>
      node.type === "conditional"
        ? field(node, "condition")
        : (operandsOf(node, AND)?.left ?? null),
    throwsWhenMissing: (read) => methodOf(read) === "fetch",
  };
}

const OR: ReadonlySet<string> = new Set(["||", "or"]);
const AND: ReadonlySet<string> = new Set(["&&", "and"]);

function operandsOf(
  node: RbNode,
  operators: ReadonlySet<string>,
): { left: RbNode; right: RbNode } | null {
  if (
    node.type !== "binary" ||
    !operators.has(field(node, "operator")?.text ?? "")
  ) {
    return null;
  }
  const left = field(node, "left");
  const right = field(node, "right");
  return left === null || right === null ? null : { left, right };
}

/** The `b` of `value.fetch(:a, b)` or `value.fetch(:a) { b }`. */
function defaultGivenTo(read: RbNode): Fallback<RbNode> | null {
  if (methodOf(read) !== "fetch") {
    return null;
  }
  const block = field(read, "block");
  if (block !== null) {
    return { first: null, otherwise: block };
  }
  const given = readCallArgs(field(read, "arguments")).positional[1];
  return given === undefined
    ? null
    : { first: null, otherwise: given, alwaysRuns: true };
}

function methodOf(node: RbNode): string | undefined {
  return node.type === "call" ? field(node, "method")?.text : undefined;
}

/** The children of a node that run as part of the method, leaving out those that are a unit of their own. */
function ownChildren(node: RbNode, read: ReadableBody): RbNode[] {
  return children(node).filter((child) => {
    const ownUnit =
      (read.stops.has(child.type) &&
        !isLambdaArgument(child) &&
        read.runsNow?.(child) !== true) ||
      isClaimed(child, read.claimed);
    return !ownUnit;
  });
}

/** Every read of settled keys in the method's own body. */
function readsIn(read: ReadableBody, facts: Database): RbNode[] {
  const found: RbNode[] = [];
  const visit = (node: RbNode): void => {
    for (const child of ownChildren(node, read)) {
      if (keyRead(child, facts) !== null) {
        found.push(child);
      }
      visit(child);
    }
  };
  visit(read.body);
  return found;
}

/** The methods that read a hash at keys, and how many leading arguments are keys. */
const KEY_METHODS: Record<string, number> = {
  fetch: 1,
  dig: Number.POSITIVE_INFINITY,
};

/** `value[key]`, `value.fetch(key)` or `value.dig(*keys)`: what is read, and the keys. */
function keyRead(
  node: RbNode,
  facts: Database,
): { from: RbNode; keys: string[] } | null {
  if (node.type === "element_reference") {
    const [from, index, ...rest] = children(node);
    const key =
      index === undefined || rest.length > 0
        ? null
        : stringValueOf(index, facts);
    return from === undefined || key === null ? null : { from, keys: [key] };
  }
  const method = methodOf(node);
  const keyCount = method === undefined ? undefined : KEY_METHODS[method];
  const from = field(node, "receiver");
  if (keyCount === undefined || from === null) {
    return null;
  }
  const { positional } = readCallArgs(field(node, "arguments"));
  const written = positional.slice(0, keyCount);
  const keys = written.flatMap((one) => stringValueOf(one, facts) ?? []);
  return keys.length === 0 || keys.length !== written.length
    ? null
    : { from, keys };
}

function responseReading(reads: ResponseReads): ResponseReading<RbNode> {
  const { facts } = reads;
  // A local is keyed by its method, so two reads of it share a key; the
  // position keeps them apart.
  const idOf = (node: RbNode): string =>
    `${resolutionKeyOf(node) ?? node.type}@${node.startIndex}:${node.endIndex}`;
  const requestId = idOf(reads.request);
  return {
    idOf,
    stopsOf: (values, endsAt) => {
      const keyed = values.flatMap((value) => {
        const key = resolutionKeyOf(value);
        return key === null ? [] : [{ value, key }];
      });
      const leaves = sourcesOf(
        facts,
        [...new Set(keyed.map(({ key }) => key))],
        "wantedInputRead",
        (member) => {
          const node = nodeOfResolutionKey(member, facts);
          return node !== null && endsAt(node);
        },
      );
      return new Map(
        keyed.map(({ value, key }) => [
          idOf(value),
          (leaves.get(key) ?? []).map((leaf) => {
            // A key computed on the way is missing from the path.
            const node =
              leaf.computedAt === null
                ? nodeOfResolutionKey(leaf.key, facts)
                : null;
            return {
              node,
              path: leaf.path,
              written: leaf.end.is === "written" || isEmptyCollection(node),
            };
          }),
        ]),
      );
    },
    isRequest: (node) => idOf(node) === requestId,
    hopOf: (node) => HOPS[node.type]?.(node, reads) ?? null,
    writtenAfter: (stop, read) =>
      stop.tree === read.tree && stop.startIndex > read.endIndex,
  };
}

type Hop = (node: RbNode, reads: ResponseReads) => ReadHop<RbNode> | null;

/** What each kind of node is taken from, when it is a value taken from another. */
const HOPS: Record<string, Hop> = {
  element_reference: keyHop,
  call: (node, reads) =>
    keyHop(node, reads) ?? memberHop(node, reads) ?? decodeHop(node),
  parenthesized_statements: (node) => {
    const [only, ...rest] = children(node);
    return only === undefined || rest.length > 0
      ? null
      : { from: only, segments: [] };
  },
};

function keyHop(node: RbNode, reads: ResponseReads): ReadHop<RbNode> | null {
  const read = keyRead(node, reads.facts);
  if (read === null) {
    return null;
  }
  const otherwise = fetchDefaultOf(node);
  return otherwise === null
    ? { from: read.from, segments: read.keys }
    : { from: read.from, segments: read.keys, otherwise };
}

const RAISING_METHODS = new Set(["raise", "fail"]);

/** What `value.fetch(key, default)` or `value.fetch(key) { default }` evaluates to when the key is missing. */
function fetchDefaultOf(read: RbNode): RbNode | null {
  if (methodOf(read) !== "fetch") {
    return null;
  }
  const block = field(read, "block");
  if (block !== null) {
    const body = field(block, "body");
    const last = body === null ? null : implicitReturn(body);
    return last === null || isRaise(last) ? null : last;
  }
  return readCallArgs(field(read, "arguments")).positional[1] ?? null;
}

function isRaise(node: RbNode): boolean {
  const peeled = peelValue(node);
  if (peeled.type === "identifier") {
    return RAISING_METHODS.has(peeled.text);
  }
  if (peeled.type !== "call") {
    return false;
  }
  const receiver = field(peeled, "receiver");
  return (
    RAISING_METHODS.has(field(peeled, "method")?.text ?? "") &&
    (receiver === null || receiver.text === "Kernel")
  );
}

/** `{}` or `[]`: a literal default with no keys of its own. */
function isEmptyCollection(node: RbNode | null): boolean {
  return (
    node !== null &&
    (node.type === "hash" || node.type === "array") &&
    children(node).every((child) => child.type === "comment")
  );
}

/** `response.body` is the `body` of `response`, when `body` is one of the pack's body members. */
function memberHop(call: RbNode, reads: ResponseReads): ReadHop<RbNode> | null {
  const from = field(call, "receiver");
  const member = field(call, "method")?.text;
  return from === null ||
    member === undefined ||
    field(call, "arguments") !== null ||
    !reads.bodyMembers.includes(member)
    ? null
    : { from, segments: [member] };
}

/** `JSON.parse(text)` is `text` decoded. */
function decodeHop(call: RbNode): ReadHop<RbNode> | null {
  const decoded = decodedIn(call);
  return decoded === null ? null : { from: decoded.value, segments: [] };
}
