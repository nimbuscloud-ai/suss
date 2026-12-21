/**
 * The paths through one Rust function to each place it ends. It lowers
 * the body, which lists the exits, has the shared path engine enumerate
 * the conditions on each path, and says whether each exit fails.
 *
 * When the lowering cannot place a `break` or a guard's `?`, or a macro
 * hides a `?` or a `return` in its arguments, the paths are not read:
 * each exit gets one path under one opaque condition, which says why.
 */

import { enumerateOrDegrade, unmodeledFlowCondition } from "@suss/extractor";
import { askResolution } from "@suss/resolution";

import { nodeKey } from "../facts/keys.js";
import {
  exitOutcome,
  returnFamilyOf,
  returnTypeNameOf,
  unwrapsIn,
} from "./exits.js";
import { lowerRustBody } from "./lowering.js";
import { spawnedCallsOf } from "./spawned.js";
import { macrosHidingFlow } from "./syntax.js";

import type { Database } from "@suss/datalog";
import type {
  ConditionInfo,
  StructuredPathConditionsResult,
  TerminalPlacement,
} from "@suss/extractor";
import type { RustFilesRead } from "../facts/modules.js";
import type { RustNode } from "../parser.js";
import type {
  NameOrigin,
  NameReading,
  ReturnFamily,
  ReturnOutcome,
  RustExit,
} from "./exits.js";
import type { RustLowering, RustTerminal, UnplacedFlow } from "./lowering.js";
import type { SpawnedCall } from "./spawned.js";

type Conditions = readonly ConditionInfo<RustNode>[];

export interface RustExitPaths {
  readonly exit: RustExit;
  /** Whether the exit hands back a failure. Null for a panic. */
  readonly outcome: ReturnOutcome | null;
  readonly paths: readonly Conditions[];
  /** The loop the exit is written in, for a reader that places effects. */
  readonly placement: TerminalPlacement | undefined;
}

export interface RustBodyPaths {
  /** What the function's declared return type is, as far as failing goes. */
  readonly family: ReturnFamily;
  readonly exits: readonly RustExitPaths[];
  /** The paths that run off the end of a body whose value is not returned, such as a function that returns `()`. */
  readonly fallthrough: readonly Conditions[];
  /** Why the paths are not read, or null when they are. */
  readonly degraded: string | null;
  readonly spawned: readonly SpawnedCall[];
  /** The `.unwrap()` and `.expect(..)` calls, which panic on a failure the paths leave out. */
  readonly unwraps: readonly RustNode[];
}

const UNPLACED_BECAUSE: Record<UnplacedFlow["kind"], string> = {
  labeledBreak: "a break out of a labeled block",
  guard: "a ? or a jump in a match guard",
};

/** Why the paths through a lowered body cannot be read, or null when they can. */
function unreadableBecause(fn: RustNode, lowered: RustLowering): string | null {
  const unplaced = lowered.unplaced[0];
  if (unplaced !== undefined) {
    return UNPLACED_BECAUSE[unplaced.kind];
  }
  return macrosHidingFlow(fn).length > 0
    ? "a ? or a jump in a macro's arguments"
    : null;
}

/** The engine's result when the paths are not read: every exit under one opaque condition. */
function unread(
  reason: string,
  exits: readonly RustExit[],
): Pick<
  StructuredPathConditionsResult<RustNode, RustTerminal>,
  "byTerminal" | "fallthrough" | "placement"
> {
  const marker = unmodeledFlowCondition<RustNode>(reason);
  return {
    byTerminal: new Map(exits.map((exit) => [exit, [[marker]]])),
    fallthrough: [[marker]],
    placement: new Map(),
  };
}

/** The paths through `fn`'s own body to each of its exits. */
export function rustBodyPaths(
  fn: RustNode,
  reading: NameReading,
): RustBodyPaths {
  const lowered = lowerRustBody(fn);
  const { exits } = lowered;
  const reason = unreadableBecause(fn, lowered);
  const enumerated =
    reason === null
      ? enumerateOrDegrade(
          {
            statements: lowered.statements,
            terminalsByStmt: lowered.terminalsByStmt,
          },
          exits,
        )
      : { ...unread(reason, exits), degraded: reason };
  const family = returnFamilyOf(fn, reading);
  return {
    family,
    exits: exits.map((exit) => ({
      exit,
      outcome: exitOutcome(exit, family, reading),
      paths: enumerated.byTerminal.get(exit) ?? [],
      placement: enumerated.placement.get(exit),
    })),
    fallthrough: enumerated.fallthrough,
    degraded: enumerated.degraded,
    spawned: spawnedCallsOf(fn, reading),
    unwraps: unwrapsIn(fn),
  };
}

/** One run's facts, as `emitRustFacts` states them over the files `readRustFiles` read. */
export interface RustRun {
  readonly db: Database;
  readonly read: RustFilesRead;
}

/** The last segments of the names the exit and spawn readers ask about. */
const ASKED_NAMES: ReadonlySet<string> = new Set([
  "Ok",
  "Err",
  "Some",
  "None",
  "spawn",
  "spawn_local",
  "spawn_blocking",
]);

const RETURNING: readonly string[] = ["function_item", "closure_expression"];

/** The names in a file the readers ask about: the variants and spawn functions written, and each declared return type. */
function askedNamesIn(root: RustNode): RustNode[] {
  const written = root
    .descendantsOfType(["identifier", "scoped_identifier"])
    .filter((name) =>
      ASKED_NAMES.has(name.text.split("::").at(-1)?.trim() ?? ""),
    );
  const returned = root.descendantsOfType(RETURNING).flatMap((fn) => {
    const name = returnTypeNameOf(fn.childForFieldName("return_type"));
    return name === null ? [] : [name];
  });
  return [...written, ...returned];
}

/**
 * What `rustBodyPaths` reads for a function in `file`, from the run's
 * facts. The first question asks about every name of the file the
 * readers want, so the rules run once per file. Null for a file the run
 * did not read.
 */
export function bodyReadingIn(run: RustRun, file: string): NameReading | null {
  const parsed = run.read.files.find((one) => one.path === file);
  if (parsed === undefined) {
    return null;
  }
  let asked = false;
  const ask = (name: RustNode): string => {
    if (!asked) {
      asked = true;
      askResolution(
        run.db,
        askedNamesIn(parsed.root).map((one) => nodeKey(file, one)),
        "wantedNameOrigin",
      );
    }
    const key = nodeKey(file, name);
    askResolution(run.db, [key], "wantedNameOrigin");
    return key;
  };
  return {
    originsOf: (name) =>
      run.db.lookup("wantedComesFrom", 0, ask(name)).map(
        (row): NameOrigin => ({
          module: String(row[1]),
          name: String(row[2]),
        }),
      ),
    isDeclared: (name) =>
      run.db.lookup("binds", 0, nodeKey(file, name)).length > 0,
  };
}
