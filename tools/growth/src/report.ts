/**
 * Prints a table of 4N/N processor-time growth factors for one suss build.
 *
 * Usage:
 *   npm run -w @suss/growth report -- [--bin <path>] [--only <substring>] [--timeout <ms>] [--json]
 */

import { parseArgs } from "node:util";

import { KNOWN_SLOW } from "./knownSlow.js";
import {
  FACTOR_LIMIT,
  measurePattern,
  resolveBin,
  resolveTimeoutMs,
} from "./measure.js";
import { PATTERNS } from "./patterns/index.js";

import type { GrowthResult, RunTiming } from "./types.js";

function formatRunMs(run: RunTiming | null): string {
  if (run === null) {
    return "n/a";
  }
  if (run.timedOut) {
    return "timeout";
  }
  if (run.cpuMs === null) {
    return "err";
  }
  return String(Math.round(run.cpuMs));
}

function formatFactor(result: GrowthResult): string {
  if (result.status === "timeout") {
    return "timeout";
  }
  if (result.status === "error" || result.factor === null) {
    return "err";
  }
  return `${result.factor.toFixed(2)}x`;
}

function formatTableRow(result: GrowthResult): string {
  const one = formatRunMs(result.one);
  const small = formatRunMs(result.small);
  const large = formatRunMs(result.large);
  const factor = formatFactor(result);
  return `| \`${result.patternId}\` | ${result.baseN} | ${one} | ${small} | ${large} | ${factor} | ${result.status} |`;
}

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    bin: { type: "string" },
    only: { type: "string" },
    timeout: { type: "string" },
    json: { type: "boolean", default: false },
  },
});

const bin = resolveBin(values.bin);
const timeoutMs = resolveTimeoutMs(
  values.timeout === undefined ? undefined : Number(values.timeout),
);
const selected = PATTERNS.filter(
  (pattern) =>
    values.only === undefined ||
    pattern.id.includes(values.only) ||
    pattern.family.includes(values.only) ||
    pattern.language === values.only,
);

const results: GrowthResult[] = [];
for (const pattern of selected) {
  const result = await measurePattern(pattern, { bin, timeoutMs });
  results.push(result);
  if (!values.json) {
    const tag = formatFactor(result);
    const known = KNOWN_SLOW[pattern.id] === undefined ? "" : " [known-slow]";
    process.stderr.write(
      `  ${pattern.id.padEnd(38)} ${tag.padStart(8)}  ${result.detail}${known}\n`,
    );
  }
}

if (values.json) {
  process.stdout.write(
    `${JSON.stringify({ bin, timeoutMs, results }, null, 2)}\n`,
  );
} else {
  const header = [
    `| Pattern | Base N | N=1 (ms) | N (ms) | 4N (ms) | Factor (limit ${FACTOR_LIMIT}x) | Status |`,
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  const rows = results.map(formatTableRow);
  process.stdout.write(`${[...header, ...rows].join("\n")}\n`);
}
