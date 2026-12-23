/**
 * A pack as `-f` and `suss.json` write it: a name, with its config after
 * an `=` when it has one.
 *
 * On the command line the name can be a path. In `suss.json` it has to be
 * the name of a package, because that file comes with the repository, and
 * suss doesn't run code from a repository it reads.
 */

import { UsageError } from "./usageError.js";

/** The pack's name, and what the spec gives as its config after the `=`. */
export function splitSpec(spec: string): { name: string; configPath?: string } {
  const separator = spec.indexOf("=");
  if (separator === -1) {
    return { name: spec };
  }
  return {
    name: spec.slice(0, separator),
    configPath: spec.slice(separator + 1),
  };
}

/** One part of a name between slashes. It can't start with a dot, which rules out `..`. */
const PART = "\\w[\\w.-]*";

/** `express`, `@acme/suss-pack`, or a module inside a package, such as `@suss/packs/express`. */
const PACKAGE_NAME = new RegExp(`^(?:@${PART}/)?${PART}(?:/${PART})*$`);

function namesAPackage(pack: unknown): boolean {
  return typeof pack === "string" && PACKAGE_NAME.test(splitSpec(pack).name);
}

/**
 * Stops the run when an entry of `suss.json` lists a pack by anything
 * other than a package name. It looks at every entry that has packs,
 * whatever its `kind` says, since a read of an unknown kind is run as an
 * extract.
 */
export function refuseUnnamedPacks(
  file: string,
  read: readonly unknown[],
): void {
  for (const [at, entry] of read.entries()) {
    const packs = (entry as { packs?: unknown } | null)?.packs ?? [];
    const refused = [packs]
      .flat()
      .filter((pack: unknown) => !namesAPackage(pack));
    if (refused.length > 0) {
      throw new UsageError(refusal(file, at + 1, refused[0]));
    }
  }
}

function refusal(file: string, position: number, pack: unknown): string {
  return [
    `${file}: entry ${position} under "read" lists the pack ${shortened(pack)}, which isn't the name of a package.`,
    `suss loads a pack from this file only by its package name, such as "express" or "@acme/suss-pack".`,
    "Install the pack and write its package name there, or take it out of the file and pass it with -f.",
    "`suss init --write --overwrite` replaces the whole file with what init finds.",
  ].join("\n");
}

const LONGEST_SHOWN = 80;

function shortened(pack: unknown): string {
  const written = JSON.stringify(pack);
  return written.length > LONGEST_SHOWN
    ? `${written.slice(0, LONGEST_SHOWN)}...`
    : written;
}
