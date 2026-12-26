/**
 * The fields of the response a Python client reads on each of its paths.
 *
 *   resp = requests.get(f"{BASE}/orders/{order_id}")
 *   order = resp.json()
 *   return order["customer_name"]
 *
 * A read is a subscript or a `.get` with a key the evaluator settles to
 * one string. The walk in `@suss/resolution` says where the value it is
 * read off came from, and `everyPlaceInResponse` follows that back through
 * the response's body members and the standard library's decoders to
 * the request. Only a read under one of the pack's body members is a
 * field of the body. Each read goes on the paths `readsOn` puts it on.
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

import { children, field, isFunction, NodeSet } from "./ast.js";
import { factSourceOf } from "./factSource.js";
import { sourcesOf } from "./facts/resolve.js";
import { callArguments } from "./facts/values.js";
import { effectSitesIn } from "./paths/effects.js";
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
import type { PyNode } from "./parser.js";

/** What reading a caller's response needs. */
export interface ResponseReads {
  /** The request call whose response the caller has. */
  request: PyNode;
  /** The response's members that give its body, as the pack lists them. */
  bodyMembers: readonly string[];
  /** The members a test on which decides which response a read sees. */
  statusMembers: StatusMembers;
  facts: Database;
}

/** The branches, each with the body fields read on it. */
export function withResponseReads(
  branches: readonly RawBranch[],
  body: PyNode,
  reads: ResponseReads,
): RawBranch[] {
  const found = readsIn(body, reads.facts);
  if (found.length === 0) {
    return [...branches];
  }
  const reading = responseReading(reads);
  const placesOf = everyPlaceInResponse(found, reading);
  const placed = found
    .map((node) => ({ node, paths: placesOf(node) }))
    .filter(({ paths }) => areInBody(paths, reads.bodyMembers));
  const fallbacks = fallbackReading(
    new NodeSet(placed.map(({ node }) => node)),
    reads.facts,
  );
  const inDefaults = namesInDefaults(body, fallbacks).map((node) => ({
    node,
    paths: placesOf(node),
  }));
  const taken = [...placed, ...inDefaults];
  const siteOf = effectSitesIn(
    body,
    taken.map(({ node }) => node),
    reads.facts,
  );
  const fieldReads = taken.flatMap(({ node, paths }) => {
    const whenMissing = whenMissingAt(node, fallbacks);
    const site = siteOf(node);
    return readsAtPlaces(
      paths.map((path) => [{ path, whenMissing }]),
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

/**
 * How Python writes a fallback and a test, for the shared rule on what a
 * read does when the key is missing. `fieldReads` says which calls read a
 * field, since `client.get(url, body["id"])` gives no default.
 */
function fallbackReading(
  fieldReads: NodeSet,
  facts: Database,
): DefaultNamesReading<PyNode> {
  return {
    childrenOf: (node) => children(node).filter((child) => !isFunction(child)),
    // In `body.get("id")` the parser calls `get` an identifier too.
    isName: (node) =>
      node.type === "identifier" &&
      (node.parent === null || field(node.parent, "attribute")?.id !== node.id),
    readOff: (node) =>
      fieldReads.has(node) ? (keyRead(node, facts)?.from ?? null) : null,
    idOf: (node) => node.id,
    around: ({ parent }) => {
      const around = parent?.type === "argument_list" ? parent.parent : parent;
      return around?.type === "block" ? null : around;
    },
    peeled: peelValue,
    fallbackAt: (node) => {
      if (fieldReads.has(node)) {
        return defaultGivenTo(node);
      }
      const sides = operandsOf(node, "or");
      return sides === null
        ? null
        : { first: sides.left, otherwise: sides.right };
    },
    testedBy: (node) =>
      node.type === "conditional_expression"
        ? node.namedChild(1)
        : (operandsOf(node, "and")?.left ?? null),
    throwsWhenMissing: (read) => read.type === "subscript",
  };
}

function operandsOf(
  node: PyNode,
  operator: "and" | "or",
): { left: PyNode; right: PyNode } | null {
  if (
    node.type !== "boolean_operator" ||
    field(node, "operator")?.text !== operator
  ) {
    return null;
  }
  const left = field(node, "left");
  const right = field(node, "right");
  return left === null || right === null ? null : { left, right };
}

/** The `b` of `value.get("a", b)`. A default of `None` is what `get` gives back without one. */
function defaultGivenTo(read: PyNode): Fallback<PyNode> | null {
  const given = read.type === "call" ? callArguments(read)[1] : undefined;
  return given?.kind !== "positional" || given.node.type === "none"
    ? null
    : { first: null, otherwise: given.node, alwaysRuns: true };
}

/** Every read of a settled key in the body. A nested function's reads are its own. */
function readsIn(body: PyNode, facts: Database): PyNode[] {
  const found: PyNode[] = [];
  const visit = (node: PyNode): void => {
    if (keyRead(node, facts) !== null) {
      found.push(node);
    }
    for (const child of children(node)) {
      if (!isFunction(child)) {
        visit(child);
      }
    }
  };
  visit(body);
  return found;
}

/** `value["key"]` or `value.get("key")`: what is read, and the key. */
function keyRead(
  node: PyNode,
  facts: Database,
): { from: PyNode; key: string } | null {
  if (node.type === "subscript") {
    const from = field(node, "value");
    const index = field(node, "subscript");
    const key = index === null ? null : stringValueOf(index, facts);
    return from === null || key === null ? null : { from, key };
  }
  const callee = node.type === "call" ? field(node, "function") : null;
  if (
    callee?.type !== "attribute" ||
    field(callee, "attribute")?.text !== "get"
  ) {
    return null;
  }
  const from = field(callee, "object");
  const [first] = callArguments(node);
  const key =
    first?.kind === "positional" ? stringValueOf(first.node, facts) : null;
  return from === null || key === null ? null : { from, key };
}

function responseReading(reads: ResponseReads): ResponseReading<PyNode> {
  const { facts } = reads;
  // A name is keyed by its scope, so two reads of it share a key; the
  // position keeps them apart.
  const idOf = (node: PyNode): string =>
    `${resolutionKeyOf(node, facts) ?? node.type}@${node.startIndex}:${node.endIndex}`;
  const requestId = idOf(reads.request);
  return {
    idOf,
    stopsOf: (values, endsAt) => {
      const keyed = values.flatMap((value) => {
        const key = resolutionKeyOf(value, facts);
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
      stop.tree.rootNode.id === read.tree.rootNode.id &&
      stop.startIndex > read.endIndex,
  };
}

type Hop = (node: PyNode, reads: ResponseReads) => ReadHop<PyNode> | null;

/** What each kind of node is taken from, when it is a value taken from another. */
const HOPS: Record<string, Hop> = {
  subscript: keyHop,
  call: (node, reads) => keyHop(node, reads) ?? callHop(node, reads),
  attribute: (node, reads) => memberHop(node, reads),
  await: unwrapped,
  parenthesized_expression: unwrapped,
};

function keyHop(node: PyNode, reads: ResponseReads): ReadHop<PyNode> | null {
  const read = keyRead(node, reads.facts);
  if (read === null) {
    return null;
  }
  const otherwise = defaultGivenTo(node)?.otherwise;
  return otherwise === undefined
    ? { from: read.from, segments: [read.key] }
    : { from: read.from, segments: [read.key], otherwise };
}

/** `{}` or `[]`: a literal default with no keys of its own. */
function isEmptyCollection(node: PyNode | null): boolean {
  return (
    node !== null &&
    (node.type === "dictionary" || node.type === "list") &&
    children(node).every((child) => child.type === "comment")
  );
}

/** `resp.json()` is the `json` of `resp`, and `json.loads(text)` is `text` decoded. */
function callHop(call: PyNode, reads: ResponseReads): ReadHop<PyNode> | null {
  const callee = field(call, "function");
  if (callee?.type === "attribute") {
    const member = memberHop(callee, reads);
    if (member !== null) {
      return member;
    }
  }
  const key = resolutionKeyOf(call, reads.facts);
  const decoded =
    key === null ? null : factSourceOf(reads.facts).decodedOf?.(key);
  const from =
    decoded === null || decoded === undefined
      ? null
      : nodeOfResolutionKey(decoded.value, reads.facts);
  return from === null ? null : { from, segments: [] };
}

/** `resp.text`, or the `resp.json` a call is made on, when the member is one of the body's. */
function memberHop(
  attribute: PyNode,
  reads: ResponseReads,
): ReadHop<PyNode> | null {
  const from = field(attribute, "object");
  const member = field(attribute, "attribute")?.text;
  return from === null ||
    member === undefined ||
    !reads.bodyMembers.includes(member)
    ? null
    : { from, segments: [member] };
}

function unwrapped(node: PyNode): ReadHop<PyNode> | null {
  const inner = node.namedChild(0);
  return inner === null ? null : { from: inner, segments: [] };
}
