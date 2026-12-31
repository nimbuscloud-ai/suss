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
  behindTestsInExpression,
  decidesResponse,
  everyPlaceInResponse,
  keyedReads,
  readShapeOf,
  readsOn,
  resolvedFieldWrites,
  withoutFieldsSetBefore,
} from "@suss/extractor";

import { children, field, isFunction, NodeSet } from "./ast.js";
import { factSourceOf } from "./factSource.js";
import { sourcesOf } from "./facts/resolve.js";
import { callArguments } from "./facts/values.js";
import { defaultGivenTo, keyedReading, keyRead } from "./keyedReading.js";
import { effectSitesIn } from "./paths/effects.js";
import { placeOfTest } from "./paths/testPlaces.js";
import { testsBefore } from "./presence.js";
import {
  nodeOfResolutionKey,
  resolutionKeyOf,
  stringValueOf,
} from "./values/evaluator.js";

import type { Predicate, StatusMembers } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  RawBranch,
  RawFieldWrite,
  ReadHop,
  ResponseReading,
  UnitSyntax,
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
  /** A test of the response's status, or null for a test of anything else. */
  statusTest: (test: PyNode) => Predicate | null;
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
  const rawWrites = writesIn(body, reads.facts);
  const reading = responseReading(reads);
  const placesOf = everyPlaceInResponse(
    [...found, ...rawWrites.map((write) => write.target)],
    reading,
  );
  const placed = found
    .map((node) => ({ node, paths: placesOf(node) }))
    .filter(({ paths }) => areInBody(paths, reads.bodyMembers));
  const resolvedWrites = resolvedFieldWrites(rawWrites, placesOf);
  const fieldReads = withoutFieldsSetBefore(
    keyedReads(
      body,
      { placed, placesOf },
      keyedReading(new NodeSet(placed.map(({ node }) => node)), reads.facts),
    ),
    resolvedWrites,
    PY_UNIT_SYNTAX,
    body,
    1,
  );
  const siteOf = effectSitesIn(
    body,
    fieldReads.map(({ node }) => node),
    reads.facts,
  );
  const sited = fieldReads.map(({ node, read, readGuard }) => ({
    ...read,
    site: behindTestsInExpression(siteOf(node, readGuard), {
      passed: testsBefore(node),
      statusTest: reads.statusTest,
      readsPlace: placeOfTest,
    }),
  }));
  const decides = decidesResponse(reads.statusMembers);
  return branches.map((branch) => {
    const expectedInput = readShapeOf(
      sited.filter((one) => readsOn(one.site, branch, decides)),
      branch,
    );
    return expectedInput === null ? branch : { ...branch, expectedInput };
  });
}

/** Every read of a settled key in the body. A nested function's reads are its own. */
function readsIn(body: PyNode, facts: Database): PyNode[] {
  const found: PyNode[] = [];
  const visit = (node: PyNode): void => {
    if (!isSubscriptWrite(node) && keyRead(node, facts) !== null) {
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

/** Whether `node` is the target of `data["tag"] = 1` rather than a read. `+=` is an `augmented_assignment` and still counts as a read. */
function isSubscriptWrite(node: PyNode): boolean {
  return (
    node.type === "subscript" &&
    node.parent?.type === "assignment" &&
    field(node.parent, "left")?.id === node.id
  );
}

/** Every write that sets keys on a mapping in the body: `d["k"] = v`, `d.setdefault("k", v)`, `d.update({"k": v})` / `d.update(k=v)`. */
function writesIn(body: PyNode, facts: Database): RawFieldWrite<PyNode>[] {
  const found: RawFieldWrite<PyNode>[] = [];
  const visit = (node: PyNode): void => {
    if (node.type === "assignment") {
      const left = field(node, "left");
      const sub = left?.type === "subscript" ? keyRead(left, facts) : null;
      if (sub !== null) {
        found.push({
          node,
          target: sub.from,
          segments: [[sub.key]],
          onlyWhenMissing: false,
        });
      }
    } else if (node.type === "call") {
      const write = mutatingCallWrite(node, facts);
      if (write !== null) {
        found.push(write);
      }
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

function mutatingCallWrite(
  call: PyNode,
  facts: Database,
): RawFieldWrite<PyNode> | null {
  const callee = field(call, "function");
  if (callee?.type !== "attribute") {
    return null;
  }
  const method = field(callee, "attribute")?.text;
  const target =
    method === "setdefault" || method === "update"
      ? field(callee, "object")
      : null;
  if (target === null) {
    return null;
  }
  if (method === "setdefault") {
    const [first] = callArguments(call);
    const key =
      first?.kind === "positional" ? stringValueOf(first.node, facts) : null;
    return key === null
      ? null
      : { node: call, target, segments: [[key]], onlyWhenMissing: true };
  }
  const keys: string[] = [];
  for (const arg of callArguments(call)) {
    if (arg.kind === "keyword") {
      keys.push(arg.name);
    } else if (arg.kind === "positional" && arg.node.type === "dictionary") {
      for (const entry of children(arg.node)) {
        if (entry.type === "pair") {
          const keyNode = field(entry, "key");
          const key = keyNode === null ? null : stringValueOf(keyNode, facts);
          if (key !== null) {
            keys.push(key);
          }
        }
      }
    }
  }
  return keys.length === 0
    ? null
    : {
        node: call,
        target,
        segments: keys.map((key) => [key]),
        onlyWhenMissing: false,
      };
}

const PY_LOOPS = new Set(["for_statement", "while_statement"]);

const PY_UNIT_SYNTAX: UnitSyntax<PyNode> = {
  parentOf: (node) => node.parent,
  idOf: (node) => node.id,
  startOf: (node) => node.startIndex,
  endOf: (node) => node.endIndex,
  isLoop: (node) => PY_LOOPS.has(node.type),
  runsLater: () => false,
};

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
