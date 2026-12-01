/**
 * `--confidence`, the filter every command that reports findings takes.
 * `high` leaves out the low-confidence findings, and `low`, the default,
 * keeps every finding. It reads like `--fail-on`: the level named and
 * everything above it. A finding left out does not count toward
 * `--fail-on` or the exit code.
 */

import { confidenceOf } from "@suss/checker";

import { UsageError } from "./usageError.js";

import type { Finding } from "@suss/behavioral-ir";

export type ConfidenceFilter = "high" | "low";

/** The flag's value, or undefined when it was not given. */
export function parseConfidenceFlag(
  value: string | undefined,
): ConfidenceFilter | undefined {
  if (value === undefined || value === "high" || value === "low") {
    return value;
  }
  throw new UsageError(
    `--confidence takes "high", to leave out the low-confidence findings, or "low", to keep every finding. It got "${value}".`,
  );
}

/** The findings at the confidence the filter asks for, or every one without a filter. */
export function atConfidence<T extends Finding>(
  findings: readonly T[],
  filter: ConfidenceFilter | undefined,
): T[] {
  if (filter !== "high") {
    return [...findings];
  }
  return findings.filter((f) => confidenceOf(f).level === "high");
}

/** The line that says how many findings `--confidence high` left out, or none when it left out nothing. */
export function leftOutLine(count: number, said = String(count)): string[] {
  if (count === 0) {
    return [];
  }
  return [
    `Left out ${said} low-confidence finding${count === 1 ? "" : "s"} because of --confidence high. Run without it to see ${count === 1 ? "it" : "them"}.`,
  ];
}
