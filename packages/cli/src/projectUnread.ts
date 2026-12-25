/**
 * What no single read of a project can see, worked out after the reads
 * through the same helpers `init` uses, so a user who never ran `init`
 * still learns what the run left out: projects deeper than init looks,
 * files in a format no adapter reads outside every read's folder,
 * libraries no pack reads, folders an extract would read nothing in,
 * manifests read in part, folders with source no pack reads, folders it
 * can't list, and contract files whose reader found nothing. A read of
 * the whole project writes these to `project.incomplete.json`.
 *
 * A folder counts as covered in a language when an extract that ran
 * reads it or a folder above it in that language. Each read records what
 * it left out in its own folder, so these parts leave covered folders out.
 */

import path from "node:path";

import { distinctUnreadSides } from "@suss/behavioral-ir";
import { isSameOrUnder, packageNameAt } from "@suss/behavioral-ir/files";
import { EVERY_PACK_SIDE } from "@suss/ir-core";

import { sidesOfLibraryWithoutPack } from "./init.js";
import { contractReaderSides, formatNotReadPart } from "./unreadNotes.js";
import { unreadSourceFacts } from "./unreadSource.js";

import type { ServingFile, UnreadPart, UnreadSide } from "@suss/behavioral-ir";
import type { ContractSource } from "./contract.js";
import type { InitReport } from "./init.js";
import type { InitTarget } from "./initTargets.js";
import type { Language } from "./language.js";

/** The reads that ran, with folders and files relative to the project root. */
export interface ProjectReads {
  extracts: ReadonlyArray<{ directory: string; language: string }>;
  contracts: ReadonlyArray<{ reader: string; file: string }>;
}

type SidesOf = (pack: string) => readonly UnreadSide[];

export async function projectUnreadParts(
  root: string,
  reads: ProjectReads,
  targets: readonly InitTarget[],
  sidesOf: SidesOf,
): Promise<UnreadPart[]> {
  const covered = (directory: string, language: string): boolean =>
    reads.extracts.some(
      (read) =>
        read.language === language && isSameOrUnder(directory, read.directory),
    );
  const underARead = (directory: string): boolean =>
    reads.extracts.some((read) => isSameOrUnder(directory, read.directory));
  const facts = await unreadSourceFacts(
    root,
    covered,
    new Set(reads.extracts.map((read) => read.directory)),
  );
  return [
    ...facts.deeper.map(
      (one): UnreadPart => ({
        kind: "projectNotRead",
        ...workspaceOf(root, one.directory),
        directory: one.directory,
        sides: sidesOfPacks(one.packs, sidesOf),
        packs: one.packs,
      }),
    ),
    ...facts.refused.map(
      ({ directory, message }): UnreadPart => ({
        kind: "fileSkipped",
        directory,
        sides: [...EVERY_PACK_SIDE],
        cause: "notListed",
        message,
      }),
    ),
    ...facts.formats
      .filter((one) => !underARead(one.directory))
      .map((one) =>
        formatNotReadPart(one, workspaceOf(root, one.directory).workspace),
      ),
    ...targets.flatMap((target) =>
      partsOfTarget(root, target, { reads, covered, sidesOf }),
    ),
  ];
}

interface TargetContext {
  reads: ProjectReads;
  covered: (directory: string, language: string) => boolean;
  sidesOf: SidesOf;
}

function partsOfTarget(
  root: string,
  { directory, report }: InitTarget,
  { reads, covered, sidesOf }: TargetContext,
): UnreadPart[] {
  const at = { ...workspaceOf(root, directory), directory };
  const inProject = (file: string): string =>
    path.posix.join(directory, file.split(path.sep).join("/"));
  const contractRead = (reader: string, file: string): boolean =>
    reads.contracts.some(
      (read) => read.reader === reader && read.file === file,
    );
  return [
    ...(report.recognizedWithoutPack ?? []).map(
      (library): UnreadPart => ({
        kind: "libraryWithoutPack",
        ...at,
        sides: [...sidesOfLibraryWithoutPack(library)],
        library,
      }),
    ),
    ...(report.emptyExtracts ?? [])
      .filter((empty) => !covered(directory, empty.language))
      .map(
        (empty): UnreadPart => ({
          kind: "folderLeftOut",
          ...at,
          language: empty.language,
          sides: sidesOfPacks(empty.packs, sidesOf),
          packs: empty.packs,
          reason: empty.reason,
        }),
      ),
    ...(report.javascriptLeftOut === undefined ||
    covered(directory, "typescript")
      ? []
      : [
          {
            kind: "javascriptLeftOut" as const,
            ...at,
            language: "typescript",
            sides: sidesOfPacks(
              (report.emptyExtracts ?? []).flatMap((empty) => empty.packs),
              sidesOf,
            ),
            ...report.javascriptLeftOut,
            tsconfig: inProject(report.javascriptLeftOut.tsconfig),
            example: inProject(report.javascriptLeftOut.example),
            ...servesFrom(report.javascriptLeftOut.serves, inProject),
          },
        ]),
    // Any service could use this source, so the part leaves the package's name out.
    ...(report.sourceOutside ?? [])
      .filter((outside) => !covered(directory, outside.language))
      .map(
        (outside): UnreadPart => ({
          kind: "sourceOutsideProjects",
          directory,
          sides: [...EVERY_PACK_SIDE],
          ...outside,
        }),
      ),
    ...(report.unread ?? [])
      .filter((manifest) => manifest.aboutRepository !== true)
      .map(
        (manifest): UnreadPart => ({
          kind: "manifestReadInPart",
          ...at,
          sides: [],
          manifest: inProject(manifest.where),
          reason: manifest.reason,
        }),
      ),
    ...(report.emptyContracts ?? [])
      .filter((empty) => !contractRead(empty.name, inProject(empty.file)))
      .map(
        (empty): UnreadPart => ({
          kind: "contractUnread",
          ...at,
          sides: [...contractReaderSides(empty.name as ContractSource)],
          reader: empty.name,
          file: inProject(empty.file),
          reason: empty.reason,
        }),
      ),
    ...(readsNothingIn(report) ? (report.languages ?? []) : [])
      .filter((language: Language) => !covered(directory, language))
      .map(
        (language): UnreadPart => ({
          kind: "projectNoPackRead",
          ...at,
          language,
          sides: [...EVERY_PACK_SIDE],
        }),
      ),
  ];
}

function servesFrom(
  serves: ServingFile | undefined,
  inProject: (file: string) => string,
): { serves?: ServingFile } {
  return serves === undefined
    ? {}
    : { serves: { ...serves, file: inProject(serves.file) } };
}

/** A project init found source in and would run no command on. */
function readsNothingIn(report: InitReport): boolean {
  return (
    report.suggestions.every((one) => one.kind === "contract") &&
    report.sharedLibrary === undefined &&
    (report.emptyExtracts ?? []).length === 0
  );
}

function sidesOfPacks(
  packs: readonly string[],
  sidesOf: SidesOf,
): UnreadSide[] {
  return distinctUnreadSides(packs.flatMap(sidesOf));
}

/** The folder's own package name, as a TypeScript read there would spell `location.workspace`. */
function workspaceOf(root: string, directory: string): { workspace?: string } {
  const name = packageNameAt(path.join(root, directory));
  return name === null ? {} : { workspace: name };
}
