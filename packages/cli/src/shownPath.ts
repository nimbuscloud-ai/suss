import path from "node:path";

/** A path as a reader in the working directory would type it, or absolute when the file is outside it. */
export function shownPath(file: string): string {
  const relative = path.relative(process.cwd(), file);
  return relative !== "" && !relative.startsWith("..") ? relative : file;
}
