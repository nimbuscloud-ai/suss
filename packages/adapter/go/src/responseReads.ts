/**
 * The fields of the response a Go client reads, on each of its paths.
 *
 *   resp, err := client.Do(req)
 *   var order Order
 *   err = json.NewDecoder(resp.Body).Decode(&order)
 *   return order.Customer.Name, err
 *
 * A decode fills its target from one of the pack's body members, read off
 * the response as it is or through `io.ReadAll`. A field the JSON leaves
 * out keeps its zero value and the decode goes on, so a field counts
 * where the code reads it: `customer.name` at the return, on the paths
 * that run both the decode and the read. `encoding/json` matches a key in
 * any case and the checker compares names exactly, so only a field whose
 * tag writes its name counts.
 *
 * A value that is returned, passed on or stored may have any of its
 * fields read elsewhere, so each of them counts there as handed on. So
 * does a field that a function literal reads, since nothing says when or
 * whether the literal runs. An index into a map the body was decoded into
 * doesn't count.
 */

import { testsStatus } from "@suss/behavioral-ir";
import {
  behindTestsInExpression,
  decidesResponse,
  placesInResponse,
  readShapeOf,
  readsAfterTests,
  readsOn,
  statementSites,
  withoutFieldsSetBefore,
} from "@suss/extractor";
import { askSources, resolutionProgram } from "@suss/resolution";

import { decodedPlaces, isWithin, usesOfPlaces } from "./decodedUses.js";
import { factSourceOf, goNodeAt } from "./factSource.js";
import { nodeKey, valueKeyOf } from "./facts/names.js";
import { goReadSites } from "./pack.js";
import { lowerGoBody } from "./paths/lowering.js";
import { predicateOf } from "./paths/predicates.js";
import { presenceIn, testsInFrontOf } from "./presence.js";
import { decodedTypeOf } from "./requestBodies.js";
import { fieldReadAt, taggedPathsOf } from "./tags.js";
import { peelParens } from "./values/nodes.js";

import type { Predicate, StatusMembers } from "@suss/behavioral-ir";
import type {
  EffectSite,
  FieldWrite,
  PresenceReading,
  RawBranch,
  ReadHop,
  ReadStop,
  ResponseRead,
  ResponseReading,
  StatementSites,
  UnitSyntax,
  WhenMissing,
} from "@suss/extractor";
import type { Place, PlacedUse } from "./decodedUses.js";
import type { GoNode } from "./parser.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { ReadField, ResolveType } from "./tags.js";

/** What reading a caller's response needs. */
export interface ResponseReads {
  /** The call whose response the caller has. */
  readonly request: GoNode;
  /** The file the caller is written in. */
  readonly file: string;
  /** The response's members that give its body, as the pack lists them. */
  readonly bodyMembers: readonly string[];
  /** The members a test on which decides which response a read sees. */
  readonly statusMembers: StatusMembers;
  readonly run: GoRun;
}

/**
 * A value the reader follows: its key, and the node where it is read. A
 * name has a key and no node of its own, so the read of it gives the
 * position a later write is compared against.
 */
export interface GoRead {
  readonly key: string;
  readonly at: GoNode | null;
}

/** Calls that read a whole stream into the bytes they give back first. */
const READS_WHOLE: readonly string[] = ["io.ReadAll", "io/ioutil.ReadAll"];

/** A decode the function calls, and the value it fills. */
interface Decode {
  readonly call: GoNode;
  /** The members that lead to this response's body when that's what is decoded, or null. */
  readonly body: readonly string[] | null;
  readonly place: Place;
  readonly type: GoNode | null;
}

/** A body field the function reads, and the decode that filled it. */
interface FieldRead {
  readonly node: GoNode;
  readonly read: ResponseRead;
  readonly decode: Decode;
  /** The decodes between the two that fill the same value again. */
  readonly replacedBy: readonly Decode[];
}

/** The branches, each with the body fields read on it. */
export function withResponseReads(
  branches: readonly RawBranch[],
  fn: GoNode,
  reads: ResponseReads,
): RawBranch[] {
  const { db, facts } = reads.run;
  const decodes = decodesIn(fn, reads);
  const names = facts.files.get(reads.file);
  if (decodes.length === 0 || names === undefined) {
    return [...branches];
  }
  const uses = usesOfPlaces(
    fn,
    names,
    db,
    decodes.map(({ place }) => place),
  );
  if (uses.length === 0) {
    return [...branches];
  }
  const source = factSourceOf(db);
  const { siteOf, pathsTo } = sitesOf(
    fn,
    [...decodes.map(({ call }) => call), ...uses.map(({ node }) => node)],
    reads,
  );
  const presence = presenceIn({ names, source }, pathsTo);
  const resolve = source.resolveType;
  const found = decodes.flatMap((decode) =>
    readsAfter(decode, { decodes, uses, fn, resolve, presence }),
  );
  const decides = decidesResponse(reads.statusMembers);
  return branches.map((branch) => {
    const runs = (node: GoNode): boolean =>
      readsOn(siteOf(node), branch, decides);
    const expectedInput = readShapeOf(
      found
        .filter(
          ({ node, decode, replacedBy }) =>
            runs(node) &&
            runs(decode.call) &&
            !replacedBy.some(({ call }) => runs(call)),
        )
        .map(({ read }) => read),
      branch,
    );
    return expectedInput === null ? branch : { ...branch, expectedInput };
  });
}

/** Where each of the nodes is on the paths through the function, worked out once for each. */
function sitesOf(
  fn: GoNode,
  nodes: readonly GoNode[],
  { run, statusMembers }: ResponseReads,
): Pick<StatementSites<GoNode, GoNode>, "pathsTo"> & {
  siteOf(node: GoNode): EffectSite;
} {
  const sites = statementSites(nodes, {
    body: fn.childForFieldName("body"),
    lower: (terminals) => lowerGoBody(fn, { terminals }),
    firstLine: (node) => node.startPosition.row + 1,
  });
  const predicateAt = (test: GoNode): Predicate => predicateOf(test, run.db);
  const statusTest = (test: GoNode): Predicate | null => {
    const predicate = predicateAt(test);
    return testsStatus(predicate, statusMembers) ? predicate : null;
  };
  const known = new Map<number, EffectSite>();
  return {
    pathsTo: sites.pathsTo,
    siteOf: (node) => {
      const site =
        known.get(node.id) ??
        behindTestsInExpression(sites.plainSiteOf(node, predicateAt), {
          passed: testsInFrontOf(node),
          statusTest,
          readsPlace: null,
        });
      known.set(node.id, site);
      return site;
    },
  };
}

const filesByRead = new WeakMap<GoRun["read"], Map<GoNode["tree"], string>>();

/** The path of the file a node is in. */
function fileOf(run: GoRun, node: GoNode): string | undefined {
  let files = filesByRead.get(run.read);
  if (files === undefined) {
    files = new Map(run.read.files.map((one) => [one.root.tree, one.path]));
    filesByRead.set(run.read, files);
  }
  return files.get(node.tree);
}

/** The value a node gives, read where the node is. */
export function readAt(reads: ResponseReads, node: GoNode): GoRead | null {
  const file = fileOf(reads.run, node);
  const names =
    file === undefined ? undefined : reads.run.facts.files.get(file);
  return names === undefined
    ? null
    : { key: valueKeyOf(names, node), at: node };
}

/** One id for each read: a name read in two places is two reads. */
function idOf(value: GoRead): string {
  return value.at === null ? value.key : `${value.at.id} ${value.key}`;
}

/**
 * Where in the response each value is, as a function of the value: `[]`
 * for the response itself and `["Body"]` for its body. Null for a value
 * the reader can't follow back to the request.
 */
export function responsePlaces(
  values: readonly GoRead[],
  reads: ResponseReads,
): (value: GoRead) => readonly string[] | null {
  return placesInResponse(values, responseReading(reads));
}

/** Each decode in the function's own body, or none when none of them reads this response's body. */
function decodesIn(fn: GoNode, reads: ResponseReads): Decode[] {
  if (reads.bodyMembers.length === 0) {
    return [];
  }
  const { db } = reads.run;
  const source = factSourceOf(db);
  const decodes = goReadSites(fn).flatMap((call) => {
    const at = call.type === "call_expression" ? readAt(reads, call) : null;
    const decoded = at === null ? null : source.decodedInto(at.key);
    // The decode reads what it decodes where the decode is called.
    return decoded === null
      ? []
      : [{ call, value: { key: decoded.value, at: call }, into: decoded.into }];
  });
  if (decodes.length === 0) {
    return [];
  }
  const placeOf = responsePlaces(
    decodes.map(({ value }) => value),
    reads,
  );
  const bodyOf = (value: GoRead): readonly string[] | null => {
    const place = placeOf(value);
    const member = place?.[0];
    return member !== undefined && reads.bodyMembers.includes(member)
      ? place
      : null;
  };
  if (!decodes.some(({ value }) => bodyOf(value) !== null)) {
    return [];
  }
  const places = decodedPlaces(
    db,
    decodes.map(({ into }) => into),
  );
  return decodes.map(({ call, value, into }) => ({
    call,
    body: bodyOf(value),
    place: places.get(into) ?? { from: into, members: [] },
    type: decodedTypeOf(into, source),
  }));
}

/** What is known of the function a decode is in. */
interface DecodingFunction {
  readonly fn: GoNode;
  readonly decodes: readonly Decode[];
  readonly uses: readonly PlacedUse[];
  readonly resolve: ResolveType;
  readonly presence: PresenceReading<GoNode>;
}

/** The body fields the function reads off what this decode filled, leaving out the ones it has set itself since. */
function readsAfter(
  decode: Decode,
  { fn, decodes, uses, resolve, presence }: DecodingFunction,
): FieldRead[] {
  const { call, body, place, type } = decode;
  if (body === null || type === null) {
    return [];
  }
  const later = uses.filter(
    (use) =>
      overlap(use.place, place) &&
      use.node.startIndex >= call.endIndex &&
      !decodes.some((other) => isInside(use.node, other.call)),
  );
  const fieldAt = (inner: Place): ReadField =>
    fieldReadAt(type, inner.members.slice(place.members.length), resolve);
  const writes = later
    .filter(({ is }) => is === "written")
    .flatMap((use): FieldWrite<GoNode>[] => {
      const { keys } = fieldAt(use.place);
      return isWholeOf(use.place, place) || keys.length > 0
        ? [{ node: use.node, paths: [[...body, ...keys]] }]
        : [];
    });
  const places = new Map<number, readonly string[]>();
  const reads = later.flatMap((use) => {
    const field = fieldAt(use.place);
    if (field.type !== null && field.keys.length > 0) {
      places.set(use.node.id, [...body, ...field.keys]);
    }
    return readsOf(use, field, resolve).map((read) => ({
      node: use.node,
      read: { ...read, path: [...body, ...read.path] },
    }));
  });
  const written = withoutFieldsSetBefore(
    reads,
    writes,
    syntaxAfter(call),
    fn,
    0,
  ).map(({ node, read }) => ({ node, of: node.id, atEach: [[read]] }));
  return readsAfterTests(written, presence, {
    placesOf: (expression) => {
      const at = places.get(peelParens(expression).id);
      return at === undefined ? [] : [at];
    },
    bodyDepth: body.length,
  }).map(({ node, read }) => ({
    node,
    read,
    decode,
    replacedBy: decodes.filter(
      (other) =>
        other.call.startIndex >= call.endIndex &&
        other.call.endIndex <= node.startIndex &&
        overlap(other.place, place),
    ),
  }));
}

/** What one use reads off the body: the field it uses, and the fields inside it that go along to whoever gets it. */
function readsOf(
  { is }: PlacedUse,
  { keys, type }: ReadField,
  resolve: ResolveType,
): ResponseRead[] {
  if (is === "written") {
    return [];
  }
  const handsOn = type !== null && (is === "used" || is === "captured");
  const inside = handsOn ? taggedPathsOf(type, resolve) : [];
  // Nobody knows if a captured field is read, so each step to it counts as handed on.
  const steps = keys.map((_, at) => keys.slice(0, at + 1));
  const handedOn = [
    ...(is === "captured" ? steps : []),
    ...inside.map((path) => [...keys, ...path]),
  ];
  // The uses of a name say what happens without the value, and each is a read.
  const whenMissing: WhenMissing | null = is === "named" ? { is } : null;
  return [
    ...(is === "captured" || keys.length === 0
      ? []
      : [{ path: keys, whenMissing }]),
    ...handedOn.map(
      (path): ResponseRead => ({ path, whenMissing: { is: "handedOn" } }),
    ),
  ];
}

/** Whether the place has all of the decoded value, itself or as a part of it. */
function isWholeOf(place: Place, decoded: Place): boolean {
  return isWithin(decoded, place);
}

function overlap(one: Place, other: Place): boolean {
  return isWithin(one, other) || isWithin(other, one);
}

function isInside(inner: GoNode, outer: GoNode): boolean {
  return (
    inner.startIndex >= outer.startIndex && inner.endIndex <= outer.endIndex
  );
}

/** A loop around the decode fills the value again on each pass, so a write further down in it is gone by the next one. */
function syntaxAfter(decode: GoNode): UnitSyntax<GoNode> {
  return {
    parentOf: (node) => node.parent,
    idOf: (node) => node.id,
    startOf: (node) => node.startIndex,
    endOf: (node) => node.endIndex,
    isLoop: (node) => node.type === "for_statement" && !isInside(decode, node),
    runsLater: () => false,
  };
}

function responseReading(reads: ResponseReads): ResponseReading<GoRead> {
  const { db } = reads.run;
  const requestKey = nodeKey(reads.file, reads.request);
  const readOf = (key: string): GoRead => ({ key, at: goNodeAt(db, key) });
  return {
    idOf,
    stopsOf: (values, endsAt) => {
      const leaves = askSources(
        db,
        [...new Set(values.map(({ key }) => key))],
        resolutionProgram(),
        "wantedInputRead",
        (member) => endsAt(readOf(member)),
      );
      return new Map(
        values.map((value) => [
          idOf(value),
          (leaves.get(value.key) ?? []).map((leaf) => {
            const node = goNodeAt(db, leaf.key);
            return {
              // A key computed on the way is missing from the path.
              node: leaf.computedAt === null ? readOf(leaf.key) : null,
              path: resultPath(node, leaf.path),
              written: leaf.end.is === "written",
            } satisfies ReadStop<GoRead>;
          }),
        ]),
      );
    },
    isRequest: (value) => value.key === requestKey,
    hopOf: (value) => {
      // A name has no node, and takes its value through the walk.
      const node = goNodeAt(db, value.key);
      const hop =
        node === null ? null : (HOPS[node.type]?.(node, reads) ?? null);
      const from = hop === null ? null : readAt(reads, hop.from);
      return hop === null || from === null
        ? null
        : { from, segments: hop.segments };
    },
    writtenAfter: (stop, read) =>
      stop.at !== null &&
      read.at !== null &&
      stop.at.tree === read.at.tree &&
      stop.at.startIndex > read.at.endIndex,
  };
}

/**
 * The members read off a place, leaving out the first result of a call:
 * Go gives back the value before the error, so `resp` in `resp, err :=
 * client.Do(req)` is the call's value itself.
 */
function resultPath(
  node: GoNode | null,
  path: readonly string[],
): readonly string[] {
  return node?.type === "call_expression" && path[0] === "0"
    ? path.slice(1)
    : path;
}

type Hop = (node: GoNode, reads: ResponseReads) => ReadHop<GoNode> | null;

/**
 * What each kind of node takes its value from, when it takes it from
 * another value. The key of a parenthesized value is the key of what is
 * inside, so parentheses need no step.
 */
const HOPS: Record<string, Hop> = {
  selector_expression: (node, reads) => {
    const operand = node.childForFieldName("operand");
    const member = node.childForFieldName("field")?.text;
    return operand === null ||
      member === undefined ||
      !reads.bodyMembers.includes(member)
      ? null
      : { from: operand, segments: [member] };
  },
  call_expression: (call, reads) => {
    const key = readAt(reads, call)?.key;
    const source = factSourceOf(reads.run.db);
    const [stream] = call.childForFieldName("arguments")?.namedChildren ?? [];
    return stream !== undefined &&
      key !== undefined &&
      READS_WHOLE.some((path) => source.callsGlobal?.(key, path) === true)
      ? { from: stream, segments: [] }
      : null;
  },
};
