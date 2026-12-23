/**
 * What the reachable closure keeps between runs.
 *
 * Scanning a body for its calls costs a walk and a type checker question
 * per call. So each scan's findings go into the cache manifest as a unit
 * record: the calls, the gaps, where each callee is declared, and the
 * files the findings rest on. A later partial run takes the record in
 * place of the scan while the body's file and each of those files hash
 * the same. A body in an edited file has new offsets, so its key is new
 * and it is always scanned. The files a record rests on are the ones the
 * scan and the body's summary read, the files its callees and
 * declarations are in, and the files the body's own file imports.
 */

import { plainKeyOf } from "@suss/resolution";

import {
  fileOfOffsetKey,
  offsetKeyFor,
  spanOfOffsetKey,
} from "../walk/nodeKeys.js";

import type { DeclaredAt, UnfollowedCall } from "@suss/behavioral-ir";
import type { UnitRecord } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { ReferenceIndex } from "../referencedFiles.js";
import type { TsSubclass } from "./receiverClass.js";

/** What one scan found, whether it ran on this run or came from a record. */
export interface ScanFindings {
  calls: ReadonlyArray<{
    key: string;
    name: string;
    func?: FunctionRoot;
    receiverClass?: TsSubclass | undefined;
  }>;
  stops: UnfollowedCall[];
  targets: ReadonlyMap<string, DeclaredAt>;
  argTargets: ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>>;
  /** Where each function a table call may run is declared, by callee text. */
  possibleTargets: ReadonlyMap<string, readonly DeclaredAt[]>;
  parameterCalls: ReadonlyArray<ParameterCall>;
  passedPositions: ReadonlySet<string>;
}

/** A call through one of the scanned function's own parameters. */
export interface ParameterCall {
  callee: string;
  parameterIndex: number;
  /** Set when every such call is written inside another unit, whose own summary notes it. */
  inNestedUnit?: true;
}

/**
 * A place in a file, as the manifest stores it: the file is an index
 * into the record's own file followed by its deps, since every file a
 * finding points at is one of those.
 */
type StoredPlace = [file: number, start: number, end: number];

/** One scan's findings as the manifest stores them. */
export interface ScanRecord {
  /** Each function the body reaches, with the name it was reached by. */
  calls: Array<[...StoredPlace, string]>;
  stops?: UnfollowedCall[];
  targets?: Array<[string, ...StoredPlace]>;
  argTargets?: Array<[string, Array<[number, ...StoredPlace]>]>;
  possible?: Array<[string, StoredPlace[]]>;
  parameterCalls?: ParameterCall[];
  passed?: string[];
  /**
   * The keys of the bodies this one reaches, set only when it runs on a
   * subclass or reaches a body that does. The rest of the record has no
   * place for the subclass, so the next run scans the body again, and
   * this is only read for a body behind a summary the cache serves.
   */
  reaches?: string[];
}

/** The records a walk comes to from `starts` through the calls the records list. */
export function bodiesReached(
  starts: Iterable<string>,
  records: ReadonlyMap<string, UnitRecord<ScanRecord>>,
): UnitRecord<ScanRecord>[] {
  const seen = new Set(starts);
  const pending = [...seen];
  const found: UnitRecord<ScanRecord>[] = [];
  while (pending.length > 0) {
    const record = records.get(pending.pop() as string);
    if (record === undefined) {
      continue;
    }

    found.push(record);
    for (const key of keysReachedBy(record)) {
      if (!seen.has(key)) {
        seen.add(key);
        pending.push(key);
      }
    }
  }
  return found;
}

/** The keys in `ends`, and those of the bodies among `records` that reach one, at any depth. */
export function bodiesLeadingTo(
  ends: Iterable<string>,
  records: readonly UnitRecord<ScanRecord>[],
): ReadonlySet<string> {
  const reachedBy = new Map<string, string[]>();
  for (const record of records) {
    for (const key of keysReachedBy(record)) {
      const from = reachedBy.get(key) ?? [];
      from.push(record.key);
      reachedBy.set(key, from);
    }
  }

  const leading = new Set(ends);
  // A set takes in what is added while it is being read.
  for (const key of leading) {
    for (const from of reachedBy.get(key) ?? []) {
      leading.add(from);
    }
  }
  return leading;
}

function keysReachedBy(record: UnitRecord<ScanRecord>): string[] {
  if (record.data.reaches !== undefined) {
    return record.data.reaches;
  }
  const files = [record.file, ...record.deps];
  return record.data.calls.flatMap(([at, start, end]) => {
    const file = files[at];
    return file === undefined ? [] : [offsetKeyFor(file, { start, end })];
  });
}

/**
 * A scan this run has findings for. A fresh scan lists the files it read;
 * a reused one keeps the record it came from, which the next write
 * stores again.
 */
export type RecordedScan =
  | {
      kind: "fresh";
      findings: ScanFindings;
      read: ReadonlySet<string>;
    }
  | { kind: "reused"; unit: UnitRecord<ScanRecord> };

/**
 * The findings a stored record describes. Null when it has `reaches`, or
 * points at a file it does not list, which no write produces.
 */
export function fromScanRecord(
  unit: UnitRecord<ScanRecord>,
): ScanFindings | null {
  const files = [unit.file, ...unit.deps];
  const placeOf = ([file, start, end]: StoredPlace): DeclaredAt | null => {
    const path = files[file];
    return path === undefined ? null : { file: path, span: { start, end } };
  };
  const record = unit.data;
  if (record.reaches !== undefined) {
    return null;
  }

  const calls: Array<{ key: string; name: string }> = [];
  for (const [file, start, end, name] of record.calls) {
    const place = placeOf([file, start, end]);
    if (place === null) {
      return null;
    }
    calls.push({ key: offsetKeyFor(place.file, place.span), name });
  }

  const targets = new Map<string, DeclaredAt>();
  for (const [callee, ...stored] of record.targets ?? []) {
    const place = placeOf(stored);
    if (place === null) {
      return null;
    }
    targets.set(callee, place);
  }

  const argTargets = new Map<string, Map<number, DeclaredAt>>();
  for (const [callee, positions] of record.argTargets ?? []) {
    const byPosition = new Map<number, DeclaredAt>();
    for (const [position, ...stored] of positions) {
      const place = placeOf(stored);
      if (place === null) {
        return null;
      }
      byPosition.set(position, place);
    }
    argTargets.set(callee, byPosition);
  }

  const possibleTargets = new Map<string, DeclaredAt[]>();
  for (const [callee, stored] of record.possible ?? []) {
    const places = stored.map(placeOf);
    if (places.some((place) => place === null)) {
      return null;
    }
    possibleTargets.set(
      callee,
      places.filter((place): place is DeclaredAt => place !== null),
    );
  }

  return {
    calls,
    stops: record.stops ?? [],
    targets,
    argTargets,
    possibleTargets,
    parameterCalls: record.parameterCalls ?? [],
    passedPositions: new Set(record.passed ?? []),
  };
}

/**
 * The unit records a write stores for the closure: one per body this run
 * has findings for, then every record still valid that this run did not
 * reach, so a later edit elsewhere can still use it.
 *
 * `readFor` has what each body's scan and its summary read. The summary's
 * part belongs in the record too. A later run can serve the summary for
 * one file while another file starts to reach the body, and the record is
 * the only place that second file can learn what the summary rests on.
 *
 * A body in `hooksThrewIn` gets no record. Its summary is missing what the
 * pack's hook would have added, and with a record it would be kept as it is.
 */
export function closureUnitRecords(
  scans: ReadonlyMap<string, RecordedScan>,
  stillValid: ReadonlyMap<string, UnitRecord<ScanRecord>>,
  references: ReferenceIndex,
  readFor: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  hooksThrewIn: ReadonlySet<string> = new Set(),
): UnitRecord<ScanRecord>[] {
  const units: UnitRecord<ScanRecord>[] = [];
  for (const [key, scan] of scans) {
    if (hooksThrewIn.has(key)) {
      continue;
    }

    const read = readFor.get(key) ?? new Set<string>();
    if (scan.kind === "reused") {
      units.push(alsoRestingOn(scan.unit, read));
      continue;
    }

    const file = fileOfOffsetKey(plainKeyOf(key));
    if (file === null) {
      continue;
    }

    const deps = depsOf(
      file,
      scan.findings,
      [...scan.read, ...read],
      references,
    );
    const data = reachesASubclass(key, scan.findings)
      ? recordOnSubclass(scan.findings)
      : toScanRecord(scan.findings, [file, ...deps]);
    if (data !== null) {
      units.push({ key, file, deps, data });
    }
  }

  for (const [key, unit] of stillValid) {
    if (!scans.has(key)) {
      units.push(unit);
    }
  }
  return units;
}

/** The places in a record count into its files, so what is missing goes at the end. */
function alsoRestingOn(
  unit: UnitRecord<ScanRecord>,
  read: ReadonlySet<string>,
): UnitRecord<ScanRecord> {
  const known = new Set([unit.file, ...unit.deps]);
  const missing = [...read].filter((one) => !known.has(one)).sort();
  return missing.length === 0
    ? unit
    : { ...unit, deps: [...unit.deps, ...missing] };
}

function reachesASubclass(key: string, findings: ScanFindings): boolean {
  return (
    key !== plainKeyOf(key) ||
    findings.calls.some((call) => call.key !== plainKeyOf(call.key))
  );
}

/** See `ScanRecord.reaches`. The walk reaches a method on its own class before it reaches it on a subclass. */
function recordOnSubclass(findings: ScanFindings): ScanRecord {
  const reaches = new Set(
    findings.calls.flatMap(({ key }) => [plainKeyOf(key), key]),
  );
  return { calls: [], reaches: [...reaches], ...parametersIn(findings) };
}

/** Every file a scan's findings point at. */
function filesNamedBy(findings: ScanFindings): string[] {
  const files: string[] = [];
  for (const call of findings.calls) {
    const file = fileOfOffsetKey(call.key);
    if (file !== null) {
      files.push(file);
    }
  }
  for (const target of findings.targets.values()) {
    files.push(target.file);
  }
  for (const byPosition of findings.argTargets.values()) {
    for (const target of byPosition.values()) {
      files.push(target.file);
    }
  }
  for (const places of findings.possibleTargets.values()) {
    for (const target of places) {
      files.push(target.file);
    }
  }
  return files;
}

function depsOf(
  file: string,
  findings: ScanFindings,
  read: readonly string[],
  references: ReferenceIndex,
): string[] {
  const deps = new Set<string>([
    ...read,
    ...references.directOf(file),
    ...filesNamedBy(findings),
  ]);
  deps.delete(file);
  return [...deps].sort();
}

/**
 * The findings as the manifest stores them, against `files`, which has
 * every file they point at. Null when one is missing, and then the body
 * is scanned again next time.
 */
export function toScanRecord(
  findings: ScanFindings,
  files: readonly string[],
): ScanRecord | null {
  const indexOf = new Map(files.map((file, i) => [file, i]));
  let complete = true;
  const placeOf = (place: DeclaredAt | null): StoredPlace => {
    const file = place === null ? undefined : indexOf.get(place.file);
    if (place === null || file === undefined) {
      complete = false;
      return [-1, -1, -1];
    }
    return [file, place.span.start, place.span.end];
  };

  const calls = findings.calls.map(
    ({ key, name }): [...StoredPlace, string] => [
      ...placeOf(placeOfKey(key)),
      name,
    ],
  );
  const targets = [...findings.targets].map(
    ([callee, place]): [string, ...StoredPlace] => [callee, ...placeOf(place)],
  );
  const argTargets = [...findings.argTargets].map(
    ([callee, byPosition]): [string, Array<[number, ...StoredPlace]>] => [
      callee,
      [...byPosition].map(([position, place]): [number, ...StoredPlace] => [
        position,
        ...placeOf(place),
      ]),
    ],
  );
  const possible = [...findings.possibleTargets].map(
    ([callee, places]): [string, StoredPlace[]] => [
      callee,
      places.map(placeOf),
    ],
  );
  if (!complete) {
    return null;
  }

  return {
    calls,
    ...(findings.stops.length === 0 ? {} : { stops: findings.stops }),
    ...(targets.length === 0 ? {} : { targets }),
    ...(argTargets.length === 0 ? {} : { argTargets }),
    ...(possible.length === 0 ? {} : { possible }),
    ...parametersIn(findings),
  };
}

function parametersIn(
  findings: ScanFindings,
): Pick<ScanRecord, "parameterCalls" | "passed"> {
  return {
    ...(findings.parameterCalls.length === 0
      ? {}
      : { parameterCalls: [...findings.parameterCalls] }),
    ...(findings.passedPositions.size === 0
      ? {}
      : { passed: [...findings.passedPositions] }),
  };
}

function placeOfKey(key: string): DeclaredAt | null {
  const file = fileOfOffsetKey(key);
  const span = spanOfOffsetKey(key);
  return file === null || span === null ? null : { file, span };
}
