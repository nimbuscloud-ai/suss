/**
 * What Node's file, path and URL functions, the glob libraries and the ways
 * to load a module give, for code that lists a folder and loads the files in
 * it.
 *
 * The rows every other value is read with leave these out, because they read
 * the disk. `path.join` is in both, since here a `..` has to come out too.
 */

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  constant,
  constantOf,
  force,
  hole,
  itemsOf,
  joinedPath,
  literalOf,
  onCall,
  onRecord,
  type Row,
  record,
  recordField,
  recordText,
  sequence,
  text,
  textAt,
  textsOf,
  type Value,
} from "@suss/values";

import { nameRows, regexOf } from "./nameRows.js";

import type { FolderEntry } from "@suss/extractor";
import type { FolderFiles } from "@suss/recognize/ops";

/** What the program runs with while the rows read for it. */
export interface FolderSetting {
  readonly files: FolderFiles;
  /** The folder of the file that has the code. */
  readonly from: string;
  /** Where a relative path starts, taken to be the package's own folder. */
  readonly cwd: string;
  /** The name a file has where the program runs, which for `orders.ts` can be `orders.js`. */
  readonly nameAsRun: (name: string) => string;
}

/** A module a value is, before its specifier is resolved. */
export interface LoadedModule {
  readonly specifier: string;
  readonly gives: "exports" | "namespace";
}

/** Modules whose functions the rows know. */
export const FOLDER_MODULES = {
  path: "path",
  url: "node:url",
  files: "fs",
  globs: "glob",
  /** Names that need no import, `process.cwd` and `Object.entries` among them. */
  global: "global",
  /** `require` and `import()`, which the lowering gives a name of their own. */
  loads: "module loads",
} as const;

/** The operators the lowering writes for a call whose callee is a value. */
export const CALLED = "called";
export const LOADED_FROM = "loaded from";

const DIRECTORY = "\u0000directory";
const FILE_URL = "\u0000file url";
const SPECIFIER = "\u0000specifier";
const GIVES = "\u0000gives";
const CONTEXT = "\u0000context";

const unread = hole("value");

function moduleValue(specifier: string, gives: string): Value {
  return record(
    [
      [SPECIFIER, text(specifier)],
      [GIVES, text(gives)],
    ],
    true,
  );
}

/** The module a value is, or null for any other value. */
export function moduleOf(value: Value): LoadedModule | null {
  const specifier = recordText(value, SPECIFIER);
  const gives = recordText(value, GIVES);
  return specifier !== null && (gives === "exports" || gives === "namespace")
    ? { specifier, gives }
    : null;
}

function isSet(options: Value | undefined, name: string): boolean {
  const field = recordField(options, name);
  return field !== undefined && constantOf(field) === true;
}

/** A function that takes texts and gives one back. */
function onTexts(name: string, apply: (...texts: string[]) => string): Row {
  return onCall(FOLDER_MODULES.path, name, (args) => {
    const texts = textsOf(args);
    return texts === null ? null : text(apply(...texts));
  });
}

function pathRows({ cwd }: FolderSetting): Row[] {
  return [
    onCall(FOLDER_MODULES.path, "join", (args) => {
      const texts = textsOf(args);
      return texts === null ? joinedPath(args) : text(path.join(...texts));
    }),
    onTexts("resolve", (...texts) => path.resolve(cwd, ...texts)),
    onTexts("basename", (file = "", ending = "") =>
      path.basename(file, ending),
    ),
    onTexts("extname", (file = "") => path.extname(file)),
    onTexts("dirname", (file = "") => path.dirname(file)),
    onTexts("normalize", (file = "") => path.normalize(file)),
    onTexts("relative", (from = "", to = "") =>
      path.relative(path.resolve(cwd, from), path.resolve(cwd, to)),
    ),
    onCall(FOLDER_MODULES.path, "parse", (args) => {
      const file = textAt(args, 0);
      return file === null
        ? null
        : record(
            Object.entries(path.parse(file)).map(([key, part]) => [
              key,
              text(part),
            ]),
          );
    }),
  ];
}

function urlValue(url: URL): Value {
  return record([
    [FILE_URL, text(url.href)],
    ["href", text(url.href)],
    ["pathname", text(url.pathname)],
  ]);
}

/** The path or the address a value is, whether it's a text or a `URL`. */
export function addressOf(value: Value | undefined): string | null {
  return value === undefined
    ? null
    : (recordText(value, FILE_URL) ?? literalOf(value));
}

function urlFrom(address: string, base: string | undefined): Value | null {
  return URL.canParse(address, base) ? urlValue(new URL(address, base)) : null;
}

const urlRows: Row[] = [
  onCall(FOLDER_MODULES.url, "fileURLToPath", ([url]) => {
    const address = addressOf(url);
    return address?.startsWith("file:") === true
      ? text(fileURLToPath(address))
      : null;
  }),
  onCall(FOLDER_MODULES.url, "pathToFileURL", (args) => {
    const file = textAt(args, 0);
    return file === null ? null : urlValue(pathToFileURL(file));
  }),
  ...[FOLDER_MODULES.url, FOLDER_MODULES.global].map((module) =>
    onCall(
      module,
      "URL",
      ([address, base]) => {
        const written = addressOf(address);
        const from = addressOf(base);
        return written === null || (base !== undefined && from === null)
          ? null
          : urlFrom(written, from ?? undefined);
      },
      true,
    ),
  ),
];

const LISTINGS = ["readdirSync", "readdir"];
const STATS = ["statSync", "stat", "lstatSync", "lstat"];

function asPath(written: string): string {
  return written.startsWith("file:") ? fileURLToPath(written) : written;
}

function fileRows({ files, cwd, nameAsRun }: FolderSetting): Row[] {
  const onFile = (
    name: string,
    apply: (at: string, options: Value | undefined) => Value | null,
  ): Row =>
    onCall(FOLDER_MODULES.files, name, ([file, options]) => {
      const written = addressOf(file);
      return written === null
        ? null
        : apply(path.resolve(cwd, asPath(written)), options);
    });
  const listed = (at: string, options: Value | undefined): Value | null => {
    const entries = isSet(options, "recursive")
      ? files.below(at)
      : files.directlyIn(at);
    const asGiven = (entry: FolderEntry): Value =>
      isSet(options, "withFileTypes")
        ? direntOf(entry, nameAsRun)
        : text(nameAsRun(path.relative(at, entry.path)));
    return entries === null ? null : sequence(entries.map(asGiven));
  };
  const stats = (at: string): Value | null => {
    const entry = files
      .directlyIn(path.dirname(at))
      ?.find((one) => one.path === at || nameAsRun(one.path) === at);
    return entry === undefined ? null : record([directoryField(entry)]);
  };
  return [
    ...LISTINGS.map((name) => onFile(name, listed)),
    ...STATS.map((name) => onFile(name, stats)),
    onRecord("isDirectory", (value) => recordField(value, DIRECTORY) ?? null),
    onRecord("isFile", (value) => {
      const directory = recordField(value, DIRECTORY);
      return directory === undefined
        ? null
        : constant(constantOf(directory) === false);
    }),
  ];
}

function direntOf(
  entry: FolderEntry,
  nameAsRun: (name: string) => string,
): Value {
  const folder = text(path.dirname(entry.path));
  return record([
    ["name", text(nameAsRun(path.basename(entry.path)))],
    ["path", folder],
    ["parentPath", folder],
    directoryField(entry),
  ]);
}

function directoryField(entry: FolderEntry): [string, Value] {
  return [DIRECTORY, constant(entry.isDirectory)];
}

const GLOBS = [
  "default",
  "sync",
  "async",
  "glob",
  "globSync",
  "globby",
  "globbySync",
];

function globRows({ files, cwd, nameAsRun }: FolderSetting): Row[] {
  const globbed = ([pattern, options]: readonly Value[]): Value | null => {
    const patterns = patternsIn(pattern);
    const written = recordField(options, "cwd");
    const from = written === undefined ? cwd : addressOf(written);
    if (patterns === null || from === null) {
      return null;
    }

    const base = path.resolve(cwd, asPath(from));
    const found = files.matching(patterns, base);
    const absolute =
      isSet(options, "absolute") ||
      patterns.every((one) => one.startsWith("!") || path.isAbsolute(one));
    return found === null
      ? null
      : sequence(
          found.map((file) =>
            text(nameAsRun(absolute ? file : path.relative(base, file))),
          ),
        );
  };
  return [FOLDER_MODULES.globs, FOLDER_MODULES.files].flatMap((module) =>
    GLOBS.map((name) => onCall(module, name, globbed)),
  );
}

function patternsIn(value: Value | undefined): string[] | null {
  return value === undefined ? null : textsOf(itemsOf(value) ?? [value]);
}

/** `import.meta.glob`, whose keys start where the pattern does, and `require.context`. */
function bundlerRows({ files, from }: FolderSetting): Row[] {
  return [
    onCall("import.meta", "glob", ([pattern, options]) => {
      const patterns = patternsIn(pattern);
      // A pattern that starts at the project's root or an alias needs Vite's config.
      if (
        patterns?.every((one) => /^(?:!|\.\.?\/)/.test(one)) !== true ||
        recordField(options, "import") !== undefined
      ) {
        return null;
      }

      const found = files.matching(patterns, from);
      return found === null
        ? null
        : record(
            found.map((file) => [
              keyBelow(from, file),
              moduleValue(file, "namespace"),
            ]),
          );
    }),
    onCall("require", "context", ([folder, deep, wanted]) => {
      const written = folder === undefined ? null : literalOf(folder);
      if (written?.startsWith(".") !== true) {
        return null;
      }

      const at = path.resolve(from, written);
      const isDeep = deep === undefined || constantOf(deep) !== false;
      const pattern = wanted === undefined ? /^\.\/.*$/ : regexOf(wanted);
      const entries = isDeep ? files.below(at) : files.directlyIn(at);
      return pattern === null || entries === null
        ? null
        : record([
            [
              CONTEXT,
              record(
                entries
                  .filter((entry) => !entry.isDirectory)
                  .map(
                    (entry) => [keyBelow(at, entry.path), entry.path] as const,
                  )
                  .filter(([key]) => pattern.test(key))
                  .map(([key, file]) => [key, moduleValue(file, "exports")]),
              ),
            ],
          ]);
    }),
    onRecord("keys", (value) =>
      listOf(recordField(value, CONTEXT), (key) => text(key)),
    ),
    {
      kind: "operator",
      operator: LOADED_FROM,
      arity: 2,
      apply: ([context = unread, key = unread], contentOf) => {
        const loaded = recordField(contentOf(context), CONTEXT);
        const wanted = literalOf(key);
        return wanted === null
          ? unread
          : (recordField(loaded, wanted) ?? unread);
      },
    },
    {
      kind: "operator",
      operator: CALLED,
      arity: 1,
      apply: ([callee = unread], contentOf) => {
        const content = contentOf(callee);
        return moduleOf(content) === null ? unread : content;
      },
    },
  ];
}

function keyBelow(folder: string, file: string): string {
  const relative = path.relative(folder, file);
  return relative.startsWith("..") ? relative : `./${relative}`;
}

/** A list with what `make` gives for each field of an object suss read whole. */
function listOf(
  value: Value | undefined,
  make: (key: string, field: Value) => Value,
): Value | null {
  const content = value === undefined ? undefined : force(value);
  return content?.kind === "record" && !content.open
    ? sequence([...content.fields].map(([key, one]) => make(key, one.value)))
    : null;
}

const loadRows: Row[] = [
  onCall(FOLDER_MODULES.loads, "require", (args) => {
    const specifier = textAt(args, 0);
    return specifier === null ? null : moduleValue(specifier, "exports");
  }),
  onCall(FOLDER_MODULES.loads, "import", ([module]) => {
    const specifier = addressOf(module);
    return specifier === null ? null : moduleValue(specifier, "namespace");
  }),
];

function globalRows({ cwd }: FolderSetting): Row[] {
  const onGlobal = (
    name: string,
    apply: (of: Value | undefined) => Value | null,
  ): Row => onCall(FOLDER_MODULES.global, name, ([of]) => apply(of));
  return [
    onGlobal("process.cwd", () => text(cwd)),
    onGlobal("Object.keys", (of) => listOf(of, (key) => text(key))),
    onGlobal("Object.values", (of) => listOf(of, (_key, field) => field)),
    onGlobal("Object.entries", (of) =>
      listOf(of, (key, field) => sequence([text(key), field])),
    ),
    onGlobal("Promise.all", (of) => of ?? null),
    onGlobal("Array.from", (of) => of ?? null),
  ];
}

/** The rows for code in one file, which go before the ones for any other value. */
export function folderRows(setting: FolderSetting): readonly Row[] {
  return [
    ...nameRows,
    ...pathRows(setting),
    ...urlRows,
    ...fileRows(setting),
    ...globRows(setting),
    ...bundlerRows(setting),
    ...loadRows,
    ...globalRows(setting),
  ];
}
