/**
 * changedCallers.ts: whose callers the edits since a stored run changed.
 *
 * The cache keeps what each file did with the files it imports. An edited
 * file that still does the same with one of them can't have changed what
 * calls into it, so results about it are kept.
 */

import { ts } from "ts-morph";

import {
  importTargetsIn,
  programImportsOf,
} from "../bootstrap/programImports.js";
import { NO_USES, type Uses, usesIn } from "./importUses.js";

import type { PartialPlan } from "@suss/extractor";
import type { Project } from "ts-morph";

/** What the cache keeps about one file's imports. */
export interface StoredUses {
  /** What the file does with its own functions, then with each of its imports in the order the record lists them. */
  uses: string[];
}

type Plan = Pick<
  PartialPlan<StoredUses>,
  "added" | "changed" | "removed" | "roots"
>;

/** What a file does with each file it imports, by path, and with itself. */
type UsesByFile = ReadonlyMap<string, Uses>;

/** An unedited file whose imports lead where they did keeps what an earlier run worked out. */
export function usesToStore(
  project: Project,
  filePath: string,
  imports: readonly string[],
  plan: Plan | null,
): string[] {
  const stored = plan?.changed.has(filePath)
    ? undefined
    : plan?.roots.get(filePath);
  if (
    stored !== undefined &&
    stored.imports?.join("\n") === imports.join("\n")
  ) {
    return stored.meta.uses;
  }

  const uses = usesNow(project, filePath);
  return [filePath, ...imports].map((target) =>
    written(uses.get(target) ?? NO_USES),
  );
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
  const edits = new Map(
    [...edited].map((filePath) => [
      filePath,
      {
        before: usesBefore(plan, filePath),
        now: plan.removed.has(filePath)
          ? new Map<string, Uses>()
          : usesNow(project, filePath),
      },
    ]),
  );
  const imported = new Set([
    ...[...edited].filter((filePath) => isSeenByEveryFile(project, filePath)),
    ...[...plan.roots.values()].flatMap(({ imports }) => imports ?? []),
    ...[...edits].flatMap(([filePath, { now }]) =>
      [...now.keys()].filter((target) => target !== filePath),
    ),
  ]);
  const handedOutBy = (filePath: string): string[] => {
    const edit = edits.get(filePath);
    const known =
      edit === undefined
        ? [usesBefore(plan, filePath)]
        : [edit.before, edit.now];
    return known.flatMap((uses) =>
      uses === null
        ? [...programImportsOf(project, filePath).files]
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
  { before, now }: { before: UsesByFile | null; now: UsesByFile },
  isImported: boolean,
): string[] {
  if (before === null) {
    return [...now.keys()];
  }
  return [...new Set([...before.keys(), ...now.keys()])].filter((target) => {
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

function usesNow(project: Project, filePath: string): UsesByFile {
  const sourceFile = project.getSourceFile(filePath);
  return sourceFile === undefined
    ? new Map()
    : usesIn(sourceFile, importTargetsIn(project, sourceFile));
}

/** What the stored run found, or null when it kept nothing about the file. */
function usesBefore(plan: Plan, filePath: string): UsesByFile | null {
  if (plan.added.has(filePath)) {
    return new Map();
  }
  const record = plan.roots.get(filePath);
  return record === undefined
    ? null
    : new Map(
        [filePath, ...(record.imports ?? [])].map((target, i) => [
          target,
          readBack(record.meta.uses[i] ?? ""),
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
