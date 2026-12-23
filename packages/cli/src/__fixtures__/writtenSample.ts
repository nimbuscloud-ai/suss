/**
 * Puts a pack's sample code in a directory of its own, for the tests that
 * run every pack over real files.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { PackSample } from "./packSamples.js";

/** Writes out a sample's files, with each library they import under `node_modules`. */
export function writeSample(
  root: string,
  { files = {}, library = {} }: PackSample,
): void {
  const packages = Object.entries(library).flatMap(([module, text]) => [
    [
      `node_modules/${module}/package.json`,
      JSON.stringify({ name: module, types: "index.d.ts" }),
    ],
    [`node_modules/${module}/index.d.ts`, text],
  ]);
  for (const [file, text] of [...packages, ...Object.entries(files)]) {
    const full = path.join(root, file as string);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text as string);
  }
}

/** The `-f` spec for a pack with its sample's options, a `root` among them read from the sample's directory. */
export function specOf(pack: string, sample: PackSample, root: string): string {
  if (sample.options === undefined) {
    return pack;
  }
  const options = Object.fromEntries(
    Object.entries(sample.options).map(([key, value]) => [
      key,
      key === "root" ? path.join(root, String(value)) : value,
    ]),
  );
  return `${pack}=${JSON.stringify(options)}`;
}

/** Runs `read` with an empty directory, and removes the directory after it. */
export async function inTemporaryDirectory<T>(
  read: (root: string) => Promise<T>,
): Promise<T> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-pack-sample-")),
  );
  try {
    return await read(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
