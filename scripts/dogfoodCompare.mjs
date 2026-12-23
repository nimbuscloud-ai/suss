/**
 * dogfoodCompare.mjs: compare this tree's dogfood counts with the counts
 * of the commit it branched from, and work out which moves a commit
 * message has to declare.
 *
 * Every count is a floor except the ceilings below. A count of what suss
 * saw should not fall, and a count of what it could not see should not
 * rise. A branch that moves one on purpose says so with a line in one of
 * its commit messages, `Dogfood: @suss/cli internal -12`. A move further
 * than the line allows still fails, so a recognizer that stops firing
 * shows up even beside a deletion someone declared.
 */

import { formatDelta } from "./baselineCompare.mjs";
import { isPartial } from "./dogfoodBaseline.mjs";

/** Which way each count is allowed to move. Floor unless listed here. */
export const CEILINGS = new Set(["unfollowedCalls", "findingErrors"]);

/** The totals that are sums of the package counts. */
const SUMMED = new Set(["exports", "internal", "consumers", "unfollowedCalls"]);

/** The counts this file knows about, in the order they read best. */
const FIELD_ORDER = [
  "packages",
  "packagesWithExports",
  "exports",
  "internal",
  "consumers",
  "pairs",
  "unfollowedCalls",
  "findingErrors",
];

const DECLARATION = /^Dogfood:\s+(.+?)\s+([+-]\d+|gone)$/;

/**
 * The moves the branch's commit messages declare, by count label. Two
 * lines for one count add up, so a later commit can declare the rest of
 * a drop without rewriting an earlier message.
 */
export function parseDeclarations(messages) {
  const declared = new Map();
  for (const line of messages.flatMap((message) => message.split("\n"))) {
    const match = DECLARATION.exec(line.trim());
    if (match === null) {
      continue;
    }
    const [, label, change] = match;
    const earlier = declared.get(label) ?? { change: 0, gone: false };
    declared.set(label, {
      change: earlier.change + (change === "gone" ? 0 : Number(change)),
      gone: earlier.gone || change === "gone",
    });
  }
  return declared;
}

/** How far a count moved the wrong way: down for a floor, up for a ceiling. */
function loss(field, before, after) {
  return CEILINGS.has(field) ? after - before : before - after;
}

/** How much loss a declared change allows. A change the wrong way allows none. */
function declaredAllowance(field, declaration) {
  const change = declaration?.change ?? 0;
  return Math.max(0, CEILINGS.has(field) ? change : -change);
}

/**
 * Judge one count. `allowance` is loss accepted before any declaration.
 * Returns the line to print and, when the count moved further than
 * allowed, the regression with the line that would declare the rest.
 */
function judge({ label, field, before, after, allowance, declaration }) {
  if (typeof before !== "number") {
    return {
      line:
        typeof after === "number"
          ? `  ${label}: ${after}, new since the base`
          : null,
    };
  }
  if (typeof after !== "number") {
    const line = `  ${label}: ${before} → missing`;
    if (declaration?.gone === true) {
      return { line };
    }
    return {
      line,
      regression: {
        label,
        detail: `${before} at the base, and this run produced no such count`,
        declare: `Dogfood: ${label} gone`,
      },
    };
  }
  const line = formatDelta(label, before, after);
  const short =
    loss(field, before, after) -
    allowance -
    declaredAllowance(field, declaration);
  if (short <= 0) {
    return { line };
  }
  const sign = CEILINGS.has(field) ? "+" : "-";
  return {
    line,
    regression: {
      label,
      detail: `${before} → ${after}`,
      declare: `Dogfood: ${label} ${sign}${short}`,
    },
  };
}

/**
 * How many units moved from the internal column to the consumer one.
 *
 * A function that starts calling into another package stops being only
 * an internal helper and becomes a consumer too, so one count falls as
 * the other rises and neither is a regression. Only the part of the
 * drop the rise accounts for is a move: a drop of three against a rise
 * of two leaves one unit that really did stop being seen (#324).
 */
function movedToConsumers(before, after) {
  if (
    typeof before?.internal !== "number" ||
    typeof after?.internal !== "number" ||
    typeof before?.consumers !== "number" ||
    typeof after?.consumers !== "number"
  ) {
    return 0;
  }
  const drop = Math.max(0, before.internal - after.internal);
  const rise = Math.max(0, after.consumers - before.consumers);
  return Math.min(drop, rise);
}

/**
 * The counts to compare on a pair of records, taken from both sides so
 * a count added to the run is compared from then on, and one that stops
 * being produced is reported rather than dropping out of the loop.
 */
function countedFields(before, after) {
  const found = new Set(
    [...Object.keys(before), ...Object.keys(after)].filter(
      (field) => field !== "name",
    ),
  );
  return [
    ...FIELD_ORDER.filter((field) => found.has(field)),
    ...[...found].filter((field) => !FIELD_ORDER.includes(field)),
  ];
}

/** The base's counts of the given packages, without the totals over all. */
function countsOf(dirs, base) {
  return {
    totals: {},
    packages: Object.fromEntries(
      Object.entries(base.packages).filter(([dir]) => dirs.includes(dir)),
    ),
  };
}

/** Every label a declaration can use for a count the base has. */
function labelsOf({ totals, packages }) {
  return new Set([
    ...Object.keys(totals),
    ...Object.values(packages).flatMap((one) =>
      Object.keys(one).map((field) => `${one.name} ${field}`),
    ),
  ]);
}

/**
 * Compare `head` with `base`, both as dogfoodBaseline.mjs assembles
 * them, accepting the moves in `declared`. Returns the lines to print for
 * the totals and for each package, the regressions, and the declared
 * labels that named no count at the base.
 */
export function compareCounts({ base, head, declared }) {
  if (isPartial(head)) {
    return compareRequested({ base, head, declared });
  }
  return {
    ...compareAll({ base, head, declared }),
    notCompared: [],
    lost: [],
  };
}

/**
 * Compare only what a partial run was asked for. `lost` lists packages
 * without counts, which a complete run shows as a fall in the totals.
 */
function compareRequested({ base, head, declared }) {
  const requested = countsOf(head.requested, base);
  const known = labelsOf(base);
  const result = compareAll({ base: requested, head, declared });
  return {
    ...result,
    notCompared: result.unmatched.filter((label) => known.has(label)),
    unmatched: result.unmatched.filter((label) => !known.has(label)),
    lost: Object.keys(requested.packages).filter(
      (dir) => head.packages[dir] === undefined,
    ),
  };
}

function compareAll({ base, head, declared }) {
  const results = { totals: [], packages: [] };
  const packageLines = [];
  const packageLoss = new Map();
  const matched = new Set();

  const judgeLabel = (label, field, before, after, allowance) => {
    if (declared.has(label) && typeof before === "number") {
      matched.add(label);
    }
    return judge({
      label,
      field,
      before,
      after,
      allowance,
      declaration: declared.get(label),
    });
  };

  for (const [dir, before] of Object.entries(base.packages)) {
    const after = head.packages[dir];
    if (after === undefined) {
      packageLines.push(
        `  ${dir}: gone from the workspace, nothing to compare`,
      );
      continue;
    }
    const moved = movedToConsumers(before, after);
    if (moved > 0) {
      packageLines.push(
        `  ${after.name}: ${moved} unit${moved === 1 ? "" : "s"} moved from internal to consumers`,
      );
    }
    for (const field of countedFields(before, after)) {
      if (typeof before[field] === "number") {
        const now = typeof after[field] === "number" ? after[field] : 0;
        const lost = Math.max(0, loss(field, before[field], now));
        packageLoss.set(field, (packageLoss.get(field) ?? 0) + lost);
      }
      const result = judgeLabel(
        `${after.name} ${field}`,
        field,
        before[field],
        after[field],
        field === "internal" ? moved : 0,
      );
      results.packages.push(result);
      packageLines.push(result.line);
    }
  }
  for (const dir of Object.keys(head.packages)) {
    if (base.packages[dir] === undefined) {
      packageLines.push(`  ${dir}: new since the base, nothing to compare`);
    }
  }

  // Each package's own line already judged its loss, so a summed total
  // only fails on what no package accounts for, such as a package that
  // left the workspace or moved to another directory.
  for (const field of countedFields(base.totals, head.totals)) {
    results.totals.push(
      judgeLabel(
        field,
        field,
        base.totals[field],
        head.totals[field],
        SUMMED.has(field) ? (packageLoss.get(field) ?? 0) : 0,
      ),
    );
  }

  const all = [...results.totals, ...results.packages];
  return {
    totalLines: results.totals.map((r) => r.line).filter((l) => l !== null),
    packageLines: packageLines.filter((line) => line !== null),
    regressions: all.flatMap((r) =>
      r.regression === undefined ? [] : [r.regression],
    ),
    unmatched: [...declared.keys()].filter((label) => !matched.has(label)),
  };
}
