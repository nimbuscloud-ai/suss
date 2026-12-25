/**
 * The rows of a store app: which tables each unit reads and writes, and
 * whether it returns or raises.
 *
 * A recording and a summary both come down to runs of a unit. One
 * request is a run, and so is one path in a summary. The rows of both
 * sides are built from the runs by the same functions, so a column means
 * the same thing on either side.
 */

import { sortedSet } from "./rows.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";
import type { AccessRow, EndRow } from "./rows.js";
import type { SqlAccess } from "./sqlAccesses.js";

export interface UnitRun {
  readonly unit: string;
  readonly accesses: readonly SqlAccess[];
  /** The channels this run sent a job to. */
  readonly channels: readonly string[];
  /** The class of the error the caller gets, or null when the unit returns. */
  readonly error: string | null;
  /** True when code around the unit left it out, so its body never ran. */
  readonly skipped?: boolean;
}

function endOf(run: UnitRun): string {
  if (run.error !== null) {
    return `raises ${run.error}`;
  }

  return run.skipped === true ? "skipped" : "returns";
}

function groupedBy<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

function keptIn(stayed: number, runs: number): NonNullable<AccessRow["kept"]> {
  if (stayed === 0) {
    return "never";
  }

  return stayed === runs ? "always" : "sometimes";
}

function accessKey(access: SqlAccess): string {
  return `${access.access} ${access.table}`;
}

/** A row for each table a unit reads or writes, over all of its runs. */
export function accessRows(runs: readonly UnitRun[]): AccessRow[] {
  return [...groupedBy(runs, (run) => run.unit)].flatMap(([unit, own]) => {
    const all = own.flatMap((run) => run.accesses);
    return [...groupedBy(all, accessKey)].flatMap(
      ([key, same]): AccessRow[] => {
        const [first] = same;
        if (first === undefined) {
          return [];
        }

        const row: AccessRow = {
          kind: "access",
          unit,
          table: first.table,
          access: first.access,
          columns: sortedSet(same.flatMap((one) => one.columns)),
          filters: sortedSet(same.flatMap((one) => one.filters)),
        };
        if (first.access === "read") {
          return [row];
        }

        const stayed = own.filter((run) =>
          run.accesses.some((one) => one.stays && accessKey(one) === key),
        );
        return [{ ...row, kept: keptIn(stayed.length, own.length) }];
      },
    );
  });
}

/** A row for each unit, with every way its runs ended. */
export function endRows(runs: readonly UnitRun[]): EndRow[] {
  return [...groupedBy(runs, (run) => run.unit)].map(([unit, own]) => ({
    kind: "end",
    unit,
    ends: sortedSet(own.map(endOf)),
  }));
}

/** The sends, each with whether every run of its unit makes it. */
export function withSent<T extends { producer: string; channel: string }>(
  sends: readonly T[],
  runs: readonly UnitRun[],
): Array<T & { sent: "always" | "sometimes" }> {
  return sends.map((send) => {
    const everyRunSends = runs
      .filter((run) => run.unit === send.producer)
      .every((run) => run.channels.includes(send.channel));
    return { ...send, sent: everyRunSends ? "always" : "sometimes" };
  });
}

function channelsIn(transition: Transition): string[] {
  return transition.effects.flatMap((effect) =>
    effect.type === "interaction" &&
    effect.interaction.class === "message-send" &&
    effect.binding.semantics.name === "message-bus"
      ? [effect.binding.semantics.channel ?? "unread"]
      : [],
  );
}

function accessesIn(transition: Transition): SqlAccess[] {
  return transition.effects.flatMap((effect): SqlAccess[] => {
    if (
      effect.type !== "interaction" ||
      effect.interaction.class !== "storage-access" ||
      effect.binding.semantics.name !== "storage"
    ) {
      return [];
    }

    const access = effect.interaction.kind;
    return [
      {
        table: effect.binding.semantics.container ?? "unread",
        access,
        // A read of `*` takes the whole row, which a recording has as no columns.
        columns: sortedSet(effect.interaction.fields).filter(
          (field) => field !== "*" || access === "write",
        ),
        filters: sortedSet(effect.interaction.selector ?? []),
        // The summary format can't say that a write is undone.
        stays: true,
      },
    ];
  });
}

function errorOf(transition: Transition): string | null {
  return transition.output.type === "throw"
    ? (transition.output.exceptionType ?? "unread")
    : null;
}

/**
 * The units a request can start. A callback has a summary of its own, and
 * that one is left out, because its work belongs to the unit that runs it.
 */
export function startableUnits(
  summaries: readonly BehavioralSummary[],
): BehavioralSummary[] {
  return summaries.filter(
    (summary) => summary.kind !== "library" && summary.kind !== "module-init",
  );
}

/** A run for each path suss found through a unit. */
export function runsRead(summaries: readonly BehavioralSummary[]): UnitRun[] {
  return startableUnits(summaries).flatMap((summary) =>
    summary.transitions.map((transition) => ({
      unit: summary.identity.name,
      accesses: accessesIn(transition),
      channels: channelsIn(transition),
      error: errorOf(transition),
    })),
  );
}
