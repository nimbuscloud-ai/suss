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
  behindTestsInExpression,
  decidesResponse,
  everyPlaceInResponse,
  keyedReads,
  readShapeOf,
  readsOn,
  resolvedFieldWrites,
  withoutFieldsSetBefore,
} from "@suss/extractor";

import {
  argumentsPassed,
  bodyStatements,
  children,
  field,
  hashKeySymbolName,
  isLambdaArgument,
  NodeSet,
  readCallArgs,
} from "./ast.js";
import { isClaimed } from "./claims.js";
import { decodedIn } from "./encoded.js";
import { sourcesOf } from "./facts/resolve.js";
import { implicitReturn } from "./facts/values.js";
import { keyedReading, keyRead, methodOf } from "./keyedReading.js";
import { effectSitesIn, methodBody } from "./paths/effects.js";
import { placeOfTest } from "./paths/testPlaces.js";
import { testsBefore } from "./presence.js";
import {
  nodeOfResolutionKey,
  resolutionKeyOf,
  stringValueOf,
} from "./values/evaluator.js";
import { peelValue } from "./values/lowering.js";

import type { Predicate, StatusMembers } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  RawBranch,
  RawFieldWrite,
  ReadHop,
  ResponseReading,
  UnitSyntax,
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
  /** A test of the response's status, or null for a test of anything else. */
  statusTest: (test: RbNode) => Predicate | null;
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
  const rawWrites = writesIn(body, reads.facts);
  const placesOf = everyPlaceInResponse(
    [...found, ...rawWrites.map((write) => write.target)],
    responseReading(reads),
  );
  const placed = found
    .map((node) => ({ node, paths: placesOf(node) }))
    .filter(({ paths }) => areInBody(paths, reads.bodyMembers));
  const resolvedWrites = resolvedFieldWrites(rawWrites, placesOf);
  const fieldReads = withoutFieldsSetBefore(
    keyedReads(
      body.body,
      { placed, placesOf },
      keyedReading(
        new NodeSet(placed.map(({ node }) => node)),
        reads.facts,
        (node) => ownChildren(node, body),
      ),
    ),
    resolvedWrites,
    RB_UNIT_SYNTAX,
    body.body,
    1,
  );
  const siteOf = effectSitesIn(
    body,
    fieldReads.map(({ node }) => node),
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
      if (!isElementWrite(child) && keyRead(child, facts) !== null) {
        found.push(child);
      }
      visit(child);
    }
  };
  visit(read.body);
  return found;
}

/** Whether `node` is the target of `data["tag"] = 1` or `data["tag"] ||= 1`. `+=` still counts as a read. */
function isElementWrite(node: RbNode): boolean {
  if (node.type !== "element_reference") {
    return false;
  }
  const { parent } = node;
  if (parent === null || field(parent, "left")?.id !== node.id) {
    return false;
  }
  return (
    parent.type === "assignment" ||
    (parent.type === "operator_assignment" &&
      field(parent, "operator")?.text === "||=")
  );
}

/** Every write that sets keys on a hash in the method's own body: `h["k"] = v`, `h["k"] ||= v`, `h.store("k", v)`, `h.merge!("k" => v)`. */
function writesIn(
  read: ReadableBody,
  facts: Database,
): RawFieldWrite<RbNode>[] {
  const found: RawFieldWrite<RbNode>[] = [];
  const visit = (node: RbNode): void => {
    for (const child of ownChildren(node, read)) {
      if (child.type === "assignment" || child.type === "operator_assignment") {
        const left = field(child, "left");
        const isDefaulting = child.type === "operator_assignment";
        if (
          left?.type === "element_reference" &&
          (!isDefaulting || field(child, "operator")?.text === "||=")
        ) {
          const ref = keyRead(left, facts);
          if (ref !== null) {
            found.push({
              node: child,
              target: ref.from,
              segments: ref.keys.map((key) => [key]),
              onlyWhenMissing: isDefaulting,
            });
          }
        }
      } else if (child.type === "call") {
        const write = mutatingCallWrite(child, facts);
        if (write !== null) {
          found.push(write);
        }
      }
      visit(child);
    }
  };
  visit(read.body);
  return found;
}

function mutatingCallWrite(
  call: RbNode,
  facts: Database,
): RawFieldWrite<RbNode> | null {
  const method = methodOf(call);
  const target = field(call, "receiver");
  if (target === null || method === undefined) {
    return null;
  }
  if (method === "store") {
    const [first] = readCallArgs(field(call, "arguments")).positional;
    const key = first === undefined ? null : stringValueOf(first, facts);
    return key === null
      ? null
      : { node: call, target, segments: [[key]], onlyWhenMissing: false };
  }
  if (method === "merge!" || method === "update") {
    const keys: string[] = [];
    for (const arg of argumentsPassed(field(call, "arguments"))) {
      const entries =
        arg.type === "pair"
          ? [arg]
          : arg.type === "hash"
            ? bodyStatements(arg)
            : [];
      for (const entry of entries) {
        if (entry.type !== "pair") {
          continue;
        }
        const keyNode = field(entry, "key");
        const key =
          keyNode === null
            ? null
            : (hashKeySymbolName(keyNode) ?? stringValueOf(keyNode, facts));
        if (key !== null) {
          keys.push(key);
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
  return null;
}

const RB_LOOPS = new Set(["for", "while", "until"]);
const RB_BLOCKS = new Set(["block", "do_block"]);

const RB_UNIT_SYNTAX: UnitSyntax<RbNode> = {
  parentOf: (node) => node.parent,
  idOf: (node) => node.id,
  startOf: (node) => node.startIndex,
  endOf: (node) => node.endIndex,
  isLoop: (node) => RB_LOOPS.has(node.type),
  runsLater: (node) => RB_BLOCKS.has(node.type),
};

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
