/**
 * Which imports get one of Node's own modules although a package with the
 * same name is installed.
 *
 * Packages such as `events` and `buffer` bring one of those modules to the
 * browser, and TypeScript resolves the import to the package when it is
 * installed. Node loads its own module all the same, and the checker takes
 * the types of that one.
 *
 * Node gives a new module only a name with the prefix, so an import of
 * `sqlite` or `test` means the package. So does `punycode/`, with a slash.
 */

import { isBuiltin } from "node:module";

/** Whether an import that TypeScript resolved to an installed package gets Node's own module when it runs. */
export function nodeLoadsItsOwn(specifier: string, resolved: string): boolean {
  return isBuiltin(specifier) && resolved.includes("/node_modules/");
}
