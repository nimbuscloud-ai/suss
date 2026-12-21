/**
 * The fields of the response a Go client reads, on each of its paths.
 *
 *   resp, err := client.Do(req)
 *   var order Order
 *   err = json.NewDecoder(resp.Body).Decode(&order)
 *
 * A decode fills its target from what it decodes. When that is one of
 * the pack's body members read off the response, as it is or through
 * `io.ReadAll`, each field the target's type takes from the JSON is a
 * field the client reads. `encoding/json` matches a key in any case and
 * the checker compares names exactly, so only a field whose tag writes
 * its name counts.
 */

import {
  decidesResponse,
  placesInResponse,
  readShapeOf,
  readsOn,
  sharedGatingConditions,
  statementSites,
} from "@suss/extractor";
import { askSources, resolutionProgram } from "@suss/resolution";

import { factSourceOf, goNodeAt } from "./factSource.js";
import { nodeKey, valueKeyOf } from "./facts/names.js";
import { goReadSites } from "./pack.js";
import { lowerGoBody } from "./paths/lowering.js";
import { predicateOf } from "./paths/predicates.js";
import { jsonFieldsOf } from "./tags.js";

import type { StatusMembers } from "@suss/behavioral-ir";
import type {
  RawBranch,
  ReadHop,
  ReadStop,
  ResponseReading,
} from "@suss/extractor";
import type { GoFactSource } from "./factSource.js";
import type { GoNode } from "./parser.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { ResolveType } from "./tags.js";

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

/** How many struct fields deep a target's fields are read. */
const MAX_DEPTH = 4;

/** How many pointers and named types to follow, past any chain a program writes. */
const MAX_HOPS = 16;

const NAMED_TYPES: ReadonlySet<string> = new Set([
  "type_identifier",
  "qualified_type",
  "generic_type",
]);

/** A decode of the response's body, and the fields it fills. */
interface BodyDecode {
  readonly call: GoNode;
  readonly paths: readonly (readonly string[])[];
}

/** The branches, each with the body fields read on it. */
export function withResponseReads(
  branches: readonly RawBranch[],
  fn: GoNode,
  reads: ResponseReads,
): RawBranch[] {
  const decodes = bodyDecodesIn(fn, reads);
  if (decodes.length === 0) {
    return [...branches];
  }
  const sites = statementSites(
    decodes.map(({ call }) => call),
    {
      body: fn.childForFieldName("body"),
      lower: (terminals) => lowerGoBody(fn, { terminals }),
      firstLine: (node) => node.startPosition.row + 1,
    },
  );
  const placed = decodes.map((decode) => ({
    ...decode,
    site: sites.siteOf(
      decode.call,
      sharedGatingConditions(sites.pathsTo(decode.call), (expression) =>
        predicateOf(expression, reads.run.db),
      ),
    ),
  }));
  const decides = decidesResponse(reads.statusMembers);
  return branches.map((branch) => {
    const expectedInput = readShapeOf(
      placed
        .filter((one) => readsOn(one.site, branch, decides))
        .flatMap((one) => one.paths.map((path) => ({ path }))),
    );
    return expectedInput === null ? branch : { ...branch, expectedInput };
  });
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

/** Each decode in the function's own body of a body member off the response, with the fields its target takes. */
function bodyDecodesIn(fn: GoNode, reads: ResponseReads): BodyDecode[] {
  if (reads.bodyMembers.length === 0) {
    return [];
  }
  const source = factSourceOf(reads.run.db);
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
  return decodes.flatMap(({ call, value, into }) => {
    const place = placeOf(value);
    const [member] = place ?? [];
    if (
      place === null ||
      member === undefined ||
      !reads.bodyMembers.includes(member)
    ) {
      return [];
    }
    const resolve = source.resolveType;
    const struct = structOf(targetTypeOf(into, source), resolve);
    const fields = struct === null ? [] : fieldPathsOf(struct, resolve, 0);
    return fields.length === 0
      ? []
      : [{ call, paths: fields.map((path) => [...place, ...path]) }];
  });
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

/**
 * The type a decode target is declared as. A name declared with `:=`
 * has the type of what it is written as, so `into := &Order{}` takes
 * `Order` from the struct literal.
 */
function targetTypeOf(key: string, source: GoFactSource): GoNode | null {
  const declared = source.declaredTypeOf(key);
  if (declared !== null) {
    return declared;
  }
  const [written, ...more] = source.writtenAsEach?.(key) ?? [];
  const node =
    written === undefined || more.length > 0
      ? null
      : goNodeAt(source.db, written);
  return node?.type === "composite_literal"
    ? node.childForFieldName("type")
    : null;
}

/** The struct a type comes down to through pointers and named types, or null when it is not a struct. */
function structOf(type: GoNode | null, resolve: ResolveType): GoNode | null {
  let at = type;
  for (let hop = 0; at !== null && hop < MAX_HOPS; hop += 1) {
    if (at.type === "struct_type") {
      return at;
    }
    if (at.type === "pointer_type" || at.type === "parenthesized_type") {
      at = at.namedChildren.at(-1) ?? null;
      continue;
    }
    at = NAMED_TYPES.has(at.type) ? resolve(at) : null;
  }
  return null;
}

/** The JSON key of each field whose tag gives its name, with a nested struct's own keys under its key. */
function fieldPathsOf(
  struct: GoNode,
  resolve: ResolveType,
  depth: number,
): string[][] {
  return jsonFieldsOf(struct, resolve)
    .fields.filter((field) => field.tagged)
    .flatMap((field) => {
      const nested =
        depth + 1 >= MAX_DEPTH
          ? null
          : structOf(field.declaration.childForFieldName("type"), resolve);
      const inner =
        nested === null ? [] : fieldPathsOf(nested, resolve, depth + 1);
      return inner.length === 0
        ? [[field.name]]
        : inner.map((path) => [field.name, ...path]);
    });
}
