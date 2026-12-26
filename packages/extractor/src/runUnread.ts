/**
 * What a run could not read that only its walk of the files can tell:
 * files and functions it went on without, files whose exports could not
 * be followed, pack hooks that threw, registration helpers that did not
 * match any call, registrations on an app of a kind the pack does not
 * read, and files a loop loads that the tsconfig leaves out. The cache
 * keeps it with the entry, so a cached run reports it again.
 */

import path from "node:path";

import { machineRanOut, systemWordsFor } from "./systemErrors.js";

import type { LoadedFilesLeftOut } from "@suss/behavioral-ir";
import type { PackFailure, PackTally } from "./extractionReport.js";
import type { HandlerNotFound } from "./handlersNotFound.js";

/** A file the run went on without, or a folder with everything below it. */
export interface SkippedFile {
  file: string;
  /** `threw` is a bug in suss. The system didn't let suss read a `notOpened` file, or list a `notListed` folder. */
  cause: "threw" | "notOpened" | "notListed";
  /** The first line of the error for `threw`, and otherwise the system's own words, such as "permission denied". */
  message: string;
}

/** A function suss threw an error on, which is a bug in suss. The run goes on without part of it. */
export interface UnreadFunction {
  file: string;
  line: number;
  /** A module's top level has its file's name. */
  name: string;
  /** With `body`, the function's summary is empty. With `calls`, suss didn't follow the functions it calls. */
  missing: "body" | "calls";
  /** The first line of the error. */
  message: string;
}

/** Every path is absolute. */
export interface RunUnread {
  /**
   * Every run tries these again, so an entry that has one is never served
   * whole. The cache's entry has no folders in it. Every run walks the
   * folders, so it finds out for itself which ones it can't list.
   */
  filesSkipped: SkippedFile[];
  functionsUnread: UnreadFunction[];
  filesWithUnreadableExports: string[];
  failures: Array<PackFailure & { pack: string }>;
  helpersUnmatched: Array<{ pack: string; helper: string }>;
  registrationsUnread: RegistrationUnread[];
  handlersNotFound: HandlerNotFound[];
  manifestsUnread: ManifestUnread[];
  loadedFilesLeftOut: LoadedFilesLeftOut[];
}

/** A manifest a run could only read in part, such as a package.json entry with no source file. */
export interface ManifestUnread {
  /** Absolute path to the manifest file. */
  manifest: string;
  reason: string;
}

/** A call that registers something on an app in a way the pack doesn't read, such as Fastify's `app.register(orders)`. */
export interface RegistrationUnread {
  pack: string;
  /** The callee as the source writes it, with a hook's event after it. */
  written: string;
  file: string;
  line: number;
}

export const NOTHING_UNREAD: RunUnread = {
  filesSkipped: [],
  functionsUnread: [],
  filesWithUnreadableExports: [],
  failures: [],
  helpersUnmatched: [],
  registrationsUnread: [],
  handlersNotFound: [],
  manifestsUnread: [],
  loadedFilesLeftOut: [],
};

/** The record of a file this error made the run skip. */
export function skippedFile(file: string, error: unknown): SkippedFile {
  const refused = whyNotOpened(file, error);
  if (refused !== null) {
    return { file, cause: "notOpened", message: refused };
  }

  return { file, cause: "threw", message: firstLineOfError(error) };
}

/** The first line of what an error says, for a list that has one line for each. */
function firstLineOfError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0] ?? "";
}

/**
 * The record of a function suss threw an error on. An error about the
 * machine, such as too many open files, is thrown again. The cache would
 * keep the record long after the machine has room.
 */
export function unreadFunction(
  at: Omit<UnreadFunction, "message">,
  error: unknown,
): UnreadFunction {
  if (machineRanOut(error)) {
    throw error;
  }
  return { ...at, message: firstLineOfError(error) };
}

/** The record of a folder the system didn't let suss list. */
export function skippedFolder(folder: string, error: unknown): SkippedFile {
  return {
    file: folder,
    cause: "notListed",
    message: systemWordsFor(error) ?? String(error),
  };
}

/** The system's words for why it didn't let suss read this file, or null when the error is about anything else. */
function whyNotOpened(file: string, error: unknown): string | null {
  const { path: asked = file } = Object(
    error,
  ) as Partial<NodeJS.ErrnoException>;
  return path.resolve(asked) === path.resolve(file)
    ? systemWordsFor(error)
    : null;
}

/** What a run couldn't read, with the folders its walk had to leave out. */
export function withFoldersSkipped(
  unread: RunUnread,
  folders: readonly SkippedFile[],
): RunUnread {
  return folders.length === 0
    ? unread
    : { ...unread, filesSkipped: [...folders, ...unread.filesSkipped] };
}

/**
 * What the run could not read, from each pack's tally and what the
 * adapter kept beside them. A hook that throws at one node can be run
 * there more than once, and it is listed once. The lists come out in an
 * order that does not depend on which files the run walked first.
 */
export function runUnreadOf(args: {
  tallies: ReadonlyMap<string, PackTally>;
  filesSkipped?: readonly SkippedFile[];
  functionsUnread?: readonly UnreadFunction[];
  filesWithUnreadableExports?: readonly string[];
  helpersUnmatched?: readonly { pack: string; helper: string }[];
  registrationsUnread?: readonly RegistrationUnread[];
  handlersNotFound?: readonly HandlerNotFound[];
  manifestsUnread?: readonly ManifestUnread[];
  loadedFilesLeftOut?: readonly LoadedFilesLeftOut[];
}): RunUnread {
  return {
    filesSkipped: distinctInOrder(args.filesSkipped ?? [], ({ file }) => file),
    functionsUnread: distinctInOrder(
      withoutCallsOfUnreadBodies(args.functionsUnread ?? []),
      ({ file, line, name, missing, message }) =>
        JSON.stringify([file, lineInOrder(line), name, missing, message]),
    ),
    filesWithUnreadableExports: distinctInOrder(
      args.filesWithUnreadableExports ?? [],
      (file) => file,
    ),
    failures: distinctInOrder(
      [...args.tallies].flatMap(([pack, tally]) =>
        tally.failures.map((failure) => ({ pack, ...failure })),
      ),
      ({ file, line, pack, hook, message }) =>
        JSON.stringify([file, lineInOrder(line ?? 0), pack, hook, message]),
    ),
    helpersUnmatched: distinctInOrder(
      args.helpersUnmatched ?? [],
      ({ pack, helper }) => JSON.stringify([pack, helper]),
    ),
    registrationsUnread: distinctInOrder(
      args.registrationsUnread ?? [],
      ({ file, line, pack, written }) =>
        JSON.stringify([file, lineInOrder(line), pack, written]),
    ),
    handlersNotFound: distinctInOrder(
      args.handlersNotFound ?? [],
      ({ manifest, line, written, pack }) =>
        JSON.stringify([manifest, lineInOrder(line ?? 0), written, pack]),
    ),
    manifestsUnread: distinctInOrder(
      args.manifestsUnread ?? [],
      ({ manifest, reason }) => JSON.stringify([manifest, reason]),
    ),
    loadedFilesLeftOut: distinctInOrder(
      args.loadedFilesLeftOut ?? [],
      ({ file, folder }) => JSON.stringify([file, folder]),
    ),
  };
}

/** One bug often makes suss throw on a function's body and again on its calls. The entry for the body covers both. */
function withoutCallsOfUnreadBodies(
  functions: readonly UnreadFunction[],
): UnreadFunction[] {
  const placeOf = ({ file, line }: UnreadFunction): string => `${file}:${line}`;
  const bodies = new Set(
    functions.filter((one) => one.missing === "body").map(placeOf),
  );
  return functions.filter(
    (one) => one.missing === "body" || !bodies.has(placeOf(one)),
  );
}

/** A line number that sorts as text the way it does as a number. */
function lineInOrder(line: number): string {
  return String(line).padStart(8, "0");
}

function distinctInOrder<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): T[] {
  const byKey = new Map(items.map((item) => [keyOf(item), item]));
  return [...byKey]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, item]) => item);
}
