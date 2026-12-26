/** The code behind a package this process loads, as a hash that a cache key can have in it. */

import { fileURLToPath } from "node:url";

import { processCodeHasher } from "@suss/extractor";

/** Empty when the specifier resolves to no file, as when a host bundles the package. */
export function packageCodeHash(specifier: string): string {
  const file = resolvePackageFile(specifier);
  return file === null ? "" : processCodeHasher.codeHash(file);
}

/**
 * `import.meta.resolve` uses the same export conditions as the import
 * did. Do not fall back to `createRequire`, which can resolve to a
 * different build than the one the run loaded and hash that instead.
 */
function resolvePackageFile(specifier: string): string | null {
  try {
    return fileURLToPath(import.meta.resolve(specifier));
  } catch {
    return null;
  }
}
