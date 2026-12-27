/**
 * The calls Ruby code lists a folder with and takes a file's name apart
 * with, before it loads the file:
 *
 *     Dir[Rails.root.join("config/routes/*.rb")].sort.each do |file|
 *       next if File.basename(file).start_with?("_")
 *       load file
 *     end
 *
 * They run on texts that are known in full. A `Pathname` reads as the text
 * of its path. The rows that every value is read with leave these calls
 * out, since a file's name only matters where something loads the file.
 */

import fs from "node:fs";
import path from "node:path";

import {
  type CallInput,
  constant,
  hole,
  itemsOf,
  literalOf,
  onCall,
  onList,
  onText,
  plus,
  type Row,
  returnedForEach,
  STRINGS_ONLY,
  sameValue,
  sequence,
  text,
  textAt,
  textsOf,
  type Value,
  withText,
} from "@suss/values";

import { rubyTruthiness } from "./truthiness.js";

import type { UnreadFunction } from "@suss/extractor";
import type { FolderFiles } from "@suss/recognize/ops";

/** What the listing calls need to know about the project. */
export interface FolderSetting {
  readonly files: FolderFiles;
  /** The folder the program starts in, where a relative path begins. */
  readonly startsIn: string;
  /** What a call such as `Rails.root` returns, by how the source writes it. */
  readonly folders: Readonly<Record<string, string>>;
  /** The folder where a method finds the file it runs by the file's name, such as Rails' `draw(:admin)`, by the method. */
  readonly runsByName?: ReadonlyMap<string, string>;
  /** Gets each file with a loop that suss throws an error on. The loop stays unread, and the rest of the file is read as always. */
  noteUnread(file: UnreadFunction): void;
}

/** The list methods that take a block, which the lowering passes as the last argument. */
export const TAKES_BLOCK: ReadonlySet<string> = new Set([
  "map",
  "collect",
  "select",
  "filter",
  "reject",
  "flat_map",
]);

const unread = hole("value");

/** A file's text, which `instance_eval(File.read(file))` runs. No path has this character in it. */
const READ_FROM = "\u0000read:";

/** The file whose text a value is, or null for any other value. */
export function fileRead(value: Value): string | null {
  const written = literalOf(value);
  return written?.startsWith(READ_FROM) === true
    ? written.slice(READ_FROM.length)
    : null;
}

/** Every text among the arguments, with the ones in a list, which `Dir.glob([a, b])` and `File.join(parts)` take. */
function textsIn(args: readonly Value[]): string[] | null {
  return textsOf(args.flatMap((one) => itemsOf(one) ?? [one]));
}

/** `Pathname#join` and `File.expand_path` start over at an absolute path. */
function below(folder: string, parts: readonly string[]): string {
  return parts.reduce(
    (at, part) =>
      path.isAbsolute(part) ? path.normalize(part) : path.join(at, part),
    folder,
  );
}

function withoutEnding(name: string, ending: string | null): string {
  if (ending === null) {
    return name;
  }

  const cut = ending === ".*" ? path.extname(name) : ending;
  return cut !== "" && cut !== name && name.endsWith(cut)
    ? name.slice(0, -cut.length)
    : name;
}

function isKind(kind: "isFile" | "isDirectory") {
  return (at: string): boolean =>
    fs.statSync(at, { throwIfNoEntry: false })?.[kind]() === true;
}

const isFile = isKind("isFile");
const isDirectory = isKind("isDirectory");

/** What a path says about itself, which `File` takes as an argument and a `Pathname` is asked. */
function pathRows(startsIn: string): Row[] {
  const onDisk = (written: string): string => path.resolve(startsIn, written);
  const asked: Readonly<
    Record<string, (at: string, input: Pick<CallInput, "args">) => Value | null>
  > = {
    basename: (at, { args }) =>
      args.length > 0 && textAt(args, 0) === null
        ? null
        : text(withoutEnding(path.basename(at), textAt(args, 0))),
    dirname: (at) => text(path.dirname(at)),
    extname: (at) => text(path.extname(at)),
    read: (at) => text(`${READ_FROM}${onDisk(at)}`),
    "file?": (at) => constant(isFile(onDisk(at))),
    "directory?": (at) => constant(isDirectory(onDisk(at))),
    "exist?": (at) => constant(fs.existsSync(onDisk(at))),
    expand_path: (at, { args }) => {
      const from = args.length === 0 ? startsIn : textAt(args, 0);
      return from === null ? null : text(path.resolve(startsIn, from, at));
    },
  };
  return Object.entries(asked).flatMap(([name, apply]) => [
    onText(name, apply),
    onCall("File", name, (args) => {
      const at = textAt(args, 0);
      return at === null ? null : apply(at, { args: args.slice(1) });
    }),
  ]);
}

/** `Dir.children`, `Dir.entries` and a `Pathname`'s own, by the names in the folder or by their whole paths. */
function listingRows({ files, startsIn, folders }: FolderSetting): Row[] {
  const entriesIn = (folder: string): string[] | null =>
    files
      .directlyIn(path.resolve(startsIn, folder))
      ?.map((entry) => path.basename(entry.path)) ?? null;
  const names = (folder: string | null, first: readonly string[] = []) => {
    const found = folder === null ? null : entriesIn(folder);
    return found === null ? null : sequence([...first, ...found].map(text));
  };
  // A relative pattern gives relative paths, which start where it does.
  const globbed = (args: readonly Value[], from: string): Value | null => {
    const patterns = textsIn(args);
    const found = patterns === null ? null : files.matching(patterns, from);
    if (patterns === null || found === null) {
      return null;
    }

    const isRelative = patterns.every((one) => !path.isAbsolute(one));
    return sequence(
      found.map((file) => text(isRelative ? path.relative(from, file) : file)),
    );
  };

  return [
    onCall("Dir", "glob", (args, { named }) => {
      const base = named?.get("base");
      const from = base === undefined ? startsIn : literalOf(base);
      return from === null
        ? null
        : globbed(args.slice(0, 1), path.resolve(startsIn, from));
    }),
    onCall("Dir", "[]", (args) => globbed(args, startsIn)),
    onCall("Dir", "children", (args) => names(textAt(args, 0))),
    onCall("Dir", "each_child", (args) => names(textAt(args, 0))),
    onCall("Dir", "entries", (args) => names(textAt(args, 0), [".", ".."])),
    onCall("Dir", "foreach", (args) => names(textAt(args, 0), [".", ".."])),
    onCall("Pathname", "glob", (args) => globbed(args, startsIn)),
    onText("glob", (folder, { args }) => {
      const pattern = textAt(args, 0);
      const found =
        pattern === null
          ? null
          : files.matching([path.join(folder, pattern)], startsIn);
      return found === null ? null : sequence(found.map(text));
    }),
    ...["children", "each_child"].map((method) =>
      onText(method, (folder) => {
        const found = entriesIn(folder);
        return found === null
          ? null
          : sequence(found.map((name) => text(path.join(folder, name))));
      }),
    ),
    ...Object.entries(folders).map(([written, folder]) => {
      const at = written.lastIndexOf(".");
      return onCall(written.slice(0, at), written.slice(at + 1), () =>
        text(folder),
      );
    }),
  ];
}

const pathnameRows: Row[] = [
  onCall("File", "join", (args) => {
    const parts = textsIn(args);
    return parts === null
      ? null
      : text(parts.join("/").replace(/\/{2,}/g, "/"));
  }),
  onCall("Kernel", "Pathname", (args) => args[0] ?? null),
  onCall("Pathname", "new", (args) => args[0] ?? null, true),
  onText("join", (folder, { args }) => {
    const parts = textsOf(args);
    return parts === null ? null : text(below(folder, parts));
  }),
  onText("parent", (at) => text(path.dirname(at))),
  onText("to_path", (at) => text(at)),
];

/** Whether a test is true for one of the arguments, as `start_with?("_", ".")` asks. */
function trueForAny(
  args: readonly Value[],
  test: (one: string) => boolean,
): Value | null {
  const texts = textsOf(args);
  return texts === null ? null : constant(texts.some(test));
}

/** The first match only, or every one. A pattern isn't a text, so it leaves the result unread. */
function replaced(method: string, all: boolean): Row {
  return onText(method, (receiver, { args }) => {
    const texts = textsOf(args);
    const [from, to] = texts ?? [];
    if (from === undefined || to === undefined) {
      return null;
    }
    return text(
      all
        ? receiver.replaceAll(from, () => to)
        : receiver.replace(from, () => to),
    );
  });
}

const textRows: Row[] = [
  // A symbol reads as its text, as it does in every other value.
  ...["to_sym", "to_s"].map((method) => onText(method, (at) => text(at))),
  onText("end_with?", (receiver, { args }) =>
    trueForAny(args, (one) => receiver.endsWith(one)),
  ),
  onText("start_with?", (receiver, { args }) =>
    trueForAny(args, (one) => receiver.startsWith(one)),
  ),
  withText("include?", (receiver, other) => receiver.includes(other)),
  withText("delete_prefix", (receiver, other) =>
    receiver.startsWith(other) ? receiver.slice(other.length) : receiver,
  ),
  ...["delete_suffix", "chomp"].map((method) =>
    withText(method, (receiver, other) =>
      receiver.endsWith(other)
        ? receiver.slice(0, receiver.length - other.length)
        : receiver,
    ),
  ),
  replaced("sub", false),
  replaced("gsub", true),
  onText("split", (receiver, { args }) => {
    const by = textAt(args, 0);
    if (by === null || by === "" || args.length > 1) {
      return null;
    }

    const parts = receiver.split(by);
    // Ruby leaves out the empty parts at the end.
    while (parts.at(-1) === "") {
      parts.pop();
    }
    return sequence(parts.map(text));
  }),
];

/** Whether two lists have the same value in them, by position in the first. */
function isAmong(items: readonly Value[], one: Value): boolean {
  return items.some((item) => sameValue(item, one));
}

/** `select` keeps the items its block is true for, and `reject` the others. */
function picked(method: string, keeps: boolean): Row {
  return onList(method, (items, input) => {
    const tests = returnedForEach(items, input)?.map(rubyTruthiness);
    return tests === undefined || tests.includes(null)
      ? null
      : sequence(items.filter((_, at) => tests[at] === keeps));
  });
}

function made(method: string): Row {
  return onList(method, (items, input) => {
    const results = returnedForEach(items, input);
    return results === null ? null : sequence(results);
  });
}

const listRows: Row[] = [
  onList("sort", (items) => {
    const texts = textsOf(items);
    return texts === null ? null : sequence(texts.sort().map(text));
  }),
  onList("reverse", (items) => sequence([...items].reverse())),
  ...["uniq", "to_a", "compact"].map((method) =>
    onList(method, (items) => sequence(items)),
  ),
  onList("first", (items, { args }) =>
    args.length > 0 ? null : (items[0] ?? null),
  ),
  onList("last", (items, { args }) =>
    args.length > 0 ? null : (items.at(-1) ?? null),
  ),
  onList("include?", (items, { args }) => {
    const [one] = args;
    return one === undefined ||
      literalOf(one) === null ||
      textsOf(items) === null
      ? null
      : constant(isAmong(items, one));
  }),
  picked("select", true),
  picked("filter", true),
  picked("reject", false),
  made("map"),
  made("collect"),
  onList("flat_map", (items, input) => {
    const lists = returnedForEach(items, input)?.map((one) =>
      itemsOf(input.contentOf(one)),
    );
    return lists === undefined || lists.includes(null)
      ? null
      : sequence(lists.flatMap((one) => one ?? []));
  }),
];

/**
 * `Rails.root + "config/routes"`, which puts a slash between the two. A
 * `Pathname` reads as text, so a folder's whole path counts as one here.
 */
function pathAdded(folder: string | null, name: string | null): string | null {
  return folder !== null &&
    name !== null &&
    path.isAbsolute(folder) &&
    !path.isAbsolute(name) &&
    isDirectory(folder)
    ? below(folder, [name])
    : null;
}

/** The items of the list on each side of an operator, or null when suss doesn't know both lists in full. */
function bothLists(
  [a, b]: readonly [Value, Value],
  contentOf: CallInput["contentOf"],
): {
  readonly left: readonly Value[];
  readonly right: readonly Value[];
} | null {
  const left = itemsOf(contentOf(a));
  const right = itemsOf(contentOf(b));
  return left === null || right === null ? null : { left, right };
}

/** `Dir[a] + Dir[b]` and `Dir[a] - [b]`, and the same `+` on two texts or on a path. */
const operatorRows: Row[] = [
  {
    kind: "operator",
    operator: "+",
    arity: 2,
    apply: ([a = unread, b = unread], contentOf) => {
      const lists = bothLists([a, b], contentOf);
      if (lists !== null) {
        return sequence([...lists.left, ...lists.right]);
      }

      const added = pathAdded(literalOf(a), literalOf(b));
      return added === null ? plus(a, b, STRINGS_ONLY) : text(added);
    },
  },
  {
    kind: "operator",
    operator: "-",
    arity: 2,
    apply: ([a = unread, b = unread], contentOf) => {
      const lists = bothLists([a, b], contentOf);
      return lists === null || textsOf(lists.right) === null
        ? unread
        : sequence(lists.left.filter((one) => !isAmong(lists.right, one)));
    },
  },
];

export function folderRows(setting: FolderSetting): readonly Row[] {
  return [
    ...pathRows(setting.startsIn),
    ...listingRows(setting),
    ...pathnameRows,
    ...textRows,
    ...listRows,
    ...operatorRows,
  ];
}
