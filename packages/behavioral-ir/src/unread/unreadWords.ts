/**
 * The words for each part of a run that was not read, kept in one table
 * so `check`, `ask`, the MCP status and the extract's pack health block
 * say the same thing.
 *
 * A list shows a part as "<where>: <what>, because <why>", and a
 * sentence goes on from "suss didn't read <object>, because <why>". The
 * four kinds that were run findings before the record keep their
 * finding's text word for word, so suppressions and the docs still match.
 */

import path from "node:path";

import { languageLabel } from "@suss/ir-core";

import type {
  JavaScriptLeftOut,
  JavaScriptRead,
  LoadedFilesLeftOut,
  PackPathMissing,
  SourceOutsideProjects,
  TsconfigProblem,
  UnreadKind,
  UnreadPart,
  UnreadPartOf,
} from "./unreadRecord.js";

export interface UnreadWords {
  /** A folder, a file, or a file and line. */
  where: string;
  /** What was not read, as it follows `where` in a list. */
  what: string;
  /** What was not read and where, as it follows "suss didn't read". */
  object: string;
  /** Why, as a clause that follows "because". */
  why: string;
  /** What a user can do about it, as a sentence. */
  remedy?: string;
}

/** A run finding's text, for the kinds that make one. */
export interface UnreadFindingWords {
  description: string;
  remedy: string;
}

/**
 * What went wrong with a path option and what to do about it, worded
 * once for the health block and for the run finding `check` reports.
 */
export function describeMissingPath(missing: PackPathMissing): {
  problem: string;
  fix: string;
} {
  const where = `${missing.option} is ${missing.value} in ${missing.configFile}`;
  if (path.isAbsolute(missing.value)) {
    return {
      problem: `${where}, and there is nothing there.`,
      fix: `Set ${missing.option} to a path that exists.`,
    };
  }
  return {
    problem: `${where}, and there is nothing at ${missing.resolved}. A relative path is read against the config file, not the project.`,
    fix:
      missing.inProject === undefined
        ? `Set ${missing.option} to an absolute path, or move the config file into the project.`
        : `Set ${missing.option} to ${missing.inProject} in the config file, or move the config file into the project.`,
  };
}

/**
 * What went wrong with a tsconfig and what to do about it, worded once
 * for the health block and for the run finding `check` reports.
 */
export function describeTsconfigProblem(problem: TsconfigProblem): {
  problem: string;
  fix: string;
} {
  if (problem.extends !== undefined) {
    return {
      problem: `${problem.file} extends ${problem.extends}, which doesn't resolve to anything here, so suss read the project with TypeScript's default options in place of the ones that file sets.`,
      fix: "Install the project's dependencies, or point extends at a file that exists.",
    };
  }
  return {
    problem: `TypeScript could not read all of ${problem.file}: ${problem.message} suss read the project with TypeScript's defaults in place of what it could not read.`,
    fix: "Fix the tsconfig so TypeScript reads it without an error. An option newer than the TypeScript suss reads with is suss's limitation, and worth reporting.",
  };
}

/** More JavaScript than this outside a tsconfig is part of the app wherever it is. */
const STRAY_SCRIPTS = 20;

/**
 * Whether the JavaScript a tsconfig doesn't include is part of the app, so
 * that a run reads it too. Many projects have a stray script or two outside
 * their tsconfig, and those count only when the tsconfig includes nothing
 * else. A single file under `bin` is usually a one-line launcher.
 */
export function isPartOfTheApp({
  included,
  count,
  entry,
}: JavaScriptLeftOut): boolean {
  return (
    included === 0 ||
    count > STRAY_SCRIPTS ||
    entry === "app" ||
    (entry === "bin" && count > 1)
  );
}

/** Source outside every project, worded once for `init` and the list of what a check didn't read. */
export function describeSourceOutside(
  { projects, count, example }: SourceOutsideProjects,
  language: string | undefined,
): { what: string; why: string; remedy: string } {
  const label = language === undefined ? "" : `${languageLabel(language)} `;
  const files = counted(count, `${label}source file`);
  const [first, second, ...more] = projects;
  const folders =
    more.length > 0
      ? `${first} and ${projects.length - 1} other folders with a manifest`
      : [first, second].filter((one) => one !== undefined).join(" and ");
  return {
    what: `${files} outside ${folders}, ${count === 1 ? "" : "such as "}${example}`,
    why: "suss reads a folder that has a manifest by itself",
    remedy:
      "To read it too, add an entry for the root, with the packs it uses, to `read` in suss.json.",
  };
}

/**
 * Whether to tell a user about JavaScript a run left out. When somebody
 * wrote that into the tsconfig, or a file serves requests, it's said for a
 * single file too. A stray script goes in the JSON alone.
 */
export function isLeftOutWorthSaying(leftOut: JavaScriptLeftOut): boolean {
  return (
    leftOut.allowJs === false ||
    leftOut.excluded !== undefined ||
    leftOut.serves !== undefined ||
    isPartOfTheApp(leftOut)
  );
}

/** The same for source outside every project below a folder. */
export function isOutsideWorthSaying({
  count,
  serves,
}: Pick<SourceOutsideProjects, "count" | "serves">): boolean {
  return serves !== undefined || count > STRAY_SCRIPTS;
}

/**
 * What a run left out and how to read it, worded once for the extract,
 * `init`, and the error for a tsconfig that includes nothing.
 */
export function describeJavaScriptLeftOut(leftOut: JavaScriptLeftOut): {
  problem: string;
  fix: string;
} {
  const { tsconfig, included } = leftOut;
  const files = javascriptFilesOf(leftOut);
  const { because, remedy } = whyLeftOut(leftOut);
  return {
    problem:
      included === 0
        ? `${tsconfig} doesn't include any file here, and leaves out ${files}${because}.`
        : `${tsconfig} includes ${counted(included, "file")} here and leaves out ${files}${because}.`,
    fix: remedy,
  };
}

/** The files a loop loads that a run left out, worded once for the extract and for a list of what was not read. */
export function describeLoadedFilesLeftOut(leftOut: LoadedFilesLeftOut): {
  problem: string;
  fix: string;
} {
  return {
    problem: `${leftOut.tsconfig} leaves out ${loadedFilesOf(leftOut, `${leftOut.file} loads`)}.`,
    fix: readLoadedFiles(leftOut),
  };
}

function loadedFilesOf(
  { folder, count, example }: Omit<LoadedFilesLeftOut, "file">,
  loadedBy: string,
): string {
  const from = folder === "." ? "the project root" : folder;
  return `${counted(count, "file")} of ${from} that ${loadedBy}, ${count === 1 ? "" : "such as "}${example}`;
}

function readLoadedFiles({
  count,
  example,
}: Omit<LoadedFilesLeftOut, "file">): string {
  const them = itOrThem(count);
  const change = /\.[cm]?jsx?$/.test(example)
    ? `set \`allowJs\` in that tsconfig and make it include ${them}`
    : `make that tsconfig include ${them}`;
  return `To read ${them} too, ${change}, or pass \`suss extract\` another one with -p.`;
}

/**
 * One line for the JavaScript a run reads although the tsconfig doesn't
 * include it, and how to leave it out. A second one for the built files
 * among it, when there are any.
 */
export function describeJavaScriptRead(outside: JavaScriptRead): string[] {
  const { count, tsconfig, builtFiles } = outside;
  const files = javascriptFilesOf(outside, ` that ${tsconfig} doesn't include`);
  return [
    `suss reads ${files}. To leave ${itOrThem(count)} out, add ${count === 1 ? "the file" : "their folder"} to the \`exclude\` in that tsconfig, or set its \`allowJs\` to false.`,
    ...(builtFiles === undefined ? [] : [describeBuiltFiles(builtFiles)]),
  ];
}

function describeBuiltFiles(
  built: NonNullable<JavaScriptRead["builtFiles"]>,
): string {
  const files = javascriptFilesOf(built, "", "more JavaScript file");
  const them = itOrThem(built.count);
  return `suss leaves out ${files}, because a build tool wrote ${them}. To read ${them}, pass ${them} to \`suss extract\` with --files.`;
}

const JAVASCRIPT_READ_LINE =
  /^suss (?:reads [\d,]+ JavaScript files? that |leaves out [\d,]+ more JavaScript files?, )/;

/** Whether `describeJavaScriptRead` wrote this line, for a command that runs an extract in another process and prints only part of its output. */
export function isJavaScriptReadLine(line: string): boolean {
  return JAVASCRIPT_READ_LINE.test(line);
}

const READ_BUILT_FILE =
  "To read a built file, pass it to `suss extract` with --files.";

/** `why` is a clause that can follow any subject, and `because` ends a sentence about the tsconfig. */
function whyLeftOut({
  tsconfig,
  count,
  excluded,
  built,
  allowJs,
}: JavaScriptLeftOut): { why: string; because: string; remedy: string } {
  if (allowJs === false) {
    return {
      why: `${tsconfig} sets \`allowJs\` to false`,
      because: ", because it sets `allowJs` to false",
      remedy:
        "To read JavaScript too, take that out of the tsconfig, or pass `suss extract` another one with -p.",
    };
  }

  const them = (part: number): string =>
    part === count ? itOrThem(count) : `${part} of them`;
  const wrote = built === undefined ? "" : `a build tool wrote ${them(built)}`;
  if (excluded !== undefined) {
    const matches = `matches ${them(excluded)}${wrote === "" ? "" : ` and ${wrote}`}`;
    return {
      why: `the \`exclude\` in ${tsconfig} ${matches}`,
      because: `, because its \`exclude\` ${matches}`,
      remedy: `To read JavaScript too, take the files out of that \`exclude\`, or pass \`suss extract\` another tsconfig with -p.${wrote === "" ? "" : ` ${READ_BUILT_FILE}`}`,
    };
  }

  if (built !== undefined) {
    return {
      why: wrote,
      because: `, because ${wrote}`,
      remedy: READ_BUILT_FILE,
    };
  }

  return {
    why: `${tsconfig} doesn't include ${itOrThem(count)}`,
    because: "",
    remedy:
      "To read JavaScript too, set `allowJs` in that tsconfig and add the files to its `include`, or pass `suss extract` a tsconfig that does with -p.",
  };
}

const itOrThem = (count: number): string => (count === 1 ? "it" : "them");

/** `place` goes after the count, where it can't read as part of the example. */
function javascriptFilesOf(
  {
    count,
    example,
    entry,
  }: Pick<JavaScriptLeftOut, "count" | "example" | "entry">,
  place = "",
  noun = "JavaScript file",
): string {
  const which =
    entry === undefined ? example : `${example}, which package.json points to`;
  return `${counted(count, noun)}${place}, ${count === 1 ? "" : "such as "}${which}`;
}

function counted(count: number, noun: string): string {
  return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}

const READ_FAILED_REMEDY =
  "Run that command by itself to see the whole error, and fix what it says.";

/** Files in a format suss doesn't read, by extension, worded for one and for several. */
export const UNREAD_FORMATS: Readonly<
  Record<string, { one: string; many: string }>
> = {
  ".vue": {
    one: "Vue single-file component",
    many: "Vue single-file components",
  },
  ".svelte": { one: "Svelte component", many: "Svelte components" },
};

const BUG_IN_SUSS = "This is a bug in suss, and worth reporting.";

/** Only an error suss threw is worth a report. The user can fix a file that couldn't be opened. */
const WHY_SKIPPED: Readonly<
  Record<
    UnreadPartOf<"fileSkipped">["cause"],
    (message: string) => Pick<UnreadWords, "what" | "why" | "remedy">
  >
> = {
  threw: (message) => ({
    what: "the whole file",
    why: `suss threw an error on it: ${message}`,
    remedy: BUG_IN_SUSS,
  }),
  notOpened: (message) => ({
    what: "the whole file",
    why: `it couldn't be opened: ${message}`,
  }),
  notListed: (message) => ({
    what: "the whole folder",
    why: `it couldn't be opened: ${message}`,
  }),
};

/** Why suss has no code for a function in a manifest, given the file it should be in. */
const WHY_NO_HANDLER: Readonly<
  Record<
    UnreadPartOf<"handlerNotFound">["reason"],
    (file: string) => Pick<UnreadWords, "why" | "remedy">
  >
> = {
  noFunction: (file) => ({
    why: `suss didn't find it in ${file}`,
    remedy:
      "If the file has it, suss can't read the way it's made there, and that's worth reporting.",
  }),
  notRead: (file) => ({
    why: `this read left ${file} out`,
    remedy: "Add the file to what the read includes, unless a build writes it.",
  }),
  noFile: () => ({
    why: "there is no such file",
    remedy:
      "If a build writes that file, suss can't tell which source it comes from.",
  }),
};

type Worder<K extends UnreadKind> = (part: UnreadPartOf<K>) => UnreadWords;

export const UNREAD_WORDS: { [K in UnreadKind]: Worder<K> } = {
  readFailed: (part) => ({
    ...inFolder(part, `what \`${part.command}\` would have read`),
    why: `it ${withoutFullStop(part.reason)}`,
    remedy: part.remedy ?? READ_FAILED_REMEDY,
  }),
  packNeedsConfig: (part) => ({
    ...inFolder(part, `what the ${part.pack} pack would read`),
    why: `its ${part.option} option isn't set`,
    remedy: `Write a JSON file such as ${part.example}, pass it to the extract as -f ${part.pack}=<config.json>, and read the project again.`,
  }),
  packPathMissing: (part) => ({
    ...inFolder(
      part,
      `what the ${part.pack} pack would read through ${part.option}`,
    ),
    why: `${part.option} is ${part.value} in ${part.configFile}, and that path doesn't exist`,
    remedy: describeMissingPath(part).fix,
  }),
  tsconfigPartlyRead: (part) => ({
    where: part.file,
    ...(part.extends === undefined
      ? {
          what: "some of its options",
          object: `some of the options in ${part.file}`,
          why: `TypeScript says: ${withoutFullStop(part.message)}`,
        }
      : {
          what: `the options it takes from ${part.extends}`,
          object: `the options ${part.file} takes from ${part.extends}`,
          why: "that doesn't resolve here",
        }),
    remedy: describeTsconfigProblem(part).fix,
  }),
  javascriptLeftOut: (part) => ({
    where: folderOf(part),
    what: javascriptFilesOf(part),
    object: javascriptFilesOf(part, ` in ${folderOf(part)}`),
    why: whyLeftOut(part).why,
    remedy: whyLeftOut(part).remedy,
  }),
  loadedFilesLeftOut: (part) => {
    const file = filesOf(part);
    return {
      where: file,
      what: loadedFilesOf(part, "it loads"),
      object: loadedFilesOf(part, `${file} loads`),
      why: `${part.tsconfig} doesn't include ${itOrThem(part.count)}`,
      remedy: readLoadedFiles(part),
    };
  },
  fileSkipped: (part) => ({
    where: filesOf(part),
    object: filesOf(part),
    ...WHY_SKIPPED[part.cause](withoutFullStop(part.message)),
  }),
  functionThrew: (part) => {
    const where = placeOf(part.files?.[0] ?? folderOf(part), part.line);
    const what = `what ${part.name} ${part.missing === "body" ? "does" : "calls"}`;
    return {
      where,
      what,
      object: `${what} at ${where}`,
      why: `suss threw an error on it: ${withoutFullStop(part.message)}`,
      remedy: BUG_IN_SUSS,
    };
  },
  exportsUnread: (part) => {
    const files = filesOf(part);
    return {
      where: files,
      what: (part.files ?? []).length === 1 ? "its exports" : "their exports",
      object: `the exports of ${files}`,
      why: "TypeScript couldn't follow them",
    };
  },
  packThrew: (part) => {
    const where = placeOf(part.files?.[0] ?? folderOf(part), part.line);
    const what = `what the ${part.pack} pack would have read`;
    return {
      where,
      what: `${what} there`,
      object: `${what} at ${where}`,
      why: `its ${part.hook} hook threw: ${withoutFullStop(part.message)}`,
      remedy: "This is a bug in the pack, and worth reporting.",
    };
  },
  helperUnmatched: (part) => ({
    ...inFolder(part, `what ${part.helper} registers`),
    why: `the ${part.pack} pack didn't match any call to it`,
    remedy: BUG_IN_SUSS,
  }),
  registrationUnread: (part) => {
    const where = placeOf(part.files?.[0] ?? folderOf(part), part.line);
    const what = `what ${part.written} adds to the app`;
    return {
      where,
      what,
      object: `${what} at ${where}`,
      why: `the ${part.pack} pack couldn't read that call`,
    };
  },
  handlerNotFound: (part) => ({
    ...atLine(
      { file: part.manifest, line: part.line },
      `the function ${part.handler}`,
    ),
    ...WHY_NO_HANDLER[part.reason](filesOf(part)),
  }),
  submoduleNotCheckedOut: (part) => ({
    where: part.directory,
    what: "a submodule",
    object: `the submodule ${part.directory}`,
    why: "it isn't checked out",
    remedy: "Run `git submodule update --init` and read the project again.",
  }),
  projectNotRead: (part) => {
    const what = `a project ${packsOf(part.packs)} would read`;
    return {
      where: folderOf(part),
      what,
      object: `${folderOf(part)}, ${what}`,
      why: "init doesn't look that deep",
      remedy: `Run \`suss init ${part.directory}\`.`,
    };
  },
  projectNoPackRead: (part) => ({
    ...inFolder(
      part,
      part.language === undefined
        ? "source"
        : `${languageLabel(part.language)} source`,
    ),
    why: "suss didn't find a pack for it",
  }),
  sourceOutsideProjects: (part) => {
    const said = describeSourceOutside(part, part.language);
    return { ...said, where: folderOf(part), object: said.what };
  },
  folderLeftOut: (part) => ({
    ...inFolder(part, `what ${packsOf(part.packs)} would read`),
    why: withoutFullStop(part.reason),
  }),
  formatNotRead: (part) => {
    const label = UNREAD_FORMATS[part.format] ?? {
      one: `${part.format} file`,
      many: `${part.format} files`,
    };
    return {
      ...inFolder(
        part,
        `${part.count} ${part.count === 1 ? label.one : label.many}`,
      ),
      why: "suss doesn't read that format",
    };
  },
  testFilesNotRead: (part) => ({
    ...inFolder(
      part,
      `${part.count} test ${part.count === 1 ? "file" : "files"}`,
    ),
    why: `suss doesn't read ${part.language === undefined ? "them" : `${languageLabel(part.language)} tests`} yet`,
  }),
  sourceNotRead: (part) => {
    const file = filesOf(part);
    return {
      where: file,
      what: "all of it",
      object: file,
      why: withoutFullStop(part.reason),
    };
  },
  libraryWithoutPack: (part) => ({
    where: folderOf(part),
    what: `the code that uses ${part.library}`,
    object: `the code in ${folderOf(part)} that uses ${part.library}`,
    why: `suss has no pack for ${part.library}`,
  }),
  manifestReadInPart: (part) => ({
    where: part.manifest,
    what: "part of it",
    object: `part of ${part.manifest}`,
    why: withoutFullStop(part.reason),
  }),
  contractUnread: (part) => ({
    where: part.file,
    what: "what it declares",
    object: `what ${part.file} declares`,
    why: withoutFullStop(part.reason),
  }),
  servedBeside: (part) => {
    const { what, why } = besideWords(part);
    return { ...atLine(part, what), why };
  },
  routeUnread: (part) => {
    const missing = [
      ...(part.method === null ? ["method"] : []),
      ...(part.path === null ? ["path"] : []),
    ].join(" and the ");
    return {
      ...atLine(part, `the ${missing} of the route ${part.unit}`),
      why: `the ${part.pack} pack couldn't work ${missing.includes("and") ? "them" : "it"} out`,
    };
  },
  packStatesNothing: (part) => {
    const service =
      part.workspace === undefined || part.workspace === ""
        ? folderOf(part)
        : part.workspace;
    const what = `what serves requests beside the ${part.pack} routes`;
    return {
      where: service,
      what,
      object: `${what} in ${service}`,
      why: `the ${part.pack} pack doesn't look for it`,
    };
  },
  entryNotRead: (part) => ({
    where: part.file,
    what: `the entry file of ${part.runtime}`,
    object: `${part.file}, the entry file of ${part.runtime}`,
    why: "the reads in this run left it out",
  }),
};

/** What suss doesn't know about an entry beside the routes, by what the entry is. */
const BESIDE_WORDS: Readonly<
  Record<string, (code: string, pack: string) => { what: string; why: string }>
> = {
  mount: (code, pack) => ({
    what: `the routes ${code} mounts`,
    why: `the ${pack} pack didn't follow it`,
  }),
  package: (code, pack) => ({
    what: `the routes ${code} adds`,
    why: `the ${pack} pack doesn't read routes that come from a package`,
  }),
  middleware: (code, pack) => ({
    what: `what ${code} responds to`,
    why: `the ${pack} pack doesn't read what middleware does`,
  }),
  wrapper: (code, pack) => ({
    what: `what ${code} adds to the config`,
    why: `the ${pack} pack couldn't work it out, and it can add routes`,
  }),
  unread: (code, pack) => ({
    what: `what ${code} adds`,
    why: `the ${pack} pack doesn't read it, and it can add routes or middleware`,
  }),
};

/** An entry whose source text the pack did not record, where "the" and its `by` would not say it. */
const BESIDE_UNWRITTEN: Readonly<Record<string, string>> = {
  static: "the static folder",
  unread: "the code",
};

function besideWords(part: UnreadPartOf<"servedBeside">): {
  what: string;
  why: string;
} {
  const code =
    part.written === undefined
      ? (BESIDE_UNWRITTEN[part.by] ?? `the ${part.by}`)
      : `\`${part.written}\``;
  return (
    BESIDE_WORDS[part.by]?.(code, part.pack) ?? {
      what: `what ${code} serves`,
      why: `the ${part.pack} pack couldn't work out its path`,
    }
  );
}

export function unreadWords(part: UnreadPart): UnreadWords {
  return (UNREAD_WORDS[part.kind] as (one: UnreadPart) => UnreadWords)(part);
}

/** Whether a list for people includes the part. The JSON has every one. */
export function isUnreadShown(part: UnreadPart): boolean {
  if (part.kind === "sourceOutsideProjects") {
    return isOutsideWorthSaying(part);
  }
  return part.kind !== "javascriptLeftOut" || isLeftOutWorthSaying(part);
}

/** One line for a list of what was not read: where, then what and why. */
export function unreadLine(part: UnreadPart): string {
  const { where, what, why, remedy } = unreadWords(part);
  const line = `${where}: ${what}, because ${why}.`;
  return remedy === undefined ? line : `${line} ${remedy}`;
}

/** The part as a clause a finding's reason or an `ask` caveat goes on from. */
export function unreadClause(part: UnreadPart): string {
  const { object, why } = unreadWords(part);
  return `suss didn't read ${object}, because ${why}`;
}

type FindingWorder<K extends UnreadKind> = (
  part: UnreadPartOf<K>,
) => UnreadFindingWords;

/** The text of the run findings that come from parts. */
export const UNREAD_FINDING_WORDS: {
  [K in
    | "readFailed"
    | "packNeedsConfig"
    | "packPathMissing"
    | "tsconfigPartlyRead"]: FindingWorder<K>;
} = {
  readFailed: (part) => ({
    description: `\`${part.command}\` ${part.reason}, so the summaries it would have written are missing from this check.`,
    remedy: `${part.remedy ?? READ_FAILED_REMEDY} Then run the check again.`,
  }),
  packNeedsConfig: (part) => ({
    description: `The ${part.pack} pack doesn't read anything until ${part.option} is set, for example ${part.example}, so its boundaries are missing from these summaries.`,
    remedy: `Write that to a JSON file, pass it as -f ${part.pack}=<config.json> to the extract, and run the check again.`,
  }),
  packPathMissing: (part) => {
    const { problem, fix } = describeMissingPath(part);
    return {
      description: `The ${part.pack} pack's ${problem} Whatever the pack would have read there is missing from these summaries.`,
      remedy: `${fix} Then run the extract and the check again.`,
    };
  },
  tsconfigPartlyRead: (part) => {
    const { problem, fix } = describeTsconfigProblem(part);
    return {
      description: `${problem} Code can read differently under those defaults, so summaries can be missing.`,
      remedy: `${fix} Then run the extract and the check again.`,
    };
  },
};

function folderOf(part: UnreadPart): string {
  return part.directory === "." ? "the project root" : part.directory;
}

function inFolder(
  part: UnreadPart,
  what: string,
): Pick<UnreadWords, "where" | "what" | "object"> {
  const where = folderOf(part);
  return { where, what, object: `${what} in ${where}` };
}

function atLine(
  part: { file: string; line?: number | undefined },
  what: string,
): Pick<UnreadWords, "where" | "what" | "object"> {
  const where = placeOf(part.file, part.line);
  return { where, what, object: `${what} at ${where}` };
}

function placeOf(file: string, line: number | undefined): string {
  return line === undefined ? file : `${file}:${line}`;
}

/** The first file of a part, and how many more there are. */
function filesOf(part: UnreadPart): string {
  const [first, ...rest] = part.files ?? [];
  if (first === undefined) {
    return folderOf(part);
  }
  if (rest.length === 0) {
    return first;
  }
  return `${first} and ${rest.length} more ${rest.length === 1 ? "file" : "files"}`;
}

function withoutFullStop(text: string): string {
  return text.trim().replace(/\.$/, "");
}

function packsOf(names: readonly string[]): string {
  const last = names.at(-1);
  if (last === undefined) {
    return "a pack";
  }
  return names.length === 1
    ? `the ${last} pack`
    : `the ${names.slice(0, -1).join(", ")} and ${last} packs`;
}
