/**
 * Reads a Gemfile.lock: the gems the Gemfile asks for, from its
 * DEPENDENCIES section, and the version bundler locked for each gem it
 * installs, from the specs of its GEM, GIT and PATH sections. A Gemfile
 * is a Ruby program and its gem list may be computed, so the lock file is
 * the place both lists can be read.
 */

import fs from "node:fs";
import path from "node:path";

/** What a Gemfile.lock says about a project's gems. */
export interface GemfileLock {
  /** The gems the Gemfile asks for. A gem bundler installs for another one isn't here. */
  readonly dependencies: readonly string[];
  /** The version bundler locked, by gem, for every gem it installs. */
  readonly versions: ReadonlyMap<string, string>;
}

/** The sections whose specs lock a gem's version. */
const SOURCE_SECTIONS = new Set(["GEM", "GIT", "PATH"]);

/** A spec line: four spaces, the gem, and its version in parentheses, `    activerecord (8.1.4)`. */
const SPEC = /^ {4}([A-Za-z0-9_.-]+) \(([^)]+)\)$/;

/** A dependency line: the gem, with any requirement or `!` after it. */
const DEPENDENCY = /^\s+([A-Za-z0-9_.-]+)/;

export function readGemfileLock(text: string): GemfileLock {
  const dependencies: string[] = [];
  const versions = new Map<string, string>();
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      section = line.trim();
      continue;
    }
    if (section === "DEPENDENCIES") {
      const gem = line.match(DEPENDENCY)?.[1];
      if (gem !== undefined) {
        dependencies.push(gem);
      }
      continue;
    }
    const spec = SOURCE_SECTIONS.has(section) ? line.match(SPEC) : null;
    if (spec?.[1] !== undefined && spec[2] !== undefined) {
      versions.set(spec[1], spec[2]);
    }
  }
  return { dependencies, versions };
}

/** The lock in a project's root, or null for a run without a root or a project without a lock. */
export function projectGemfileLock(
  root: string | undefined,
): GemfileLock | null {
  const file = root === undefined ? null : path.join(root, "Gemfile.lock");
  if (file === null || !fs.existsSync(file)) {
    return null;
  }
  return readGemfileLock(fs.readFileSync(file, "utf8"));
}

/**
 * Whether a locked version is `from` or later, comparing the major and
 * minor numbers, or null when either isn't written as numbers.
 */
export function versionReaches(locked: string, from: string): boolean | null {
  const have = majorMinorOf(locked);
  const need = majorMinorOf(from);
  if (have === null || need === null) {
    return null;
  }
  return have[0] !== need[0] ? have[0] > need[0] : have[1] >= need[1];
}

function majorMinorOf(version: string): [number, number] | null {
  const parts = version.match(/^(\d+)(?:\.(\d+))?/);
  if (parts?.[1] === undefined) {
    return null;
  }
  return [Number(parts[1]), Number(parts[2] ?? "0")];
}
