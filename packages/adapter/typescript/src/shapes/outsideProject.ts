import type { SourceFile } from "ts-morph";

/** One answer per file: a run asks about the same library files constantly. */
const outsideProjectByFile = new WeakMap<object, boolean>();

/**
 * Whether a file belongs to something other than the code being read: the
 * default library, or a dependency. The compiler already tracks both, so
 * this asks it rather than matching paths.
 */
export function isOutsideProject(file: SourceFile): boolean {
  const key = file.compilerNode;
  const memoised = outsideProjectByFile.get(key);
  if (memoised !== undefined) {
    return memoised;
  }
  const program = file.getProject().getProgram().compilerObject;
  const outside =
    program.isSourceFileDefaultLibrary(key) ||
    file.isFromExternalLibrary() ||
    file.isInNodeModules();
  outsideProjectByFile.set(key, outside);
  return outside;
}
