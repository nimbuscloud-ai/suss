#!/usr/bin/env node
/**
 * generateGoStandardLibrary.ts: write the Go adapter's table of every
 * exported type in the Go standard library, with each type's exported
 * methods, how many parameters each takes and the release each came in.
 * It reads the `api` folder of a Go release, whose go1*.txt files list
 * the whole exported API one feature per line, and whose except.txt
 * lists the lines later releases took back. Their method sets already
 * include methods promoted from embedded fields. Go need not be
 * installed: copy every go1*.txt file and except.txt from the release
 * tag's `api` folder into one directory, then
 *
 *   npx tsx scripts/generateGoStandardLibrary.ts <that directory> go1.27.5
 *   npx biome format --write packages/adapter/go/src/standardLibraryTypes.ts
 */

import fs from "node:fs";
import path from "node:path";

const OUTPUT = path.resolve(
  import.meta.dirname,
  "../packages/adapter/go/src/standardLibraryTypes.ts",
);

/** A line of a go1*.txt file, after `pkg <path>, `. */
interface ApiLine {
  readonly pkg: string;
  readonly feature: string;
  /** The Go 1 minor release whose file lists it. */
  readonly release: number;
  /** True when except.txt takes it back. */
  readonly withdrawn: boolean;
}

type Feature =
  | { readonly kind: "type"; readonly name: string; readonly rest: string }
  | {
      readonly kind: "method";
      readonly name: string;
      readonly method: string;
      readonly count: number;
    };

interface MethodLine {
  readonly count: number;
  readonly release: number;
  readonly withdrawn: boolean;
}

interface TypeEntry {
  readonly pkg: string;
  readonly name: string;
  release: number;
  current: boolean;
  alias: { readonly target: string; readonly release: number } | null;
  readonly methods: Map<string, MethodLine[]>;
}

interface Method {
  readonly count: number;
  readonly release: number;
}

const LINE = /^pkg ([^ ,]+)(?: \([^)]*\))?, (.*)$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*/;
const OPENERS = "([{";
const CLOSERS = ")]}";

const HEADER = [
  "Every exported type in the Go standard library of RELEASE, by import",
  "path and type name, written by generateGoStandardLibrary.ts from the",
  "release's api files. Regenerate it for a newer release rather than",
  "editing it.",
  "",
  "Each value lists the methods of the type and its pointer, promoted ones",
  "included, with how many parameters each takes: `Lock(0)`. `@1.21`",
  "first says the type came in Go 1.21, and after a method that the method",
  "came later than the type.",
];

function main(): void {
  const [dir, release] = process.argv.slice(2);
  if (dir === undefined || release === undefined) {
    process.stderr.write(
      "usage: generateGoStandardLibrary.ts <api directory> <release tag>\n",
    );
    process.exit(1);
  }

  const lines = readApiLines(dir);
  const types = typesOf(lines);
  const packages = [
    ...new Set(lines.filter((line) => !line.withdrawn).map((line) => line.pkg)),
  ].sort();
  fs.writeFileSync(OUTPUT, render(release, packages, types));
  process.stdout.write(
    `${packages.length} packages, ${types.size} types written to ${OUTPUT}\n`,
  );
}

/** Every line of the go1*.txt files, with the proposal number at the end of a line taken off. */
function readApiLines(dir: string): ApiLine[] {
  const withdrawn = new Set(
    fileLines(path.join(dir, "except.txt")).map(withoutProposal),
  );
  const lines: ApiLine[] = [];
  for (const file of fs.readdirSync(dir)) {
    const release = /^go1(?:\.(\d+))?\.txt$/.exec(file);
    if (release === null) {
      continue;
    }

    for (const text of fileLines(path.join(dir, file)).map(withoutProposal)) {
      const parts = LINE.exec(text);
      if (parts?.[1] !== undefined && parts[2] !== undefined) {
        lines.push({
          pkg: parts[1],
          feature: parts[2],
          release: Number(release[1] ?? 0),
          withdrawn: withdrawn.has(text),
        });
      }
    }
  }
  return lines;
}

function fileLines(file: string): string[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("pkg "));
}

function withoutProposal(line: string): string {
  return line.replace(/ #\d+$/, "");
}

/**
 * Every type the lines declare, by import path and name. A type is
 * current while some line that mentions it is not withdrawn. A line for
 * one platform counts for all of them.
 */
function typesOf(lines: readonly ApiLine[]): Map<string, TypeEntry> {
  const types = new Map<string, TypeEntry>();
  for (const line of lines) {
    const feature = featureOf(line.feature);
    if (feature === null) {
      continue;
    }

    const key = `${line.pkg}.${feature.name}`;
    const entry = types.get(key) ?? {
      pkg: line.pkg,
      name: feature.name,
      release: Number.POSITIVE_INFINITY,
      current: false,
      alias: null,
      methods: new Map(),
    };
    types.set(key, entry);
    entry.current ||= !line.withdrawn;
    entry.release = Math.min(entry.release, line.release);
    if (feature.kind === "type") {
      if (feature.rest.startsWith("= ") && !line.withdrawn) {
        entry.alias = { target: feature.rest.slice(2), release: line.release };
      }
      continue;
    }

    const methodLines = entry.methods.get(feature.method) ?? [];
    methodLines.push({
      count: feature.count,
      release: line.release,
      withdrawn: line.withdrawn,
    });
    entry.methods.set(feature.method, methodLines);
  }

  for (const [key, entry] of types) {
    if (!entry.current) {
      types.delete(key);
    }
  }
  return types;
}

/**
 * A method, an interface's method, or another line about a type, such as
 * its declaration or a field. Null for any other line. An interface with
 * an unexported method has no declaration line, only its methods.
 */
function featureOf(feature: string): Feature | null {
  if (feature.startsWith("method (")) {
    const close = closing(feature, "method ".length);
    const receiver = feature
      .slice("method (".length, close)
      .replace(/^\*/, "")
      .replace(/\[.*$/, "");
    const method = methodOf(feature.slice(close + 2));
    return method === null
      ? null
      : { kind: "method", name: receiver, ...method };
  }

  if (!feature.startsWith("type ")) {
    return null;
  }

  const name = IDENTIFIER.exec(feature.slice("type ".length))?.[0];
  if (name === undefined) {
    return null;
  }

  const afterName = "type ".length + name.length;
  const restAt =
    feature[afterName] === "["
      ? closing(feature, afterName) + 2
      : afterName + 1;
  const rest = feature.slice(restAt);
  const method = rest.startsWith("interface, ")
    ? methodOf(rest.slice("interface, ".length))
    : null;
  return method === null
    ? { kind: "type", name, rest }
    : { kind: "method", name, ...method };
}

/** The name and parameter count of `Name(params) results`. */
function methodOf(text: string): { method: string; count: number } | null {
  const method = IDENTIFIER.exec(text)?.[0];
  if (method === undefined || text[method.length] !== "(") {
    return null;
  }
  return { method, count: parameterCount(text, method.length) };
}

/** The parameters in the list that opens at `open`, counted by the commas outside any brackets. */
function parameterCount(text: string, open: number): number {
  const inside = text.slice(open + 1, closing(text, open)).trim();
  if (inside === "") {
    return 0;
  }

  let depth = 0;
  let count = 1;
  for (const char of inside) {
    depth += Number(OPENERS.includes(char)) - Number(CLOSERS.includes(char));
    count += Number(char === "," && depth === 0);
  }
  return count;
}

/** The index of the bracket that closes the one at `open`. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index] ?? "";
    depth += Number(OPENERS.includes(char)) - Number(CLOSERS.includes(char));
    if (depth === 0) {
      return index;
    }
  }
  throw new Error(`no closing bracket in ${text}`);
}

/**
 * The methods a type has now, each with the earliest release that lists
 * it. An alias has its target's methods, from the release the alias came
 * in, and keeps the earlier release of a method the type had before it
 * became an alias.
 */
function methodsOf(
  types: ReadonlyMap<string, TypeEntry>,
  entry: TypeEntry,
  seen: ReadonlySet<string> = new Set(),
): Map<string, Method> {
  const methods = new Map<string, Method>();
  for (const [name, lines] of entry.methods) {
    const current = lines.filter((line) => !line.withdrawn);
    const counts = new Set(current.map((line) => line.count));
    if (counts.size > 1) {
      process.stderr.write(
        `${entry.pkg}.${entry.name}.${name} is listed with ${[...counts].join(" and ")} parameters\n`,
      );
    }

    const [latest] = current.slice(-1);
    if (latest !== undefined) {
      methods.set(name, { count: latest.count, release: earliest(lines) });
    }
  }

  const target =
    entry.alias === null ? null : aliasTarget(types, entry, entry.alias.target);
  if (target === null || entry.alias === null || seen.has(target.pkg)) {
    return methods;
  }

  const since = entry.alias.release;
  for (const [name, method] of methodsOf(
    types,
    target,
    new Set([...seen, entry.pkg]),
  )) {
    const own = entry.methods.get(name) ?? [];
    methods.set(name, {
      count: methods.get(name)?.count ?? method.count,
      release: Math.min(Math.max(since, method.release), earliest(own)),
    });
  }
  return methods;
}

function earliest(lines: readonly MethodLine[]): number {
  return Math.min(...lines.map((line) => line.release));
}

/**
 * The type an alias stands for. Its target is written with the package
 * name, so it is found by the one other package with that name, and left
 * unknown when there is none or more than one.
 */
function aliasTarget(
  types: ReadonlyMap<string, TypeEntry>,
  entry: TypeEntry,
  written: string,
): TypeEntry | null {
  const bare = written.replace(/\[.*$/, "");
  const dot = bare.lastIndexOf(".");
  if (dot < 0) {
    return types.get(`${entry.pkg}.${bare}`) ?? null;
  }

  const name = bare.slice(0, dot);
  const packages = new Set(
    [...types.values()]
      .map((one) => one.pkg)
      .filter((pkg) => pkg !== entry.pkg && packageNameOf(pkg) === name),
  );
  const [only] = packages;
  return packages.size === 1
    ? (types.get(`${only}.${bare.slice(dot + 1)}`) ?? null)
    : null;
}

/** The name a package's files declare, which is its last path element unless that is a major version. */
function packageNameOf(pkg: string): string {
  const parts = pkg.split("/");
  const last = parts.at(-1) ?? pkg;
  return /^v\d+$/.test(last) && parts.length > 1
    ? (parts.at(-2) ?? last)
    : last;
}

function render(
  release: string,
  packages: readonly string[],
  types: ReadonlyMap<string, TypeEntry>,
): string {
  const rows = [...types.keys()].sort().map((key) => {
    const entry = types.get(key) as TypeEntry;
    const methods = [...methodsOf(types, entry)]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(
        ([name, method]) =>
          `${name}(${method.count})${since(method.release, entry.release)}`,
      );
    const listed = [since(entry.release, 0), ...methods].filter(Boolean);
    return `  ${JSON.stringify(key)}: ${JSON.stringify(listed.join(" "))},`;
  });
  const header = HEADER.map((line) =>
    ` * ${line.replace("RELEASE", release)}`.trimEnd(),
  );
  return [
    "/**",
    ...header,
    " */",
    "",
    `export const STANDARD_LIBRARY_RELEASE = ${JSON.stringify(release)};`,
    "",
    "export const STANDARD_LIBRARY_PACKAGES: readonly string[] = [",
    ...packages.map((pkg) => `  ${JSON.stringify(pkg)},`),
    "];",
    "",
    "export const STANDARD_LIBRARY_TYPES: Readonly<Record<string, string>> = {",
    ...rows,
    "};",
    "",
    "/** Each type declared as another name for a type, `type FileInfo = fs.FileInfo`, with that type. */",
    "export const STANDARD_LIBRARY_ALIASES: Readonly<Record<string, string>> = {",
    ...aliasRows(types),
    "};",
    "",
  ].join("\n");
}

/**
 * One row for each alias, by the type it names. That type is written the
 * way the api file has it when no package exports it.
 */
function aliasRows(types: ReadonlyMap<string, TypeEntry>): string[] {
  return [...types].sort(byKey).flatMap(([key, entry]) => {
    if (entry.alias === null) {
      return [];
    }
    const written = entry.alias.target;
    const target = aliasTarget(types, entry, written);
    const named = target === null ? written : `${target.pkg}.${target.name}`;
    return [`  ${JSON.stringify(key)}: ${JSON.stringify(named)},`];
  });
}

function byKey([a]: [string, unknown], [b]: [string, unknown]): number {
  return a < b ? -1 : 1;
}

function since(release: number, before: number): string {
  return release > before ? `@1.${release}` : "";
}

main();
