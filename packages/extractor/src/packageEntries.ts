/** The files a package.json points to, which say what a package runs. */

import fs from "node:fs";
import path from "node:path";

import type { JavaScriptLeftOut } from "@suss/behavioral-ir";

export interface PackageEntry {
  /** Absolute. Nothing says that the file exists. */
  file: string;
  from: NonNullable<JavaScriptLeftOut["entry"]>;
}

/** Scripts that run the app, such as `start`, `dev:api`, `serve` and `worker`. */
const RUNS_THE_APP = /^(start|dev|serve|worker)/;

/** Every file the package.json in `folder` could mean, with the ones only `bin` lists after every other. */
export function packageEntriesOf(folder: string): PackageEntry[] {
  const manifest = manifestIn(folder);
  if (manifest === null) {
    return [];
  }

  const { main, exports, scripts, bin } = manifest;
  const filesOf = (
    written: readonly string[],
    from: PackageEntry["from"],
  ): PackageEntry[] =>
    written.flatMap((one) => {
      const file = path.resolve(folder, one);
      return [file, `${file}.js`, path.join(file, "index.js")].map(
        (candidate) => ({ file: candidate, from }),
      );
    });
  return [
    ...filesOf(
      [
        // Node loads index.js when a package has no `main`.
        ...stringsIn(main ?? "index.js"),
        ...stringsIn(exports),
        ...wordsOfScripts(scripts),
      ],
      "app",
    ),
    ...filesOf(stringsIn(bin), "bin"),
  ];
}

function manifestIn(folder: string): Record<string, unknown> | null {
  try {
    const manifest: unknown = JSON.parse(
      fs.readFileSync(path.join(folder, "package.json"), "utf8"),
    );
    return typeof manifest === "object"
      ? (manifest as Record<string, unknown> | null)
      : null;
  } catch {
    return null;
  }
}

/** `bin` and `exports` are a path or nested objects of them. */
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap(stringsIn)
    : [];
}

function wordsOfScripts(scripts: unknown): string[] {
  if (typeof scripts !== "object" || scripts === null) {
    return [];
  }
  return Object.entries(scripts)
    .filter(([name]) => RUNS_THE_APP.test(name))
    .flatMap(([, command]) => String(command).split(/[\s"']+/))
    .filter((word) => word !== "");
}
