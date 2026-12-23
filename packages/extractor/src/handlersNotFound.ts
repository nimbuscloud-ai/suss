/**
 * The functions a deploy manifest says the platform calls that a run has
 * no summary for, such as `src/orders.handler` in a template after
 * somebody renamed the export. The function is deployed, so whatever it
 * serves is missing from the summaries.
 *
 * This compares the manifest with the finished summaries, the stored ones
 * included, so a partial run reports the same functions a whole one does.
 */

import fs from "node:fs";
import path from "node:path";

import { commonDirectoryOf } from "./projectRoot.js";

import type { BehavioralSummary, UnreadSide } from "@suss/behavioral-ir";
import type {
  DeclaredDiscoveryMatch,
  ManifestFunction,
  PatternPack,
  UnitSpec,
} from "./framework.js";

export interface HandlerNotFound {
  pack: string;
  /** The manifest, absolute, and the line that declares the function. */
  manifest: string;
  line?: number;
  /** As the manifest writes it, `src/orders.handler`. */
  written: string;
  /** `noFunction` is a file suss read with no such function, `notRead` one it left out, and `noFile` a file that isn't there. */
  reason: "noFunction" | "notRead" | "noFile";
  /** The file the function should be in, absolute, unless there isn't one. */
  file?: string;
  /** The boundaries the function would be one side of. */
  sides: UnreadSide[];
}

export interface FilesRead {
  /** The files the run read, absolute. */
  files: readonly string[];
  /** The ones it went on without, which the run reports by themselves. */
  skipped: Pick<ReadonlySet<string>, "has">;
  /** The extensions of the run's language, each with its dot. */
  extensions: readonly string[];
  /** The folder the summaries' files are relative to. */
  root: string | undefined;
}

type ManifestPack = Pick<PatternPack, "name"> & {
  readonly patterns: readonly { readonly match: { readonly type: string } }[];
};

export function handlersNotFound(
  packs: readonly ManifestPack[],
  summaries: readonly BehavioralSummary[],
  run: FilesRead,
): HandlerNotFound[] {
  const declared = packs.flatMap((pack) =>
    pack.patterns.flatMap(({ match }) =>
      isManifest(match)
        ? (match.functions?.(run.files) ?? []).map((one) => ({
            ...one,
            pack: pack.name,
          }))
        : [],
    ),
  );
  if (declared.length === 0) {
    return [];
  }

  const filesByUnit = unitFiles(summaries, run.root);
  const readBy = new Map(
    run.files.map((file) => [withoutExtension(file), file]),
  );
  const directory = commonDirectoryOf([...run.files]);
  const modules = new Set(declared.flatMap((one) => one.modules));
  return declared.flatMap((one) => {
    const missing = isFound(one, filesByUnit, modules)
      ? null
      : whyMissing(one, { ...run, readBy, directory });
    return missing === null
      ? []
      : [
          {
            pack: one.pack,
            manifest: one.manifest,
            ...(one.line === undefined ? {} : { line: one.line }),
            written: one.written,
            ...missing,
            sides: one.units.map(sideOf),
          },
        ];
  });
}

function isManifest(match: {
  readonly type: string;
}): match is Extract<DeclaredDiscoveryMatch, { type: "manifest" }> {
  return match.type === "manifest";
}

/** The files each unit's summaries are in, with no extension, by the unit's name. */
function unitFiles(
  summaries: readonly BehavioralSummary[],
  root: string | undefined,
): Map<string, Set<string>> {
  const files = new Map<string, Set<string>>();
  for (const { identity, location } of summaries) {
    const found = files.get(identity.name) ?? new Set<string>();
    found.add(withoutExtension(path.resolve(root ?? ".", location.file)));
    files.set(identity.name, found);
  }
  return files;
}

/**
 * Whether a unit of the function has a summary. A file can pass on a
 * function another file declares, so its summary can be in any file that
 * isn't the place of another function in a manifest. Two services in one
 * repository can use the same name for a function.
 */
function isFound(
  one: ManifestFunction,
  filesByUnit: ReadonlyMap<string, ReadonlySet<string>>,
  modules: ReadonlySet<string>,
): boolean {
  return one.units.some((unit) =>
    [...(filesByUnit.get(unit.name) ?? [])].some(
      (file) => one.modules.includes(file) || !modules.has(file),
    ),
  );
}

/** Null when the function is outside what the run was asked to read, or in a file it already reports. */
function whyMissing(
  one: ManifestFunction,
  run: FilesRead & {
    readonly readBy: ReadonlyMap<string, string>;
    readonly directory: string | undefined;
  },
): Pick<HandlerNotFound, "reason" | "file"> | null {
  const read = one.modules.flatMap((module) => run.readBy.get(module) ?? [])[0];
  if (read !== undefined) {
    return run.skipped.has(read) ? null : { reason: "noFunction", file: read };
  }
  const onDisk = one.modules
    .flatMap((module) => run.extensions.map((extension) => module + extension))
    .find((file) => fs.existsSync(file));
  if (onDisk === undefined) {
    return { reason: "noFile" };
  }
  const isBelow =
    run.directory !== undefined &&
    !path.relative(run.directory, onDisk).startsWith("..");
  return isBelow && !run.skipped.has(onDisk)
    ? { reason: "notRead", file: onDisk }
    : null;
}

/** The side of a boundary a unit would be, as its binding gives it. */
function sideOf(unit: UnitSpec): UnreadSide {
  if (unit.routeInfo !== undefined) {
    const { method, path: route } = unit.routeInfo;
    return {
      semantics: "rest",
      role: "provider",
      request: {
        ...(method === null ? {} : { methods: [method] }),
        ...(route === null ? {} : { path: route }),
      },
    };
  }
  if (unit.resolverInfo !== undefined) {
    return { semantics: "graphql-resolver", role: "provider" };
  }
  if (unit.channelInfo !== undefined) {
    return {
      semantics: "message-bus",
      role: "consumer",
      system: unit.channelInfo.messageBus,
    };
  }
  return { semantics: "unit-invocation", role: "provider" };
}

function withoutExtension(file: string): string {
  return file.slice(0, file.length - path.extname(file).length);
}
