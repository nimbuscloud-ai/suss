/**
 * Lets the projects in a process share the parsed files of TypeScript's
 * default libraries and of the @types packages.
 *
 * A project needs about a hundred of these before the compiler can give the
 * type of anything, and parsing them again is most of the work of reading a
 * small project. Two projects get the same file when its path, its text and
 * the compiler settings that change how it's parsed are the same.
 *
 * No project may change a file it shares. The README in this folder says
 * why the compiler doesn't.
 */

import { ts } from "ts-morph";

import type { Project } from "ts-morph";

const LIBRARY_FILE =
  /\/node_modules\/(?:typescript\/lib\/lib\.[^/]*|(?:@types|undici-types)\/.+)\.d\.[cm]?ts$/;

/** A set of parsed libraries takes tens of megabytes, so only the sets used last are kept. */
const SETTINGS_KEPT = 4;

const parsedWith = new Map<string, Map<string, ts.SourceFile>>();
const settings = ts.createDocumentRegistry();
const sharing = new WeakSet<Project>();
let parses = 0;

/** Call before anything asks for a type, since that loads the libraries. */
export function shareLibraryFiles(project: Project): void {
  if (sharing.has(project)) {
    return;
  }
  sharing.add(project);

  const registry = (project as unknown as ParsesFiles)._context.compilerFactory
    .documentRegistry;
  const parse = registry.createOrUpdateSourceFile.bind(registry);
  const acquire = registry.acquireDocument.bind(registry);
  const shared = new Map<string, ts.SourceFile>();

  registry.createOrUpdateSourceFile = (fileName, options, snapshot, kind) => {
    if (!LIBRARY_FILE.test(fileName)) {
      return parse(fileName, options, snapshot, kind);
    }

    const parsed = filesParsedWith(options);
    const known = parsed.get(fileName);
    const file =
      known?.text === snapshot.getText(0, snapshot.getLength())
        ? known
        : withOwnVersion(parse(fileName, options, snapshot, kind));
    parsed.set(fileName, file);
    shared.set(fileName, file);
    return file;
  };

  // The language service asks for each file again by its version, and the
  // project's own registry has never seen a file another project parsed.
  registry.acquireDocument = (fileName, options, snapshot, version, kind) => {
    const file = shared.get(fileName);
    return file !== undefined && registry.getSourceFileVersion(file) === version
      ? file
      : acquire(fileName, options, snapshot, version, kind);
  };
}

function filesParsedWith(
  options: ts.CompilerOptions,
): Map<string, ts.SourceFile> {
  const key = settings.getKeyForCompilationSettings(options);
  const files = parsedWith.get(key) ?? new Map<string, ts.SourceFile>();
  // Setting the key again moves it to the end, so the first is the oldest.
  parsedWith.delete(key);
  parsedWith.set(key, files);
  const [oldest] = parsedWith.keys();
  if (parsedWith.size > SETTINGS_KEPT && oldest !== undefined) {
    parsedWith.delete(oldest);
  }
  return files;
}

/**
 * The compiler reads a file again when its version changes. ts-morph counts
 * versions from zero in each project, so two texts of one shared file would
 * get the same number.
 */
function withOwnVersion(file: ts.SourceFile): ts.SourceFile {
  parses += 1;
  (file as unknown as { version: string }).version = `library ${parses}`;
  return file;
}

/** The part of a ts-morph project that every file it parses goes through. */
interface ParsesFiles {
  _context: {
    compilerFactory: {
      documentRegistry: {
        createOrUpdateSourceFile(
          fileName: string,
          options: ts.CompilerOptions,
          snapshot: ts.IScriptSnapshot,
          kind: ts.ScriptKind | undefined,
        ): ts.SourceFile;
        acquireDocument(
          fileName: string,
          options: ts.CompilerOptions,
          snapshot: ts.IScriptSnapshot,
          version: string,
          kind: ts.ScriptKind | undefined,
        ): ts.SourceFile;
        getSourceFileVersion(file: ts.SourceFile): string;
      };
    };
  };
}
