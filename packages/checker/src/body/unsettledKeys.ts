/**
 * Low confidence for a finding about keys of a provider's body that the
 * extract says it couldn't settle, such as a model's attribute name
 * where an alias generator the project wrote decides the key.
 *
 * A finding about a key the body has rests on what suss couldn't settle
 * about that key. A finding that the body leaves a key out rests on
 * every key of the body whose name suss couldn't settle, since any of
 * them may be that key under another name. The list says which
 * definition each key is in, and a spelled-out body doesn't say which
 * definition each record came from, so the record is found in the
 * summary as the extract wrote it.
 */

import { readUnsettledKeys } from "@suss/behavioral-ir";
import { ownValue, typeDefinitionKey } from "@suss/ir-core";

import { markedLow } from "../confidence.js";
import { asExtracted } from "../spelledOut.js";

import type {
  BehavioralSummary,
  Finding,
  TypeShape,
  UnsettledKey,
} from "@suss/behavioral-ir";
import type { ShapeDifference } from "@suss/ir-core";

/** Keys of one record a finding makes a claim about, with where the record is in a transition's body. */
export interface KeysAt {
  transitionId: string;
  /** The keys and steps from the top of the body to the record, where `[]` steps into a list's items and `[*]` into a map's values. */
  path: readonly string[];
  keys: readonly string[];
}

/** The finding marked low with each thing suss couldn't settle about the keys it cites. */
export function lowWhereKeysUnsettled(
  finding: Finding,
  provider: BehavioralSummary,
  cited: readonly KeysAt[],
): Finding {
  const entries = readUnsettledKeys(provider);
  if (entries.length === 0) {
    return finding;
  }
  const extracted = asExtracted(provider);
  const reasons = onePerRecord(cited).flatMap((each) =>
    reasonsAt(extracted, entries, each),
  );
  return [...new Set(reasons)].reduce(
    (marked, reason) => markedLow(marked, reason),
    finding,
  );
}

/** The keys cited in each record together, so one reason lists them all. */
function onePerRecord(cited: readonly KeysAt[]): KeysAt[] {
  const byRecord = new Map<string, KeysAt>();
  for (const each of cited) {
    const record = JSON.stringify([each.transitionId, each.path]);
    const keys = [...(byRecord.get(record)?.keys ?? []), ...each.keys];
    byRecord.set(record, { ...each, keys: [...new Set(keys)] });
  }
  return [...byRecord.values()];
}

/** The keys each difference makes a claim about. A difference at a whole body or list makes none. */
export function keysEachDifferenceCites(
  transitionId: string,
  differences: readonly ShapeDifference[],
): KeysAt[] {
  return differences.flatMap((d) => {
    const steps = stepsOf(d.path);
    if (d.keys !== undefined) {
      return [{ transitionId, path: steps, keys: d.keys }];
    }
    const key = steps.at(-1);
    if (key === undefined || INTO.has(key)) {
      return [];
    }
    return [{ transitionId, path: steps.slice(0, -1), keys: [key] }];
  });
}

const INTO = new Set(["[]", "[*]"]);

/** A difference's path, `items[].project`, as its steps. A key with a dot in it reads as two steps, so the walk doesn't find its record. */
function stepsOf(path: string): string[] {
  return path.split(".").flatMap((segment) => {
    const [, key = "", into = ""] = /^(.*?)((?:\[\*?\])*)$/.exec(segment) ?? [];
    return [...(key === "" ? [] : [key]), ...(into.match(/\[\*?\]/g) ?? [])];
  });
}

type RecordShape = Extract<TypeShape, { type: "record" }>;

/**
 * Whose keys a record has: a definition's, the body a summary writes out
 * itself, or neither, for a record written inside a definition, which
 * isn't the model the definition's keys belong to.
 */
type Owner =
  | { kind: "definition"; key: string; name: string }
  | { kind: "written" }
  | { kind: "inside" };

interface Reached {
  record: RecordShape;
  owner: Owner;
}

/** A ref that leads back to itself stops here. */
const MAX_REFS = 16;

function reasonsAt(
  extracted: BehavioralSummary,
  entries: readonly UnsettledKey[],
  { transitionId, path, keys }: KeysAt,
): string[] {
  const output = extracted.transitions.find(
    (t) => t.id === transitionId,
  )?.output;
  if (output?.type !== "response" || output.body === null) {
    return [];
  }
  const definitions = extracted.definitions ?? {};
  return recordsAt(output.body, path, definitions, WRITTEN, 0).flatMap(
    (reached) => reasonsFor(reached, keys, entries),
  );
}

const WRITTEN: Owner = { kind: "written" };
const INSIDE: Owner = { kind: "inside" };

function recordsAt(
  shape: TypeShape,
  path: readonly string[],
  definitions: Record<string, TypeShape>,
  owner: Owner,
  refs: number,
): Reached[] {
  if (shape.type === "ref") {
    const key = typeDefinitionKey(shape);
    const defined = key === null ? undefined : definitions[key];
    if (key === null || defined === undefined || refs >= MAX_REFS) {
      return [];
    }
    const named: Owner = { kind: "definition", key, name: shape.name };
    return recordsAt(defined, path, definitions, named, refs + 1);
  }
  if (shape.type === "union") {
    return shape.variants.flatMap((variant) =>
      recordsAt(variant, path, definitions, owner, refs),
    );
  }
  const [step, ...rest] = path;
  if (step === undefined) {
    return shape.type === "record" ? [{ record: shape, owner }] : [];
  }
  const inner = innerShape(shape, step);
  if (inner === null) {
    return [];
  }
  const next = INTO.has(step) || owner.kind === "written" ? owner : INSIDE;
  return recordsAt(inner, rest, definitions, next, refs);
}

function innerShape(shape: TypeShape, step: string): TypeShape | null {
  if (step === "[]") {
    return shape.type === "array" ? shape.items : null;
  }
  if (step === "[*]") {
    return shape.type === "dictionary" ? shape.values : null;
  }
  return shape.type === "record" ? (shape.properties[step] ?? null) : null;
}

function ownedBy(entry: UnsettledKey, owner: Owner): boolean {
  if (owner.kind === "definition") {
    return entry.definition === owner.key;
  }
  return owner.kind === "written" && entry.definition === undefined;
}

/** What suss couldn't settle about the keys of one record a finding cites, one reason for each thing. */
function reasonsFor(
  { record, owner }: Reached,
  keys: readonly string[],
  entries: readonly UnsettledKey[],
): string[] {
  const own = entries.filter((entry) => ownedBy(entry, owner));
  if (own.length === 0) {
    return [];
  }
  const where = owner.kind === "definition" ? owner.name : "the body";
  const isPresent = (key: string): boolean =>
    ownValue(record.properties, key) !== undefined;
  const present = keys.filter(isPresent);
  const absent = keys.filter((key) => !isPresent(key));
  const grouped = new Map<string, { entry: UnsettledKey; keys: string[] }>();
  for (const entry of own) {
    const covered =
      entry.key === undefined
        ? present
        : present.filter((key) => key === entry.key);
    if (covered.length === 0) {
      continue;
    }
    const group = `${entry.about} ${entry.reason}`;
    const known = grouped.get(group)?.keys ?? [];
    grouped.set(group, {
      entry,
      keys: [...new Set([...known, ...covered])],
    });
  }
  const aboutPresent = [...grouped.values()].map(
    ({ entry, keys }) =>
      `suss couldn't settle ${UNSETTLED_PART[entry.about](listed(keys, "and"), where)}: ${entry.reason}`,
  );
  const named = absent.length === 0 ? [] : own.filter(isAboutName);
  const aboutAbsent = [...new Set(named.map((entry) => entry.reason))].map(
    (reason) =>
      `suss couldn't settle the name of a key in ${where}, which may be ${listed(absent, "or")}: ${reason}`,
  );
  return [...aboutPresent, ...aboutAbsent];
}

function isAboutName(entry: UnsettledKey): boolean {
  return entry.about === "name";
}

const UNSETTLED_PART: Record<
  UnsettledKey["about"],
  (keys: string, where: string) => string
> = {
  name: (keys, where) => `the name of ${keys} in ${where}`,
  sent: (keys, where) => `whether ${where} sends ${keys}`,
  value: (keys, where) => `the type of ${keys} in ${where}`,
};

/** Past this many keys a reason counts the rest. */
const KEYS_LISTED = 3;

function listed(keys: readonly string[], joiner: "and" | "or"): string {
  const quoted = keys.slice(0, KEYS_LISTED).map((key) => `"${key}"`);
  const rest = keys.length - quoted.length;
  if (rest > 0) {
    return `${quoted.join(", ")} ${joiner} ${rest} more`;
  }
  if (quoted.length === 1) {
    return quoted.join("");
  }
  return `${quoted.slice(0, -1).join(", ")} ${joiner} ${quoted.at(-1)}`;
}
