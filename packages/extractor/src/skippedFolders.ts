/**
 * The folders a search for a project's own files leaves out: dependencies,
 * build output and other languages' environments. `suss init` skips the same
 * ones, so a file it never saw as source isn't read by a run either. A
 * Python virtualenv can contain thousands of JavaScript files that belong to
 * its packages.
 */
export const SKIP_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".git",
  ".turbo",
  ".next",
  ".suss",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  ".tox",
  "tmp",
]);

/**
 * Whether a search leaves this entry out: one of the folders above, or
 * anything hidden, such as `.github` or an editor's settings.
 */
export function isSkippedDirectory(name: string): boolean {
  return name.startsWith(".") || SKIP_DIRECTORIES.has(name);
}
