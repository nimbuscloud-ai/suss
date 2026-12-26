/**
 * Runs a small Go program that registers routes and says what the app it
 * builds would serve. It is an interpreter for the part of Go such
 * programs use, with gin, chi and net/http's ServeMux written from their
 * documented behavior. It reads Go text through suss's parser and shares
 * nothing else with suss.
 *
 * gin is imported as example.com/web and chi as example.com/chi, the names
 * the packs under test use. `os.Getenv(x)` may be set or not, so a program
 * is run once for every combination of the variables it reads.
 *
 * A program that wouldn't compile or that panics throws `Invalid`. One
 * that uses Go this doesn't cover throws `Unsupported`.
 */

export class Invalid extends Error {}
export class Unsupported extends Error {}
const invalid = (why: string): never => {
  throw new Invalid(why);
};
const unsupported = (what: string): never => {
  throw new Unsupported(what);
};

// biome-ignore lint/suspicious/noExplicitAny: Go's grammar says which fields a node has, so a null check on each would only hide the interpreter.
type Node = any;
// biome-ignore lint/suspicious/noExplicitAny: a Go value of any type, told apart by the classes below where it matters.
type V = any;
/** What `os.Getenv("BASE_PATH")` gives. */
export const BASE_PATH = "/deployed";

/** A gin engine, a chi mux or a ServeMux. */
export type Router = V;

/** What a request ran, in order. The last function entered is the handler. */
export interface Step {
  readonly id: string;
  readonly name: string;
}
export interface Served {
  readonly server: number;
  readonly method: string;
  readonly path: string;
  readonly steps: readonly Step[];
}

class GoFunc {
  constructor(
    readonly node: Node,
    readonly env: Env,
    readonly name: string | null,
    readonly recv: { name: string | null; value: V } | null,
  ) {}
  get file(): string {
    return this.env.file.path;
  }
}
/** Whether a method does nothing but hand the request to a field's handler. suss reads through one, so it isn't a step. */
function onlyForwards({ node }: GoFunc): boolean {
  const body = field(node, "body")?.text ?? "";
  return (
    node.type === "method_declaration" &&
    field(node, "name").text === "ServeHTTP" &&
    /^\{\s*\w+\.\w+\.ServeHTTP\(\w+, \w+\)\s*\}$/.test(body)
  );
}
class Named {
  constructor(
    readonly type: TypeRef | "http.HandlerFunc",
    readonly inner: V,
  ) {}
}
/** A value whose static type is http.Handler, which can't be used where an http.HandlerFunc is wanted. */
class Iface {
  constructor(readonly inner: V) {}
}
class StructV {
  constructor(
    readonly type: TypeRef | string | null,
    readonly fields: Map<string, V>,
  ) {}
}
class SliceV {
  type: TypeRef | null = null;
  constructor(readonly items: V[]) {}
}
class MapV {
  constructor(readonly items: Map<V, V>) {}
}
class Native {
  constructor(
    readonly name: string,
    readonly call: (args: V[], at: Node) => V,
  ) {}
}
class TypeRef {
  constructor(
    readonly pkg: Pkg,
    readonly name: string,
    readonly spec: Node,
    readonly env: Env,
  ) {}
}
class LibType {
  constructor(readonly name: string) {}
}
class PkgRef {
  constructor(readonly path: string) {}
}
class LibHandler {
  constructor(
    readonly name: string,
    readonly inner: V | null,
    readonly serve: (req: Req, w: V) => void,
  ) {}
}
class ResponseW {}
class ReqV {
  constructor(readonly req: Req) {}
}
class Halt extends Error {}
class Return {
  constructor(readonly value: V) {}
}
class Loop {
  constructor(readonly how: "break" | "continue") {}
}

interface Req {
  method: string;
  path: string;
  chi: string | null;
}
interface File {
  path: string;
  root: Node;
  pkg: Pkg;
  imports: Map<string, string>;
}
interface Pkg {
  dir: string;
  name: string;
  files: File[];
  funcs: Map<string, { node: Node; file: File }>;
  methods: Map<string, Map<string, { node: Node; file: File }>>;
  types: Map<string, { spec: Node; file: File }>;
  vars: Map<
    string,
    { spec: Node; at: number; file: File; state: 0 | 1 | 2; value: V }
  >;
  inits: { node: Node; file: File }[];
}

class Env {
  /** Each name's value, with the type it was declared with when the interpreter keeps it. */
  readonly names = new Map<string, { v: V; type?: Node }>();
  defers: (() => void)[] | null = null;
  constructor(
    readonly file: File,
    readonly outer: Env | null,
  ) {}
  find(name: string): { v: V; type?: Node } | undefined {
    return this.names.get(name) ?? this.outer?.find(name);
  }
  declare(name: string, v: V): void {
    if (name !== "_") {
      this.names.set(name, { v });
    }
  }
}

const field = (node: Node, name: string): Node | null =>
  node.childForFieldName(name);
const lineOf = (node: Node): number => node.startPosition.row + 1;
const unquote = (text: string): string =>
  text.startsWith("`") ? text.slice(1, -1) : JSON.parse(text);
const namesOf = (node: Node): Node[] =>
  node.childrenForFieldName("name").filter((n: Node) => n.isNamed);

/* net/http's ServeMux, with Go 1.22's patterns and their conflict rules. */

interface MuxPattern {
  method: string | null;
  host: string;
  segs: string[];
  text: string;
}
function muxPattern(text: string): MuxPattern {
  const space = /^([A-Z]+)[ \t]+(.*)$/.exec(text);
  const method = space?.[1] ?? null;
  const rest = space?.[2] ?? text;
  const slash = rest.indexOf("/");
  if (slash < 0) {
    invalid(`mux pattern ${text} has no /`);
  }
  const segs = rest.slice(slash + 1).split("/");
  if (segs[segs.length - 1] === "") {
    segs[segs.length - 1] = "{...}";
  }
  return { method, host: rest.slice(0, slash), segs, text };
}
const isRest = (s: string): boolean => /^\{.*\.\.\.\}$/.test(s);
const isOne = (s: string): boolean => /^\{[^$.]+\}$/.test(s);
/** How the requests one pattern's path takes sit against another's. */
function relate(
  a: string[],
  b: string[],
): "same" | "narrower" | "wider" | "apart" | "crossed" {
  let narrower = false;
  let wider = false;
  for (let i = 0; ; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === undefined && y === undefined) {
      break;
    }
    if (x !== undefined && isRest(x)) {
      if (y !== undefined && isRest(y)) {
        break;
      }
      if (y === undefined) {
        return "apart";
      }
      wider = true;
      break;
    }
    if (y !== undefined && isRest(y)) {
      if (x === undefined) {
        return "apart";
      }
      narrower = true;
      break;
    }
    if (x === undefined || y === undefined) {
      return "apart";
    }
    if (x === "{$}" || y === "{$}") {
      if (x !== y) {
        return "apart";
      }
      continue;
    }
    if (isOne(x) && isOne(y)) {
      continue;
    }
    if (isOne(x)) {
      wider = true;
      continue;
    }
    if (isOne(y)) {
      narrower = true;
      continue;
    }
    if (x !== y) {
      return "apart";
    }
  }
  return narrower && wider
    ? "crossed"
    : narrower
      ? "narrower"
      : wider
        ? "wider"
        : "same";
}
class ServeMux {
  readonly entries: { pattern: MuxPattern; handler: V }[] = [];
  handle(text: string, handler: V): void {
    const pattern = muxPattern(text);
    if (pattern.segs.slice(0, -1).includes("{$}")) {
      invalid(`mux pattern ${text} has {$} before its end`);
    }

    for (const { pattern: other } of this.entries) {
      if (other.host !== pattern.host) {
        continue;
      }
      const how = relate(pattern.segs, other.segs);
      if (how === "apart") {
        continue;
      }
      const [m, n] = [pattern.method, other.method];
      if (m !== null && n !== null && m !== n) {
        continue;
      }
      const methods = m === n ? "same" : m === null ? "wider" : "narrower";
      const clash =
        how === "crossed" ||
        (how === "same" && methods === "same") ||
        (how !== "same" && methods !== "same" && how !== methods);
      if (clash) {
        invalid(`mux pattern ${text} conflicts with ${other.text}`);
      }
    }
    this.entries.push({ pattern, handler });
  }
  match(req: Req): { pattern: MuxPattern; handler: V } | null {
    const segs = req.path.slice(1).split("/");
    const takes = ({ pattern: p }: { pattern: MuxPattern }): boolean => {
      if (p.method !== null && p.method !== req.method) {
        return false;
      }
      for (let i = 0; ; i += 1) {
        const s = p.segs[i];
        if (s !== undefined && isRest(s)) {
          return i < segs.length;
        }
        if (s === "{$}") {
          return i === segs.length - 1 && segs[i] === "";
        }
        if (s === undefined) {
          return i === segs.length;
        }
        if (
          segs[i] === undefined ||
          (isOne(s) ? segs[i] === "" : s !== segs[i])
        ) {
          return false;
        }
      }
    };
    const found = this.entries.filter(takes);
    return (
      found.find((one) =>
        found.every((other) => {
          if (one === other) {
            return true;
          }
          const how = relate(one.pattern.segs, other.pattern.segs);
          return (
            how === "narrower" ||
            (how === "same" && one.pattern.method !== null)
          );
        }),
      ) ?? null
    );
  }
}

/* gin. */

/** Segments of a gin or chi path. Of two that both match, a literal wins over a parameter, and that over the rest of the path. */
type Seg = { kind: 0 | 1 | 2; text: string };
const ginSegs = (path: string): Seg[] =>
  path
    .split("/")
    .slice(1)
    .map((s) => ({
      kind: s.startsWith("*") ? 2 : s.startsWith(":") ? 1 : 0,
      text: s,
    }));
const chiSegs = (path: string): Seg[] =>
  path
    .split("/")
    .slice(1)
    .map((s) => ({
      kind: s.endsWith("*") ? 2 : s.startsWith("{") ? 1 : 0,
      text: s,
    }));
function segsTake(segs: readonly Seg[], path: string): boolean {
  const parts = path.split("/").slice(1);
  for (let i = 0; ; i += 1) {
    const s = segs[i];
    if (s === undefined) {
      return parts[i] === undefined;
    }
    if (s.kind === 2) {
      return parts[i]?.startsWith(s.text.replace(/\*.*$/, ""));
    }
    if (
      parts[i] === undefined ||
      (s.kind === 1 ? parts[i] === "" : s.text !== parts[i])
    ) {
      return false;
    }
  }
}
const closest = <T extends { segs: readonly Seg[] }>(
  found: readonly T[],
): T | null => {
  const order = (a: T, b: T): number => {
    for (let i = 0; i < Math.max(a.segs.length, b.segs.length); i += 1) {
      const d = (a.segs[i]?.kind ?? -1) - (b.segs[i]?.kind ?? -1);
      if (d !== 0) {
        return d;
      }
    }
    return 0;
  };
  return [...found].sort(order)[0] ?? null;
};
/** path.Join for elements with no `.` or `..`, which is all a program writes. */
function pathJoin(parts: readonly string[]): string {
  const joined = parts
    .filter((part) => part !== "")
    .join("/")
    .replace(/\/+/g, "/");
  return joined.length > 1 ? joined.replace(/\/$/, "") : joined;
}
/** path.Join, then the trailing slash gin keeps. */
function ginJoin(base: string, rel: string): string {
  if (rel === "") {
    return base;
  }
  const joined = `/${`${base}/${rel}`
    .split("/")
    .filter((s) => s !== "" && s !== ".")
    .join("/")}`;
  return rel.endsWith("/") && !joined.endsWith("/") ? `${joined}/` : joined;
}
class GinGroup {
  constructor(
    readonly engine: GinEngine,
    readonly base: string,
    public handlers: readonly V[],
  ) {}
}
class GinEngine {
  readonly routes: {
    method: string;
    path: string;
    segs: Seg[];
    handlers: V[];
  }[] = [];
  readonly root: GinGroup = new GinGroup(this, "/", []);
  noRoute: V[] = [];
}
/** What gin's Use and GET return: IRoutes, which can register but has no Group. */
class GinRoutes {
  constructor(readonly on: GinGroup) {}
}
/** gin's context. A handler that doesn't call Next still lets the ones after it run. */
class Ctx {
  at = -1;
  constructor(
    readonly handlers: readonly V[],
    readonly run: (handler: V, ctx: Ctx) => void,
  ) {}
  next(): void {
    this.at += 1;
    while (this.at < this.handlers.length) {
      this.run(this.handlers[this.at], this);
      this.at += 1;
    }
  }
}

/* chi. An inline mux, which With and Group make, registers on its parent's tree. */

interface ChiEntry {
  method: string;
  pattern: string;
  segs: Seg[];
  run: (req: Req, w: V) => void;
  mount: boolean;
}
class ChiMux {
  mws: V[] = [];
  locked = false;
  inline = false;
  notFound: V = null;
  constructor(public tree: ChiEntry[] = []) {}
}

/* Reading a program. */

const LIBS: Record<string, string> = {
  "net/http": "http",
  "example.com/web": "web",
  "example.com/chi": "chi",
  "example.com/chi/middleware": "middleware",
  os: "os",
  log: "log",
  fmt: "fmt",
  strings: "strings",
  testing: "testing",
  time: "time",
  "example.com/prom": "prom",
};
const BUILTIN = new Set([
  "nil",
  "true",
  "false",
  "append",
  "len",
  "make",
  "panic",
  "new",
  "string",
  "int",
  "bool",
  "error",
  "any",
  "byte",
  "_",
  "iota",
  "print",
  "println",
  "copy",
  "delete",
]);
const FUNCTIONS = [
  "function_declaration",
  "method_declaration",
  "func_literal",
];

export function parseProgram(
  files: Record<string, string>,
  parse: (text: string) => { readonly rootNode: Node },
): Map<string, Pkg> {
  const pkgs = new Map<string, Pkg>();
  for (const [path, text] of Object.entries(files).sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    if (!path.endsWith(".go")) {
      continue;
    }
    const root = parse(text).rootNode;
    if (root.hasError) {
      invalid(`${path} doesn't parse`);
    }
    const dir = `${path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""}${path.endsWith("_test.go") ? "#test" : ""}`;
    let pkg = pkgs.get(dir);
    if (pkg === undefined) {
      pkg = {
        dir,
        name: "",
        files: [],
        funcs: new Map(),
        methods: new Map(),
        types: new Map(),
        vars: new Map(),
        inits: [],
      };
      pkgs.set(dir, pkg);
    }
    const file: File = { path, root, pkg, imports: new Map() };
    pkg.files.push(file);
    for (const top of root.namedChildren) {
      declareTop(top, file, pkg);
    }
  }
  for (const pkg of pkgs.values()) {
    for (const file of pkg.files) {
      lint(file, pkgs);
    }
  }
  return pkgs;
}
function declareTop(top: Node, file: File, pkg: Pkg): void {
  if (top.type === "package_clause") {
    pkg.name = top.namedChildren[0].text;
  }
  if (top.type === "import_declaration") {
    for (const spec of top.descendantsOfType("import_spec")) {
      const from = unquote(field(spec, "path").text);
      file.imports.set(
        field(spec, "name")?.text ?? LIBS[from] ?? from.replace(/^.*\//, ""),
        from,
      );
    }
  }
  if (top.type === "function_declaration") {
    const name = field(top, "name").text;
    if (name === "init") {
      pkg.inits.push({ node: top, file });
    } else if (pkg.funcs.has(name)) {
      invalid(`${name} declared twice`);
    } else {
      pkg.funcs.set(name, { node: top, file });
    }
  }
  if (top.type === "method_declaration") {
    const type = field(top, "receiver").descendantsOfType("type_identifier")[0]
      .text;
    const own = pkg.methods.get(type) ?? new Map();
    if (own.has(field(top, "name").text)) {
      invalid("method declared twice");
    }
    pkg.methods.set(
      type,
      own.set(field(top, "name").text, { node: top, file }),
    );
  }
  if (top.type === "type_declaration") {
    for (const spec of top.namedChildren) {
      if (spec.type !== "comment") {
        pkg.types.set(field(spec, "name").text, { spec, file });
      }
    }
  }
  if (top.type === "var_declaration" || top.type === "const_declaration") {
    for (const spec of top.descendantsOfType(["var_spec", "const_spec"])) {
      if (isLocal(spec)) {
        continue;
      }
      namesOf(spec).forEach((n: Node, at: number) =>
        pkg.vars.set(n.text, { spec, at, file, state: 0, value: null }),
      );
    }
  }
}
function isLocal(node: Node): boolean {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (FUNCTIONS.includes(at.type)) {
      return true;
    }
  }
  return false;
}
/** The compile errors a shrunk program is likely to have: a name nothing declares, a local nothing reads, and a missing return. */
function lint(file: File, pkgs: Map<string, Pkg>): void {
  const prod = pkgs.get(file.pkg.dir.replace("#test", ""));
  const isTop = (name: string): boolean =>
    [file.pkg, prod].some(
      (p) =>
        p !== undefined &&
        (p.funcs.has(name) || p.vars.has(name) || p.types.has(name)),
    );
  for (const top of file.root.namedChildren) {
    if (top.type === "import_declaration" || top.type === "package_clause") {
      continue;
    }
    const declared = new Set<string>();
    const params = new Set<string>();
    const read = new Set<string>();
    const lhs = new Set<number>();
    const declares = (n: Node): void => {
      if (n.type === "identifier") {
        declared.add(n.text);
        lhs.add(n.id);
      }
    };
    for (const d of top.descendantsOfType([
      "parameter_declaration",
      "variadic_parameter_declaration",
    ])) {
      for (const n of namesOf(d)) {
        params.add(n.text);
      }
    }
    for (const d of top.descendantsOfType([
      "short_var_declaration",
      "range_clause",
    ])) {
      (field(d, "left")?.namedChildren ?? []).forEach(declares);
    }
    if (top.type !== "var_declaration" && top.type !== "const_declaration") {
      for (const d of top.descendantsOfType(["var_spec", "const_spec"])) {
        namesOf(d).forEach(declares);
      }
    }
    for (const d of top.descendantsOfType("assignment_statement")) {
      for (const n of field(d, "left").namedChildren) {
        if (n.type === "identifier" && field(d, "operator")?.text === "=") {
          lhs.add(n.id);
        }
      }
    }
    for (const n of top.descendantsOfType("identifier")) {
      if (
        n.fieldName === "name" &&
        [
          "function_declaration",
          "parameter_declaration",
          "variadic_parameter_declaration",
          "var_spec",
          "const_spec",
        ].includes(n.parent.type)
      ) {
        continue;
      }
      const isKey =
        n.parent.type === "literal_element" && n.parent.fieldName === "key";
      if (isKey) {
        continue;
      }
      if (!lhs.has(n.id)) {
        read.add(n.text);
      }
      if (
        !declared.has(n.text) &&
        !params.has(n.text) &&
        !isTop(n.text) &&
        !BUILTIN.has(n.text) &&
        !file.imports.has(n.text)
      ) {
        invalid(`undefined: ${n.text}`);
      }
    }
    for (const n of top.descendantsOfType("type_identifier")) {
      const isLocalName = declared.has(n.text) || params.has(n.text);
      if (isLocalName) {
        read.add(n.text);
      }
      if (
        n.parent.type !== "qualified_type" &&
        !isLocalName &&
        !isTop(n.text) &&
        !BUILTIN.has(n.text)
      ) {
        invalid(`undefined type: ${n.text}`);
      }
    }
    for (const name of declared) {
      if (name !== "_" && !read.has(name)) {
        invalid(`${name} declared and not used`);
      }
    }
    for (const fn of [top, ...top.descendantsOfType("func_literal")]) {
      const body =
        FUNCTIONS.includes(fn.type) && field(fn, "result") !== null
          ? field(fn, "body")
          : null;
      if (body !== null && !endsInReturn(statements(body))) {
        invalid("missing return");
      }
    }
  }
}
const endsInReturn = (all: Node[]): boolean => {
  const last = all[all.length - 1];
  if (last === undefined) {
    return false;
  }
  if (last.type === "return_statement") {
    return true;
  }
  if (last.type === "expression_statement") {
    return last.text.startsWith("panic(");
  }
  if (last.type !== "if_statement") {
    return false;
  }
  const other = field(last, "alternative");
  return (
    other !== null &&
    endsInReturn(statements(field(last, "consequence"))) &&
    endsInReturn(other.type === "block" ? statements(other) : [other])
  );
};
const isIndexed = (node: Node): boolean =>
  node.type === "type_conversion_expression" &&
  field(node, "type").type === "generic_type";
function statements(block: Node): Node[] {
  return block.namedChildren
    .flatMap((one: Node) =>
      one.type === "statement_list" ? one.namedChildren : [one],
    )
    .filter((one: Node) => one.type !== "comment");
}

/* Running it. */

export class Program {
  readonly envs = new Set<string>();
  private defaultMux = new ServeMux();
  private readonly listening: V[] = [];
  /** The routers the program builds, and those a request came to, so one nothing serves can be told apart. */
  readonly built: V[] = [this.defaultMux];
  readonly reached = new Set<V>();
  /** Each call the program made while it set itself up, as `file:line`. */
  readonly ran = new Set<string>();
  /** The methods that only handed a request on, as `file:line`. */
  readonly forwarded = new Set<string>();
  private steps: Step[] = [];
  private dispatched: { router: V; base: string }[] = [];
  private orig = "";
  private depth = 0;
  private budget = 400_000;
  constructor(
    readonly pkgs: Map<string, Pkg>,
    readonly set: ReadonlySet<string>,
    private readonly directory: string,
  ) {}

  /** What each server serves. One with a nil handler reads http.DefaultServeMux for every request, so it serves whatever is there last. */
  get servers(): V[] {
    return this.listening.map((handler) => handler ?? this.defaultMux);
  }

  /** Runs the program from its package variables to the end of main. */
  run(): this {
    const main = this.pkgs.get(this.directory);
    if (main === undefined || !main.funcs.has("main")) {
      return invalid("no main");
    }
    const done = new Set<Pkg>();
    const start = (pkg: Pkg): void => {
      if (done.has(pkg)) {
        return;
      }
      done.add(pkg);
      for (const file of pkg.files) {
        for (const from of file.imports.values()) {
          const other = this.projectPkg(from);
          if (other !== undefined) {
            start(other);
          }
        }
      }
      for (const name of pkg.vars.keys()) {
        this.packageVar(pkg, name);
      }
      for (const { node, file } of pkg.inits) {
        this.callNode(node, new Env(file, null), [], null);
      }
    };
    try {
      start(main);
      this.call(this.packageMember(main, "main"), [], null);
    } catch (e) {
      if (!(e instanceof Halt)) {
        throw e;
      }
    }
    return this;
  }
  private projectPkg(from: string): Pkg | undefined {
    if (from === "example.com/app") {
      return this.pkgs.get("");
    }
    return from.startsWith("example.com/app/")
      ? this.pkgs.get(from.slice("example.com/app/".length))
      : undefined;
  }
  private packageVar(pkg: Pkg, name: string): V {
    const one = pkg.vars.get(name) ?? invalid(`undefined: ${name}`);
    if (one.state === 2) {
      return one.value;
    }
    if (one.state === 1) {
      return invalid(`initialization cycle at ${name}`);
    }
    one.state = 1;
    const env = new Env(one.file, null);
    const type = field(one.spec, "type");
    const values = field(one.spec, "value")?.namedChildren ?? null;
    let value: V = null;
    if (values !== null) {
      value =
        values.length === 1 && namesOf(one.spec).length > 1
          ? this.eval(values[0], env)[one.at]
          : this.eval(values[one.at], env);
    } else if (type !== null) {
      value = this.zero(type, env);
    }
    if (type !== null) {
      value = this.coerce(value, type, env);
    }
    one.value = value;
    one.state = 2;
    return value;
  }
  private packageMember(pkg: Pkg, name: string): V {
    const fn = pkg.funcs.get(name);
    if (fn !== undefined) {
      return new GoFunc(fn.node, new Env(fn.file, null), name, null);
    }
    if (pkg.vars.has(name)) {
      return this.packageVar(pkg, name);
    }
    const type = pkg.types.get(name);
    if (type !== undefined) {
      return new TypeRef(pkg, name, type.spec, new Env(type.file, null));
    }
    return invalid(`undefined: ${name}`);
  }

  /* Types, as far as a value has to be converted to one or refused by it. */

  private zero(type: Node, env: Env): V {
    if (type.type === "type_identifier") {
      const basic: Record<string, V> = { string: "", int: 0, bool: false };
      if (type.text in basic) {
        return basic[type.text];
      }
      const ref = BUILTIN.has(type.text)
        ? null
        : this.packageMember(env.file.pkg, type.text);
      return ref instanceof TypeRef &&
        field(ref.spec, "type").type === "struct_type"
        ? this.emptyStruct(ref)
        : null;
    }
    if (type.type === "slice_type") {
      return new SliceV([]);
    }
    if (type.text === "http.Server") {
      return new StructV("http.Server", new Map());
    }
    if (type.text === "http.ServeMux") {
      return new ServeMux();
    }
    return null;
  }
  private emptyStruct(ref: TypeRef): StructV {
    const made = new StructV(ref, new Map());
    for (const f of this.fieldsOf(field(ref.spec, "type"))) {
      made.fields.set(f.name, this.zero(f.type, ref.env));
    }
    return made;
  }
  private fieldsOf(
    struct: Node,
  ): { name: string; type: Node; embedded: boolean }[] {
    return struct.descendantsOfType("field_declaration").flatMap((d: Node) => {
      const type = field(d, "type");
      const names = namesOf(d);
      if (names.length > 0) {
        return names.map((n: Node) => ({
          name: n.text,
          type,
          embedded: false,
        }));
      }
      return [
        {
          name: type.text.replace(/^\*/, "").replace(/^.*\./, ""),
          type,
          embedded: true,
        },
      ];
    });
  }
  private coerce(v: V, type: Node, env: Env): V {
    if (v === null || v === undefined) {
      return null;
    }
    if (type.type === "parenthesized_type") {
      return this.coerce(v, type.namedChildren[0], env);
    }
    if (type.type === "function_type") {
      const inner = v instanceof Named ? v.inner : v;
      if (!(inner instanceof GoFunc || inner instanceof Native)) {
        invalid(`not a function: ${type.text}`);
      }
      if (
        inner instanceof GoFunc &&
        this.paramsOf(inner.node).length !== this.paramsOf(type).length
      ) {
        invalid("wrong function type");
      }
      return inner;
    }
    if (type.type === "slice_type") {
      return v instanceof SliceV ? v : invalid(`not a slice: ${type.text}`);
    }
    if (type.type === "type_identifier") {
      if (!BUILTIN.has(type.text)) {
        return this.coerceNamed(v, this.packageMember(env.file.pkg, type.text));
      }
      return type.text === "string" && typeof v !== "string"
        ? invalid("not a string")
        : v;
    }
    const to = type.type === "pointer_type" ? type.namedChildren[0] : type;
    if (to.type === "qualified_type") {
      const [alias, name] = to.text.split(".") as [string, string];
      const from =
        env.file.imports.get(alias) ?? invalid(`undefined: ${alias}`);
      const pkg = this.projectPkg(from);
      if (pkg !== undefined) {
        return this.coerceNamed(v, this.packageMember(pkg, name));
      }
      return this.coerceLib(
        v,
        `${to === type ? "" : "*"}${LIBS[from]}.${name}`,
      );
    }
    if (to !== type && !(v instanceof StructV)) {
      invalid("not a pointer to a struct");
    }
    return v;
  }
  private coerceNamed(v: V, ref: TypeRef): V {
    if (!(ref instanceof TypeRef)) {
      return invalid("not a type");
    }
    const under = field(ref.spec, "type");
    if (ref.spec.type === "type_alias") {
      return this.coerce(v, under, ref.env);
    }
    if (under.type === "function_type") {
      const inner = v instanceof Named ? v.inner : v;
      this.coerce(inner, under, ref.env);
      return ref.pkg.methods.has(ref.name) ? new Named(ref, inner) : inner;
    }
    if (under.type === "slice_type" && v instanceof SliceV) {
      const made = new SliceV(v.items);
      made.type = ref;
      return made;
    }
    if (under.type === "struct_type" && !(v instanceof StructV)) {
      invalid(`not a ${ref.name}`);
    }
    if (under.type === "interface_type" && under.text.includes("ServeHTTP")) {
      return this.coerceLib(v, "http.Handler");
    }
    return v;
  }
  private coerceLib(v: V, name: string): V {
    const want = (ok: boolean): V => (ok ? v : invalid(`not a ${name}`));
    switch (name) {
      case "http.HandlerFunc": {
        if (v instanceof Named) {
          return want(v.type === "http.HandlerFunc");
        }
        if (v instanceof Native) {
          return new Named("http.HandlerFunc", v);
        }
        const ok =
          v instanceof GoFunc &&
          this.paramsOf(v.node).length === 2 &&
          field(v.node, "result") === null;
        return ok
          ? new Named("http.HandlerFunc", v)
          : invalid("not a HandlerFunc");
      }
      case "http.Handler":
        return v instanceof Iface
          ? v
          : this.isHandler(v)
            ? new Iface(v)
            : invalid("not a Handler");
      case "web.HandlerFunc":
        return want(this.isGinHandler(v));
      case "web.HandlersChain":
        return want(v instanceof SliceV);
      case "*web.Engine":
        return want(v instanceof GinEngine);
      case "*web.RouterGroup":
        return want(v instanceof GinGroup);
      case "web.IRouter":
        return want(v instanceof GinGroup || v instanceof GinEngine);
      case "web.IRoutes":
        return v instanceof GinRoutes
          ? v
          : new GinRoutes(
              v instanceof GinEngine ? v.root : want(v instanceof GinGroup),
            );
      case "chi.Router":
      case "*chi.Mux":
        return want(v instanceof ChiMux);
      case "*http.ServeMux":
        return want(v instanceof ServeMux);
      default:
        return v;
    }
  }
  private isGinHandler(v: V): boolean {
    return (
      v instanceof Native ||
      (v instanceof GoFunc &&
        this.paramsOf(v.node).length === 1 &&
        field(v.node, "result") === null)
    );
  }
  private isHandler(v: V): boolean {
    if (v instanceof Named) {
      return (
        v.type === "http.HandlerFunc" ||
        this.methodOf(v.type, "ServeHTTP") !== null
      );
    }
    return (
      this.isServed(v) ||
      (v instanceof StructV && this.memberOrNull(v, "ServeHTTP") !== null)
    );
  }

  /* Fields and methods. */

  private methodOf(
    ref: TypeRef,
    name: string,
  ): { node: Node; file: File } | null {
    return ref.pkg.methods.get(ref.name)?.get(name) ?? null;
  }
  private bound(ref: TypeRef, m: { node: Node; file: File }, value: V): GoFunc {
    const recv = field(m.node, "receiver").descendantsOfType(
      "parameter_declaration",
    )[0];
    return new GoFunc(
      m.node,
      new Env(m.file, null),
      `${ref.name}.${field(m.node, "name").text}`,
      { name: field(recv, "name")?.text ?? null, value },
    );
  }
  private memberOrNull(v: V, name: string): V {
    if (v instanceof StructV && v.fields.has(name)) {
      return v.fields.get(name);
    }
    if (v instanceof StructV || v instanceof Named || v instanceof SliceV) {
      const m = v.type instanceof TypeRef ? this.methodOf(v.type, name) : null;
      if (m !== null) {
        return this.bound(v.type as TypeRef, m, v);
      }
    }
    if (v instanceof StructV && v.type instanceof TypeRef) {
      for (const f of this.fieldsOf(field(v.type.spec, "type"))) {
        const found = f.embedded
          ? this.memberOrNull(v.fields.get(f.name), name)
          : null;
        if (found !== null) {
          return found;
        }
      }
    }
    return this.libMethod(v, name);
  }
  private member(v: V, name: string, at: Node): V {
    if (v === null || v === undefined) {
      return invalid(`nil dereference at ${at.text}`);
    }
    const found = this.memberOrNull(v, name);
    if (found === null && !(v instanceof StructV && v.fields.has(name))) {
      return invalid(`${at.text} undefined`);
    }
    return found;
  }
  private native(name: string, call: (args: V[], at: Node) => V): Native {
    return new Native(name, call);
  }
  private libMethod(v: V, name: string): V {
    if (v instanceof Iface) {
      return name === "ServeHTTP" ? this.memberOrNull(v.inner, name) : null;
    }
    if (name === "ServeHTTP" && this.isServed(v)) {
      return this.native("ServeHTTP", ([w, r]) => {
        this.serve(v, r instanceof ReqV ? r.req : invalid("not a request"), w);
        return null;
      });
    }
    if (
      v instanceof GinEngine ||
      v instanceof GinGroup ||
      v instanceof GinRoutes
    ) {
      return this.ginMethod(v, name);
    }
    if (v instanceof ChiMux) {
      return this.chiMethod(v, name);
    }
    if (v instanceof ServeMux && name === "Handle") {
      return this.native(name, ([p, h]) => {
        v.handle(this.str(p), this.coerceLib(h, "http.Handler"));
        return null;
      });
    }
    if (v instanceof ServeMux && name === "HandleFunc") {
      return this.native(name, ([p, h]) => {
        v.handle(this.str(p), this.coerceLib(h, "http.HandlerFunc"));
        return null;
      });
    }
    if (v instanceof StructV && v.type === "http.Server") {
      if (/^(ListenAndServe|ListenAndServeTLS|Serve)$/.test(name)) {
        return this.native(name, () =>
          this.listen(v.fields.get("Handler") ?? null),
        );
      }
      if (/^(Shutdown|Close)$/.test(name)) {
        return this.native(name, () => null);
      }
    }
    if (v instanceof ResponseW) {
      return this.native(name, () => (name === "Header" ? v : null));
    }
    if (v instanceof ReqV) {
      return this.native(name, () => (name === "WithContext" ? v : null));
    }
    if (v instanceof Ctx) {
      return this.native(name, () => {
        if (name === "Next") {
          v.next();
        }
        if (name.startsWith("Abort")) {
          v.at = 1000;
        }
        return null;
      });
    }
    return null;
  }
  private isServed(v: V): boolean {
    return (
      v instanceof GinEngine ||
      v instanceof ChiMux ||
      v instanceof ServeMux ||
      v instanceof LibHandler ||
      (v instanceof Named && v.type === "http.HandlerFunc")
    );
  }
  private str(v: V): string {
    return typeof v === "string" ? v : invalid("not a string");
  }

  private ginMethod(v: V, name: string): V {
    const group: GinGroup =
      v instanceof GinGroup ? v : v instanceof GinEngine ? v.root : v.on;
    const { engine } = group;
    const handlers = (args: V[]): V[] =>
      args.map((h) => this.coerceLib(h, "web.HandlerFunc"));
    const add = (method: string, path: string, own: V[]): V => {
      if (own.length === 0) {
        invalid("there must be at least one handler");
      }
      const full = ginJoin(group.base, path);
      const segs = ginSegs(full);
      if (segs.slice(0, -1).some(({ kind }) => kind === 2)) {
        invalid("catch-all routes are only allowed at the end of the path");
      }
      for (const r of engine.routes) {
        if (r.method === method) {
          this.ginConflict(r.segs, segs, full);
        }
      }
      engine.routes.push({
        method,
        path: full,
        segs,
        handlers: [...group.handlers, ...handlers(own)],
      });
      return new GinRoutes(group);
    };
    if (/^(GET|POST|PUT|PATCH|DELETE)$/.test(name)) {
      return this.native(name, ([p, ...h]) => add(name, this.str(p), h));
    }
    if (name === "Use") {
      return this.native(name, (args) => {
        group.handlers = [...group.handlers, ...handlers(args)];
        return new GinRoutes(group);
      });
    }
    if (v instanceof GinRoutes) {
      return null;
    }
    if (name === "Group") {
      return this.native(
        name,
        ([p, ...h]) =>
          new GinGroup(engine, ginJoin(group.base, this.str(p)), [
            ...group.handlers,
            ...handlers(h),
          ]),
      );
    }
    if (!(v instanceof GinEngine)) {
      return null;
    }
    if (name === "RouterGroup") {
      return engine.root;
    }
    if (name === "NoRoute") {
      return this.native(name, (args) => {
        engine.noRoute = handlers(args);
        return null;
      });
    }
    if (name === "Run") {
      return this.native(name, () => this.listen(engine));
    }
    return null;
  }
  private ginConflict(
    a: readonly Seg[],
    b: readonly Seg[],
    full: string,
  ): void {
    for (let i = 0; ; i += 1) {
      const x = a[i];
      const y = b[i];
      if (x === undefined && y === undefined) {
        invalid(`handlers are already registered for path ${full}`);
      }
      if (x === undefined || y === undefined) {
        return;
      }
      if ((x.kind === 2) !== (y.kind === 2)) {
        invalid("catch-all conflicts");
      }
      if (x.kind === y.kind && x.kind !== 0 && x.text !== y.text) {
        invalid("wildcard names conflict");
      }
      if (x.kind !== y.kind || x.text !== y.text) {
        return;
      }
    }
  }
  private chiMethod(mx: ChiMux, name: string): V {
    const add = (
      method: string,
      pattern: string,
      handler: V,
      isMount: boolean,
    ): void => {
      if (pattern === "" || pattern[0] !== "/") {
        invalid(`chi: routing pattern must begin with '/' in '${pattern}'`);
      }
      if (/\*./.test(pattern)) {
        invalid("chi: wildcard must be last");
      }
      const mws = mx.inline ? [...mx.mws] : [];
      mx.locked = true;
      const entry = {
        method,
        pattern,
        segs: chiSegs(pattern),
        mount: isMount,
        run: (req: Req, w: V): void =>
          this.serve(this.chained(mws, handler), req, w),
      };
      const same = mx.tree.findIndex(
        (e) => e.method === method && e.pattern === pattern,
      );
      // chi lets a later route take the place of an earlier one, which a program written on purpose doesn't do.
      if (same >= 0) {
        invalid(`chi route ${pattern} replaced`);
      }
      mx.tree.push(entry);
    };
    const withs = (args: V[]): ChiMux => {
      if (!mx.inline) {
        mx.locked = true;
      }
      const im = new ChiMux(mx.tree);
      im.inline = true;
      im.mws = [
        ...(mx.inline ? mx.mws : []),
        ...args.map((m) => this.chiMw(m)),
      ];
      return im;
    };
    const mount = (pattern: string, handler: V): void => {
      if (
        mx.tree.some(
          (e) =>
            e.mount &&
            (e.pattern === `${pattern}*` || e.pattern === `${pattern}/*`),
        )
      ) {
        invalid("chi: attempting to Mount() a handler on an existing path");
      }
      const under = holeFill(pattern.endsWith("/") ? pattern : `${pattern}/`);
      const at = new LibHandler("chi.mount", handler, (req, w) => {
        const seen = req.chi ?? (req.path || "/");
        this.serve(
          handler,
          {
            ...req,
            chi: `/${seen.startsWith(under) ? seen.slice(under.length) : ""}`,
          },
          w,
        );
      });
      const all = pattern.endsWith("/")
        ? [`${pattern}*`]
        : [pattern, `${pattern}/`, `${pattern}/*`];
      for (const one of all) {
        add("*", one, at, true);
      }
    };
    if (/^(Get|Post|Put|Patch|Delete)$/.test(name)) {
      return this.native(name, ([p, h]) => {
        add(
          name.toUpperCase(),
          this.str(p),
          this.coerceLib(h, "http.HandlerFunc"),
          false,
        );
        return null;
      });
    }
    if (/^Handle(Func)?$/.test(name)) {
      return this.native(name, ([p, h]) => {
        add(
          "*",
          this.str(p),
          this.coerceLib(
            h,
            name === "Handle" ? "http.Handler" : "http.HandlerFunc",
          ),
          false,
        );
        return null;
      });
    }
    if (name === "Use") {
      return this.native(name, (args) => {
        if (mx.locked) {
          invalid(
            "chi: all middlewares must be defined before routes on a mux",
          );
        }
        mx.mws = [...mx.mws, ...args.map((m) => this.chiMw(m))];
        return null;
      });
    }
    if (name === "With") {
      return this.native(name, withs);
    }
    if (name === "Group") {
      return this.native(name, ([fn]) => {
        const im = withs([]);
        if (fn !== null) {
          this.call(fn, [im], null);
        }
        return im;
      });
    }
    if (name === "Mount") {
      return this.native(name, ([p, h]) => {
        mount(this.str(p), this.coerceLib(h, "http.Handler"));
        return null;
      });
    }
    if (name === "Route") {
      return this.native(name, ([p, fn]) => {
        if (fn === null) {
          invalid("chi: nil subrouter");
        }
        const sub = new ChiMux();
        this.call(fn, [sub], null);
        mount(this.str(p), sub);
        return sub;
      });
    }
    if (name === "NotFound") {
      return this.native(name, ([h]) => {
        mx.notFound = h;
        return null;
      });
    }
    return null;
  }
  private chiMw(m: V): V {
    const one = m instanceof Named ? m.inner : m;
    const ok =
      one instanceof Native ||
      (one instanceof GoFunc &&
        this.paramsOf(one.node).length === 1 &&
        field(one.node, "result") !== null);
    return ok ? one : invalid("not a middleware");
  }
  private chained(mws: readonly V[], handler: V): V {
    return mws.reduceRight(
      (next, mw) =>
        this.coerceLib(
          this.call(mw, [this.coerceLib(next, "http.Handler")], null),
          "http.Handler",
        ),
      handler,
    );
  }

  /* Serving a request. */

  private listen(handler: V): V {
    this.listening.push(handler);
    throw new Halt();
  }
  private note(router: V, sees: string): void {
    this.reached.add(router);
    if (this.orig.endsWith(sees)) {
      this.dispatched.push({
        router,
        base: this.orig.slice(0, this.orig.length - sees.length),
      });
    }
  }
  private serve(handler: V, req: Req, w: V): undefined {
    if (handler instanceof Iface) {
      return this.serve(handler.inner, req, w);
    }
    if (handler instanceof LibHandler) {
      handler.serve(req, w);
      return undefined;
    }
    if (handler instanceof ServeMux) {
      this.note(handler, req.path);
      const found = req.path.startsWith("/") ? handler.match(req) : null;
      if (found !== null) {
        return this.serve(found.handler, req, w);
      }
      this.steps = [];
      return undefined;
    }
    if (handler instanceof GinEngine) {
      this.note(handler, req.path);
      const found = closest(
        handler.routes.filter(
          (r) => r.method === req.method && segsTake(r.segs, req.path),
        ),
      );
      new Ctx(
        found?.handlers ?? [...handler.root.handlers, ...handler.noRoute],
        (h, c) => this.call(h, [c], null),
      ).next();
      if (found === null) {
        this.steps = [];
      }
      return undefined;
    }
    if (handler instanceof ChiMux) {
      const sees = req.chi ?? (req.path || "/");
      this.note(handler, sees);
      const route = new LibHandler("chi.route", null, (r, w2) => {
        const found = closest(
          handler.tree.filter(
            (e) =>
              (e.method === "*" || e.method === r.method) &&
              segsTake(e.segs, sees),
          ),
        );
        if (found === null) {
          this.steps = [];
          return;
        }
        // chi keeps the path it routes on only once a Mount has taken a prefix off, so StripPrefix works above that.
        found.run(r, w2);
      });
      return this.serve(
        this.chained(handler.inline ? [] : handler.mws, route),
        req,
        w,
      );
    }
    const fn =
      handler instanceof Named && handler.type === "http.HandlerFunc"
        ? handler.inner
        : this.member(handler, "ServeHTTP", { text: "ServeHTTP" });
    this.call(fn, [w, new ReqV(req)], null);
    return undefined;
  }
  /** What one request runs, or null when nothing the app registered handles it. */
  request(server: V, method: string, path: string): Step[] | null {
    this.steps = [];
    this.dispatched = [];
    this.orig = path;
    this.ended = false;
    this.serve(server, { method, path, chi: null }, new ResponseW());
    return this.steps.length === 0 || !this.ended ? null : this.steps;
  }
  private ended = false;
  /** Every route the servers have, found by asking each router a request comes to for its patterns. */
  served(servers: readonly V[] = this.servers): Served[] {
    const out: Served[] = [];
    servers.forEach((server, at) => {
      const seen = new Set<string>();
      const asked = new Set<string>();
      const ids = new Map<V, number>();
      const pending: { method: string; path: string }[] = [
        { method: "GET", path: "/zz9" },
        { method: "POST", path: "/zz9" },
      ];
      for (
        let one = pending.pop();
        one !== undefined && asked.size < 3000;
        one = pending.pop()
      ) {
        const key = `${one.method} ${one.path}`;
        if (asked.has(key)) {
          continue;
        }
        asked.add(key);
        const steps = this.request(server, one.method, one.path);
        if (steps !== null) {
          out.push({ server: at, method: one.method, path: one.path, steps });
        }
        for (const { router, base } of this.dispatched) {
          ids.set(router, ids.get(router) ?? ids.size);
          const known = `${ids.get(router)} ${base}`;
          if (seen.has(known) || base.length > 60) {
            continue;
          }
          seen.add(known);
          for (const { method, path } of patternsOf(router)) {
            for (const m of method === null
              ? ["GET", "POST", "PATCH"]
              : [method]) {
              pending.push({ method: m, path: base + holeFill(path) });
            }
          }
        }
      }
    });
    return out;
  }

  /* Calls. */

  private paramsOf(
    fn: Node,
  ): { name: string | null; type: Node; variadic: boolean }[] {
    return field(fn, "parameters")
      .namedChildren.filter((d: Node) => d.type !== "comment")
      .flatMap((d: Node) => {
        const names = namesOf(d);
        const one = {
          type: field(d, "type"),
          variadic: d.type === "variadic_parameter_declaration",
        };
        return names.length === 0
          ? [{ name: null, ...one }]
          : names.map((n: Node) => ({ name: n.text, ...one }));
      });
  }
  call(fn: V, args: V[], at: Node | null, spread = false): V {
    if (fn instanceof Named) {
      return this.call(fn.inner, args, at, spread);
    }
    if (fn instanceof Native) {
      return fn.call(
        spread
          ? [...args.slice(0, -1), ...(args[args.length - 1] as SliceV).items]
          : args,
        at,
      );
    }
    if (!(fn instanceof GoFunc)) {
      return invalid(`not a function: ${at?.text}`);
    }
    const takesRequest = args[0] instanceof ResponseW || args[0] instanceof Ctx;
    const id = `${fn.file}:${lineOf(fn.node)}`;
    if (takesRequest && onlyForwards(fn)) {
      this.forwarded.add(id);
    } else if (takesRequest) {
      this.steps.push({ id, name: fn.name ?? "literal" });
      // What ends a request is a function that hands it to nothing else.
      this.ended = true;
    }
    return this.callNode(fn.node, fn.env, args, fn.recv, spread);
  }
  private callNode(
    node: Node,
    outer: Env,
    args: V[],
    recv: GoFunc["recv"],
    spread = false,
  ): V {
    this.budget -= 1;
    this.depth += 1;
    if (this.budget < 0 || this.depth > 150) {
      invalid("runs forever");
    }
    try {
      const env = new Env(outer.file, outer);
      if (recv !== null && recv.name !== null) {
        env.declare(recv.name, recv.value);
      }
      const params = this.paramsOf(node);
      params.forEach((p, i) => {
        if (p.variadic) {
          env.declare(
            p.name ?? "_",
            spread
              ? args[i]
              : new SliceV(
                  args.slice(i).map((a) => this.coerce(a, p.type, outer)),
                ),
          );
          return;
        }
        if (i >= args.length) {
          invalid("not enough arguments");
        }
        env.declare(p.name ?? "_", this.coerce(args[i], p.type, outer));
      });
      if (args.length > params.length && !params[params.length - 1]?.variadic) {
        invalid("too many arguments");
      }
      env.defers = [];
      const result = field(node, "result");
      // `func build() (h http.Handler)`, the only named result the programs write.
      const [only] =
        result?.type === "parameter_list" ? result.namedChildren : [];
      const [name] = only === undefined ? [] : namesOf(only);
      if (name !== undefined) {
        const type = field(only, "type");
        env.names.set(name.text, { v: this.zero(type, outer), type });
      }
      const out = this.block(statements(field(node, "body")), env);
      const slot = name === undefined ? undefined : env.names.get(name.text);
      if (slot !== undefined && out instanceof Return) {
        const value = out.value === undefined ? slot.v : out.value;
        slot.v = this.coerce(value, field(only, "type"), outer);
      }
      for (const d of env.defers.reverse()) {
        d();
      }
      if (slot !== undefined) {
        return slot.v;
      }
      if (
        !(out instanceof Return) ||
        result === null ||
        out.value === undefined
      ) {
        return null;
      }
      return result.type === "parameter_list"
        ? out.value
        : this.coerce(out.value, result, outer);
    } finally {
      this.depth -= 1;
    }
  }

  /* Statements. */

  private block(all: Node[], env: Env): Return | Loop | undefined {
    for (const one of all) {
      const out = this.exec(one, env);
      if (out !== undefined) {
        return out;
      }
    }
    return undefined;
  }
  private assign(left: Node, value: V, env: Env): void {
    if (left.type === "identifier") {
      if (left.text === "_") {
        return;
      }
      const cell = env.find(left.text);
      if (cell !== undefined) {
        cell.v =
          cell.type === undefined
            ? this.sameType(cell.v, value)
            : this.coerce(value, cell.type, env);
        return;
      }
      const own =
        env.file.pkg.vars.get(left.text) ?? invalid(`undefined: ${left.text}`);
      this.packageVar(env.file.pkg, left.text);
      const type = field(own.spec, "type");
      own.value =
        type === null
          ? this.sameType(own.value, value)
          : this.coerce(value, type, env);
      return;
    }
    const on = this.eval(field(left, "operand"), env);
    if (left.type === "selector_expression") {
      const name = field(left, "field").text;
      if (on instanceof PkgRef && left.text === "http.DefaultServeMux") {
        this.defaultMux = this.sameType(this.defaultMux, value);
        return;
      }
      if (!(on instanceof StructV)) {
        throw new Invalid(`can't set ${left.text}`);
      }
      if (!(on.type instanceof TypeRef)) {
        on.fields.set(
          name,
          name === "Handler" ? this.coerceLib(value, "http.Handler") : value,
        );
        return;
      }
      const type =
        this.fieldsOf(field(on.type.spec, "type")).find(
          (f) => f.name === name,
        ) ?? invalid(`no field ${name}`);
      on.fields.set(name, this.coerce(value, type.type, on.type.env));
      return;
    }
    if (left.type !== "index_expression") {
      unsupported(`assign to ${left.type}`);
    }
    const at = this.eval(field(left, "index"), env);
    if (on instanceof SliceV) {
      if (at >= on.items.length) {
        invalid("index out of range");
      }
      on.items[at] = value;
      return;
    }
    if (on instanceof MapV) {
      on.items.set(at, value);
    }
  }
  /** A variable keeps its static type, which the value it already has mostly shows. */
  private sameType(old: V, value: V): V {
    if (old instanceof Iface) {
      return this.coerceLib(value, "http.Handler");
    }
    if (old instanceof Named && old.type === "http.HandlerFunc") {
      return this.coerceLib(value, "http.HandlerFunc");
    }
    for (const kind of [GinEngine, GinGroup, GinRoutes, ChiMux, ServeMux]) {
      if (old instanceof kind && !(value instanceof kind)) {
        invalid("wrong type in assignment");
      }
    }
    return value;
  }
  private exec(node: Node, env: Env): Return | Loop | undefined {
    this.budget -= 1;
    if (this.budget < 0) {
      invalid("runs forever");
    }
    const run =
      this.statementRuns[node.type] ?? unsupported(`statement ${node.type}`);
    return run(node, env);
  }
  private readonly statementRuns: Record<
    string,
    (node: Node, env: Env) => Return | Loop | undefined
  > = {
    expression_statement: (node, env) => {
      const [one] = node.namedChildren;
      if (!/^(call_expression|type_conversion_expression)$/.test(one.type)) {
        invalid(`${node.text} isn't used`);
      }
      this.eval(one, env);
      return undefined;
    },
    short_var_declaration: (node, env) => this.assignment(node, env),
    assignment_statement: (node, env) => this.assignment(node, env),
    var_declaration: (node, env) => this.declareLocal(node, env),
    const_declaration: (node, env) => this.declareLocal(node, env),
    return_statement: (node, env) => {
      const written = node.namedChildren[0]?.namedChildren ?? [];
      const values = written.map((v: Node) => this.eval(v, env));
      return new Return(values.length > 1 ? values : values[0]);
    },
    block: (node, env) => this.block(statements(node), new Env(env.file, env)),
    if_statement: (node, env) => {
      const inner = new Env(env.file, env);
      const init = field(node, "initializer");
      if (init !== null) {
        this.exec(init, inner);
      }
      const isTrue = this.eval(field(node, "condition"), inner) === true;
      const branch = field(node, isTrue ? "consequence" : "alternative");
      return branch === null ? undefined : this.exec(branch, inner);
    },
    for_statement: (node, env) => this.loop(node, env),
    go_statement: (node, env) => {
      try {
        this.eval(node.namedChildren[0], env);
      } catch (e) {
        if (!(e instanceof Halt)) {
          throw e;
        }
      }
      return undefined;
    },
    defer_statement: (node, env) => {
      let at: Env = env;
      while (at.defers === null) {
        at = at.outer ?? invalid("defer outside a function");
      }
      const call = node.namedChildren[0];
      const fn = this.eval(field(call, "function"), env);
      const args = this.argsOf(call, env);
      at.defers.push(() => this.call(fn, args.values, call, args.spread));
      return undefined;
    },
    inc_statement: (node, env) => this.step(node.namedChildren[0], 1, env),
    dec_statement: (node, env) => this.step(node.namedChildren[0], -1, env),
    continue_statement: () => new Loop("continue"),
    break_statement: () => new Loop("break"),
  };
  private step(counter: Node, by: number, env: Env): undefined {
    this.assign(counter, this.eval(counter, env) + by, env);
    return undefined;
  }
  private declareLocal(node: Node, env: Env): undefined {
    for (const spec of node.descendantsOfType(["var_spec", "const_spec"])) {
      const type = field(spec, "type");
      const list = field(spec, "value")?.namedChildren ?? null;
      namesOf(spec).forEach((n: Node, i: number) => {
        const v =
          list === null ? this.zero(type, env) : this.eval(list[i], env);
        env.declare(n.text, type === null ? v : this.coerce(v, type, env));
      });
    }
    return undefined;
  }
  private assignment(node: Node, env: Env): undefined {
    const left = field(node, "left").namedChildren;
    const right = field(node, "right").namedChildren;
    const op = field(node, "operator")?.text ?? ":=";
    const values =
      right.length === 1 && left.length > 1
        ? this.eval(right[0], env)
        : right.map((r: Node) => this.eval(r, env));
    if (!Array.isArray(values) || values.length !== left.length) {
      throw new Invalid("assignment count");
    }
    if (
      op === ":=" &&
      left.every((l: Node) => l.text === "_" || env.names.has(l.text))
    ) {
      invalid("no new variables");
    }
    left.forEach((l: Node, i: number) => {
      if (op === ":=" && !env.names.has(l.text)) {
        env.declare(l.text, values[i]);
      } else if (op === "+=") {
        this.assign(l, this.eval(l, env) + values[i], env);
      } else if (op === "=" || op === ":=") {
        this.assign(l, values[i], env);
      } else {
        unsupported(op);
      }
    });
  }
  private loop(node: Node, env: Env): Return | Loop | undefined {
    const body = field(node, "body");
    const head = node.namedChildren.find((c: Node) => c !== body);
    const once = (inner: Env): Return | "stop" | undefined => {
      const out = this.block(statements(body), new Env(env.file, inner));
      if (out instanceof Return) {
        return out;
      }
      return out instanceof Loop && out.how === "break" ? "stop" : undefined;
    };
    if (head?.type === "range_clause") {
      const over = this.eval(field(head, "right"), env);
      const names = field(head, "left")?.namedChildren ?? [];
      const items: [V, V][] =
        over instanceof SliceV
          ? over.items.map((v, i) => [i, v])
          : over instanceof MapV
            ? [...over.items]
            : over === null
              ? []
              : typeof over === "number"
                ? Array.from({ length: over }, (_, i) => [i, null])
                : invalid("can't range");
      const isNew = !head.children.some((c: Node) => c.type === "=");
      for (const [k, v] of items) {
        const inner = new Env(env.file, env);
        names.forEach((n: Node, i: number) =>
          isNew
            ? inner.declare(n.text, i === 0 ? k : v)
            : this.assign(n, i === 0 ? k : v, env),
        );
        const out = once(inner);
        if (out === "stop") {
          break;
        }
        if (out !== undefined) {
          return out;
        }
      }
      return undefined;
    }
    if (head?.type !== "for_clause") {
      return unsupported("loop");
    }
    const inner = new Env(env.file, env);
    const init = field(head, "initializer");
    if (init !== null) {
      this.exec(init, inner);
    }
    while (this.eval(field(head, "condition"), inner) === true) {
      // Go 1.22 gives each turn its own copy of the loop's variables.
      const turn = new Env(env.file, env);
      for (const [k, c] of inner.names) {
        turn.declare(k, c.v);
      }
      const out = once(turn);
      for (const [k, c] of inner.names) {
        c.v = turn.names.get(k)?.v;
      }
      if (out === "stop") {
        break;
      }
      if (out !== undefined) {
        return out;
      }
      this.exec(field(head, "update"), inner);
    }
    return undefined;
  }

  /* Expressions. */

  private argsOf(call: Node, env: Env): { values: V[]; spread: boolean } {
    const args = field(call, "arguments").namedChildren.filter(
      (a: Node) => a.type !== "comment",
    );
    const spread = args[args.length - 1]?.type === "variadic_argument";
    return {
      spread,
      values: args.map((a: Node) =>
        this.eval(a.type === "variadic_argument" ? a.namedChildren[0] : a, env),
      ),
    };
  }
  private eval(node: Node, env: Env): V {
    const read =
      this.expressionReads[node.type] ?? unsupported(`expression ${node.type}`);
    return read(node, env);
  }
  private readonly expressionReads: Record<
    string,
    (node: Node, env: Env) => V
  > = {
    identifier: (node, env) => this.named(node.text, env),
    true: () => true,
    false: () => false,
    nil: () => null,
    interpreted_string_literal: (node) => unquote(node.text),
    raw_string_literal: (node) => unquote(node.text),
    int_literal: (node) => Number(node.text),
    parenthesized_expression: (node, env) =>
      this.eval(node.namedChildren[0], env),
    literal_element: (node, env) => this.eval(node.namedChildren[0], env),
    func_literal: (node, env) => new GoFunc(node, env, null, null),
    selector_expression: (node, env) => {
      const on = this.eval(field(node, "operand"), env);
      const name = field(node, "field").text;
      if (!(on instanceof PkgRef)) {
        return this.member(on, name, node);
      }
      const pkg = this.projectPkg(on.path);
      if (pkg === undefined) {
        const lib = LIBS[on.path] ?? invalid(`no package ${on.path}`);
        return this.libMember(lib, name);
      }
      return /^[A-Z]/.test(name)
        ? this.packageMember(pkg, name)
        : invalid(`${name} isn't exported`);
    },
    call_expression: (node, env) => this.calling(node, env),
    unary_expression: (node, env) => {
      const op = field(node, "operator").text;
      const v = this.eval(field(node, "operand"), env);
      const ops: Record<string, () => V> = {
        "!": () => !v,
        "-": () => -v,
        "&": () => v,
      };
      return (ops[op] ?? unsupported(op))();
    },
    binary_expression: (node, env) => this.binary(node, env),
    composite_literal: (node, env) =>
      this.literal(field(node, "type"), field(node, "body"), env),
    index_expression: (node, env) => {
      const on = this.eval(field(node, "operand"), env);
      const at = this.eval(field(node, "index"), env);
      if (on instanceof SliceV) {
        return at >= 0 && at < on.items.length
          ? on.items[at]
          : invalid("index out of range");
      }
      return on instanceof MapV
        ? (on.items.get(at) ?? null)
        : unsupported("index");
    },
    slice_expression: (node, env) => {
      const on = this.eval(field(node, "operand"), env) as SliceV;
      const [a, b] = [field(node, "start"), field(node, "end")];
      return new SliceV(
        on.items.slice(
          a === null ? 0 : this.eval(a, env),
          b === null ? undefined : this.eval(b, env),
        ),
      );
    },
    type_assertion_expression: (node, env) => {
      const v = this.eval(field(node, "operand"), env);
      return v instanceof Iface ? v.inner : v;
    },
    type_conversion_expression: (node, env) => {
      const operand = this.eval(field(node, "operand"), env);
      const type = field(node, "type");
      if (!isIndexed(node)) {
        return this.coerce(operand, type, env);
      }
      // The grammar reads `mws[i](h)` as a conversion to a generic type.
      const on = this.named(field(type, "type").text, env);
      const index = field(type, "type_arguments").namedChildren[0];
      const at = this.named(index.text, env);
      const fn = on instanceof SliceV ? on.items[at] : on.items.get(at);
      return this.call(fn, [operand], node);
    },
  };
  private named(name: string, env: Env): V {
    const cell = env.find(name);
    if (cell !== undefined) {
      return cell.v;
    }
    const { funcs, vars, types } = env.file.pkg;
    if (funcs.has(name) || vars.has(name) || types.has(name)) {
      return this.packageMember(env.file.pkg, name);
    }
    const from = env.file.imports.get(name);
    return from === undefined ? this.builtin(name) : new PkgRef(from);
  }
  private calling(node: Node, env: Env): V {
    const callee = field(node, "function");
    const isMaking = callee.text === "make" || callee.text === "new";
    if (isMaking && env.find(callee.text) === undefined) {
      const type = field(node, "arguments").namedChildren[0];
      return type.type === "map_type"
        ? new MapV(new Map())
        : this.zero(type, env);
    }
    this.ran.add(`${env.file.path}:${lineOf(node)}`);
    const fn = this.eval(callee, env);
    const { values, spread } = this.argsOf(node, env);
    if (fn instanceof TypeRef) {
      return this.coerceNamed(values[0], fn);
    }
    if (fn instanceof LibType) {
      return this.coerceLib(values[0], fn.name);
    }
    return this.call(fn, values, node, spread);
  }
  private binary(node: Node, env: Env): V {
    const op = field(node, "operator").text;
    const a = this.eval(field(node, "left"), env);
    if (op === "&&") {
      return a && this.eval(field(node, "right"), env);
    }
    if (op === "||") {
      return a || this.eval(field(node, "right"), env);
    }
    const b = this.eval(field(node, "right"), env);
    const ops: Record<string, () => V> = {
      "+": () => a + b,
      "-": () => a - b,
      "==": () => a === b,
      "!=": () => a !== b,
      "<": () => a < b,
      ">": () => a > b,
      "<=": () => a <= b,
      ">=": () => a >= b,
    };
    return (ops[op] ?? (() => unsupported(op)))();
  }
  private literal(type: Node, body: Node, env: Env): V {
    const items = body.namedChildren.filter((c: Node) => c.type !== "comment");
    const inner = (el: Node, elType: Node, typeEnv: Env): V => {
      const one = el.type === "literal_element" ? el.namedChildren[0] : el;
      const to =
        elType.type === "pointer_type" ? elType.namedChildren[0] : elType;
      return this.coerce(
        one.type === "literal_value"
          ? this.literal(to, one, env)
          : this.eval(one, env),
        elType,
        typeEnv,
      );
    };
    if (
      type.type === "slice_type" ||
      type.type === "implicit_length_array_type" ||
      type.type === "array_type"
    ) {
      return new SliceV(
        items.map((el: Node) => inner(el, field(type, "element"), env)),
      );
    }
    if (type.type === "map_type") {
      return new MapV(
        new Map(
          items.map((kv: Node) => [
            this.eval(field(kv, "key"), env),
            inner(field(kv, "value"), field(type, "value"), env),
          ]),
        ),
      );
    }
    if (type.type === "struct_type") {
      return this.structLiteral(null, type, items, env, inner);
    }
    if (type.text === "http.Server") {
      const made = new StructV("http.Server", new Map());
      for (const kv of items) {
        const v = this.eval(field(kv, "value"), env);
        const key = field(kv, "key").text;
        made.fields.set(
          key,
          key === "Handler" ? this.coerceLib(v, "http.Handler") : v,
        );
      }
      return made;
    }
    if (type.text === "web.HandlersChain") {
      return new SliceV(items.map((el: Node) => this.eval(el, env)));
    }
    if (type.text === "http.ServeMux") {
      return new ServeMux();
    }
    const ref: TypeRef = this.typeNamed(type, env);
    const under = field(ref.spec, "type");
    if (under.type === "struct_type") {
      return this.structLiteral(ref, under, items, env, inner);
    }
    const made = this.literal(under, body, env);
    if (made instanceof SliceV) {
      made.type = ref;
    }
    return made;
  }
  private typeNamed(type: Node, env: Env): TypeRef {
    if (type.type === "type_identifier") {
      return this.packageMember(env.file.pkg, type.text);
    }
    const [alias, name] = type.text.split(".") as [string, string];
    const pkg = this.projectPkg(env.file.imports.get(alias) ?? "");
    return pkg === undefined
      ? unsupported(`literal of ${type.text}`)
      : this.packageMember(pkg, name);
  }
  private structLiteral(
    ref: TypeRef | null,
    struct: Node,
    items: Node[],
    env: Env,
    inner: (el: Node, type: Node, typeEnv: Env) => V,
  ): V {
    const own = this.fieldsOf(struct);
    const made = new StructV(ref, new Map());
    const typeEnv = ref?.env ?? env;
    for (const f of own) {
      made.fields.set(f.name, this.zero(f.type, typeEnv));
    }
    items.forEach((el, i) => {
      const keyed = el.type === "keyed_element";
      const f =
        (keyed
          ? own.find((one) => one.name === field(el, "key").text)
          : own[i]) ?? invalid("no such field");
      made.fields.set(
        f.name,
        inner(keyed ? field(el, "value") : el, f.type, typeEnv),
      );
    });
    if (
      items.length > 0 &&
      items[0].type !== "keyed_element" &&
      items.length !== own.length
    ) {
      invalid("too few values in struct literal");
    }
    return made;
  }
  private builtin(name: string): V {
    const all: Record<string, (args: V[]) => V> = {
      append: ([s, ...more]) => {
        const made = new SliceV([...(s?.items ?? []), ...more]);
        made.type = s?.type ?? null;
        return made;
      },
      len: ([s]) =>
        typeof s === "string"
          ? s.length
          : s instanceof MapV
            ? s.items.size
            : (s?.items.length ?? 0),
      panic: () => invalid("panics"),
      string: ([s]) => s,
    };
    const call = all[name];
    return call === undefined
      ? invalid(`undefined: ${name}`)
      : this.native(name, call);
  }
  private libMember(lib: string, name: string): V {
    const at = `${lib}.${name}`;
    const step = (ends: boolean): void => {
      this.steps.push({ id: `lib:${at}`, name: at });
      this.ended = ends;
    };
    const build = (router: V): V => {
      this.built.push(router);
      return router;
    };
    const handler = (call: V): V =>
      call === null ? null : this.coerceLib(call, "http.Handler");
    if (
      [
        "http.HandlerFunc",
        "http.Handler",
        "web.HandlerFunc",
        "web.HandlersChain",
        "chi.Router",
      ].includes(at)
    ) {
      return new LibType(at);
    }
    if (at.startsWith("http.Method")) {
      return name.slice("Method".length).toUpperCase();
    }
    if (at.startsWith("http.Status")) {
      return 200;
    }
    if (lib === "time") {
      return 1;
    }
    if (at === "http.DefaultServeMux") {
      return this.defaultMux;
    }
    const all: Record<string, (args: V[]) => V> = {
      "http.NewServeMux": () => build(new ServeMux()),
      "http.StripPrefix": ([p, h]) => {
        const inner = handler(h);
        const prefix = this.str(p);
        return prefix === ""
          ? inner
          : new Iface(
              new LibHandler(at, inner, (req, w) => {
                if (req.path.startsWith(prefix)) {
                  this.serve(
                    inner,
                    { ...req, path: req.path.slice(prefix.length) },
                    w,
                  );
                } else {
                  this.steps = [];
                }
              }),
            );
      },
      "http.TimeoutHandler": ([h]) => {
        const inner = handler(h);
        return new Iface(
          new LibHandler(at, inner, (req, w) => {
            step(false);
            this.serve(inner, req, w);
          }),
        );
      },
      "http.NotFoundHandler": () =>
        new Iface(
          new LibHandler(at, null, () => {
            this.steps = [];
          }),
        ),
      "http.FileServer": () =>
        new Iface(new LibHandler(at, null, () => step(true))),
      "http.Dir": ([d]) => d,
      "prom.Handler": () =>
        new Iface(new LibHandler(at, null, () => step(true))),
      "http.Error": () => null,
      "http.NotFound": () => null,
      "http.Handle": ([p, h]) => {
        this.defaultMux.handle(this.str(p), handler(h));
        return null;
      },
      "http.HandleFunc": ([p, h]) => {
        this.defaultMux.handle(
          this.str(p),
          this.coerceLib(h, "http.HandlerFunc"),
        );
        return null;
      },
      "http.ListenAndServe": ([, h]) => this.listen(handler(h)),
      "http.ListenAndServeTLS": ([, , , h]) => this.listen(handler(h)),
      "web.New": () => build(new GinEngine()),
      "web.Recovery": () =>
        this.native(at, () => {
          step(false);
          return null;
        }),
      "web.Logger": () =>
        this.native(at, () => {
          step(false);
          return null;
        }),
      "chi.NewRouter": () => build(new ChiMux()),
      "path.Join": (parts) => pathJoin(parts.map((part) => this.str(part))),
      "os.Getenv": ([n]) => {
        if (n === "BASE_PATH") {
          return BASE_PATH;
        }
        this.envs.add(this.str(n));
        return this.set.has(n) ? "set" : "";
      },
      "log.Fatal": () => {
        throw new Halt();
      },
      "log.Println": () => null,
      "log.Printf": () => null,
      "fmt.Println": () => null,
      "fmt.Sprintf": ([f, ...more]) => {
        let i = 0;
        return this.str(f).replace(/%[svd]/g, () => String(more[i++]));
      },
      "strings.TrimSuffix": ([s, x]) =>
        s.endsWith(x) ? s.slice(0, s.length - x.length) : s,
      "strings.Trim": ([s, cut]) => {
        const all = [...(s as string)];
        const kept = all.flatMap((one, at) => (cut.includes(one) ? [] : [at]));
        return all.slice(kept[0] ?? 0, (kept.at(-1) ?? -1) + 1).join("");
      },
    };
    const call = all[at];
    if (call !== undefined) {
      return this.native(at, call);
    }
    if (lib !== "middleware") {
      return invalid(`undefined: ${at}`);
    }
    const mw = this.native(
      at,
      ([next]) =>
        new Iface(
          new LibHandler(at, next, (req, w) => {
            step(false);
            this.serve(next, req, w);
          }),
        ),
    );
    return /^(Logger|Recoverer|RequestID|RealIP)$/.test(name)
      ? mw
      : this.native(at, () => mw);
  }
}

/** A path with each parameter filled in, `zz9` for one segment and for the rest. */
export function holeFill(path: string): string {
  return path
    .replace(/\{\$\}$/, "")
    .replace(/\{[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, "zz9")
    .replace(/:[^/]+/g, "zz9")
    .replace(/\*[^/]*/g, "zz9");
}
function patternsOf(router: V): { method: string | null; path: string }[] {
  if (router instanceof GinEngine) {
    return router.routes.map(({ method, path }) => ({ method, path }));
  }
  if (router instanceof ChiMux) {
    return router.tree.map(({ method, pattern }) => ({
      method: method === "*" ? null : method,
      path: pattern,
    }));
  }
  if (router instanceof ServeMux) {
    return router.entries.map(({ pattern: { method, segs } }) => ({
      method,
      path: `/${segs.join("/")}`,
    }));
  }
  return [];
}

/** Each program in the module, run once for every combination of the environment variables it reads. */
export function worldsOf(pkgs: () => Map<string, Pkg>): Program[] {
  const directories = [...pkgs().values()]
    .filter(({ name, dir }) => name === "main" && !dir.endsWith("#test"))
    .map(({ dir }) => dir);
  return directories.flatMap((directory) => runsOf(directory, pkgs));
}

function runsOf(directory: string, pkgs: () => Map<string, Pkg>): Program[] {
  const seen = new Set<string>();
  const out: Program[] = [];
  const pending: Set<string>[] = [new Set()];
  for (let set = pending.pop(); set !== undefined; set = pending.pop()) {
    const key = [...set].sort().join();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (seen.size > 32) {
      invalid("too many worlds");
    }
    const program = new Program(pkgs(), set, directory).run();
    out.push(program);
    for (const name of program.envs) {
      if (!set.has(name)) {
        pending.push(new Set([...set, name]));
      }
    }
  }
  return out;
}
