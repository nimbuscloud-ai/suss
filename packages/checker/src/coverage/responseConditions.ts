/**
 * Whether a consumer's condition may read the response it got back. A
 * provider that returns one status in several situations can only be told
 * apart by what came back, so a consumer's test of a prop, of state or of
 * a literal says nothing about which situation it was in.
 *
 * Each value a condition tests is followed back to where it starts. It
 * reads the response when it starts at a call that crosses a boundary or
 * at a value a status test reads, or when it goes through one of the
 * client's body accessors, as `res.json` does. It can't read the response
 * when it starts at an input no status test reads, at state or at a
 * literal. Another call's result may or may not have come from the
 * response. The README beside this file says what coverage does with each.
 */

import {
  boundaryCalls,
  predicateRefs,
  readsThroughBody,
  refEndsInMember,
} from "@suss/behavioral-ir";
import { type DispatchTable, dispatchByType } from "@suss/ir-core";

import type {
  BehavioralSummary,
  Predicate,
  StatusMembers,
  ValueRef,
} from "@suss/behavioral-ir";

export type ResponseRead = "reads" | "cannotRead" | "unsure";

/** The names a consumer's response starts from, and the members its body is read through. */
export interface ResponseRoots {
  readonly names: ReadonlySet<string>;
  readonly reads: StatusMembers;
}

type Start = Exclude<ValueRef, { type: "derived" }>;

/** The value a chain of reads and calls on `ref` starts from. */
function startOf(ref: ValueRef): Start {
  return ref.type === "derived" ? startOf(ref.from) : ref;
}

/** A dependency's name spells the members after its first segment, so `res.json` starts at `res`. */
function firstSegment(name: string): string {
  return name.split(".")[0] ?? name;
}

function nameOf(start: Start): string | null {
  if (start.type === "dependency") {
    return firstSegment(start.name);
  }
  return start.type === "input" ? start.inputRef : null;
}

/**
 * Where this consumer's responses start: the boundary calls it makes and
 * the values its status and success tests read, such as the `res` of
 * `.then((res) => ...)`.
 */
export function responseRootsOf(
  consumer: BehavioralSummary,
  status: StatusMembers,
  success: StatusMembers,
): ResponseRoots {
  const names = new Set([...boundaryCalls(consumer).keys()].map(firstSegment));
  for (const transition of consumer.transitions) {
    for (const condition of transition.conditions) {
      for (const ref of predicateRefs(condition)) {
        const name = nameOf(startOf(ref));
        const testsStatus =
          refEndsInMember(ref, status) || refEndsInMember(ref, success);
        if (testsStatus && name !== null) {
          names.add(name);
        }
      }
    }
  }
  return { names, reads: status };
}

const READ_FROM_START: DispatchTable<
  Start,
  (roots: ResponseRoots) => ResponseRead
> = {
  dependency: (start) => (roots) =>
    roots.names.has(firstSegment(start.name)) ? "reads" : "unsure",
  input: (start) => (roots) =>
    roots.names.has(start.inputRef) ? "reads" : "cannotRead",
  literal: () => () => "cannotRead",
  state: () => () => "cannotRead",
  unresolved: () => () => "unsure",
};

function readOfRef(ref: ValueRef, roots: ResponseRoots): ResponseRead {
  if (readsThroughBody(ref, roots.reads)) {
    return "reads";
  }
  return dispatchByType(READ_FROM_START, startOf(ref))(roots);
}

/**
 * Whether a condition may read the response. One value that reads it is
 * enough. Otherwise one that may have come from it leaves the answer
 * unsure, and so does a condition with no value to follow, such as an
 * opaque one.
 */
export function responseReadOf(
  condition: Predicate,
  roots: ResponseRoots,
): ResponseRead {
  const reads = predicateRefs(condition).map((ref) => readOfRef(ref, roots));
  if (reads.includes("reads")) {
    return "reads";
  }
  return reads.length === 0 || reads.includes("unsure")
    ? "unsure"
    : "cannotRead";
}

/**
 * What the unsure conditions test, for the reason on a finding. A value
 * tells the reader more than an opaque condition, so one is picked first.
 */
export function unsureOf(
  conditions: readonly [Predicate, ...Predicate[]],
  roots: ResponseRoots,
): string {
  for (const condition of conditions) {
    const ref = predicateRefs(condition).find(
      (one) => readOfRef(one, roots) === "unsure",
    );
    if (ref !== undefined) {
      return unsureValue(startOf(ref));
    }
  }
  return withoutValues(conditions[0]);
}

function unsureValue(start: Start): string {
  return start.type === "dependency"
    ? `the result of \`${start.name}\``
    : `\`${start.type === "unresolved" ? start.sourceText : start.type}\``;
}

function withoutValues(condition: Predicate): string {
  if (condition.type === "negation") {
    return withoutValues(condition.operand);
  }
  if (condition.type === "call") {
    return `the result of \`${condition.callee}\``;
  }
  return condition.type === "opaque"
    ? `a condition suss couldn't read (\`${condition.sourceText}\`)`
    : "a condition suss couldn't read";
}
