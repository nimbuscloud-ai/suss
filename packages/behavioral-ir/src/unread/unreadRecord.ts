/**
 * What a run did not read, as parts a check can ask about.
 *
 * Each read writes the parts it could not read into the note beside its
 * summaries, `<name>.incomplete.json`. The checker adds the parts it can
 * work out from the summaries themselves, such as a route whose path did
 * not read. A part says where the code is and which sides of a boundary
 * it could be, so a claim that something is missing can ask whether
 * unread code could be the missing side. A part states facts, and its
 * words are chosen when it is shown.
 */

import { z } from "zod";

/**
 * One side of a boundary the unread code could be. `request` narrows a
 * REST side to the requests it could serve or send, as a served-beside
 * entry writes them, and `system` narrows a store or a bus to one, as
 * `storageSystem` or `messageBus` spells it. Absent means any.
 */
export const UnreadSideSchema = z.object({
  /** The protocol, as a binding's `semantics.name` spells it. */
  semantics: z.string(),
  role: z.enum(["provider", "consumer"]),
  request: z
    .object({
      methods: z.array(z.string()).optional(),
      path: z.string().optional(),
      pattern: z.string().optional(),
    })
    .optional(),
  system: z.string().optional(),
});

export type UnreadSide = z.infer<typeof UnreadSideSchema>;

const place = {
  /** The service the code is in, as summaries spell `location.workspace`. Absent when suss could not place it in one. */
  workspace: z.string().optional(),
  /** The folder, relative to the project root, "." for all of it. */
  directory: z.string(),
  /** The files, as summaries spell `location.file`, when the part is narrower than its folder. */
  files: z.array(z.string()).optional(),
  /** Any string, so a note about a language this suss does not read keeps its parts. */
  language: z.string().optional(),
  /** The sides of boundaries the code there could be. Empty when it could not be any. */
  sides: z.array(UnreadSideSchema),
};

const part = <K extends string, S extends z.ZodRawShape>(kind: K, shape: S) =>
  z.object({ kind: z.literal(kind), ...place, ...shape });

const readFailed = {
  /** The command a user would type to run the read. */
  command: z.string(),
  /** What happened, as the end of a sentence that starts with the command. */
  reason: z.string(),
  remedy: z.string().optional(),
};

/**
 * A pack the run left out for want of an option. `example` is a config
 * file's JSON text with a value that works for a project laid out the
 * way the library's generator leaves it.
 */
const packNeedsConfig = {
  pack: z.string(),
  option: z.string(),
  example: z.string(),
};

/**
 * A path in a pack's config file that does not exist. `value` is as the
 * config file wrote it, `resolved` is the path the pack was given, and
 * `inProject` is the same value read against the project instead, set
 * only when something exists there.
 */
const packPathMissing = {
  pack: z.string(),
  option: z.string(),
  value: z.string(),
  configFile: z.string(),
  resolved: z.string(),
  inProject: z.string().optional(),
};

/**
 * When an `extends` does not resolve, TypeScript reads the project with
 * its default options, the ES5 library among them, and some code reads as
 * something else. `file` is absolute, so two packages' files stay apart.
 */
const tsconfigProblem = {
  file: z.string(),
  /** The `extends` value that did not resolve, when that is the problem. */
  extends: z.string().optional(),
  /** TypeScript's diagnostic code, such as 5023 for an option name it doesn't know. Absent in a note an older suss wrote. */
  code: z.number().optional(),
  /** TypeScript's own message. */
  message: z.string(),
};

/**
 * One of the files left out that serves HTTP requests, by its text, and
 * the pack that would read it. Absent when none shows that it does, so
 * browser code left out never explains a route that's missing.
 */
const ServingFileSchema = z.object({ pack: z.string(), file: z.string() });

/**
 * JavaScript in a project's folder that its tsconfig doesn't include, so
 * the read never looked for boundaries in it. Build output, tests and
 * tooling aren't counted.
 */
const javascriptLeftOut = {
  tsconfig: z.string(),
  /** How many files in the folder the tsconfig includes. */
  included: z.number(),
  count: z.number(),
  /** One of the files left out. */
  example: z.string(),
  /**
   * Set when package.json points to `example`: "bin" when only its `bin`
   * does, and "app" when its `main`, its `exports` or a script that
   * starts the app does.
   */
  entry: z.enum(["app", "bin"]).optional(),
  /** How many of the files its `exclude` matches. Absent when it doesn't match any. */
  excluded: z.number().optional(),
  /** How many of the files a build tool wrote. Set only when package.json points to one of those, since the app itself may be missing then. */
  built: z.number().optional(),
  /** Set when the tsconfig has `allowJs: false` written in it. */
  allowJs: z.literal(false).optional(),
  serves: ServingFileSchema.optional(),
};

/** Files that a loop in the part's file loads from a folder, and that the tsconfig doesn't include. */
const loadedFilesLeftOut = {
  tsconfig: z.string(),
  /** The deepest folder with all of them below it. */
  folder: z.string(),
  count: z.number(),
  /** One of them. */
  example: z.string(),
};

/**
 * Source in a project's folder that is in none of the folders below it
 * with a manifest, so `init` had no list of the libraries it uses. Tests
 * and tooling aren't counted.
 */
const sourceOutsideProjects = {
  /** The folders with a manifest in this language. */
  projects: z.array(z.string()),
  count: z.number(),
  /** One of the files. */
  example: z.string(),
  serves: ServingFileSchema.optional(),
};

const PackConfigNeedSchema = z.object(packNeedsConfig);
const PackPathMissingSchema = z.object(packPathMissing);
const TsconfigProblemSchema = z.object(tsconfigProblem);
const JavaScriptLeftOutSchema = z.object(javascriptLeftOut);
const LoadedFilesLeftOutSchema = z.object(loadedFilesLeftOut);
const SourceOutsideProjectsSchema = z.object(sourceOutsideProjects);

export type ServingFile = z.infer<typeof ServingFileSchema>;
export type JavaScriptLeftOut = z.infer<typeof JavaScriptLeftOutSchema>;
export type SourceOutsideProjects = z.infer<typeof SourceOutsideProjectsSchema>;

/** Files that a loop loads from a folder, and that the tsconfig doesn't include. */
export interface LoadedFilesLeftOut
  extends z.infer<typeof LoadedFilesLeftOutSchema> {
  /** The file with the loop. */
  file: string;
}

/** JavaScript a run reads although the tsconfig doesn't include it. No note records it, because nothing is missing. */
export interface JavaScriptRead
  extends Omit<JavaScriptLeftOut, "excluded" | "built" | "allowJs"> {
  /** Files among it that a build tool wrote. The run doesn't add these, and `count` doesn't have them in it. */
  builtFiles?: Pick<JavaScriptLeftOut, "count" | "example" | "entry">;
}

export type PackConfigNeed = z.infer<typeof PackConfigNeedSchema>;
export type PackPathMissing = z.infer<typeof PackPathMissingSchema>;
export type TsconfigProblem = z.infer<typeof TsconfigProblemSchema>;

/** The parts a read or a project read writes into a note. */
const RECORDED_PARTS = [
  /** A read that failed or ran past its time limit. */
  part("readFailed", readFailed),
  part("packNeedsConfig", packNeedsConfig),
  part("packPathMissing", packPathMissing),
  part("tsconfigPartlyRead", tsconfigProblem),
  part("javascriptLeftOut", javascriptLeftOut),
  part("loadedFilesLeftOut", loadedFilesLeftOut),
  /** The file in `files`, which suss skipped because it threw `message` on it, or because the system didn't let suss open it. With `notListed` suss skipped the whole of `directory`, and there are no `files`. */
  part("fileSkipped", {
    cause: z.enum(["threw", "notOpened", "notListed"]),
    message: z.string(),
  }),
  /** A function in the file in `files` that suss threw `message` on. With `missing` set to `body` its summary is empty, and with `calls` suss didn't follow the functions it calls. */
  part("functionThrew", {
    name: z.string(),
    line: z.number(),
    missing: z.enum(["body", "calls"]),
    message: z.string(),
  }),
  /** Files whose exports TypeScript could not follow, listed in `files`. */
  part("exportsUnread", {}),
  /** A pack's hook that threw on the file in `files`. */
  part("packThrew", {
    pack: z.string(),
    hook: z.string(),
    line: z.number().optional(),
    message: z.string(),
  }),
  /** A helper the pack found in the project, and did not match any call to. */
  part("helperUnmatched", { pack: z.string(), helper: z.string() }),
  /** A call in the file in `files` that adds routes or a hook to an app in a way the pack doesn't read. */
  part("registrationUnread", {
    pack: z.string(),
    written: z.string(),
    line: z.number(),
  }),
  /**
   * A function a deploy manifest says the platform calls, `handler` as it
   * writes it, that suss found no code for. `files` has the file it should
   * be in, which suss read (`noFunction`) or left out (`notRead`). There
   * is none for `noFile`.
   */
  part("handlerNotFound", {
    pack: z.string(),
    manifest: z.string(),
    line: z.number().optional(),
    handler: z.string(),
    reason: z.enum(["noFunction", "notRead", "noFile"]),
  }),
  /** A submodule at `directory` that is not checked out. */
  part("submoduleNotCheckedOut", {}),
  /** A project deeper than `init` looks, which these packs would read. */
  part("projectNotRead", { packs: z.array(z.string()) }),
  /** A folder of source that suss did not find a pack for. */
  part("projectNoPackRead", {}),
  part("sourceOutsideProjects", sourceOutsideProjects),
  /** A folder where an extract of these packs would not read anything. */
  part("folderLeftOut", { packs: z.array(z.string()), reason: z.string() }),
  /** Files in a format suss does not read, such as `.vue`. */
  part("formatNotRead", { format: z.string(), count: z.number() }),
  /** The test files of a language whose tests suss does not read yet, so a test that uses something is not listed as a caller. */
  part("testFilesNotRead", { count: z.number() }),
  /** A source file that could not be opened or parsed, listed in `files`. */
  part("sourceNotRead", { reason: z.string() }),
  /** A library the project depends on that suss does not have a pack for. */
  part("libraryWithoutPack", { library: z.string() }),
  /** A manifest suss read only in part. */
  part("manifestReadInPart", { manifest: z.string(), reason: z.string() }),
  /** A contract file whose reader did not find anything in it. */
  part("contractUnread", {
    reader: z.string(),
    file: z.string(),
    reason: z.string(),
  }),
] as const;

/** The parts the checker works out from summaries. A note does not contain any of them. */
const DERIVED_PARTS = [
  /** Something a framework pack read beside its routes that may serve a request, with what the source writes. */
  part("servedBeside", {
    pack: z.string(),
    by: z.string(),
    file: z.string(),
    line: z.number(),
    written: z.string().optional(),
  }),
  /** A route whose method or path suss could not read, null for the one it could not. */
  part("routeUnread", {
    pack: z.string(),
    unit: z.string(),
    file: z.string(),
    line: z.number(),
    method: z.string().nullable(),
    path: z.string().nullable(),
  }),
  /** A framework pack that does not state what serves requests beside its routes. */
  part("packStatesNothing", { pack: z.string() }),
  /** The entry file a runtime runs, which the run did not read. */
  part("entryNotRead", { runtime: z.string(), file: z.string() }),
] as const;

const RecordedPartSchema = z.discriminatedUnion("kind", RECORDED_PARTS);

export const UnreadPartSchema = z.discriminatedUnion("kind", [
  ...RECORDED_PARTS,
  ...DERIVED_PARTS,
]);

export type UnreadPart = z.infer<typeof UnreadPartSchema>;
export type UnreadKind = UnreadPart["kind"];
export type UnreadPartOf<K extends UnreadKind> = Extract<
  UnreadPart,
  { kind: K }
>;

/** Every part of a run that was not read, from every note in a summaries folder. */
export type UnreadRecord = readonly UnreadPart[];

export const UnreadNoteSchema = z.object({
  schemaVersion: z.number().optional(),
  /** The read that wrote the note, absent for the project's own note. */
  read: z
    .object({ command: z.string().optional(), directory: z.string() })
    .optional(),
  unread: z.array(RecordedPartSchema),
});

export type UnreadNote = z.infer<typeof UnreadNoteSchema>;

/**
 * The parts in a note, whether this suss wrote it or an older one did.
 * An older note has a field per problem and never said which sides its
 * read covered, so its parts do not cover any. They still show and still
 * make their run findings, as they did before. A part of a kind this suss
 * does not know, from a newer one, is left out.
 */
export function unreadPartsOfNote(note: unknown): UnreadPart[] {
  if (note === null || typeof note !== "object") {
    return [];
  }

  const written = "unread" in note ? note.unread : undefined;
  const parts = Array.isArray(written)
    ? written.flatMap((one) => {
        const parsed = RecordedPartSchema.safeParse(one);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return [...parts, ...partsOfOlderNote(note)];
}

/** Each field falls back separately. A field that doesn't parse loses only the parts in it. */
const OlderNoteSchema = z.object({
  readFailed: z.object(readFailed).optional().catch(undefined),
  packsNeedingConfig: z.array(PackConfigNeedSchema).catch([]),
  packPathsMissing: z.array(PackPathMissingSchema).catch([]),
  tsconfigProblems: z.array(TsconfigProblemSchema).catch([]),
  filesWithUnreadableExports: z.array(z.string()).catch([]),
  submodulesNotCheckedOut: z.array(z.string()).catch([]),
});

function partsOfOlderNote(note: object): UnreadPart[] {
  const older = OlderNoteSchema.parse(note);
  const failed = older.readFailed === undefined ? [] : [older.readFailed];
  const unfollowed = older.filesWithUnreadableExports;
  const at = { directory: ".", sides: [] };
  return [
    ...failed.map((one) => ({ kind: "readFailed" as const, ...at, ...one })),
    ...older.packsNeedingConfig.map((need) => ({
      kind: "packNeedsConfig" as const,
      ...at,
      ...need,
    })),
    ...older.packPathsMissing.map((missing) => ({
      kind: "packPathMissing" as const,
      ...at,
      ...missing,
    })),
    ...older.tsconfigProblems.map((problem) => ({
      kind: "tsconfigPartlyRead" as const,
      ...at,
      ...problem,
    })),
    ...(unfollowed.length === 0
      ? []
      : [{ kind: "exportsUnread" as const, ...at, files: unfollowed }]),
    ...older.submodulesNotCheckedOut.map((directory) => ({
      kind: "submoduleNotCheckedOut" as const,
      directory,
      sides: [],
    })),
  ];
}

/**
 * The parts with each one listed once. Two reads that hit the same
 * problem, such as one tsconfig extended by both, each write it, and a
 * part covers the sides of every read that wrote it.
 */
export function distinctUnreadParts(
  parts: readonly UnreadPart[],
): UnreadPart[] {
  const byFacts = new Map<string, UnreadPart>();
  for (const one of parts) {
    const facts = keyOf(UnreadPartSchema, { ...one, sides: [] });
    const sides = [...(byFacts.get(facts)?.sides ?? []), ...one.sides];
    byFacts.set(facts, { ...one, sides: distinctUnreadSides(sides) });
  }
  return [...byFacts.values()];
}

export function distinctUnreadSides(
  sides: readonly UnreadSide[],
): UnreadSide[] {
  return [
    ...new Map(
      sides.map((side) => [keyOf(UnreadSideSchema, side), side]),
    ).values(),
  ];
}

/** Equal for two values with the same fields, since parsing puts them in the schema's order. */
function keyOf<T>(schema: z.ZodType<T>, value: T): string {
  return JSON.stringify(schema.parse(value));
}
