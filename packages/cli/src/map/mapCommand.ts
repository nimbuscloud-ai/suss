/**
 * `suss map`: read a project the way a bare `suss check` does, check it,
 * and write one HTML page that shows what the code serves and touches.
 *
 * With no `--dir`, it reads the project from `suss.json`, or from what
 * `suss init` would pick, and keeps the summaries next to the page so a
 * reader can ask suss about any number on it. With `--dir`, it maps
 * summaries already written. A run that pairs nothing still writes the
 * page and exits 0, because the page is worth reading without a pair.
 */

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { writeFileAtomically } from "@suss/behavioral-ir/files";
import { mapFolderFor } from "@suss/extractor";

import { checkDirectory } from "../check.js";
import { atConfidence, parseConfidenceFlag } from "../confidenceFilter.js";
import { languageOfFile } from "../language.js";
import { loadedSummaries } from "../loadedSummaries.js";
import { nothingMatchedMessage } from "../nothingMatched.js";
import { readEntryIndex, readProjectFile } from "../projectFile.js";
import {
  clearEarlierReads,
  commandFor,
  readProjectSaying,
} from "../projectRead.js";
import { READ_LIMIT_OPTIONS, readLimitChoices } from "../readLimits.js";
import { UsageError } from "../usageError.js";
import { pickCards } from "./mapCards.js";
import { buildMapModel } from "./mapModel.js";
import { renderMapPage } from "./mapPage.js";
import { terminalSummary } from "./mapSummary.js";
import { absoluteFile, specDocumentPath } from "./mapUnits.js";

import type {
  BehavioralSummary,
  UnreadPartOf,
  UnreadRecord,
} from "@suss/behavioral-ir";
import type { MapFolder } from "@suss/extractor";
import type { ReadLimitChoices } from "../readLimits.js";
import type { Card } from "./mapCards.js";
import type { MapModel, MapRead } from "./mapModel.js";

export async function runMap(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      dir: { type: "string" },
      out: { type: "string", short: "o" },
      links: { type: "string" },
      json: { type: "boolean" },
      confidence: { type: "string" },
      ...READ_LIMIT_OPTIONS,
    },
    allowPositionals: true,
  });
  const confidence = parseConfidenceFlag(values.confidence);
  const limits = readLimitChoices(values);
  const links = values.links ?? "editor";
  if (!isLinkTarget(links)) {
    throw new UsageError(
      `--links takes "editor" or "github". It got "${links}".`,
    );
  }
  if (positionals.length > 1) {
    throw new UsageError(
      `map reads one project. It got ${positionals.join(", ")}. Try: suss map ${positionals[0]}`,
    );
  }

  const format: MapFormat = values.json === true ? "json" : "page";
  if (values.out !== undefined) {
    refuseOutOfTheOtherFormat(values.out, format);
  }

  const root = path.resolve(positionals[0] ?? process.cwd());
  const summariesDir =
    values.dir === undefined
      ? await readInto(root, ownFolder(root).summaries, limits)
      : path.resolve(values.dir);
  if (summariesDir === null) {
    process.stderr.write(
      `${nothingMatchedMessage(
        root,
        "There is nothing to map.",
        "Run `suss init` to see what suss looked for, or pass --dir with summaries you wrote.",
      )}\n`,
    );
    return 1;
  }

  const checked = checkDirectory({
    dir: summariesDir,
    ...(values.dir === undefined ? { projectRoot: root } : {}),
  });
  const { reads, readOf } = readsOf(
    root,
    checked.summaries,
    checked.sourceFile,
  );
  const model = buildMapModel({
    projectName: projectNameOf(root, checked.summaries),
    loaded: loadedSummaries(checked.summaries),
    check: {
      ...checked.result,
      findings: atConfidence(checked.result.findings, confidence),
    },
    reads,
    readOf,
  });
  const cards = pickCards(model);
  const shown = LINK_TARGETS[links].model(model);
  const out =
    values.out === undefined
      ? path.join(ownFolder(root).dir, MAP_FORMATS[format].defaultFile)
      : path.resolve(values.out);
  const written =
    format === "json"
      ? `${JSON.stringify(mapJson(shown, cards), null, 2)}\n`
      : renderMapPage(shown, cards, {
          summariesDir: LINK_TARGETS[links].folder(summariesDir, root),
          sourceLines: sourceReader(model),
        });
  if (values.out === undefined) {
    // Renamed into place, so a link with the page's name is replaced.
    writeFileAtomically(out, [written]);
  } else {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, written);
  }

  process.stdout.write(
    `${[`suss map wrote ${shownPath(out)}`, ...terminalSummary(model), ...failedReadLines(checked.unread)].join("\n")}\n`,
  );
  return 0;
}

/** The folder map writes to when no flag says where, refused when a link leads it out of the repository or it can't be opened. */
function ownFolder(root: string): MapFolder {
  const folder = mapFolderFor(root);
  if (folder === null) {
    throw new UsageError(
      `map keeps its page and summaries in ${path.join(root, ".suss")}. That folder can't be opened, or a link there leads out of the repository. Pass --cache-dir <path> to keep them somewhere else.`,
    );
  }
  return folder;
}

type MapFormat = "page" | "json";

const MAP_FORMATS: Record<
  MapFormat,
  {
    defaultFile: string;
    /** Lowercased, as `path.extname` gives them. */
    extensions: readonly string[];
    flagSays: string;
    /** What to change when `-o` ends in this format's extension but the flags ask for the other. */
    toWriteThisFormat: string;
  }
> = {
  page: {
    defaultFile: "map.html",
    extensions: [".html", ".htm"],
    flagSays: "without --json map writes an HTML page",
    toWriteThisFormat:
      "Drop --json to write the page, or end the -o path in .json",
  },
  json: {
    defaultFile: "map.json",
    extensions: [".json"],
    flagSays: "--json writes JSON",
    toWriteThisFormat: "Add --json to write JSON, or end the -o path in .html",
  },
};

/**
 * JSON written to `map.html` opens in a browser as text, and the terminal
 * line still says the page was written, so an `-o` whose extension says
 * the other format is a usage error, raised before the project is read.
 */
function refuseOutOfTheOtherFormat(out: string, format: MapFormat): void {
  const extension = path.extname(out).toLowerCase();
  const outFormat = (Object.keys(MAP_FORMATS) as MapFormat[]).find((each) =>
    MAP_FORMATS[each].extensions.includes(extension),
  );
  if (outFormat === undefined || outFormat === format) {
    return;
  }
  throw new UsageError(
    `-o says to write ${out}, which ends in ${extension}, but ${MAP_FORMATS[format].flagSays}. ${MAP_FORMATS[outFormat].toWriteThisFormat}.`,
  );
}

/** Raised when a field of the JSON changes meaning or goes away. */
export const MAP_JSON_VERSION = 1;

/**
 * What `--json` writes: the model the page is drawn from, and the cards
 * it opens with. Entries, tables and findings refer to units and
 * boundaries by their place in `units` and `boundaries`.
 */
function mapJson(
  model: MapModel,
  cards: Card[],
): { version: number; cards: Card[] } & MapModel {
  return { version: MAP_JSON_VERSION, ...model, cards };
}

/** The reads the page leaves out because they failed, each with why. */
function failedReadLines(record: UnreadRecord): string[] {
  const failed = record.filter(
    (part): part is UnreadPartOf<"readFailed"> => part.kind === "readFailed",
  );
  if (failed.length === 0) {
    return [];
  }
  return [
    `  Not read      ${failed.length === 1 ? "1 read" : `${failed.length} reads`} failed, so the page leaves out what they cover:`,
    ...failed.map((failure) => `    ${failure.command} ${failure.reason}`),
  ];
}

type LinkTarget = "editor" | "github";

/**
 * What the page is given to build links from. A page published for
 * others links to GitHub at the commit read, and leaves out the folders
 * on this machine, which mean nothing to a reader and say where the
 * project was checked out.
 */
const LINK_TARGETS: Record<
  LinkTarget,
  {
    model: (model: MapModel) => MapModel;
    /** The summaries folder as the page shows it in its `suss ask` lines. */
    folder: (summariesDir: string, root: string) => string;
  }
> = {
  editor: { model: (model) => model, folder: (dir) => shownPath(dir) },
  github: {
    model: (model) => ({
      ...model,
      reads: model.reads.map((read) => ({ ...read, root: null })),
    }),
    folder: (dir, root) => {
      const inProject = path.relative(root, dir);
      return inProject !== "" && !inProject.startsWith("..")
        ? inProject
        : path.basename(dir);
    },
  },
};

/**
 * What the page calls the project: the repository every summary records,
 * when they all record the same one, or else the folder it was run on.
 */
function projectNameOf(
  root: string,
  summaries: readonly BehavioralSummary[],
): string {
  const names = new Set(
    summaries.map((summary) => summary.location.repository?.name),
  );
  const [only] = names;
  return names.size === 1 && only !== undefined ? only : path.basename(root);
}

function isLinkTarget(value: string): value is LinkTarget {
  return Object.hasOwn(LINK_TARGETS, value);
}

/** Reads the project into `dir`, replacing what an earlier map left there. Null when no pack matched. */
async function readInto(
  root: string,
  dir: string,
  limits: ReadLimitChoices,
): Promise<string | null> {
  clearEarlierReads(dir);
  const report = await readProjectSaying(root, dir, true, limits);
  if (report === null) {
    return null;
  }
  process.stderr.write("\n");
  return dir;
}

/**
 * One read per summary file, in the order `suss.json` lists them. A file
 * an `--out-dir` extract wrote is numbered by its entry, which says the
 * folder its paths start from and the packs it used. A file named any
 * other way is placed in the first folder where its first unit's file is.
 */
function readsOf(
  root: string,
  summaries: readonly BehavioralSummary[],
  sourceFile: ReadonlyMap<BehavioralSummary, string>,
): { reads: MapRead[]; readOf: Map<BehavioralSummary, number> } {
  const project = readProjectFile(root);
  const files = [...new Set(sourceFile.values())].sort(
    (a, b) =>
      (readEntryIndex(a) ?? Number.MAX_SAFE_INTEGER) -
        (readEntryIndex(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b),
  );
  const byFile = new Map<string, BehavioralSummary[]>();
  for (const summary of summaries) {
    const file = sourceFile.get(summary) ?? "";
    byFile.set(file, [...(byFile.get(file) ?? []), summary]);
  }

  const folders = [
    root,
    ...(project?.read ?? []).flatMap((entry) =>
      entry.kind === "extract" ? [path.resolve(root, entry.dir ?? ".")] : [],
    ),
  ];
  const reads = files.map((file): MapRead => {
    const index = readEntryIndex(file);
    const entry = index === null ? undefined : project?.read[index];
    if (entry !== undefined) {
      return {
        file,
        label: commandFor(entry),
        root:
          entry.kind === "extract"
            ? path.resolve(root, entry.dir ?? ".")
            : root,
        packs: entry.kind === "extract" ? entry.packs : [],
        spec: entry.kind === "contract",
      };
    }
    const inFile = byFile.get(file) ?? [];
    const first = inFile.find(
      (summary) => languageOfFile(summary.location.file) !== null,
    );
    // A spec's summaries give the spec file's path, which says where the
    // read was rooted as well as a code file's does.
    const located =
      first?.location.file ??
      inFile
        .map((summary) => specDocumentPath(summary.location.file))
        .find((document) => document !== null);
    return {
      file,
      label: file,
      root:
        located === undefined || located === null
          ? null
          : (folders.find((folder) =>
              fs.existsSync(path.join(folder, located)),
            ) ?? null),
      packs: [],
      spec: first === undefined,
    };
  });

  const index = new Map(files.map((file, at) => [file, at]));
  const readOf = new Map<BehavioralSummary, number>();
  for (const summary of summaries) {
    readOf.set(summary, index.get(sourceFile.get(summary) ?? "") ?? 0);
  }
  return { reads, readOf };
}

/** Lines of a unit's file for the finding cards, each file read once. */
function sourceReader(
  model: MapModel,
): (unit: number, start: number, end: number) => string[] {
  const files = new Map<string, string[]>();
  return (unit, start, end) => {
    const found = model.units[unit];
    const file = found === undefined ? null : absoluteFile(found, model.reads);
    if (file === null) {
      return [];
    }
    if (!files.has(file)) {
      files.set(file, readLines(file));
    }
    return (files.get(file) ?? []).slice(start - 1, end);
  };
}

function readLines(file: string): string[] {
  try {
    return fs.readFileSync(file, "utf8").split("\n");
  } catch {
    return [];
  }
}

/** A path as a reader in the working directory would type it. */
function shownPath(file: string): string {
  const relative = path.relative(process.cwd(), file);
  return relative !== "" && !relative.startsWith("..") ? relative : file;
}
