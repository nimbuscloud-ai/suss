/**
 * Which declarations an ordinary `go build` leaves out. Wire writes
 * `InitServer` in `wire.go`, built only with the `wireinject` tag, and
 * again in `wire_gen.go`, built only without it. No build has both, so
 * suss keeps the one that is built when nobody sets a tag.
 *
 * A declaration goes only when another file has the same one. A file
 * behind an `enterprise` tag with no rival stays, since some build
 * serves its routes, and so do the variants for two platforms.
 */

import { BLANK } from "./facts/names.js";

import type { GoNode } from "./parser.js";

/** Tags the go command sets by itself, for the platform, the compiler or its own version. */
const SET_BY_GO: ReadonlySet<string> = new Set([
  ...["aix", "android", "darwin", "dragonfly", "freebsd", "hurd", "illumos"],
  ...["ios", "js", "linux", "nacl", "netbsd", "openbsd", "plan9", "solaris"],
  ...["wasip1", "windows", "zos"],
  ...["386", "amd64", "amd64p32", "arm", "arm64", "arm64be", "armbe"],
  ...["loong64", "mips", "mips64", "mips64le", "mips64p32", "mips64p32le"],
  ...["mipsle", "ppc", "ppc64", "ppc64le", "riscv", "riscv64", "s390"],
  ...["s390x", "sparc", "sparc64", "wasm"],
  ...["cgo", "gc", "gccgo", "unix"],
]);

const GO_VERSION = /^go1\.\d+$/;

/** Whether some ordinary build makes an expression true, and whether some makes it false. */
interface Outcomes {
  readonly canPass: boolean;
  readonly canFail: boolean;
}

const ALWAYS: Outcomes = { canPass: true, canFail: false };

function tagOutcomes(tag: string): Outcomes {
  const canPass = SET_BY_GO.has(tag) || GO_VERSION.test(tag);
  return { canPass, canFail: true };
}

function not({ canPass, canFail }: Outcomes): Outcomes {
  return { canPass: canFail, canFail: canPass };
}

function all(each: readonly Outcomes[]): Outcomes {
  return {
    canPass: each.every((one) => one.canPass),
    canFail: each.some((one) => one.canFail),
  };
}

function any(each: readonly Outcomes[]): Outcomes {
  return not(all(each.map(not)));
}

/** Reads `linux && (!cgo || enterprise)`. One that is written wrong leaves nothing out. */
function readExpression(text: string): Outcomes {
  const tokens = text.match(/&&|\|\||[!()]|[^\s!()&|]+/g) ?? [];
  let at = 0;
  const listOf = (operator: string, next: () => Outcomes): Outcomes[] => {
    const each = [next()];
    while (tokens[at] === operator) {
      at += 1;
      each.push(next());
    }
    return each;
  };
  const either = (): Outcomes =>
    any(listOf("||", () => all(listOf("&&", one))));
  const one = (): Outcomes => {
    const token = tokens[at] ?? "";
    at += 1;
    if (token === "!") {
      return not(one());
    }
    if (token !== "(") {
      return tagOutcomes(token);
    }
    const inner = either();
    at += 1;
    return inner;
  };
  const read = either();
  return at === tokens.length ? read : ALWAYS;
}

/** Reads `// +build linux,!cgo darwin`, where a space means or and a comma means and. */
function readOldLine(text: string): Outcomes {
  const tag = (written: string): Outcomes =>
    written.startsWith("!")
      ? not(tagOutcomes(written.slice(1)))
      : tagOutcomes(written);
  return any(
    text
      .trim()
      .split(/\s+/)
      .map((option) => all(option.split(",").map(tag))),
  );
}

/** Whether a file can be in a build that sets no tags of its own. */
export function isBuiltByDefault(root: GoNode): boolean {
  const clause = root.namedChildren.find(
    ({ type }) => type === "package_clause",
  );
  const before = root.namedChildren.filter(
    ({ type, endIndex }) =>
      type === "comment" && endIndex <= (clause?.startIndex ?? 0),
  );
  const line = before.find(({ text }) => /^\/\/go:build\s/.test(text));
  if (line !== undefined) {
    return readExpression(line.text.slice("//go:build".length)).canPass;
  }

  // Go takes the older lines for the package's own comment when no blank line comes after them.
  const isApart = before.map(({ endPosition }, index) => {
    const next = before[index + 1] ?? clause;
    return next !== undefined && endPosition.row + 1 < next.startPosition.row;
  });
  return before.slice(0, isApart.lastIndexOf(true) + 1).every(({ text }) => {
    const old = /^\/\/\s*\+build\s+(.*)$/.exec(text)?.[1];
    return old === undefined || readOldLine(old).canPass;
  });
}

/** A piece of a file that declares names, which goes only when all of them do. */
interface Declaring {
  readonly node: GoNode;
  readonly names: readonly string[];
}

function namesOf(node: GoNode): string[] {
  return node
    .childrenForFieldName("name")
    .flatMap((name) => (name?.isNamed ? [name.text] : []));
}

/** `(s *Server) routes` is a name of its own for each type. */
function methodName(node: GoNode): string {
  const receiver = node
    .childForFieldName("receiver")
    ?.descendantsOfType("type_identifier")[0];
  return `${receiver?.text ?? ""}.${namesOf(node).join("")}`;
}

/** Each part of `var (...)` or `type (...)`, or the whole of one that declares a single name. */
function eachSpec(declaration: GoNode): Declaring[] {
  const list = declaration.namedChildren.find(
    ({ type }) => type === "var_spec_list",
  );
  const specs = (list ?? declaration).namedChildren.filter(
    ({ type }) => type !== "comment",
  );
  return specs.map((spec) => ({
    node: specs.length > 1 ? spec : declaration,
    names: namesOf(spec),
  }));
}

const DECLARING: Readonly<Record<string, (node: GoNode) => Declaring[]>> = {
  function_declaration: (node) => [{ node, names: namesOf(node) }],
  method_declaration: (node) => [{ node, names: [methodName(node)] }],
  type_declaration: eachSpec,
  var_declaration: eachSpec,
  // A constant's place in its group is its `iota`, so a group goes whole or stays.
  const_declaration: (node) => [
    { node, names: node.namedChildren.flatMap(namesOf) },
  ],
};

/** A package may declare these any number of times. */
const REPEATABLE: ReadonlySet<string> = new Set(["init", BLANK]);

interface PackageFile {
  readonly path: string;
  readonly root: GoNode;
}

function declaringIn({ root }: PackageFile): Declaring[] {
  return root.namedChildren.flatMap(
    (node) => DECLARING[node.type]?.(node) ?? [],
  );
}

function namesIn(files: readonly PackageFile[]): ReadonlySet<string> {
  return new Set(
    files.flatMap((file) => declaringIn(file).flatMap(({ names }) => names)),
  );
}

function isTestFile({ path }: PackageFile): boolean {
  return path.endsWith("_test.go");
}

/**
 * The declarations to leave out of the files of one package, by file:
 * those of a file that is only built with a custom tag, when a file that
 * needs none declares the same name. `go build` has no test files, so
 * what one declares takes nothing from the package's own files.
 */
export function declarationsLeftOut<T extends PackageFile>(
  files: readonly T[],
): ReadonlyMap<T, readonly GoNode[]> {
  const tagged = files.filter(({ root }) => !isBuiltByDefault(root));
  if (tagged.length === 0) {
    return new Map();
  }
  const built = files.filter((file) => !tagged.includes(file));
  const inAll = namesIn(built);
  const inBuild = namesIn(built.filter((file) => !isTestFile(file)));
  return new Map(
    tagged.map((file) => {
      const rivals = isTestFile(file) ? inAll : inBuild;
      const isRivalled = (name: string) =>
        rivals.has(name) && !REPEATABLE.has(name);
      const nodes = declaringIn(file)
        .filter(({ names }) => names.length > 0 && names.every(isRivalled))
        .map(({ node }) => node);
      return [file, nodes];
    }),
  );
}

/** A file's source with some of it turned to spaces, so everything else keeps its line and column. */
export function withoutNodes(source: string, nodes: readonly GoNode[]): string {
  return nodes.reduce(
    (text, { startIndex, endIndex }) =>
      text.slice(0, startIndex) +
      text.slice(startIndex, endIndex).replace(/[^\r\n]/g, " ") +
      text.slice(endIndex),
    source,
  );
}
