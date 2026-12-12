/**
 * The values a feedback link may contain, and where each one comes from.
 *
 * A link opens a public form, so everything in it has to be something a
 * stranger could read without learning anything about the code suss
 * read. Each value here is checked against a list suss keeps itself: its
 * own version, the Node major version, the OS family, one of the three
 * languages, a finding kind and severity from the IR, and a library or
 * pack name from the known list. A value that is not on its list is
 * dropped, never escaped or shortened, so a caller that hands over a
 * route, a path or a private package name gets an emptier link and
 * nothing else.
 */

import { FINDING_KINDS, RUN_FINDING_KINDS } from "@suss/behavioral-ir";

import { LANGUAGE_LABEL, LANGUAGES, languageOfFile } from "../language.js";
import { installedVersion } from "../updateNotice.js";
import { NO_KNOWN_LIBRARIES } from "./knownLibraries.js";

import type {
  FindingKind,
  FindingSeverity,
  RunFindingKind,
} from "@suss/behavioral-ir";
import type { Language } from "../language.js";
import type { KnownLibraries } from "./knownLibraries.js";

/** Where suss is running, as the link reports it. */
export interface Environment {
  /** suss's own version, from its manifest. */
  version: string | null;
  /** `process.versions.node`. */
  node: string;
  /** `process.platform`. */
  platform: string;
}

export function environmentNow(): Environment {
  return {
    version: installedVersion(),
    node: process.versions.node,
    platform: process.platform,
  };
}

/** Every field a link can fill, by the id the forms give it. */
export interface LinkFields {
  version: string | null;
  node: string | null;
  os: string;
  language: Language | null;
  library: string | null;
  "finding-kind": FindingKind | RunFindingKind | null;
  severity: FindingSeverity | null;
}

export type LinkFieldId = keyof LinkFields;

/** Each field's label, the same as in the forms. */
export const LINK_FIELD_LABEL: Record<LinkFieldId, string> = {
  version: "suss version",
  node: "Node version",
  os: "Operating system",
  language: "Language",
  library: "Library or framework",
  "finding-kind": "Finding kind",
  severity: "Severity",
};

/** What a caller knows that can lead to a link field, every value untrusted. */
export interface LinkInputs {
  language?: unknown;
  library?: unknown;
  findingKind?: unknown;
  severity?: unknown;
  /** Files the report is about. The link keeps only the language a file's suffix shows. */
  files?: readonly unknown[];
}

export function linkFieldsOf(
  inputs: LinkInputs,
  known: KnownLibraries = NO_KNOWN_LIBRARIES,
  environment: Environment = environmentNow(),
): LinkFields {
  const library = knownLibraryOf(inputs.library, known);
  return {
    version: versionOf(environment.version),
    node: nodeMajorOf(environment.node),
    os: OS_FAMILY[environment.platform] ?? "other",
    language:
      languageNamed(inputs.language) ??
      languageOfFiles(inputs.files ?? []) ??
      library?.language ??
      null,
    library: library?.name ?? null,
    "finding-kind": findingKindOf(inputs.findingKind),
    severity: severityOf(inputs.severity),
  };
}

/** The value a form field shows for a link field. */
export function shownValue(id: LinkFieldId, fields: LinkFields): string | null {
  const value = fields[id];
  if (value === null) {
    return null;
  }
  if (id === "language") {
    return LANGUAGE_LABEL[value as Language];
  }
  return value;
}

const OS_FAMILY: Record<string, string> = {
  darwin: "macOS",
  linux: "Linux",
  win32: "Windows",
};

/** Typed against the IR's severity, so a new severity fails to compile here. */
const SEVERITIES: Record<FindingSeverity, true> = {
  error: true,
  warning: true,
  info: true,
};

const FINDING_KIND_NAMES: ReadonlySet<string> = new Set<string>([
  ...FINDING_KINDS,
  ...RUN_FINDING_KINDS,
]);

function versionOf(version: string | null): string | null {
  return version !== null && /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)
    ? version
    : null;
}

function nodeMajorOf(node: string): string | null {
  return /^v?(\d+)\./.exec(node)?.[1] ?? null;
}

function languageNamed(value: unknown): Language | null {
  if (typeof value !== "string") {
    return null;
  }
  const lowered = value.toLowerCase();
  return LANGUAGES.find((language) => language === lowered) ?? null;
}

/** The one language every file is written in, or null when they differ or none says. */
function languageOfFiles(files: readonly unknown[]): Language | null {
  const languages = new Set(
    files.flatMap((file) => {
      const language = typeof file === "string" ? languageOfFile(file) : null;
      return language === null ? [] : [language];
    }),
  );
  return languages.size === 1 ? ([...languages][0] ?? null) : null;
}

function knownLibraryOf(
  value: unknown,
  known: KnownLibraries,
): { name: string; language: Language | null } | null {
  return typeof value === "string"
    ? (known.get(value.trim().toLowerCase()) ?? null)
    : null;
}

function findingKindOf(value: unknown): FindingKind | RunFindingKind | null {
  return typeof value === "string" && FINDING_KIND_NAMES.has(value)
    ? (value as FindingKind | RunFindingKind)
    : null;
}

function severityOf(value: unknown): FindingSeverity | null {
  return typeof value === "string" && Object.hasOwn(SEVERITIES, value)
    ? (value as FindingSeverity)
    : null;
}
