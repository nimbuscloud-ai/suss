/**
 * What a framework pack read beside its routes, kept once in the cache.
 *
 * Every route of a pack has the pack's whole list, with an entry for each
 * page, file and mount. The manifest has each list, and the routes in the
 * shards have the pack's name in its place. So a shard stays the same
 * when only the list changes, and every route read back has the same
 * object, which later steps then validate and rewrite once.
 */

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** A `metadata.servedBeside` as the run wrote it. */
export interface PackStatement {
  pack: string;
}

/** The summaries with each pack's statement replaced by the pack's name, and the statements. */
export function withoutStatements(summaries: readonly BehavioralSummary[]): {
  units: BehavioralSummary[];
  statements: PackStatement[];
} {
  const byPack = new Map<string, PackStatement>();
  const units = summaries.map((summary) => {
    const statement = summary.metadata?.servedBeside;
    if (!isStatement(statement)) {
      return summary;
    }

    const kept = byPack.get(statement.pack) ?? statement;
    byPack.set(statement.pack, kept);
    // One name can only mean one statement, so a route with another keeps its own.
    return sameText(kept, statement)
      ? withServedBeside(summary, statement.pack)
      : summary;
  });
  return { units, statements: [...byPack.values()] };
}

/** The units with the statements put back, or null when one of them isn't there. */
export function withStatements(
  units: readonly BehavioralSummary[],
  statements: readonly PackStatement[],
): BehavioralSummary[] | null {
  const byPack = new Map(statements.map((one) => [one.pack, one]));
  const summaries: BehavioralSummary[] = [];
  for (const unit of units) {
    const pack = unit.metadata?.servedBeside;
    if (typeof pack !== "string") {
      summaries.push(unit);
      continue;
    }

    const statement = byPack.get(pack);
    if (statement === undefined) {
      return null;
    }

    summaries.push(withServedBeside(unit, statement));
  }
  return summaries;
}

/** The key keeps its place among the others, because a summary is written in the order of its keys. */
function withServedBeside(
  summary: BehavioralSummary,
  servedBeside: PackStatement | string,
): BehavioralSummary {
  return { ...summary, metadata: { ...summary.metadata, servedBeside } };
}

function isStatement(value: unknown): value is PackStatement {
  return (
    typeof value === "object" &&
    value !== null &&
    "pack" in value &&
    typeof value.pack === "string"
  );
}

function sameText(one: PackStatement, other: PackStatement): boolean {
  return one === other || JSON.stringify(one) === JSON.stringify(other);
}
