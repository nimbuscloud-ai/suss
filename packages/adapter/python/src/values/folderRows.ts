/**
 * What `os`, `os.path`, `pathlib`, `glob`, `pkgutil` and `importlib` give,
 * for code that lists a folder or a package and imports what is in it.
 *
 * The rows every other value is read with leave these out, because only code
 * that imports by a computed name needs them. The files are the ones the run
 * reads, so a file added to a folder is a change to the run by itself.
 */

import path from "node:path";

import {
  constant,
  constantOf,
  hole,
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
  type Value,
} from "@suss/values";

import { nameRows } from "./nameRows.js";

import type { FolderEntry } from "@suss/extractor";
import type { FolderFiles } from "@suss/recognize/ops";

/** What the program runs with while the rows read for it. */
export interface FolderSetting {
  readonly files: FolderFiles;
  /** The file with the code. */
  readonly own: string;
  /** Where a relative path is on disk, which depends on where the program starts. */
  readonly onDisk: (written: string) => string;
  /** The project file a dotted name imports, or null for a module of a library. */
  readonly fileOf: (dotted: string) => string | null;
  /** The dotted name a project file is imported by. */
  readonly nameOf: (file: string) => string;
}

/** The operators the lowering writes for what a module says about itself, with the module as the operand or without one for the file's own. */
export const MODULE_WORDS: ReadonlySet<string> = new Set([
  "__path__",
  "__file__",
  "__name__",
  "__package__",
]);

const PATH = "\u0000path";
const DIRECTORY = "\u0000directory";
/** In front of the file of a module, since a lowering can write a text for a name and not a record. */
const MODULE = "\u0000module:";

const unread = hole("value");

/** The text that stands for a module, whose file is null when it isn't one of the project's. */
export function moduleText(file: string | null): string {
  return MODULE + (file ?? "");
}

/** The module a value is, or null for any other value. */
export function moduleOf(value: Value): { file: string | null } | null {
  const written = literalOf(value);
  if (written?.startsWith(MODULE) !== true) {
    return null;
  }

  const file = written.slice(MODULE.length);
  return { file: file === "" ? null : file };
}

/** The path a value is, written as a text or as a `Path`. */
function pathOf(value: Value | undefined): string | null {
  return value === undefined
    ? null
    : (recordText(value, PATH) ?? literalOf(value));
}

function pathsOf(values: readonly Value[]): string[] | null {
  const paths = values.map(pathOf);
  return paths.includes(null) ? null : paths.map((one) => one ?? "");
}

/** `os.path.join` and `Path / name`, where an absolute part starts again. */
function joinedFrom(parts: readonly string[]): string {
  return parts.reduce(
    (at, part) => (path.isAbsolute(part) ? part : path.join(at, part)),
    "",
  );
}

/** A `pathlib.Path`, with the texts that code reads off one. */
function pathValue(at: string): Value {
  const { name, ext } = path.parse(at);
  return record([
    [PATH, text(at)],
    ["name", text(path.basename(at))],
    ["stem", text(name)],
    ["suffix", text(ext)],
    ["parts", sequence(at.split("/").map((one) => text(one)))],
  ]);
}

/**
 * What a `Path` has that is a path again. As fields they would make a value
 * without an end, since `/` is its own parent, so the lowering writes each
 * as an operator that works it out where code reads it.
 */
const PATHS_ABOVE: Readonly<Record<string, (at: string) => Value>> = {
  parent: (at) => pathValue(path.dirname(at)),
  parents: (at) => sequence(foldersAbove(at).map(pathValue)),
};

/** The names of the reads that the lowering writes as an operator with the object as its operand. */
export const OPERATOR_READS: ReadonlySet<string> = new Set([
  ...MODULE_WORDS,
  ...Object.keys(PATHS_ABOVE),
]);

function foldersAbove(at: string): string[] {
  const above = path.dirname(at);
  return above === at ? [] : [above, ...foldersAbove(above)];
}

/** What `os.scandir` gives for an entry. */
function scanned(entry: FolderEntry, folder: string): Value {
  const name = path.basename(entry.path);
  return record([
    ["name", text(name)],
    ["path", text(joinedFrom([folder, name]))],
    [DIRECTORY, constant(entry.isDirectory)],
  ]);
}

function osRows(setting: FolderSetting): Row[] {
  const { files, onDisk } = setting;
  const inFolder = (
    [folder]: readonly Value[],
    make: (entry: FolderEntry, folder: string) => Value,
  ): Value | null => {
    const written = folder === undefined ? "." : pathOf(folder);
    const entries = written === null ? null : files.directlyIn(onDisk(written));
    return written === null || entries === null
      ? null
      : sequence(entries.map((entry) => make(entry, written)));
  };
  return [
    onCall("os", "listdir", (args) =>
      inFolder(args, (entry) => text(path.basename(entry.path))),
    ),
    onCall("os", "scandir", (args) => inFolder(args, scanned)),
    onCall("os", "walk", ([folder]) => {
      const written = pathOf(folder);
      return written === null ? null : walked(setting, written);
    }),
    onCall("os", "getcwd", () => text(onDisk("."))),
    onCall("os", "fspath", ([file]) => textOrNull(pathOf(file))),
    onRecord("is_dir", (value) => kindOf(value, setting, true)),
    onRecord("is_file", (value) => kindOf(value, setting, false)),
  ];
}

/** Each folder below one with the names in it, as `for root, dirs, files in os.walk(top)` reads them. */
function walked(setting: FolderSetting, folder: string): Value | null {
  const entries = setting.files.directlyIn(setting.onDisk(folder));
  if (entries === null) {
    return null;
  }

  const folders: Value[] = [];
  const visit = (at: string, inside: readonly FolderEntry[]): void => {
    const names = (directories: boolean): Value =>
      sequence(
        inside
          .filter((entry) => entry.isDirectory === directories)
          .map((entry) => text(path.basename(entry.path))),
      );
    folders.push(sequence([text(at), names(true), names(false)]));
    for (const entry of inside.filter((one) => one.isDirectory)) {
      visit(
        joinedFrom([at, path.basename(entry.path)]),
        setting.files.directlyIn(entry.path) ?? [],
      );
    }
  };
  visit(folder, entries);
  return sequence(folders);
}

/** Whether an entry or a path is a folder, or a file. */
function kindOf(
  value: Value,
  setting: FolderSetting,
  wantsFolder: boolean,
): Value | null {
  const field = recordField(value, DIRECTORY);
  const known = field === undefined ? null : constantOf(field);
  if (typeof known === "boolean") {
    return constant(known === wantsFolder);
  }
  return kindAt(
    pathOf(value),
    setting,
    (entry) => entry.isDirectory === wantsFolder,
  );
}

/** What a test says about the file at a path, or null when the path isn't known. */
function kindAt(
  written: string | null,
  { files, onDisk }: FolderSetting,
  test: (entry: FolderEntry) => boolean,
): Value | null {
  if (written === null) {
    return null;
  }

  const at = onDisk(written);
  const entry = files
    .directlyIn(path.dirname(at))
    ?.find((one) => one.path === at);
  // The listing has Python files only, so a file that isn't one may be there.
  return entry === undefined && !at.endsWith(".py")
    ? null
    : constant(entry !== undefined && test(entry));
}

function textOrNull(written: string | null): Value | null {
  return written === null ? null : text(written);
}

function osPathRows(setting: FolderSetting): Row[] {
  const onPath = (name: string, apply: (at: string) => Value | null): Row =>
    onCall("os.path", name, ([file]) => {
      const at = pathOf(file);
      return at === null ? null : apply(at);
    });
  const onKind = (name: string, test: (entry: FolderEntry) => boolean): Row =>
    onPath(name, (at) => kindAt(at, setting, test));
  return [
    onCall("os.path", "join", (args) => {
      const parts = pathsOf(args);
      return parts === null ? joinedPath(args) : text(joinedFrom(parts));
    }),
    onPath("dirname", (at) => {
      const above = path.dirname(at);
      return text(above === "." && !at.startsWith(".") ? "" : above);
    }),
    onPath("basename", (at) => text(at.slice(at.lastIndexOf("/") + 1))),
    onPath("normpath", (at) => text(path.normalize(at))),
    ...["abspath", "realpath"].map((name) =>
      onPath(name, (at) => text(setting.onDisk(at))),
    ),
    onPath("splitext", (at) => {
      const ending = path.extname(at);
      return sequence([
        text(ending === "" ? at : at.slice(0, -ending.length)),
        text(ending),
      ]);
    }),
    onPath("split", (at) =>
      sequence([text(path.dirname(at)), text(path.basename(at))]),
    ),
    onCall("os.path", "relpath", (args) => {
      const [at, from = "."] = pathsOf(args) ?? [];
      return at === undefined
        ? null
        : text(path.relative(setting.onDisk(from), setting.onDisk(at)));
    }),
    onKind("isdir", (entry) => entry.isDirectory),
    onKind("isfile", (entry) => !entry.isDirectory),
    onKind("exists", () => true),
  ];
}

function isGiven(value: Value | undefined): boolean {
  return value !== undefined && constantOf(value) === true;
}

/** `glob.glob`, which without `recursive=True` reads `**` as `*`. */
function globRows(setting: FolderSetting): Row[] {
  return ["glob", "iglob"].map((name) =>
    onCall("glob", name, ([pattern], { named }) => {
      const written = pathOf(pattern);
      const root = named?.get("root_dir");
      const from = root === undefined ? "." : pathOf(root);
      if (written === null || from === null) {
        return null;
      }

      const asRead = isGiven(named?.get("recursive"))
        ? written
        : written.replaceAll("**", "*");
      const base = setting.onDisk(from);
      const found = setting.files.matching([asRead], base);
      return found === null
        ? null
        : sequence(
            found.map((one) =>
              text(path.isAbsolute(written) ? one : path.relative(base, one)),
            ),
          );
    }),
  );
}

function pathlibRows(setting: FolderSetting): Row[] {
  const { files, onDisk } = setting;
  const onPath = (
    method: string,
    apply: (at: string, args: readonly Value[]) => Value | null,
  ): Row =>
    onRecord(method, (value, { args }) => {
      const at = recordText(value, PATH);
      return at === null ? null : apply(at, args);
    });
  const globbed = (at: string, pattern: string | null): Value | null => {
    const found =
      pattern === null ? null : files.matching([pattern], onDisk(at));
    return found === null ? null : sequence(found.map(pathValue));
  };
  return [
    onCall("pathlib", "Path", (args) => {
      const parts = pathsOf(args);
      return parts === null ? null : pathValue(joinedFrom([".", ...parts]));
    }),
    onCall("pathlib.Path", "cwd", () => pathValue(onDisk("."))),
    {
      kind: "operator",
      operator: "/",
      arity: 2,
      apply: ([left = unread, right = unread], contentOf) => {
        const parts = pathsOf([contentOf(left), contentOf(right)]);
        return parts === null ? unread : pathValue(joinedFrom(parts));
      },
    },
    ...Object.entries(PATHS_ABOVE).map(
      ([operator, read]): Row => ({
        kind: "operator",
        operator,
        arity: 1,
        apply: ([object = unread], contentOf) => {
          const content = contentOf(object);
          const at = recordText(content, PATH);
          return at === null
            ? (recordField(content, operator) ?? unread)
            : read(at);
        },
      }),
    ),
    ...["resolve", "absolute"].map((method) =>
      onPath(method, (at) => pathValue(onDisk(at))),
    ),
    onPath("iterdir", (at) => {
      const entries = files.directlyIn(onDisk(at));
      return entries === null
        ? null
        : sequence(entries.map((entry) => pathValue(entry.path)));
    }),
    onPath("glob", (at, args) => globbed(at, textAt(args, 0))),
    onPath("rglob", (at, args) => {
      const pattern = textAt(args, 0);
      return globbed(at, pattern === null ? null : `**/${pattern}`);
    }),
    onPath("joinpath", (at, args) => {
      const parts = pathsOf(args);
      return parts === null ? null : pathValue(joinedFrom([at, ...parts]));
    }),
    onPath("with_suffix", (at, args) => {
      const ending = textAt(args, 0);
      return ending === null
        ? null
        : pathValue(at.slice(0, at.length - path.extname(at).length) + ending);
    }),
    onPath("relative_to", (at, [from]) => {
      const base = pathOf(from);
      return base === null
        ? null
        : pathValue(path.relative(onDisk(base), onDisk(at)));
    }),
    onPath("as_posix", (at) => text(at)),
    onPath("exists", (at) => kindAt(at, setting, () => true)),
    onCall("builtins", "str", ([value]) => textOrNull(pathOf(value))),
  ];
}

/** What `pkgutil` gives for a module, which code reads by name or takes apart. */
function moduleInfo(name: string, isPackage: boolean): Value {
  const fields = [
    ["module_finder", unread],
    ["name", text(name)],
    ["ispkg", constant(isPackage)],
  ] as const;
  return record([
    ...fields,
    ...fields.map(([, value], at) => [String(at), value] as const),
  ]);
}

function packageRows({ files, onDisk }: FolderSetting): Row[] {
  const modulesIn = (
    folder: string,
    prefix: string,
    below: boolean,
  ): Value[] => {
    const entries = files.directlyIn(folder) ?? [];
    return entries.flatMap((entry) => {
      const { name, ext } = path.parse(entry.path);
      const isPackage =
        entry.isDirectory &&
        files
          .directlyIn(entry.path)
          ?.some((one) => path.basename(one.path) === "__init__.py") === true;
      if (!isPackage && (ext !== ".py" || name === "__init__")) {
        return [];
      }

      const inside =
        isPackage && below
          ? modulesIn(entry.path, `${prefix}${name}.`, below)
          : [];
      return [moduleInfo(prefix + name, isPackage), ...inside];
    });
  };
  const listing = (name: string, below: boolean): Row =>
    onCall("pkgutil", name, (args, { named, contentOf }) => {
      const given = args[0] ?? named?.get("path");
      const prefix = args[1] ?? named?.get("prefix");
      const written = prefix === undefined ? "" : literalOf(prefix);
      const folders = given === undefined ? null : foldersIn(contentOf(given));
      return folders === null || written === null
        ? null
        : sequence(
            folders.flatMap((one) => modulesIn(onDisk(one), written, below)),
          );
    });
  return [listing("iter_modules", false), listing("walk_packages", true)];
}

function foldersIn(value: Value): string[] | null {
  const content = value.kind === "sequence" ? value.items : null;
  return content === null ? null : pathsOf(content.map((item) => item.value));
}

/** The dotted name `import_module` loads: `.orders` in the package `app.routes` is `app.routes.orders`, and each more dot goes one package up. */
function dottedName(name: string, from: string | null): string | null {
  const dots = name.length - name.replace(/^\.+/, "").length;
  if (dots === 0) {
    return name;
  }

  const above = from?.split(".") ?? [];
  return above.length < dots
    ? null
    : [...above.slice(0, above.length - dots + 1), name.slice(dots)].join(".");
}

function importRows({ onDisk, fileOf }: FolderSetting): Row[] {
  return [
    onCall("importlib", "import_module", (args, { named }) => {
      const name = textAt(args, 0);
      const from = args[1] ?? named?.get("package");
      const dotted =
        name === null
          ? null
          : dottedName(name, from === undefined ? null : literalOf(from));
      return dotted === null ? null : text(moduleText(fileOf(dotted)));
    }),
    onCall("importlib.util", "spec_from_file_location", (args, { named }) => {
      const file = pathOf(args[1] ?? named?.get("location"));
      return file === null ? null : text(moduleText(onDisk(file)));
    }),
    onCall("importlib.util", "module_from_spec", ([spec = unread]) =>
      moduleOf(spec) === null ? null : spec,
    ),
  ];
}

/** `routers.__path__` and the other names every module has, for a module of the project. */
function moduleRows({ own, nameOf }: FolderSetting): Row[] {
  const says: Readonly<Record<string, (file: string) => Value>> = {
    __path__: (file) => sequence([text(path.dirname(file))]),
    __file__: (file) => text(file),
    __name__: (file) => text(nameOf(file)),
    __package__: (file) =>
      text(
        path.basename(file) === "__init__.py"
          ? nameOf(file)
          : nameOf(file).replace(/\.?[^.]*$/, ""),
      ),
  };
  return Object.entries(says).flatMap(([operator, say]): Row[] => [
    { kind: "operator", operator, arity: 0, apply: () => say(own) },
    {
      kind: "operator",
      operator,
      arity: 1,
      apply: ([module = unread]) => {
        const file = moduleOf(module)?.file ?? null;
        return file === null ? unread : say(file);
      },
    },
  ]);
}

/** The rows for code in one file, which go before the ones for any other value. */
export function folderRows(setting: FolderSetting): readonly Row[] {
  return [
    ...nameRows,
    ...osRows(setting),
    ...osPathRows(setting),
    ...globRows(setting),
    ...pathlibRows(setting),
    ...packageRows(setting),
    ...importRows(setting),
    ...moduleRows(setting),
  ];
}
