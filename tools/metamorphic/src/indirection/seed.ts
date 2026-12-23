import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Difference } from "./difference.js";
import type { Parts } from "./parts.js";
import type { Program } from "./program.js";

/** What `missingDirectly` gives when suss finds none of what the program is about. */
export const EVERYTHING = "everything";

/** One program for one pack in one language, how suss reads it, and what a rewrite of it must not change. */
export interface ProgramSeed {
  /** The pack as `-f` takes it, or `environment` for what an adapter reads without one. */
  readonly pack: string;
  readonly parts: Parts;
  readonly read: (program: Program) => Promise<BehavioralSummary[]>;
  /** What the run on a rewrite says differently from the run on the direct program, or null when both say the same. */
  readonly compare: (
    direct: readonly BehavioralSummary[],
    rewritten: readonly BehavioralSummary[],
  ) => Difference | null;
  /** What the direct program's own run is missing, so a rewrite can't be said to lose it. */
  readonly missingDirectly: (
    direct: readonly BehavioralSummary[],
  ) => readonly string[];
  /** For an object that shows up in one part of the answer only: that part, as `missingDirectly` says it. */
  readonly shownBy?: Readonly<Record<string, string>>;
}
