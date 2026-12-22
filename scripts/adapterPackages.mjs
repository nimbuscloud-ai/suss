/**
 * adapterPackages.mjs: the language adapters, taken from the folders
 * under packages/adapter, for the checks that scan each one. A new
 * adapter is scanned without anyone adding it to a list.
 */

import fs from "node:fs";
import path from "node:path";

const ADAPTERS_DIR = "packages/adapter";

/** One entry per adapter folder that has a package.json, in name order. */
export function readAdapters(root) {
  return fs
    .readdirSync(path.join(root, ADAPTERS_DIR), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .flatMap((name) => {
      const src = `${ADAPTERS_DIR}/${name}/src`;
      const manifest = path.join(root, ADAPTERS_DIR, name, "package.json");
      if (!fs.existsSync(manifest)) {
        return [];
      }

      const { dependencies = {} } = JSON.parse(
        fs.readFileSync(manifest, "utf8"),
      );
      return [{ name, src, usesTsMorph: "ts-morph" in dependencies }];
    });
}
