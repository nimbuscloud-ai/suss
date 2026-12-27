/**
 * The note each read writes beside its summaries, `<name>.incomplete.json`,
 * and the parts of the run it lists, built from what the read returns.
 *
 * Reads run in parallel processes, so each one writes its own note. A
 * read of the whole project adds `project.incomplete.json` for what no
 * single read can see. A part states facts, and behavioral-ir words it.
 *
 * A part's `files` are spelled the way the read's summaries spell
 * `location.file`, so a check can match a part to a claim. Its
 * `directory`, and a manifest's path, are relative to the folder the
 * read was pointed at, and a read of the whole project moves them under
 * that folder's place in it.
 */

import fs from "node:fs";
import path from "node:path";

import {
  distinctUnreadSides,
  hideSecrets,
  SUMMARY_SCHEMA_VERSION,
  unreadPartsOfNote,
} from "@suss/behavioral-ir";
import {
  isSameOrUnder,
  pathInProject,
  writeFileAtomically,
} from "@suss/behavioral-ir/files";

import type {
  JavaScriptLeftOut,
  LoadedFilesLeftOut,
  UnreadPart,
  UnreadSide,
} from "@suss/behavioral-ir";
import type {
  HandlerNotFound,
  ManifestUnread,
  PackConfigNeed,
  PackPathMissing,
  RunUnread,
  TsconfigProblem,
} from "@suss/extractor";
import type { PackSide } from "@suss/ir-core";
import type { ContractSource } from "./contract.js";
import type { FormatCount } from "./unreadFormats.js";

/** The note a read of the whole project writes for what no single read can see. */
export const PROJECT_NOTE = "project.incomplete.json";

/** Where a read is, and the sides of boundaries the code it reads could be. */
export interface ReadPlace {
  /** As the read's summaries spell `location.workspace`, "" for a Python or Ruby read. */
  workspace?: string;
  directory: string;
  language?: string;
  sides: readonly UnreadSide[];
}

/** The calls a format no adapter reads, such as Vue, could make. */
const CLIENT_SIDES: readonly UnreadSide[] = [
  { semantics: "rest", role: "consumer" },
  { semantics: "graphql-operation", role: "consumer" },
];

/**
 * The boundaries each contract reader declares, so a file whose reader
 * found nothing covers the claims that need such a declaration. A
 * document that describes a service serves none of its routes, and a
 * story renders a component suss reads from the code.
 */
const CONTRACT_READER_SIDES: Readonly<
  Record<ContractSource, readonly PackSide[]>
> = {
  openapi: [],
  storybook: [],
  cloudformation: deploymentSides(),
  serverless: deploymentSides(),
  terraform: deploymentSides(),
  wrangler: [
    { semantics: "runtime-config", role: "provider" },
    { semantics: "storage", role: "provider" },
    { semantics: "message-bus", role: "provider" },
  ],
  appsync: [{ semantics: "graphql-resolver", role: "provider" }],
  graphql: [{ semantics: "graphql-resolver", role: "provider" }],
  "graphql-documents": [{ semantics: "graphql-operation", role: "consumer" }],
  prisma: [{ semantics: "storage", role: "provider" }],
};

function deploymentSides(): PackSide[] {
  return [
    { semantics: "runtime-config", role: "provider" },
    { semantics: "message-bus", role: "provider" },
    { semantics: "storage", role: "provider" },
    { semantics: "unit-invocation", role: "provider" },
  ];
}

/**
 * TypeScript's codes for an option name it doesn't know. It reads every
 * other option in the file, so the read is whole apart from that one.
 */
const UNKNOWN_OPTION_CODES: ReadonlySet<number> = new Set([5023, 5025]);

/** What one read returned that says what it couldn't read. */
export interface ReadReturned {
  packsNeedingConfig: readonly PackConfigNeed[];
  packPathsMissing: readonly PackPathMissing[];
  tsconfigProblems: readonly TsconfigProblem[];
  /** Its files as the read's summaries spell them. */
  javascriptLeftOut: JavaScriptLeftOut | null;
  /** Set when the tsconfig doesn't include any file in the read's folder. */
  folderLeftOut: { packs: string[]; reason: string } | null;
  unread: RunUnread;
  /** Manifests read in part, relative to the read's folder. */
  unreadManifests: ReadonlyArray<{ where: string; reason: string }>;
  /** Source files that couldn't be opened or parsed, with absolute paths. */
  unreadFiles: ReadonlyArray<{ path: string; reason: string }>;
  /** How many test files the read left out, because suss doesn't read tests in the language yet. */
  testFilesLeftOut: number;
  /** Absolute. */
  missingSubmodules: readonly string[];
  /** Relative to the read's folder. */
  formats: readonly FormatCount[];
  packSides: (pack: string) => readonly UnreadSide[];
}

/** The folder a read was pointed at, and the root its summaries measure paths from. Both absolute. */
export interface ReadRoots {
  read: string;
  run: string;
}

export function unreadPartsOfRun(
  returned: ReadReturned,
  place: ReadPlace,
  roots: ReadRoots,
): UnreadPart[] {
  const at = placeFields(place);
  const inSummaries = (file: string): string => pathInProject(file, roots.run);
  const { unread, packSides } = returned;
  const unfollowed = unread.filesWithUnreadableExports;
  return [
    ...returned.packsNeedingConfig.map(
      (need): UnreadPart => ({
        kind: "packNeedsConfig",
        ...at,
        sides: [...packSides(need.pack)],
        ...need,
      }),
    ),
    ...returned.packPathsMissing.map(
      (missing): UnreadPart => ({
        kind: "packPathMissing",
        ...at,
        sides: [...packSides(missing.pack)],
        ...missing,
      }),
    ),
    ...returned.tsconfigProblems.map(
      (problem): UnreadPart => ({
        kind: "tsconfigPartlyRead",
        ...at,
        sides: UNKNOWN_OPTION_CODES.has(problem.code ?? 0)
          ? []
          : [...place.sides],
        ...problem,
      }),
    ),
    ...(returned.javascriptLeftOut === null
      ? []
      : [
          {
            kind: "javascriptLeftOut" as const,
            ...at,
            sides: [...place.sides],
            ...returned.javascriptLeftOut,
          },
        ]),
    ...(returned.folderLeftOut === null
      ? []
      : [
          {
            kind: "folderLeftOut" as const,
            ...at,
            sides: [...place.sides],
            ...returned.folderLeftOut,
          },
        ]),
    // Two reads can look for files in one folder, so a folder's part leaves
    // out the read's service and the reads' parts merge.
    ...unread.filesSkipped.map(
      ({ file, cause, message }): UnreadPart => ({
        kind: "fileSkipped",
        ...(cause === "notListed"
          ? { directory: pathInProject(file, roots.read) }
          : { ...at, files: [inSummaries(file)] }),
        sides: [...place.sides],
        cause,
        message,
      }),
    ),
    ...unread.functionsUnread.map(
      ({ file, line, name, missing, message }): UnreadPart => ({
        kind: "functionThrew",
        ...at,
        files: [inSummaries(file)],
        sides: [...place.sides],
        name,
        line,
        missing,
        message,
      }),
    ),
    ...(unfollowed.length === 0
      ? []
      : [
          {
            kind: "exportsUnread" as const,
            ...at,
            files: unfollowed.map(inSummaries),
            sides: [...place.sides],
          },
        ]),
    ...unread.failures.map(
      (failure): UnreadPart => ({
        kind: "packThrew",
        ...at,
        files: [inSummaries(failure.file)],
        sides: [...packSides(failure.pack)],
        pack: failure.pack,
        hook: failure.hook,
        ...(failure.line === undefined ? {} : { line: failure.line }),
        message: failure.message,
      }),
    ),
    ...unread.helpersUnmatched.map(
      (one): UnreadPart => ({
        kind: "helperUnmatched",
        ...at,
        sides: packSides(one.pack).filter((side) => side.role === "provider"),
        pack: one.pack,
        helper: one.helper,
      }),
    ),
    ...unread.registrationsUnread.map(
      (one): UnreadPart => ({
        kind: "registrationUnread",
        ...at,
        files: [inSummaries(one.file)],
        sides: packSides(one.pack).filter((side) => side.role === "provider"),
        pack: one.pack,
        written: one.written,
        line: one.line,
      }),
    ),
    ...unread.handlersNotFound.map((one) => handlerNotFoundPart(one, roots)),
    ...unread.manifestsUnread.map((one) =>
      manifestUnreadPart(one, roots, place),
    ),
    ...unread.loadedFilesLeftOut.map((one): UnreadPart => {
      const { file, ...rest } = loadedFilesSpelled(one, roots.run);
      return {
        kind: "loadedFilesLeftOut",
        ...at,
        files: [file],
        sides: [...place.sides],
        ...rest,
      };
    }),
    // Every read in the repository lists each submodule, so the part
    // leaves out the read's service and the reads' parts merge.
    ...returned.missingSubmodules.map(
      (submodule): UnreadPart => ({
        kind: "submoduleNotCheckedOut",
        directory: pathInProject(submodule, roots.read),
        sides: readLooksIn(submodule, roots.read) ? [...place.sides] : [],
      }),
    ),
    ...returned.unreadManifests.map(
      (manifest): UnreadPart => ({
        kind: "manifestReadInPart",
        ...at,
        sides: [],
        manifest: manifest.where,
        reason: manifest.reason,
      }),
    ),
    ...returned.unreadFiles.map(
      (file): UnreadPart => ({
        kind: "sourceNotRead",
        ...at,
        files: [inSummaries(file.path)],
        sides: [...place.sides],
        reason: file.reason,
      }),
    ),
    // A test is neither side of a boundary, so it covers none.
    ...(returned.testFilesLeftOut === 0
      ? []
      : [
          {
            kind: "testFilesNotRead" as const,
            ...at,
            sides: [],
            count: returned.testFilesLeftOut,
          },
        ]),
    ...returned.formats.map((one) => formatNotReadPart(one, place.workspace)),
  ];
}

/** With each path as the run's summaries spell it. */
export function loadedFilesSpelled(
  { file, folder, count, example, tsconfig }: LoadedFilesLeftOut,
  root: string,
): LoadedFilesLeftOut {
  const inSummaries = (one: string): string => pathInProject(one, root);
  return {
    file: inSummaries(file),
    folder: inSummaries(folder),
    count,
    example: inSummaries(example),
    tsconfig: inSummaries(tsconfig),
  };
}

/**
 * Two reads of one repository can have a manifest in common, so the part
 * says where the manifest is and leaves out the read's service, and the
 * reads' parts merge.
 */
export function handlerNotFoundPart(
  one: HandlerNotFound,
  roots: ReadRoots,
): UnreadPart {
  return {
    kind: "handlerNotFound",
    directory: pathInProject(path.dirname(one.manifest), roots.read),
    ...(one.file === undefined
      ? {}
      : { files: [pathInProject(one.file, roots.run)] }),
    sides: one.sides,
    pack: one.pack,
    manifest: pathInProject(one.manifest, roots.run),
    ...(one.line === undefined ? {} : { line: one.line }),
    handler: one.written,
    reason: one.reason,
  };
}

export function manifestUnreadPart(
  one: ManifestUnread,
  roots: ReadRoots,
  place?: ReadPlace,
): UnreadPart {
  return {
    kind: "manifestReadInPart",
    ...(place === undefined
      ? { directory: pathInProject(path.dirname(one.manifest), roots.read) }
      : placeFields(place)),
    sides: [{ semantics: "function-call", role: "provider" }],
    manifest: pathInProject(one.manifest, roots.read),
    reason: one.reason,
  };
}

export function formatNotReadPart(
  one: FormatCount,
  workspace: string | undefined,
): UnreadPart {
  return {
    kind: "formatNotRead",
    ...(workspace === undefined ? {} : { workspace }),
    directory: one.directory,
    sides: [...CLIENT_SIDES],
    format: one.format,
    count: one.count,
  };
}

export function contractReaderSides(
  from: ContractSource,
): readonly UnreadSide[] {
  return CONTRACT_READER_SIDES[from] ?? [];
}

/** A read looks in its own folder, and never in one whose name starts with a dot, such as `.github/actions`. */
function readLooksIn(directory: string, readRoot: string): boolean {
  return (
    isSameOrUnder(directory, readRoot) &&
    !path
      .relative(readRoot, directory)
      .split(path.sep)
      .some((segment) => segment.startsWith("."))
  );
}

function placeFields(
  place: ReadPlace,
): Pick<UnreadPart, "workspace" | "directory" | "language"> {
  return {
    ...withWorkspace(place.workspace),
    directory: place.directory,
    ...(place.language === undefined ? {} : { language: place.language }),
  };
}

function withWorkspace(name: string | undefined): { workspace?: string } {
  return name === undefined ? {} : { workspace: name };
}

/** The sides a read covers: what its adapter reads itself, and what each of its packs reads. */
export function sidesOfRead(
  adapterSides: readonly UnreadSide[],
  packs: readonly string[],
  packSides: (pack: string) => readonly UnreadSide[],
): UnreadSide[] {
  return distinctUnreadSides([...adapterSides, ...packs.flatMap(packSides)]);
}

/** The read that wrote a note: the command a user would type, and its folder in the project. */
export interface NoteRead {
  command?: string;
  directory: string;
}

/**
 * Writes the note, or removes one an earlier read left when this read
 * read everything, so a stale note cannot fail a job that has since
 * been fixed.
 */
export function writeUnreadNote(
  file: string,
  read: NoteRead | null,
  parts: readonly UnreadPart[],
): void {
  if (parts.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }

  const note = {
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    ...(read === null ? {} : { read }),
    unread: parts,
  };
  // Nobody gives this file's name, so a link that has it is replaced.
  writeFileAtomically(file, [
    `${JSON.stringify(hideSecrets(note), null, 2)}\n`,
  ]);
}

/**
 * Moves the folders a read's note gives under the read's folder in the
 * project, and records the command that ran it. Files stay as the read's
 * summaries spell them.
 */
export function placeNoteUnder(file: string, read: Required<NoteRead>): void {
  if (!fs.existsSync(file)) {
    return;
  }

  const parts = unreadPartsOfNote(JSON.parse(fs.readFileSync(file, "utf8")));
  writeUnreadNote(
    file,
    read,
    parts.map((part) => placedUnder(part, read.directory)),
  );
}

function placedUnder(part: UnreadPart, directory: string): UnreadPart {
  const moved = {
    ...part,
    directory: path.posix.join(directory, part.directory),
  };
  return moved.kind === "manifestReadInPart"
    ? { ...moved, manifest: path.posix.join(directory, moved.manifest) }
    : moved;
}

/** The part a read that failed leaves, covering what its packs would have read. */
export function readFailedPart(
  failure: { command: string; reason: string; remedy?: string },
  place: ReadPlace,
): UnreadPart {
  return {
    kind: "readFailed",
    ...placeFields(place),
    sides: [...place.sides],
    command: failure.command,
    reason: failure.reason,
    ...(failure.remedy === undefined ? {} : { remedy: failure.remedy }),
  };
}

/** The part a contract read leaves when its reader found nothing in the file, which is relative to the project. */
export function contractUnreadPart(
  from: ContractSource,
  file: string,
  reason: string,
): UnreadPart {
  return {
    kind: "contractUnread",
    directory: path.posix.dirname(file),
    sides: [...contractReaderSides(from)],
    reader: from,
    file,
    reason,
  };
}
