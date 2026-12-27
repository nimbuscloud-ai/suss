/**
 * The fields of the response a Rust client reads, on each of its paths:
 *
 *     let resp = client.get(url).send().await?;
 *     let order: Order = resp.error_for_status()?.json().await?;
 *
 * A call of one of the pack's body members on the response reads every
 * field serde takes from the JSON for the type it gives. That type is
 * the call's own type argument, or what the call's value goes into: the
 * type a `let` declares, or the function's own return type. A body read
 * into a type suss can't see has no fields here.
 */

import { isOptionalShape, shapeWhereSent } from "@suss/behavioral-ir";
import {
  decidesResponse,
  placesInResponse,
  readShapeOf,
  readsOn,
  sharedGatingConditions,
  statementSites,
} from "@suss/extractor";
import { askSources, resolutionProgram } from "@suss/resolution";

import { factSourceOf, rustNodeAt } from "../factSource.js";
import { fileLine, fileStart, nodeKey, peeledValue } from "../facts/keys.js";
import { valuesIn } from "../facts/values.js";
import { SUCCESS_FIELDS } from "../facts/variants.js";
import { rustReadSites } from "../pack.js";
import { UNWRAPS } from "../paths/exits.js";
import { lowerRustNodes } from "../paths/lowering.js";
import { lastSegmentOf } from "../paths/nameReading.js";
import { FAILS_THE_SAME, methodCall } from "../paths/predicates.js";
import { bodyOf, innerValue } from "../paths/syntax.js";
import { resultSidesOf } from "../responses/types.js";
import { optionInner } from "../serde.js";

import type { Predicate, StatusMembers, TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  RawBranch,
  ReadHop,
  ResponseRead,
  ResponseReading,
} from "@suss/extractor";
import type { RustNode } from "../parser.js";
import type { RustRun } from "../paths/bodyPaths.js";

/** What reading a caller's response needs. */
export interface ResponseReads {
  /** The call whose response the caller has. */
  readonly request: RustNode;
  /** The file the caller is written in. */
  readonly file: string;
  /** The values the caller gives back, one for each `return` and each value its body ends with. */
  readonly returned: readonly RustNode[];
  /** The response's members that give its body, as the pack lists them. */
  readonly bodyMembers: readonly string[];
  /** The members a test on which decides which response a read sees. */
  readonly statusMembers: StatusMembers;
  /** The method that gives the response back unless its status is a failure, or null. */
  readonly failsMethod: string | null;
  readonly predicateOf: (node: RustNode) => Predicate;
  readonly run: RustRun;
}

/** A read of the response's body, and the fields it takes. */
interface BodyRead {
  /** The read with each `?` around it, so a path where the read failed has no fields. */
  readonly read: RustNode;
  readonly fields: readonly ResponseRead[];
}

/** The branches, each with the body fields read on it. */
export function withResponseReads(
  branches: readonly RawBranch[],
  fn: RustNode,
  reads: ResponseReads,
): RawBranch[] {
  const found = bodyReadsIn(fn, reads);
  if (found.length === 0) {
    return [...branches];
  }
  const sites = statementSites(
    found.map(({ read }) => read),
    {
      body: bodyOf(fn),
      lower: (terminals) => lowerRustNodes(fn, terminals),
      firstLine: fileLine,
    },
  );
  const placed = found.map(({ read, fields }) => ({
    fields,
    site: sites.siteOf(
      read,
      sharedGatingConditions(sites.pathsTo(read), null, reads.predicateOf),
    ),
  }));
  const decides = decidesResponse(reads.statusMembers);
  return branches.map((branch) => {
    const expectedInput = readShapeOf(
      placed
        .filter(({ site }) => readsOn(site, branch, decides))
        .flatMap(({ fields }) => fields),
    );
    return expectedInput === null ? branch : { ...branch, expectedInput };
  });
}

/** Each read in the function's own body of a body member off the response, with the fields its type takes. */
function bodyReadsIn(fn: RustNode, reads: ResponseReads): BodyRead[] {
  const calls = rustReadSites(fn).flatMap((call) => {
    const read = methodCall(call);
    return read !== null && reads.bodyMembers.includes(read.name)
      ? [{ call, receiver: read.receiver, name: read.name }]
      : [];
  });
  if (calls.length === 0) {
    return [];
  }
  const placeOf = responsePlaces(
    calls.map(({ receiver }) => receiver),
    reads,
  );
  return calls.flatMap(({ call, receiver, name }) => {
    const type =
      placeOf(receiver)?.length === 0 ? typeReadInto(call, fn, reads) : null;
    const fields = type === null ? [] : fieldsOf(type, name, reads.run.db);
    return fields.length === 0
      ? []
      : [{ read: withAround(call).value, fields }];
  });
}

/** The JSON fields serde takes for a type, under the member that gives the body. A field serde can do without is read as one the code tests for. */
function fieldsOf(
  type: RustNode,
  member: string,
  db: Database,
): ResponseRead[] {
  const shape = factSourceOf(db).jsonShapeOf(type, "deserialized");
  return Object.entries(recordIn(shape)?.properties ?? {}).map(
    ([name, property]) => ({
      path: [member, name],
      ...(isOptionalShape(property) ? { whenMissing: { is: "tested" } } : {}),
    }),
  );
}

type RecordShape = Extract<TypeShape, { type: "record" }>;

/** The record a shape is, also inside an `Option`. An enum has a record for each variant, and no one of them is what is read. */
function recordIn(shape: TypeShape): RecordShape | null {
  const sent = shapeWhereSent(shape);
  const variants = sent.type === "union" ? sent.variants : [sent];
  const [only, ...more] = variants.filter(
    (one): one is RecordShape => one.type === "record",
  );
  return more.length > 0 ? null : (only ?? null);
}

/**
 * Where in the response each value is, as a function of the value: `[]`
 * for the response itself. Null for a value the reader can't follow back
 * to the request.
 */
export function responsePlaces(
  values: readonly RustNode[],
  reads: ResponseReads,
): (value: RustNode) => readonly string[] | null {
  const placeOf = placesInResponse(
    values.map(peeledValue),
    responseReading(reads),
  );
  return (value) => placeOf(peeledValue(value));
}

function responseReading(reads: ResponseReads): ResponseReading<RustNode> {
  const { db } = reads.run;
  const keyOf = (node: RustNode): string =>
    factSourceOf(db).keyOf(node) ?? nodeKey(reads.file, node);
  const requestKey = nodeKey(reads.file, reads.request);
  return {
    idOf: keyOf,
    stopsOf: (values, endsAt) => {
      const leaves = askSources(
        db,
        [...new Set(values.map(keyOf))],
        resolutionProgram(),
        "wantedInputRead",
        (member) => {
          const node = rustNodeAt(db, member);
          return node !== null && endsAt(node);
        },
      );
      return new Map(
        values.map((value) => [
          keyOf(value),
          (leaves.get(keyOf(value)) ?? []).map((leaf) => ({
            // A key computed on the way is missing from the path.
            node: leaf.computedAt === null ? rustNodeAt(db, leaf.key) : null,
            // What an `Ok` contains is the value the call gave.
            path: leaf.path.filter((step) => !SUCCESS_FIELDS.includes(step)),
            written: leaf.end.is === "written",
          })),
        ]),
      );
    },
    isRequest: (node) => keyOf(node) === requestKey,
    hopOf: (node) => sameResponse(node, reads.failsMethod),
    writtenAfter: (stop, read) =>
      stop.tree === read.tree && fileStart(stop) > fileStart(read),
  };
}

/** The value `x?`, `x.unwrap()`, `x.map_err(..)` and the client's own status check give the same response as. */
function sameResponse(
  node: RustNode,
  failsMethod: string | null,
): ReadHop<RustNode> | null {
  const tried = node.type === "try_expression" ? innerValue(node) : null;
  const call = methodCall(node);
  const passes =
    call !== null &&
    (UNWRAPS.has(call.name) ||
      FAILS_THE_SAME.has(call.name) ||
      call.name === failsMethod);
  const from = passes ? call.receiver : tried;
  return from === null ? null : { from: peeledValue(from), segments: [] };
}

const KEEPS_VALUE: ReadonlySet<string> = new Set([
  "await_expression",
  "parenthesized_expression",
]);

/** A call's value with each `?`, `.await` and method of its `Result` around it, and whether the value inside the `Result` is taken out on the way. */
interface Around {
  readonly value: RustNode;
  readonly unwrapped: boolean;
}

function withAround(value: RustNode, unwrapped = false): Around {
  const parent = value.parent;
  if (parent?.type === "try_expression") {
    return withAround(parent, true);
  }

  if (parent !== null && KEEPS_VALUE.has(parent.type)) {
    return withAround(parent, unwrapped);
  }
  const outer = parent?.type === "field_expression" ? parent.parent : null;
  const method = outer === null ? null : methodCall(outer);
  if (outer !== null && method !== null && UNWRAPS.has(method.name)) {
    return withAround(outer, true);
  }
  return outer !== null && method !== null && FAILS_THE_SAME.has(method.name)
    ? withAround(outer, unwrapped)
    : { value, unwrapped };
}

/** The type a body is read into: `Order` in `resp.json::<Order>()`, or the one its value goes into. */
function typeReadInto(
  call: RustNode,
  fn: RustNode,
  { run, returned, file }: ResponseReads,
): RustNode | null {
  const callee = call.childForFieldName("function");
  const [given] = valuesIn(callee?.childForFieldName("type_arguments") ?? null);
  if (given !== undefined && given.text !== "_") {
    return given;
  }
  const { value, unwrapped } = withAround(call);
  const bodyType = (type: RustNode): RustNode | null =>
    unwrapped ? type : payloadOf(type, run.db);
  const binding =
    value.parent?.type === "let_declaration" ? value.parent : null;
  const declared = binding?.childForFieldName("type") ?? null;
  if (declared !== null) {
    return bodyType(declared);
  }

  const result = fn.childForFieldName("return_type");
  if (result === null) {
    return null;
  }

  for (const one of returned) {
    const inside = insideVariants(one, result, run.db);
    const kept = binding !== null && isCallOf(call, inside.value, file, run.db);
    if (inside.value.id === value.id || kept) {
      return bodyType(inside.type);
    }
  }
  return null;
}

/** Whether a returned name was given the value of `call`, `order` after `let order = resp.json().await?`. */
function isCallOf(
  call: RustNode,
  name: RustNode,
  file: string,
  db: Database,
): boolean {
  if (name.type !== "identifier") {
    return false;
  }
  const key = factSourceOf(db).keyOf(name) ?? nodeKey(file, name);
  const callKey = nodeKey(file, call);
  const sources = askSources(
    db,
    [key],
    resolutionProgram(),
    "wantedInputRead",
    (member) => member === callKey,
  );
  return (sources.get(key) ?? []).some(
    (leaf) =>
      leaf.key === callKey &&
      leaf.path.every((step) => SUCCESS_FIELDS.includes(step)),
  );
}

/** `Order` in both `Result<Order, E>` and `Option<Order>`, or null for any other type. */
function payloadOf(type: RustNode, db: Database): RustNode | null {
  return resultSidesOf(type, db)?.ok ?? optionInner(type);
}

/** A returned value and its type inside each `Ok(..)` and `Some(..)` written around it, `x` and `Order` for `Ok(Some(x))` in a `Result<Option<Order>, E>`. */
function insideVariants(
  value: RustNode,
  type: RustNode,
  db: Database,
): { readonly value: RustNode; readonly type: RustNode } {
  const inside = insideVariant(value);
  const payload = inside === null ? null : payloadOf(type, db);
  return inside === null || payload === null
    ? { value, type }
    : insideVariants(inside, payload, db);
}

const KEEPS_A_VALUE: ReadonlySet<string> = new Set(["Ok", "Some"]);

/** `x` in a returned `Ok(x)` or `Some(x)`, or null for any other value. */
export function insideVariant(value: RustNode): RustNode | null {
  const written = peeledValue(value);
  const callee = written.childForFieldName("function");
  if (written.type !== "call_expression" || callee === null) {
    return null;
  }
  const [inside] = valuesIn(written.childForFieldName("arguments"));
  return KEEPS_A_VALUE.has(lastSegmentOf(peeledValue(callee)))
    ? (inside ?? null)
    : null;
}
