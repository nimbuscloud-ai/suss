/**
 * changedCallers.ts: whose callers the edits since a stored run changed.
 *
 * An edited file that still does the same with a file it imports can't
 * have changed what calls into that one, so results about it are kept.
 * The cache only knows what a file did after a run has read an edit to
 * it, because a first run would pay for every file and most are never
 * edited. Until then, everything the edited file imports has changed.
 */

import { ts } from "ts-morph";

import {
  importTargetsIn,
  programImportsOf,
} from "../bootstrap/programImports.js";
import { createPerFileCache } from "../perFileCache.js";
import { NO_USES, type Uses, usesIn } from "./importUses.js";

import type { PartialPlan } from "@suss/extractor";
import type { Project } from "ts-morph";

/** What the cache keeps about one file's imports. */
export interface StoredUses {
  /** What the file does with its own functions, then with each of its imports in the order the record lists them. Left out until the file is edited. */
  uses?: string[];
}

type Plan = Pick<
  PartialPlan<StoredUses>,
  "added" | "changed" | "removed" | "roots"
>;

/** What a file does with each file it imports, by path, and with itself. */
type UsesByFile = ReadonlyMap<string, Uses>;

interface Edit {
  /** Null when no run has worked it out. */
  readonly before: UsesByFile | null;
  readonly now: UsesByFile | null;
  /** The file itself, and each file it imports or did import. */
  readonly targets: readonly string[];
}

/** A file nobody edited keeps what an earlier run stored, if it stored anything. */
export function usesToStore(
  project: Project,
  filePath: string,
  imports: readonly string[],
  plan: Plan | null,
): StoredUses {
  if (plan === null) {
    return {};
  }

  const stored = plan.changed.has(filePath)
    ? undefined
    : plan.roots.get(filePath);
  if (
    stored !== undefined &&
    stored.imports?.join("\n") === imports.join("\n")
  ) {
    const { uses } = stored.meta;
    return uses === undefined ? {} : { uses };
  }

  return usesOf(project, filePath, imports);
}

export function usesOf(
  project: Project,
  filePath: string,
  imports: readonly string[],
): StoredUses {
  const now = usesNow(project, filePath);
  return now === null
    ? {}
    : {
        uses: [filePath, ...imports].map((target) =>
          written(now.get(target) ?? NO_USES),
        ),
      };
}

/**
 * The files whose callers changed. `edited` are the ones that were
 * changed, added or removed, or have an import that moved.
 */
export function changedCallersOf(
  plan: Plan,
  project: Project,
  edited: ReadonlySet<string>,
): ReadonlySet<string> {
  const importsOf = (filePath: string): string[] => [
    ...(edited.has(filePath) ? (plan.roots.get(filePath)?.imports ?? []) : []),
    ...(plan.removed.has(filePath)
      ? []
      : programImportsOf(project, filePath).files),
  ];
  const edits = new Map(
    [...edited].map((filePath) => [
      filePath,
      {
        before: usesBefore(plan, filePath),
        now: plan.removed.has(filePath)
          ? new Map<string, Uses>()
          : usesNow(project, filePath),
        targets: [filePath, ...importsOf(filePath)],
      },
    ]),
  );
  const imported = new Set([
    ...[...edited].filter((filePath) => isSeenByEveryFile(project, filePath)),
    ...[...plan.roots.values()].flatMap(({ imports }) => imports ?? []),
    ...[...edited].flatMap(importsOf),
  ]);
  const handedOutBy = (filePath: string): string[] => {
    const edit = edits.get(filePath);
    const known =
      edit === undefined
        ? [usesBefore(plan, filePath) ?? usesNow(project, filePath)]
        : [edit.before, edit.now];
    return known.flatMap((uses) =>
      uses === null
        ? importsOf(filePath)
        : [...uses].flatMap(([target, { handsOut }]) =>
            handsOut && target !== filePath ? [target] : [],
          ),
    );
  };

  const own: string[] = [];
  const others: string[] = [];
  for (const [filePath, edit] of edits) {
    for (const target of usedDifferently(edit, imported.has(filePath))) {
      (target === filePath ? own : others).push(target);
    }
  }
  return new Set([...own, ...withWhatTheyHandOut(others, handedOutBy)]);
}

/** Whether other files can use what a file declares without importing it, as they do with a `globals.d.ts`. */
function isSeenByEveryFile(project: Project, filePath: string): boolean {
  const file = project.getSourceFile(filePath)?.compilerNode;
  return file !== undefined && !ts.isExternalModule(file);
}

/** The files that an edited file does something else with than it did. */
function usedDifferently(
  { before, now, targets }: Edit,
  isImported: boolean,
): string[] {
  if (before === null || now === null) {
    return [...targets];
  }
  return [...new Set(targets)].filter((target) => {
    const was = before.get(target) ?? NO_USES;
    const is = now.get(target) ?? NO_USES;
    // With the same statements, `res.json(load())` starts to hand `load`'s
    // result out when what calls the handler no longer comes from a package.
    return (
      was.calls !== is.calls ||
      (is.calls !== "" && was.handsOut !== is.handsOut) ||
      (isImported && was.passesOn !== is.passesOn)
    );
  });
}

/** An edited file is compared first and stored later in the same run. */
const usesByParse = createPerFileCache<UsesByFile>();

/** Null for a file the project hasn't loaded. */
function usesNow(project: Project, filePath: string): UsesByFile | null {
  const sourceFile = project.getSourceFile(filePath);
  if (sourceFile === undefined) {
    return null;
  }

  const known = usesByParse.get(sourceFile);
  if (known !== undefined) {
    return known;
  }

  const found = usesIn(sourceFile, importTargetsIn(project, sourceFile));
  usesByParse.set(sourceFile, found);
  return found;
}

/** What an earlier run stored about a file, or null when none did. */
function usesBefore(plan: Plan, filePath: string): UsesByFile | null {
  if (plan.added.has(filePath)) {
    return new Map();
  }
  const { imports = [], meta } = plan.roots.get(filePath) ?? {};
  const uses = meta?.uses;
  return uses === undefined
    ? null
    : new Map(
        [filePath, ...imports].map((target, i) => [
          target,
          readBack(uses[i] ?? ""),
        ]),
      );
}

const HANDS_OUT = "out";

function written({ calls, passesOn, handsOut }: Uses): string {
  return `${calls} ${passesOn} ${handsOut ? HANDS_OUT : ""}`.trimEnd();
}

function readBack(stored: string): Uses {
  const [calls = "", passesOn = "", out] = stored.split(" ");
  return { calls, passesOn, handsOut: out === HANDS_OUT };
}

/**
 * These files, and every file whose functions a caller can get from one
 * of them. A new call to `getOrder` can go on to call something that
 * `getOrder` returned, and that can be declared in a file the caller
 * doesn't import.
 */
function withWhatTheyHandOut(
  files: readonly string[],
  handedOutBy: (filePath: string) => readonly string[],
): Set<string> {
  const found = new Set(files);
  const pending = [...found];
  for (let next = pending.pop(); next; next = pending.pop()) {
    for (const target of handedOutBy(next)) {
      if (!found.has(target)) {
        found.add(target);
        pending.push(target);
      }
    }
  }
  return found;
}
