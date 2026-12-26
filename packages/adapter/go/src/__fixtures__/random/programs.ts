/**
 * Writes random small Go programs that register routes with gin, chi or
 * net/http's ServeMux. Each program takes a few of the features listed in
 * FEATURES, so a failure has few causes. A program may turn out not to
 * run, such as a chi one that calls Use after a route, and the interpreter
 * turns those away.
 */
import type { RouteLibrary as Lib } from "../routePacks.js";

export type Rnd = (n: number) => number;
export function rndFrom(start: number): Rnd {
  let seed = start * 7919 + 13;
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * n);
  };
}

function pickFrom<T>(all: readonly T[], rnd: Rnd): T {
  const one = all[rnd(all.length)];
  if (one === undefined) {
    throw new Error("nothing to pick from");
  }
  return one;
}

/** A router a statement can register on. */
interface Router {
  name: string;
  type: string;
  prefix: string;
}
interface Scope {
  pkg: string;
  depth: number;
  self: string | null;
}

const NET = "w http.ResponseWriter, r *http.Request";
const MWT = "func(http.Handler) http.Handler";
const indent = (text: string): string =>
  text
    .split("\n")
    .map((l) => (l === "" ? l : `\t${l}`))
    .join("\n");

export const FEATURES = [
  "use",
  "useMany",
  "useSpread",
  "useLate",
  "routeMw",
  "group",
  "groupMw",
  "groupChain",
  "groupNested",
  "helper",
  "helperPath",
  "helperTwice",
  "helperPkg",
  "helperMethod",
  "helperMws",
  "helperHandler",
  "helperUse",
  "helperNested",
  "retRouter",
  "retGroup",
  "retClosure",
  "closure",
  "closureUse",
  "fieldRouter",
  "fieldEmbedded",
  "fieldMw",
  "fieldHandler",
  "reassignRouter",
  "reassignHandler",
  "shadow",
  "branchRoute",
  "branchUse",
  "branchHandler",
  "branchRouter",
  "earlyReturn",
  "loopPaths",
  "loopTable",
  "loopGroups",
  "loopFuncs",
  "loopMws",
  "initUse",
  "pkgRouter",
  "pkgMws",
  "pkgHandler",
  "dead",
  "deadUse",
  "tests",
  "mount",
  "mountWrapped",
  "mountTwice",
  "mountDeep",
  "serveWrapped",
  "serveTwo",
  "serveServer",
  "serveVar",
  "serveHelper",
  "serveReturned",
  "chainHelper",
  "handlerType",
  "adapter",
  "libMw",
  "libHandler",
  "inlineMw",
  "inlineHandler",
  "factoryHandler",
  "factoryMw",
  "methodHandler",
  "methodMw",
  "pathConst",
  "param",
  "deferred",
  "chained",
  "optionFuncs",
  "sharedHandler",
  "oddPath",
  "subtree",
  "spreadParam",
  "namedCallback",
  "withScope",
  "mwStack",
  "mwSlice",
  "ryer",
  "loopConcat",
  "helperPrefix",
  "twoRouters",
  "routersStruct",
  "lateGroupUse",
  "factoryBranch",
  "factoryMethod",
  "loopModules",
  "returnErr",
  "varGroup",
  "branchGroup",
  "closureMw",
  "groupInCall",
  "sameName",
  "inServeMux",
  "svcRoutes",
  "svcHandler",
  "svcServe",
  "svcMwType",
  "svcForward",
  "svcMountHelper",
  "svcServerMount",
  "svcVersions",
  "svcMwVar",
  "svcMwBranch",
  "svcDeps",
  "svcRegister",
  "svcModules",
  "pathSetAgain",
  "basePath",
  "svcBasePath",
  "muxSpelling",
  "defaultMux",
  "defaultApart",
  "defaultReplaced",
  "twoPrograms",
  "changedRouter",
  "changedHandler",
  "changedMount",
  "changedMw",
  "changedPath",
  "changedField",
  "changedKept",
  "changedElement",
  "changedList",
  "changedRead",
  "changedGroup",
  "changedSetter",
  "builtTwice",
  "builtInLoop",
  "underPath",
  "givenOptions",
  "handedOn",
  "ownRouter",
  "fieldSet",
  "fieldAdd",
  "fieldMount",
  "pkgAdd",
] as const;
export type Feature = (typeof FEATURES)[number];

/** The ways a piece of a service gives the router it built. */
const SERVICES = [
  "routes",
  "embeds",
  "serves",
  "wraps",
  "forwards",
  "returns",
] as const;
type Service = (typeof SERVICES)[number];

export class Gen {
  private count = 0;
  private readonly decls: Record<string, string[]> = { main: [], api: [] };
  private readonly tests: string[] = [];
  private envs = 0;
  readonly on: Set<string>;
  constructor(
    private readonly rnd: Rnd,
    readonly lib: Lib,
    features: readonly string[],
    private readonly size = 4,
  ) {
    this.on = new Set(features);
  }

  private id(prefix: string): string {
    this.count += 1;
    return `${prefix}${this.count}`;
  }
  private pick<T>(all: readonly T[]): T {
    return pickFrom(all, this.rnd);
  }
  private chance(feature: Feature, oneIn = 2): boolean {
    return this.on.has(feature) && this.rnd(oneIn) === 0;
  }
  private any(oneIn: number): boolean {
    return this.rnd(oneIn) === 0;
  }
  private declare(scope: Scope, text: string): void {
    this.decls[scope.pkg]?.push(text);
  }
  /** A name another package can use when the scope is one. */
  private named(scope: Scope, prefix: string): string {
    const id = this.id(prefix);
    return scope.pkg === "main" ? id : id[0]?.toUpperCase() + id.slice(1);
  }
  private env(): string {
    this.envs = Math.min(this.envs + 1, 3);
    return `os.Getenv("E${this.envs}") != ""`;
  }
  /** A statement in a branch of its own condition, or on its own once the conditions run out, since suss doesn't compare the conditions of two branches. */
  private inBranch(statement: string): string {
    return this.envs < 3 ? `if ${this.env()} {\n\t${statement}\n}` : statement;
  }

  // Handlers. `func` is gin's handler or an http.HandlerFunc, and `handler` an http.Handler.

  private get handlerType(): string {
    return this.lib === "gin" ? "web.HandlerFunc" : "http.HandlerFunc";
  }
  private get params(): string {
    return this.lib === "gin" ? "c *web.Context" : NET;
  }
  private funcDecl(scope: Scope): string {
    const name = this.named(scope, "h");
    this.declare(scope, `func ${name}(${this.params}) {}`);
    return name;
  }
  private literal(): string {
    return `func(${this.params}) {\n}`;
  }
  /** The local struct a method handler or method middleware is on, declared where it is used. */
  private struct(scope: Scope, before: string[]): { v: string; type: string } {
    const type = this.named(scope, "t");
    this.declare(scope, `type ${type} struct{}`);
    const v = this.id("v");
    before.push(`${v} := &${type}{}`);
    return { v, type };
  }
  /** An expression of the library's handler function type, with any statements it needs first. */
  private handler(scope: Scope, before: string[]): string {
    if (this.chance("sharedHandler", 3)) {
      this.shared ??= this.funcDecl({ ...scope, pkg: "main" });
      if (scope.pkg === "main") {
        return this.shared;
      }
    }
    if (this.chance("inlineHandler", 3)) {
      return `\n${this.literal()}`;
    }
    if (this.chance("factoryBranch", 3)) {
      const name = this.named(scope, "pick");
      const [a, b] = [this.funcDecl(scope), this.funcDecl(scope)];
      this.declare(
        scope,
        `func ${name}() ${this.handlerType} {\n\tif ${this.env()} {\n\t\treturn ${a}\n\t}\n\treturn ${b}\n}`,
      );
      return `${name}()`;
    }
    if (this.chance("factoryMethod", 3)) {
      const { v, type } = this.struct(scope, before);
      const name = this.named(scope, "m");
      this.declare(
        scope,
        `func (t *${type}) ${name}() ${this.handlerType} {\n\tn := 0\n\treturn func(${this.params}) {\n\t\tn++\n\t}\n}`,
      );
      return `${v}.${name}()`;
    }
    if (this.chance("factoryHandler", 3)) {
      const name = this.named(scope, "mk");
      const arg = this.any(2);
      this.declare(
        scope,
        `func ${name}(${arg ? "s string" : ""}) ${this.handlerType} {\n\treturn ${indent(this.literal()).trim()}\n}`,
      );
      return `${name}(${arg ? '"x"' : ""})`;
    }
    if (this.chance("methodHandler", 3)) {
      const { v, type } = this.struct(scope, before);
      const name = this.named(scope, "m");
      this.declare(scope, `func (t *${type}) ${name}(${this.params}) {}`);
      return `${v}.${name}`;
    }
    if (this.chance("pkgHandler", 3)) {
      const v = this.named(scope, "ph");
      this.declare(scope, `var ${v} = ${this.funcDecl(scope)}`);
      return v;
    }
    if (this.chance("reassignHandler", 3)) {
      const v = this.id("x");
      const first = this.any(2);
      before.push(
        `${v} := ${first ? this.wrapped(scope, before, this.funcDecl(scope)) : `${this.handlerType}(${this.funcDecl(scope)})`}`,
        `${v} = ${this.wrapped(scope, before, v)}`,
      );
      if (this.any(2)) {
        before.push(`${v} = ${this.wrapped(scope, before, v)}`);
      }
      return v;
    }
    if (this.chance("branchHandler", 3)) {
      const v = this.id("x");
      before.push(
        `${v} := ${this.handlerType}(${this.funcDecl(scope)})`,
        `if ${this.env()} {\n\t${v} = ${this.any(2) ? this.funcDecl(scope) : this.wrapped(scope, before, v)}\n}`,
      );
      return v;
    }
    if (this.chance("adapter", 3) && this.lib !== "gin") {
      const name = this.named(scope, "ad");
      const h = this.named(scope, "e");
      this.declare(
        scope,
        `func ${name}(f func(${NET}) error) http.HandlerFunc {\n\treturn func(${NET}) {\n\t\tf(w, r)\n\t}\n}`,
      );
      this.declare(scope, `func ${h}(${NET}) error { return nil }`);
      return `${name}(${h})`;
    }
    return this.funcDecl(scope);
  }
  private shared: string | null = null;
  /** The handler with middleware called around it, still of the handler function type. */
  private wrapped(scope: Scope, _before: string[], h: string): string {
    const name = this.named(scope, "w");
    const extra = this.any(4);
    const calls = this.lib === "gin" ? "next(c)" : "next(w, r)";
    this.declare(
      scope,
      `func ${name}(${extra ? "s string, " : ""}next ${this.handlerType}) ${this.handlerType} {\n\treturn func(${this.params}) {\n\t\t${calls}\n\t}\n}`,
    );
    return `${name}(${extra ? '"x", ' : ""}${h})`;
  }
  /** An http.Handler expression, for ServeMux's Handle. */
  private httpHandler(scope: Scope, before: string[]): string {
    if (this.chance("libHandler", 3)) {
      return this.pick(["prom.Handler()", 'http.FileServer(http.Dir("x"))']);
    }
    if (this.chance("handlerType", 2)) {
      const type = this.named(scope, "t");
      if (this.any(2)) {
        this.declare(scope, `type ${type} func(${NET}) error`);
        this.declare(
          scope,
          `func (f ${type}) ServeHTTP(${NET}) {\n\tf(w, r)\n}`,
        );
        const h = this.named(scope, "e");
        this.declare(scope, `func ${h}(${NET}) error { return nil }`);
        return `${type}(${h})`;
      }
      this.declare(scope, `type ${type} struct{}`);
      this.declare(scope, `func (t *${type}) ServeHTTP(${NET}) {}`);
      return `&${type}{}`;
    }
    return `http.HandlerFunc(${this.handler(scope, before)})`;
  }

  // Middleware: a gin handler, or a function handed the next http.Handler.

  private mwBody(): string {
    return this.lib === "gin"
      ? `func(c *web.Context) {${this.any(2) ? "" : "\n\tc.Next()"}\n}`
      : `func(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(${NET}) {\n\t\tnext.ServeHTTP(w, r)\n\t})\n}`;
  }
  private get mwType(): string {
    return this.lib === "gin" ? "web.HandlerFunc" : MWT;
  }
  private mwDecl(scope: Scope, around: "routes" | "server" = "routes"): string {
    const name = this.named(scope, "a");
    this.declare(
      scope,
      this.lib === "gin" && around === "routes"
        ? `func ${name}(c *web.Context) {}`
        : `func ${name}(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(${NET}) {\n\t\tnext.ServeHTTP(w, r)\n\t})\n}`,
    );
    return name;
  }
  private mw(scope: Scope, before: string[]): string {
    if (this.chance("libMw", 3) && this.lib !== "mux") {
      return this.pick(
        this.lib === "gin"
          ? ["web.Recovery()", "web.Logger()"]
          : ["middleware.Logger", "middleware.Timeout(5)"],
      );
    }
    if (this.chance("inlineMw", 3)) {
      return `\n${this.mwBody()}`;
    }
    if (this.chance("mwStack", 3) && this.lib !== "gin") {
      const name = this.named(scope, "stack");
      const [a, b] = [this.mwDecl(scope), this.mwDecl(scope)];
      this.declare(
        scope,
        `func ${name}(next http.Handler) http.Handler {\n\treturn ${a}(${b}(next))\n}`,
      );
      return name;
    }
    if (this.chance("closureMw", 3)) {
      const v = this.id("cm");
      before.push(`${v} := ${this.mwBody()}`);
      return v;
    }
    if (this.chance("factoryMw", 2)) {
      const name = this.named(scope, "f");
      const arg = this.any(2);
      this.declare(
        scope,
        `func ${name}(${arg ? "s string" : ""}) ${this.mwType} {\n\treturn ${indent(this.mwBody()).trim()}\n}`,
      );
      return `${name}(${arg ? '"x"' : ""})`;
    }
    if (this.chance("methodMw", 3)) {
      const { v, type } = this.struct(scope, before);
      const name = this.named(scope, "n");
      this.declare(
        scope,
        this.lib === "gin"
          ? `func (t *${type}) ${name}(c *web.Context) {}`
          : `func (t *${type}) ${name}(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(${NET}) {\n\t\tnext.ServeHTTP(w, r)\n\t})\n}`,
      );
      return `${v}.${name}`;
    }
    return this.mwDecl(scope);
  }
  private mws(scope: Scope, before: string[], most: number): string[] {
    return Array.from({ length: 1 + this.rnd(most) }, () =>
      this.mw(scope, before),
    );
  }

  // Paths. Every one is new, so two routes don't clash.

  private seg(): string {
    const own = this.id("p");
    if (this.chance("oddPath", 3)) {
      return this.pick(
        {
          gin: [own, `/${own}/`, `/${own}/:user-id/x`],
          chi: [`/${own}/`, `/${own}/{id}/x`, `/${own}/{id:[0-9a-z]+}`],
          mux: [`/${own}/`, `/${own}/{id}/x`, `/${own}/{$}`],
        }[this.lib],
      );
    }
    if (this.chance("subtree", 3)) {
      return {
        gin: `/${own}/*rest`,
        chi: `/${own}/*`,
        mux: `/${own}/{rest...}`,
      }[this.lib];
    }
    return `/${own}${this.chance("param", 2) ? (this.lib === "gin" ? "/:id" : "/{id}") : ""}`;
  }
  private pathText(scope: Scope, path: string, before: string[]): string {
    if (!this.chance("pathConst", 2)) {
      return `"${path}"`;
    }
    if (this.any(2)) {
      const c = this.named(scope, "c");
      this.declare(scope, `const ${c} = "${path}"`);
      return c;
    }
    const cut = path.lastIndexOf("/");
    const v = this.id("q");
    before.push(`${v} := "${path.slice(0, cut)}"`);
    return `${v} + "${path.slice(cut)}"`;
  }

  // Statements that register on a router.

  /** One route written out. `mux` paths start with the prefix the router is served under without a StripPrefix. */
  private route(
    r: Router,
    scope: Scope,
    given?: { path?: string; handler?: string },
  ): string[] {
    const before: string[] = [];
    if (this.lib === "gin") {
      const mws =
        given?.handler === undefined && this.chance("routeMw", 2)
          ? this.mws(scope, before, 2)
          : [];
      const h = given?.handler ?? this.handler(scope, before);
      const path = given?.path ?? this.pathText(scope, this.seg(), before);
      const spread = this.chance("useSpread", 5);
      if (spread) {
        const s = this.id("hs");
        before.push(`${s} := []web.HandlerFunc{${[...mws, h].join(", ")}}`);
        return [...before, `${r.name}.GET(${path}, ${s}...)`];
      }
      const more = this.chance("chained", 3)
        ? `.POST("${this.seg()}", ${this.funcDecl(scope)})`
        : "";
      return [
        ...before,
        `${r.name}.${this.pick(["GET", "POST"])}(${[path, ...mws, h].join(", ")})${more}`,
      ];
    }
    if (this.lib === "chi") {
      const h = given?.handler ?? this.handler(scope, before);
      const path = given?.path ?? this.pathText(scope, this.seg(), before);
      const on = this.chance("routeMw", 2)
        ? `${r.name}.With(${this.mws(scope, before, 2).join(", ")})`
        : r.name;
      return [...before, `${on}.${this.pick(["Get", "Post"])}(${path}, ${h})`];
    }
    const method = this.any(4) ? "" : `${this.pick(["GET", "POST"])} `;
    const written = given?.path ?? `"${method}${r.prefix}${this.seg()}"`;
    if (given?.handler !== undefined) {
      return [`${r.name}.HandleFunc(${written}, ${given.handler})`];
    }
    if (this.chance("chainHelper", 3)) {
      this.chainName ??= this.declareChain();
      const h = this.handler(scope, before);
      const mws = this.mws(scope, before, 2).join(", ");
      return [
        ...before,
        `${r.name}.Handle(${written}, ${this.chainName}(http.HandlerFunc(${h}), ${mws}))`,
      ];
    }
    if (this.chance("routeMw", 2)) {
      let h = this.httpHandler(scope, before);
      for (const m of this.mws(scope, before, 2)) {
        h = `${m.startsWith("\n") ? this.mwDecl(scope) : m}(${h})`;
      }
      return [...before, `${r.name}.Handle(${written}, ${h})`];
    }
    if (this.any(3)) {
      const h = this.httpHandler(scope, before);
      return [...before, `${r.name}.Handle(${written}, ${h})`];
    }
    const h = this.handler(scope, before);
    return [...before, `${r.name}.HandleFunc(${written}, ${h})`];
  }
  private chainName: string | null = null;
  private declareChain(): string {
    this.decls.main?.push(
      `func chain(h http.Handler, mws ...${MWT}) http.Handler {\n\tfor _, m := range mws {\n\t\th = m(h)\n\t}\n\treturn h\n}`,
    );
    return "chain";
  }
  private use(r: Router, scope: Scope): string[] {
    if (this.lib === "mux") {
      return this.route(r, scope);
    }
    const before: string[] = [];
    if (this.chance("useSpread", 2)) {
      const s = this.id("ms");
      const all = this.mws(scope, before, 2);
      return [
        ...before,
        `${s} := []${this.mwType}{${all.join(", ")}}`,
        `${r.name}.Use(${s}...)`,
      ];
    }
    if (this.chance("pkgMws", 2)) {
      const s = this.named(scope, "ms");
      this.declare(
        scope,
        `var ${s} = []${this.mwType}{${this.mwDecl(scope)}, ${this.mwDecl(scope)}}`,
      );
      return [`${r.name}.Use(${s}...)`];
    }
    if (this.chance("loopMws", 2)) {
      const m = this.id("m");
      const all = this.mws(scope, before, 2);
      return [
        ...before,
        `for _, ${m} := range []${this.mwType}{${all.join(", ")}} {\n\t${r.name}.Use(${m})\n}`,
      ];
    }
    const all = this.mws(scope, before, this.on.has("useMany") ? 3 : 1);
    if (this.chance("branchUse", 2)) {
      return [
        ...before,
        `if ${this.env()} {\n\t${r.name}.Use(${indent(all.join(", ")).trim()})\n}`,
      ];
    }
    return [...before, `${r.name}.Use(${all.join(", ")})`];
  }

  private paramType(r: Router): string {
    return r.type;
  }
  /** A function that registers on a router, declared in the scope, and how to call it. */
  private helper(
    r: Router,
    scope: Scope,
    inside?: (own: Router, scope: Scope) => string[],
  ): (on: string) => string {
    const inner: Scope = this.chance("helperPkg", 2)
      ? { ...scope, pkg: "api", depth: scope.depth + 1, self: null }
      : { ...scope, depth: scope.depth + 1, self: null };
    const own: Router = { ...r, name: this.pick(["r", "rg", "g"]) };
    const name = this.named(inner, "reg");
    const lines =
      inside?.(own, inner) ?? this.body(own, inner, 1 + this.rnd(2));
    const early = this.chance("earlyReturn", 2)
      ? [`if ${this.env()} {\n\treturn\n}`]
      : [];
    const all = [...early, ...lines];
    const from = inner.pkg !== scope.pkg ? `${inner.pkg}.` : "";
    if (this.chance("helperMethod", 2)) {
      const type = this.named(inner, "t");
      this.declare(inner, `type ${type} struct{}`);
      this.declare(
        inner,
        `func (t *${type}) ${name}(${own.name} ${this.paramType(r)}) {\n${indent(all.join("\n"))}\n}`,
      );
      return (on) => `(&${from}${type}{}).${name}(${on})`;
    }
    this.declare(
      inner,
      `func ${name}(${own.name} ${this.paramType(r)}) {\n${indent(all.join("\n"))}\n}`,
    );
    return (on) => `${from}${name}(${on})`;
  }

  /** A new group on the router, given as statements and the group's own variable. */
  private group(
    r: Router,
    scope: Scope,
    name = this.id("g"),
  ): { lines: string[]; router: Router } {
    const before: string[] = [];
    if (this.lib === "gin") {
      const mws = this.chance("groupMw", 2) ? this.mws(scope, before, 2) : [];
      return {
        lines: [
          ...before,
          `${name} := ${r.name}.Group(${[`"/${this.id("s")}"`, ...mws].join(", ")})`,
        ],
        router: { name, type: "*web.RouterGroup", prefix: "" },
      };
    }
    if (this.lib === "chi") {
      return {
        lines: [
          ...before,
          `${name} := ${r.name}.With(${this.mws(scope, before, 2).join(", ")})`,
        ],
        router: { name, type: "chi.Router", prefix: "" },
      };
    }
    const at = `/${this.id("s")}`;
    const strip = this.any(3);
    const lines = [`${name} := http.NewServeMux()`];
    const wrap = this.chance("mountWrapped", 2) ? this.mwDecl(scope) : null;
    const inner = wrap === null ? name : `${wrap}(${name})`;
    lines.push(
      strip
        ? `${r.name}.Handle("${r.prefix}${at}/", ${inner})`
        : `${r.name}.Handle("${r.prefix}${at}/", http.StripPrefix("${r.prefix}${at}", ${inner}))`,
    );
    return {
      lines,
      router: {
        name,
        type: "*http.ServeMux",
        prefix: strip ? `${r.prefix}${at}` : "",
      },
    };
  }

  private body(r: Router, scope: Scope, most: number): string[] {
    const lines: string[] = [];
    if (this.chance("use", 2)) {
      lines.push(...this.use(r, scope));
    }
    for (let i = 0; i < most; i += 1) {
      lines.push(...this.statement(r, scope));
    }
    if (lines.length === 0 || this.any(3)) {
      lines.push(...this.route(r, scope));
    }
    return lines;
  }

  /** A statement of one of the features this program has, or a plain route. */
  private statement(r: Router, scope: Scope): string[] {
    const able = (Object.keys(this.statements) as Feature[]).filter((f) =>
      this.on.has(f),
    );
    if (able.length === 0 || scope.depth > 2 || this.any(4)) {
      return this.route(r, scope);
    }
    return this.statements[this.pick(able)]?.(r, scope) ?? this.route(r, scope);
  }

  private readonly statements: Partial<
    Record<Feature, (r: Router, scope: Scope) => string[] | null>
  > = {
    useLate: (r, s) =>
      this.lib === "gin"
        ? [...this.route(r, s), ...this.use(r, s), ...this.route(r, s)]
        : null,
    group: (r, s) => {
      const inner = { ...s, depth: s.depth + 1 };
      if (this.lib !== "chi") {
        const g = this.group(r, s);
        return [...g.lines, ...this.body(g.router, inner, 1 + this.rnd(2))];
      }
      const own: Router = {
        name: this.pick(["r", "g"]),
        type: "chi.Router",
        prefix: "",
      };
      const body = indent(this.body(own, inner, 1 + this.rnd(2)).join("\n"));
      return [
        this.any(2)
          ? `${r.name}.Group(func(${own.name} chi.Router) {\n${body}\n})`
          : `${r.name}.Route("/${this.id("s")}", func(${own.name} chi.Router) {\n${body}\n})`,
      ];
    },
    groupNested: (r, s) => {
      const a = this.group(r, s);
      const b = this.group(a.router, s);
      return [
        ...a.lines,
        ...b.lines,
        ...this.route(a.router, s),
        ...this.route(b.router, s),
      ];
    },
    groupChain: (r, s) =>
      this.lib === "gin"
        ? [
            `${r.name}.Group("/${this.id("s")}").GET("${this.seg()}", ${this.funcDecl(s)})`,
          ]
        : null,
    helper: (r, s) => [this.helper(r, s)(r.name)],
    helperNested: (r, s) => [
      this.helper(r, s, (own, inner) => [
        ...this.route(own, inner),
        this.helper(own, inner)(own.name),
        ...this.route(own, inner),
      ])(r.name),
    ],
    helperUse: (r, s) =>
      this.lib === "mux"
        ? null
        : [
            this.helper(r, s, (own, inner) => this.use(own, inner))(r.name),
            ...this.route(r, s),
          ],
    helperTwice: (r, s) => {
      const a = this.group(r, s);
      const b = this.group(r, s);
      if (a.router.prefix !== b.router.prefix) {
        return null;
      }
      const call = this.helper(a.router, s);
      return [
        ...a.lines,
        ...b.lines,
        call(a.router.name),
        ...(this.any(2) ? this.use(a.router, s) : []),
        call(b.router.name),
      ];
    },
    helperPath: (r, s) => {
      const name = this.named(s, "add");
      const own = { ...r, name: "r" };
      const before: string[] = [];
      this.declare(
        s,
        `func ${name}(r ${this.paramType(r)}, path string, h ${this.handlerType}) {\n${indent(this.route(own, s, { path: this.lib === "mux" ? `"GET ${r.prefix}" + path` : "path", handler: "h" }).join("\n"))}\n}`,
      );
      const [a, b] = [this.handler(s, before), this.handler(s, before)];
      return [
        ...before,
        `${name}(${r.name}, "${this.seg()}", ${a})`,
        `${name}(${r.name}, "${this.seg()}", ${b})`,
      ];
    },
    helperHandler: (r, s) => {
      const name = this.named(s, "add");
      const before: string[] = [];
      const again = this.any(2);
      const path = this.lib === "mux" ? `"GET ${r.prefix}" + path` : "path";
      const w = this.wrapped(s, before, "h");
      this.declare(
        s,
        `func ${name}(r ${this.paramType(r)}, path string, h ${this.handlerType}) {\n${indent([...(again ? [`h = ${w}`] : []), ...this.route({ ...r, name: "r" }, s, { path, handler: again ? "h" : w })].join("\n"))}\n}`,
      );
      const [a, b] = [this.handler(s, before), this.handler(s, before)];
      return [
        ...before,
        `${name}(${r.name}, "${this.seg()}", ${a})`,
        `${name}(${r.name}, "${this.seg()}", ${b})`,
      ];
    },
    helperMws: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const name = this.named(s, "reg");
      const own = { ...r, name: "r" };
      const before: string[] = [];
      const variadic = this.any(2);
      const use = variadic ? "r.Use(mws...)" : "r.Use(m)";
      this.declare(
        s,
        `func ${name}(r ${this.paramType(r)}, ${variadic ? `mws ...${this.mwType}` : `m ${this.mwType}`}) {\n${indent([use, ...this.route(own, s)].join("\n"))}\n}`,
      );
      const a = this.group(r, s);
      const b = this.group(r, s);
      return [
        ...a.lines,
        `${name}(${[a.router.name, ...this.mws(s, before, variadic ? 2 : 1)].join(", ")})`,
        ...b.lines,
        ...(this.any(2)
          ? [
              ...before.splice(0),
              `${name}(${b.router.name}, ${this.mw(s, before)})`,
            ]
          : this.route(b.router, s)),
      ].flatMap((l) => [...before.splice(0), l]);
    },
    retGroup: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const name = this.named(s, "newg");
      const g = this.group({ ...r, name: "r" }, s, "g");
      const more = this.any(2) ? this.route(g.router, s) : [];
      this.declare(
        s,
        `func ${name}(r ${this.paramType(r)}) ${g.router.type} {\n${indent([...g.lines, ...more, "return g"].join("\n"))}\n}`,
      );
      const v = this.id("g");
      return [
        `${v} := ${name}(${r.name})`,
        ...this.body({ ...g.router, name: v }, { ...s, depth: s.depth + 1 }, 1),
      ];
    },
    retClosure: (r, s) => {
      const name = this.named(s, "opt");
      const own = { ...r, name: "r" };
      this.declare(
        s,
        `func ${name}() func(${this.paramType(r)}) {\n\treturn func(r ${this.paramType(r)}) {\n${indent(indent(this.body(own, { ...s, depth: s.depth + 1 }, 1).join("\n")))}\n\t}\n}`,
      );
      return this.any(2)
        ? [`${name}()(${r.name})`]
        : (() => {
            const v = this.id("fn");
            return [
              `${v} := ${name}()`,
              ...this.route(r, s),
              `${v}(${r.name})`,
            ];
          })();
    },
    closure: (r, s) => {
      const v = this.id("add");
      const before: string[] = [];
      const inner = this.route(r, s, {
        path: this.lib === "mux" ? `"GET ${r.prefix}" + path` : "path",
        handler: this.any(2) ? "h" : this.wrapped(s, before, "h"),
      });
      return [
        `${v} := func(path string, h ${this.handlerType}) {\n${indent(inner.join("\n"))}\n}`,
        `${v}("${this.seg()}", ${this.funcDecl(s)})`,
        ...this.statement(r, { ...s, depth: s.depth + 1 }),
        `${v}("${this.seg()}", ${this.funcDecl(s)})`,
      ];
    },
    closureUse: (r, s) => {
      if (this.lib !== "gin") {
        return null;
      }
      const v = this.id("fn");
      return [
        `${v} := func() {\n${indent([...this.use(r, s), ...this.route(r, s)].join("\n"))}\n}`,
        ...this.route(r, s),
        `${v}()`,
        ...this.route(r, s),
      ];
    },
    fieldRouter: (r, s) => {
      const type = this.named(s, "Srv");
      const v = this.id("srv");
      const name = this.named(s, "routes");
      const f = s.pkg === "main" ? "r" : "R";
      this.declare(s, `type ${type} struct {\n\t${f} ${r.type}\n}`);
      const more = this.any(2);
      this.declare(
        s,
        `func (s *${type}) ${name}() {\n${indent(this.body({ ...r, name: `s.${f}` }, { ...s, depth: s.depth + 1 }, 1).join("\n"))}\n}`,
      );
      return [
        `${v} := &${type}{${f}: ${r.name}}`,
        ...(more ? this.route({ ...r, name: `${v}.${f}` }, s) : []),
        `${v}.${name}()`,
      ];
    },
    /** A server whose routes are registered in a method other than the one that sets its router. */
    fieldSet: (r, s) => {
      const srv = this.server(r, s);
      if (srv === null) {
        return null;
      }
      const name = this.id("routes");
      const body = this.body(srv.inside, { ...s, depth: 1 }, 1);
      this.declare(
        s,
        `func (s *${srv.type}) ${name}() {\n${indent(body.join("\n"))}\n}`,
      );
      return [
        ...srv.lines,
        ...(this.any(2) ? this.route(srv.outside, s) : []),
        `${srv.v}.${name}()`,
      ];
    },
    /** A server's method that registers the path and handler each of its callers passes. */
    fieldAdd: (r, s) => {
      const srv = this.server(r, s);
      if (srv === null) {
        return null;
      }
      const add = this.id("add");
      const before: string[] = [];
      const declare = (name: string, given: string, lines: string[]): void =>
        this.declare(
          s,
          `func (s *${srv.type}) ${name}(${given}, h ${this.handlerType}) {\n${indent(lines.join("\n"))}\n}`,
        );
      declare(add, "path string", this.routeGiven(srv.inside, s));
      const call = (name: string, given = `"${this.seg()}"`): string =>
        `${srv.v}.${name}(${given}, ${this.handler(s, before)})`;
      const more = this.pick([
        (): string[] => [call(add)],
        // A method that calls the first with its own caller's path.
        () => {
          const under = this.id("add");
          declare(under, "path string", [
            `s.${add}("/${this.id("s")}"+path, h)`,
          ]);
          return [call(under), call(add), call(under)];
        },
        () => [
          `for _, p := range []string{"/${this.id("p")}", "/${this.id("p")}"} {\n\t${srv.v}.${add}(p, ${this.funcDecl(s)})\n}`,
        ],
        () => {
          const lines = this.underPrefix(srv.inside);
          if (lines === null) {
            return [call(add)];
          }
          const under = this.id("under");
          declare(under, "prefix, path string", lines);
          const given = (): string => `"/${this.id("s")}", "/${this.id("p")}"`;
          return [call(under, given()), call(under, given())];
        },
      ])();
      const first = call(add);
      return [...srv.lines, ...before, first, ...more];
    },
    /** A server's method that mounts what each of its callers passes. */
    fieldMount: (r, s) => {
      const srv = this.lib === "gin" ? null : this.server(r, s);
      if (srv === null) {
        return null;
      }
      const name = this.id("mount");
      const at = this.lib === "chi" ? "at" : `"${r.prefix}"+at`;
      this.declare(
        s,
        `func (s *${srv.type}) ${name}(at string, sub http.Handler) {\n\t${
          this.lib === "chi"
            ? `${srv.inside.name}.Mount(at, sub)`
            : `${srv.inside.name}.Handle(${at}+"/", http.StripPrefix(${at}, sub))`
        }\n}`,
      );
      const mounted = Array.from({ length: 1 + this.rnd(2) }, () => {
        const sub = this.router(s);
        return [
          ...sub.lines,
          ...this.body(sub.router, { ...s, depth: 1 }, 1),
          `${srv.v}.${name}("/${this.id("s")}", ${sub.router.name})`,
        ];
      });
      return [...srv.lines, ...mounted.flat()];
    },
    /** A function that registers what each of its callers passes on a router in a package's variable. */
    pkgAdd: (r, s) => {
      const isPackages = r.name === "router";
      if (s.depth > 0 || (this.lib === "gin" && !isPackages)) {
        return null;
      }
      const name = this.id("add");
      const own: Router = isPackages
        ? r
        : { ...r, name: this.id("pub"), prefix: "" };
      if (!isPackages) {
        const built =
          this.lib === "chi" ? "chi.NewRouter()" : "http.NewServeMux()";
        this.declare(s, `var ${own.name} = ${built}`);
      }
      this.declare(
        s,
        `func ${name}(path string, h ${this.handlerType}) {\n${indent(this.routeGiven(own, s).join("\n"))}\n}`,
      );
      const before: string[] = [];
      const calls = Array.from(
        { length: 2 },
        () => `${name}("${this.seg()}", ${this.handler(s, before)})`,
      );
      return [
        ...before,
        ...calls,
        ...(isPackages ? [] : this.mountOn(r, own.name, s)),
      ];
    },
    fieldEmbedded: (r, s) => {
      const type = this.named(s, "Emb");
      const v = this.id("app");
      const f = r.type.replace(/^\*/, "").split(".")[1];
      this.declare(s, `type ${type} struct {\n\t${r.type}\n}`);
      return [
        `${v} := &${type}{${f}: ${r.name}}`,
        ...this.route({ ...r, name: v }, s),
      ];
    },
    fieldMw: (r, s) => {
      const type = this.named(s, "Deps");
      const v = this.id("d");
      const before: string[] = [];
      const m = this.mw(s, before);
      this.declare(s, `type ${type} struct {\n\tguard ${this.mwType}\n}`);
      if (this.lib === "gin") {
        return [
          ...before,
          `${v} := &${type}{guard: ${m}}`,
          `${r.name}.GET("${this.seg()}", ${v}.guard, ${this.funcDecl(s)})`,
        ];
      }
      if (this.lib === "chi") {
        return [
          ...before,
          `${v} := &${type}{guard: ${m}}`,
          `${r.name}.With(${v}.guard).Get("${this.seg()}", ${this.funcDecl(s)})`,
        ];
      }
      return [
        ...before,
        `${v} := &${type}{guard: ${m}}`,
        `${r.name}.Handle("GET ${r.prefix}${this.seg()}", ${v}.guard(http.HandlerFunc(${this.funcDecl(s)})))`,
      ];
    },
    fieldHandler: (r, s) => {
      const type = this.named(s, "Hs");
      const v = this.id("d");
      const before: string[] = [];
      this.declare(
        s,
        `type ${type} struct {\n\tlist ${this.handlerType}\n\tshow ${this.handlerType}\n}`,
      );
      const [a, b] = [this.handler(s, before), this.handler(s, before)];
      return [
        ...before,
        `${v} := &${type}{list: ${a}, show: ${b}}`,
        ...this.routeTo(r, `${v}.list`),
        ...this.routeTo(r, `${v}.show`),
      ];
    },
    reassignRouter: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const v = this.id("g");
      const a = this.group(r, s, v);
      const next = this.group(a.router, s, v).lines.map((l) =>
        l.replace(`${v} := `, `${v} = `),
      );
      return [
        ...a.lines,
        ...this.route(a.router, s),
        ...next,
        ...this.route(a.router, s),
      ];
    },
    shadow: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const g = this.group(r, s, "in");
      return [
        `{\n${indent([...g.lines, ...this.body(g.router, { ...s, depth: s.depth + 1 }, 1)].join("\n"))}\n}`,
      ];
    },
    branchRoute: (r, s) => {
      const other = this.any(2)
        ? ` else {\n${indent(this.body(r, { ...s, depth: s.depth + 1 }, 1).join("\n"))}\n}`
        : "";
      return [
        `if ${this.env()} {\n${indent(this.body(r, { ...s, depth: s.depth + 1 }, 1).join("\n"))}\n}${other}`,
      ];
    },
    branchRouter: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const a = this.group(r, s);
      const b = this.group(r, s);
      const v = this.id("g");
      return [
        ...a.lines,
        ...b.lines,
        `${v} := ${a.router.name}`,
        `if ${this.env()} {\n\t${v} = ${b.router.name}\n}`,
        ...this.route({ ...a.router, name: v }, s),
      ];
    },
    loopPaths: (r, s) => {
      const p = this.id("p");
      const h = this.funcDecl(s);
      return [
        `for _, ${p} := range []string{"/${this.id("p")}", "/${this.id("p")}"} {\n${indent(this.route(r, s, { path: this.lib === "mux" ? `"GET ${r.prefix}" + ${p}` : p, handler: h }).join("\n"))}\n}`,
      ];
    },
    loopTable: (r, s) => {
      const t = this.id("rt");
      const before: string[] = [];
      const row = (): string =>
        `\t{"${this.seg()}", ${indent(this.handler(s, before)).trim()}},`;
      const rows = [row(), row()];
      return [
        ...before,
        `for _, ${t} := range []struct {\n\tpath string\n\th ${this.handlerType}\n}{\n${rows.join("\n")}\n} {\n${indent(this.route(r, s, { path: this.lib === "mux" ? `"GET ${r.prefix}" + ${t}.path` : `${t}.path`, handler: `${t}.h` }).join("\n"))}\n}`,
      ];
    },
    loopGroups: (r, s) => {
      const a = this.group(r, s);
      const b = this.group(r, s);
      if (a.router.prefix !== b.router.prefix) {
        return null;
      }
      const g = this.id("g");
      return [
        ...a.lines,
        ...b.lines,
        `for _, ${g} := range []${a.router.type}{${a.router.name}, ${b.router.name}} {\n${indent([...(this.any(2) ? this.use({ ...a.router, name: g }, s) : []), ...this.route({ ...a.router, name: g }, s)].join("\n"))}\n}`,
      ];
    },
    loopFuncs: (r, s) => {
      const f = this.id("fn");
      const names = [this.helper(r, s), this.helper(r, s)].map((call) =>
        call("@").replace("(@)", ""),
      );
      return [
        `for _, ${f} := range []func(${r.type}){${names.join(", ")}} {\n\t${f}(${r.name})\n}`,
      ];
    },
    optionFuncs: (r, s) => {
      const name = this.named(s, "apply");
      this.declare(
        s,
        `func ${name}(r ${r.type}, opts ...func(${r.type})) {\n\tfor _, o := range opts {\n\t\to(r)\n\t}\n}`,
      );
      return [
        `${name}(${r.name}, ${this.helper(r, s)("@").replace("(@)", "")})`,
        ...this.route(r, s),
      ];
    },
    mount: (r, s) => this.mounted(r, s, false),
    mountTwice: (r, s) => this.mounted(r, s, true),
    mountDeep: (r, s) => {
      const a = this.router(s);
      const b = this.router(s);
      return [
        ...a.lines,
        ...b.lines,
        ...this.route(b.router, s),
        ...this.mountOn(a.router, b.router.name, s),
        ...this.route(a.router, s),
        ...this.mountOn(r, a.router.name, s),
      ];
    },
    retRouter: (r, s) => {
      if (this.lib === "gin") {
        return null;
      }
      const inner: Scope = this.chance("helperPkg", 2)
        ? { ...s, pkg: "api" }
        : s;
      const name = this.named(inner, "new");
      const own = this.router(inner, "r");
      const wrap = this.any(2) ? this.mwDecl(inner) : null;
      this.declare(
        inner,
        `func ${name}() ${wrap === null ? own.router.type : "http.Handler"} {\n${indent([...own.lines, ...this.body(own.router, { ...inner, depth: s.depth + 1 }, 1), `return ${wrap === null ? "r" : `${wrap}(r)`}`].join("\n"))}\n}`,
      );
      return this.mountOn(
        r,
        `${inner.pkg !== s.pkg ? `${inner.pkg}.` : ""}${name}()`,
        s,
      );
    },
    builtTwice: (r, s) => {
      const inner = { ...s, depth: s.depth + 1 };
      const outer = this.group(r, s);
      const on = this.lib === "gin" ? [r, outer.router] : [r, r];
      const { lines, build, type } = this.builder(s);
      const made = on.map((one) => {
        const name = this.id("b");
        lines.push(
          `${name} := ${build}(${this.lib === "gin" ? one.name : ""})`,
        );
        return { name, type, prefix: "" };
      });
      const body = made.flatMap((one) => [
        ...(this.any(3) ? this.use(one, s) : []),
        ...(this.any(3) ? [] : this.body(one, inner, 1)),
        `_ = ${one.name}`,
      ]);
      const mounts =
        this.lib === "gin"
          ? []
          : made.flatMap((one) => this.mountOn(r, one.name, s));
      return [
        ...(this.lib === "gin" ? outer.lines : []),
        ...lines,
        ...(this.any(2) ? [...body, ...mounts] : [...mounts, ...body]),
      ];
    },
    builtInLoop: (r, s) => {
      if (this.lib === "gin") {
        return null;
      }
      const { lines, build, type } = this.builder(s);
      const last = { name: this.id("b"), type, prefix: "" };
      const mount = {
        chi: `${r.name}.Mount(at, ${last.name})`,
        mux: `${r.name}.Handle("${r.prefix}"+at+"/", http.StripPrefix("${r.prefix}"+at, ${last.name}))`,
      }[this.lib];
      const inLoop = this.any(3) ? this.route(last, s) : [];
      return [
        ...lines,
        `var ${last.name} ${type}`,
        `for _, at := range []string{"/${this.id("s")}", "/${this.id("s")}"} {\n${indent([`${last.name} = ${build}()`, ...inLoop, mount].join("\n"))}\n}`,
        ...(this.any(3) ? [] : this.route(last, s)),
      ];
    },
    /** `func under(r *gin.Engine, v string) *gin.RouterGroup { return r.Group("/" + v) }`, called some times on one router. */
    underPath: (r, s) => {
      const { lines, build, type } = this.pathBuilder(r, s);
      const inner = { ...s, depth: s.depth + 1 };
      const register = this.helper({ name: "", type, prefix: "" }, s);
      const calls = Array.from(
        { length: 2 + this.rnd(2) },
        () => `${build}(${r.name}, "${this.id("v")}")`,
      );
      const name = (at: number): string => `${calls[at] ?? ""}`;
      const stored = (): string[] => {
        const names = calls.map(() => this.id("u"));
        const uses = names.flatMap((v) => {
          const one = { name: v, type, prefix: "" };
          return [
            ...(this.any(3) ? this.use(one, s) : []),
            ...(this.any(2) ? this.body(one, inner, 1) : [register(v)]),
            `_ = ${v}`,
          ];
        });
        return [...names.map((v, at) => `${v} := ${name(at)}`), ...uses];
      };
      const kept = (): string[] => {
        const of = this.named(s, "Groups");
        const v = this.id("gs");
        const fields = calls.map((_, at) => `f${at}`);
        this.declare(
          s,
          `type ${of} struct {\n\t${fields.join(", ")} ${type}\n}`,
        );
        return [
          `${v} := &${of}{${fields.map((f, at) => `${f}: ${name(at)}`).join(", ")}}`,
          ...fields.flatMap((f) =>
            this.route({ name: `${v}.${f}`, type, prefix: "" }, s),
          ),
        ];
      };
      const uses = this.pick([
        stored,
        kept,
        () => calls.map((call) => register(call)),
        () =>
          calls.flatMap((call) =>
            this.route({ name: call, type, prefix: "" }, s),
          ),
      ]);
      return [...lines, ...uses()];
    },
    /** A function that takes its router and base path in a struct, as generated servers do, with calls that fill it differently. */
    givenOptions: (r, s) => {
      const type = {
        gin: "web.IRouter",
        chi: "chi.Router",
        mux: "*http.ServeMux",
      }[this.lib];
      const isBuilt = this.lib !== "gin" && this.any(2);
      const isPointer = this.any(3);
      const [of, build, helper] = ["Options", "with", "fromMux"].map((one) =>
        this.named(s, one),
      );
      const [open, result] = [isPointer ? "&" : "", isBuilt ? type : ""];
      const back = isBuilt ? "return " : "";
      const inner = this.router(s, "r").lines.join("\n");
      const on: Router = {
        name: isBuilt || this.any(2) ? "r" : "o.Router",
        type,
        prefix: "",
      };
      const make = `{\n\t${inner.replace(":=", "=")}\n}`;
      const wrap =
        this.lib === "chi" ? `r = r.With(${this.mwDecl(s)})` : "_ = r";
      const check = this.pick([
        `if r == nil ${make}`,
        `if nil == r ${make}`,
        `if r == nil ${make} else {\n\t${wrap}\n}`,
        `if r != nil {\n\t${wrap}\n} else ${make}`,
      ]);
      const before = {
        true: `r := o.Router\n${check}`,
        false: on.name === "r" ? "r := o.Router" : "",
      }[`${isBuilt}`];
      const routes = Array.from({ length: 1 + this.rnd(2) }).flatMap(() => {
        const own = this.lib === "mux" ? '"GET " + ' : "";
        const path = `${own}o.Base + "/${this.id("p")}"`;
        const lines = this.route(on, s, { path, handler: this.funcDecl(s) });
        return this.lib === "chi" && on.name === "r" && this.any(2)
          ? [`r.Group(func(r chi.Router) {\n${indent(lines.join("\n"))}\n})`]
          : lines;
      });
      this.declare(
        s,
        `type ${of} struct {\n\tBase string\n\tRouter ${type}\n}`,
      );
      this.declare(
        s,
        `func ${build}(o ${isPointer ? "*" : ""}${of}) ${result} {\n${indent([before, ...routes, isBuilt ? "return r" : ""].filter((line) => line !== "").join("\n"))}\n}`,
      );
      // Generated code has this helper whether or not the program calls it.
      const hasHelper = this.any(2);
      if (hasHelper) {
        this.declare(
          s,
          `func ${helper}(r ${type}) ${result} {\n\t${back}${build}(${open}${of}{Router: r})\n}`,
        );
      }
      return Array.from({ length: 1 + this.rnd(3) }).flatMap(() => {
        const base = `"${r.prefix}/${this.id("v")}"`;
        if (hasHelper && this.any(4)) {
          return [`${helper}(${r.name})`];
        }
        const isGiven = !isBuilt || this.any(2);
        const router = isGiven ? [`Router: ${r.name}`] : [];
        const o = this.id("o");
        const written = (more: readonly string[]): string =>
          `${of}{${[...router, ...more].join(", ")}}`;
        const fill = this.pick([
          "base",
          "none",
          "variable",
          "later",
          "loop",
          "list",
        ]);
        const other = `"${r.prefix}/${this.id("v")}"`;
        const [lines, passed] = {
          list: [[], `${open}${o}`],
          base: [[], `${open}${written([`Base: ${base}`])}`],
          none: [[], `${open}${written([])}`],
          variable: [[`${o} := ${written([`Base: ${base}`])}`], `${open}${o}`],
          later: [
            [`${o} := ${written([])}`, `${o}.Base = ${base}`],
            `${open}${o}`,
          ],
          loop: [[], `${open}${written(["Base: at"])}`],
        }[fill] as [string[], string];
        const isKept = this.any(6);
        const kept = this.id("add");
        const call = `${isKept ? kept : build}(${passed})`;
        const uses = isGiven ? [call] : this.mountOn(r, call, s);
        const over = {
          loop: `at := range []string{${base}, ${other}}`,
          list: `${o} := range []${of}{${written([`Base: ${base}`])}, ${written([`Base: ${other}`])}}`,
        }[fill as string];
        return [
          ...(isKept ? [`${kept} := ${build}`] : []),
          ...lines,
          ...(over === undefined
            ? uses
            : [`for _, ${over} {\n${indent(uses.join("\n"))}\n}`]),
        ];
      });
    },
    /** Routers handed to a function that gives something back, in each combination of what goes in, what comes out, how often it is called and where the result goes. */
    handedOn: (r, s) => {
      const lines: string[] = [];
      const isGin = this.lib === "gin";
      const router = isGin ? "web.IRouter" : r.type;
      const base = isGin ? router : "http.Handler";
      const forms = ["one", "list", "field"] as const;
      const type = this.pick([router, base]);
      const first = this.passing(s, lines, { type, form: this.pick(forms) });
      const second = this.any(3)
        ? this.passing(s, lines, { type: base, form: this.pick(forms) })
        : null;
      const known = this.handedRouter(r, s, lines);
      const given = {
        once: () => [known],
        same: () => [known, known],
        different: () => [known, this.handedRouter(r, s, lines)],
        lost: () => [known, this.lostRouter(r, s, type)],
      }[this.pick(["once", "same", "different", "lost"] as const)]();
      const made = (this.any(2) ? given : [...given].reverse()).map((value) => {
        const more =
          first.takesMore && this.any(2)
            ? [this.handedRouter(r, s, lines)]
            : [];
        const out = first.call(value, more);
        return second === null ? out : second.call(out, []);
      });
      const uses = this.putToUse(r, s, {
        made,
        type: (second ?? first).type,
      });
      return [...lines, ...uses];
    },
    /** A constructor that mounts the handler it is given on a router of its own. */
    ownRouter: (r, s) => {
      if (this.lib === "gin") {
        return null;
      }
      const own = this.router(s, "r");
      const inner = { ...s, depth: s.depth + 1 };
      const at = `/${this.id("s")}`;
      const name = this.named(s, "newApi");
      const type = this.named(s, "Api");
      const served = this.any(3) ? `${this.mwDecl(s)}(r)` : "r";
      const [result, value] = this.pick([
        ["http.Handler", served],
        [`*${type}`, `&${type}{Handler: ${served}}`],
      ] as const);
      this.declare(s, `type ${type} struct {\n\thttp.Handler\n}`);
      this.declare(
        s,
        `func ${name}(h http.Handler) ${result} {\n${indent([...own.lines, ...this.body(own.router, inner, 1), this.mountAt("r", `"${at}"`, "h"), `return ${value}`].join("\n"))}\n}`,
      );
      return Array.from({ length: 1 + this.rnd(2) }).flatMap(() => {
        const sub = this.router(s);
        return [
          ...sub.lines,
          ...this.route(sub.router, s),
          ...this.mountOn(r, `${name}(${sub.router.name})`, s),
        ];
      });
    },
    dead: (r, s) => {
      this.helper(r, s);
      return this.route(r, s);
    },
    /** `func handle(r, path, hs ...web.HandlerFunc) { r.GET(path, hs...) }`. */
    spreadParam: (r, s) => {
      if (this.lib !== "gin") {
        return null;
      }
      const name = this.named(s, "handle");
      const before: string[] = [];
      this.declare(
        s,
        `func ${name}(r ${r.type}, path string, hs ...web.HandlerFunc) {\n\tr.GET(path, hs...)\n}`,
      );
      return [
        ...before,
        `${name}(${r.name}, "${this.seg()}", ${this.mwDecl(s)}, ${this.funcDecl(s)})`,
        `${name}(${r.name}, "${this.seg()}", ${this.funcDecl(s)})`,
      ];
    },
    /** chi's callbacks given by name, as `r.Route("/users", s.userRoutes)`. */
    namedCallback: (r, s) => {
      const call = this.helper(r, s)("@").replace("(@)", "");
      if (this.lib !== "chi") {
        return [`${call}(${r.name})`];
      }
      return [
        this.any(2)
          ? `${r.name}.Route("/${this.id("s")}", ${call})`
          : `${r.name}.Group(${call})`,
      ];
    },
    withScope: (r, s) => {
      if (this.lib !== "chi") {
        return null;
      }
      const before: string[] = [];
      const own: Router = { name: "r", type: "chi.Router", prefix: "" };
      const on = `${r.name}.With(${this.mws(s, before, 2).join(", ")})`;
      const body = indent(
        this.body(own, { ...s, depth: s.depth + 1 }, 1).join("\n"),
      );
      return [
        ...before,
        this.any(2)
          ? `${on}.Route("/${this.id("s")}", func(r chi.Router) {\n${body}\n})`
          : `${on}.Group(func(r chi.Router) {\n${body}\n})`,
      ];
    },
    /** A function that returns the middleware as a slice. */
    mwSlice: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const name = this.named(s, "common");
      this.declare(
        s,
        `func ${name}() []${this.mwType} {\n\treturn []${this.mwType}{${this.mwDecl(s)}, ${this.mwDecl(s)}}\n}`,
      );
      const g = this.group(r, s);
      return [
        ...g.lines,
        `${g.router.name}.Use(${name}()...)`,
        ...this.route(g.router, s),
      ];
    },
    loopConcat: (r, s) => {
      const v = this.id("v");
      const g = this.group(r, s);
      // Without a StripPrefix the inner routes would have to repeat the loop's part of the path.
      if (this.lib === "mux" && g.router.prefix !== "") {
        return null;
      }
      const at = g.lines.map((l) =>
        l.replace(/"([^"]*)"/g, (_m, p: string) =>
          p.endsWith("/") ? `"${p}" + ${v} + "/"` : `"${p}/" + ${v}`,
        ),
      );
      return [
        `for _, ${v} := range []string{"${this.id("v")}", "${this.id("v")}"} {\n${indent([...at, ...this.route(g.router, s)].join("\n"))}\n}`,
      ];
    },
    helperPrefix: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const name = this.named(s, "version");
      const own: Router = {
        name: "g",
        type: this.lib === "gin" ? "*web.RouterGroup" : "chi.Router",
        prefix: "",
      };
      const body = this.body(own, { ...s, depth: s.depth + 1 }, 1);
      this.declare(
        s,
        this.lib === "gin"
          ? `func ${name}(r ${r.type}, at string) {\n${indent([`g := r.Group("/" + at)`, ...body].join("\n"))}\n}`
          : `func ${name}(r ${r.type}, at string) {\n\tr.Route("/" + at, func(g chi.Router) {\n${indent(indent(body.join("\n")))}\n\t})\n}`,
      );
      return [
        `${name}(${r.name}, "${this.id("v")}")`,
        `${name}(${r.name}, "${this.id("v")}")`,
      ];
    },
    twoRouters: (r, s) => {
      const a = this.group(r, s);
      const b = this.group(r, s);
      const name = this.named(s, "both");
      this.declare(
        s,
        `func ${name}(pub, priv ${a.router.type}) {\n${indent([...this.route({ ...a.router, name: "pub" }, s), ...this.body({ ...b.router, name: "priv" }, { ...s, depth: s.depth + 1 }, 1)].join("\n"))}\n}`,
      );
      return [
        ...a.lines,
        ...b.lines,
        `${name}(${a.router.name}, ${b.router.name})`,
      ];
    },
    routersStruct: (r, s) => {
      const a = this.group(r, s);
      const b = this.group(r, s);
      const type = this.named(s, "Routes");
      const name = this.named(s, "both");
      this.declare(
        s,
        `type ${type} struct {\n\tPub ${a.router.type}\n\tPriv ${b.router.type}\n}`,
      );
      this.declare(
        s,
        `func ${name}(rs ${type}) {\n${indent([...this.route({ ...a.router, name: "rs.Pub" }, s), ...this.use({ ...b.router, name: "rs.Priv" }, s), ...this.route({ ...b.router, name: "rs.Priv" }, s)].join("\n"))}\n}`,
      );
      return [
        ...a.lines,
        ...b.lines,
        `${name}(${type}{Pub: ${a.router.name}, Priv: ${b.router.name}})`,
      ];
    },
    lateGroupUse: (r, s) => {
      if (this.lib !== "gin") {
        return null;
      }
      const a = this.group(r, s);
      const b = this.group(a.router, s);
      return [
        ...a.lines,
        ...b.lines,
        ...this.use(a.router, s),
        ...this.route(b.router, s),
        ...this.route(a.router, s),
      ];
    },
    /** Modules behind an interface, each registering its own routes. */
    loopModules: (r, s) => {
      const face = this.named(s, "Module");
      const [a, b] = [this.named(s, "Mod"), this.named(s, "Mod")];
      const m = this.id("m");
      this.declare(s, `type ${face} interface {\n\tRegister(r ${r.type})\n}`);
      for (const type of [a, b]) {
        this.declare(s, `type ${type} struct{}`);
        this.declare(
          s,
          `func (t *${type}) Register(r ${r.type}) {\n${indent(this.body({ ...r, name: "r" }, { ...s, depth: s.depth + 1 }, 1).join("\n"))}\n}`,
        );
      }
      return [
        `for _, ${m} := range []${face}{&${a}{}, &${b}{}} {\n\t${m}.Register(${r.name})\n}`,
      ];
    },
    varGroup: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const g = this.group(r, s);
      return [
        `var ${g.router.name} ${g.router.type}`,
        ...g.lines.map((l) =>
          l.replace(`${g.router.name} := `, `${g.router.name} = `),
        ),
        ...this.route(g.router, s),
      ];
    },
    branchGroup: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const v = this.id("g");
      const a = this.group(r, s, v);
      const b = this.group(r, s, v);
      const set = (l: string): string => l.replace(`${v} := `, `${v} = `);
      return [
        `var ${v} ${a.router.type}`,
        `if ${this.env()} {\n${indent(a.lines.map(set).join("\n"))}\n} else {\n${indent(b.lines.map(set).join("\n"))}\n}`,
        ...this.route(a.router, s),
      ];
    },
    /** A group made in a call's argument, as `users.Register(r.Group("/users"))`. */
    groupInCall: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const before: string[] = [];
      const g = this.group(r, s);
      const made = (g.lines.pop() ?? "").replace(/^\w+ := /, "");
      return [...before, ...g.lines, this.helper(g.router, s)(made)];
    },
    /** Two routes on one path, one for each method. */
    sameName: (r, s) => {
      const path = this.seg();
      const [a, b] = [this.funcDecl(s), this.funcDecl(s)];
      if (this.lib === "mux") {
        return [
          `${r.name}.HandleFunc("GET ${r.prefix}${path}", ${a})`,
          `${r.name}.HandleFunc("POST ${r.prefix}${path}", ${b})`,
        ];
      }
      const [g, p] = this.lib === "gin" ? ["GET", "POST"] : ["Get", "Post"];
      return [
        `${r.name}.${g}("${path}", ${a})`,
        `${r.name}.${p}("${path}", ${b})`,
      ];
    },
    deferred: (r, s) =>
      this.lib === "chi"
        ? null
        : [`defer ${this.helper(r, s)(r.name)}`, ...this.route(r, s)],
    svcRoutes: (r, s) => this.mountedService(r, s, "routes"),
    svcHandler: (r, s) => this.mountedService(r, s, "embeds"),
    svcServe: (r, s) => this.mountedService(r, s, "serves"),
    svcMwType: (r, s) => this.mountedService(r, s, "wraps"),
    svcForward: (r, s) => this.mountedService(r, s, "forwards"),
    /** A service handed to a function that mounts what it is given. */
    svcMountHelper: (r, s) => {
      const v = this.service(s, this.pick(SERVICES));
      if (v === null) {
        return null;
      }
      const name = this.named(s, "mount");
      this.declare(
        s,
        `func ${name}(r ${r.type}, path string, h http.Handler) {\n\t${this.mountAt("r", "path", "h")}\n}`,
      );
      return [
        ...v.lines,
        `${name}(${r.name}, "${r.prefix}/${this.id("s")}", ${v.handler})`,
      ];
    },
    /** A path the helper sets again before it registers. */
    pathSetAgain: (r, s) => this.pathHelper(r, s, false),
    /** A path under a base from the environment. */
    basePath: (r, s) => this.pathHelper(r, s, true),
    /** Routes on net/http's own ServeMux, and what serves it. */
    defaultMux: (r, s) => [
      ...this.onDefaultMux(s),
      ...this.servesDefaultMux(s),
      ...(this.any(2) ? this.servesDefaultMux(s) : []),
      ...this.route(r, s),
    ],
    /** Routes on net/http's own ServeMux, beside servers that each have a handler of their own. */
    defaultApart: (r, s) => [
      ...this.onDefaultMux(s),
      ...(this.any(2) ? this.servesOwn(s) : []),
      ...this.route(r, s),
    ],
    /** A program that puts another router in net/http's variable, around the routes it registers there. */
    defaultReplaced: (r, s) => {
      const [old, own] = [this.id("old"), this.id("own")];
      const isKept = this.any(3);
      const replace = this.pick([
        () => ["http.DefaultServeMux = http.NewServeMux()"],
        () => ["http.DefaultServeMux = &http.ServeMux{}"],
        () => [this.inBranch("http.DefaultServeMux = http.NewServeMux()")],
        () => [
          `${own} := http.NewServeMux()`,
          ...this.onServeMux(own, s),
          `http.DefaultServeMux = ${own}`,
          ...(this.any(2) ? this.onServeMux(own, s) : []),
        ],
        () => {
          const name = this.named(s, "swap");
          this.declare(
            s,
            `func ${name}() { http.DefaultServeMux = http.NewServeMux() }`,
          );
          return [`${name}()`];
        },
        () => {
          this.declare(
            s,
            "func init() { http.DefaultServeMux = http.NewServeMux() }",
          );
          return [];
        },
      ])();
      return [
        ...(this.any(4) ? this.servesDefaultMux(s) : []),
        ...(this.any(3) ? [] : this.onDefaultMux(s)),
        ...(isKept ? [`${old} := http.DefaultServeMux`] : []),
        ...replace,
        ...(this.any(4) ? [] : this.onDefaultMux(s)),
        ...(isKept
          ? [
              this.pick([
                `go http.ListenAndServe(":87", ${old})`,
                `http.Handle("/${old}/", http.StripPrefix("/${old}", ${old}))`,
              ]),
            ]
          : []),
        ...(isKept && this.any(5) ? [`http.DefaultServeMux = ${old}`] : []),
        ...(this.any(4) ? this.servesOwn(s) : this.servesDefaultMux(s)),
        ...this.route(r, s),
      ];
    },
    /** A second program in the module, with a package both may be built with. */
    twoPrograms: (r, s) => {
      if (this.decls.ops !== undefined) {
        return null;
      }
      this.decls.ops = [];
      const [ops, shared] = ["ops", "shared"].map((pkg) => ({ ...s, pkg }));
      if (ops === undefined || shared === undefined) {
        return null;
      }
      const sets: string[] = [];
      if (this.any(2)) {
        this.decls.shared = [];
        const inInit = this.onDefaultMux(shared);
        const inSetup = this.any(2) ? this.onDefaultMux(shared) : [];
        this.declare(shared, `func init() {\n${indent(inInit.join("\n"))}\n}`);
        this.declare(
          shared,
          `func Setup() {\n${indent(inSetup.join("\n"))}\n}`,
        );
        sets.push("shared.Setup()");
      }
      const serves = (scope: Scope): string[] =>
        this.any(3) ? this.servesOwn(scope) : this.servesDefaultMux(scope);
      const lines = [
        ...(this.any(3) ? [] : this.onDefaultMux(ops)),
        ...(this.any(3) ? [] : sets),
        ...serves(ops),
      ];
      this.declare(ops, `func main() {\n${indent(lines.join("\n"))}\n}`);
      return [
        ...this.onDefaultMux(s),
        ...(this.any(3) ? [] : sets),
        ...serves(s),
        ...this.route(r, s),
      ];
    },
    svcBasePath: (r, s) => {
      const services = Array.from({ length: 1 + this.rnd(3) }, () =>
        this.service(s, this.pick(SERVICES)),
      ).filter((v) => v !== null);
      if (services.length === 0) {
        return null;
      }
      const name = this.named(s, "mount");
      const { before, path, at } = this.pathMade(true);
      this.declare(
        s,
        `func ${name}(r ${r.type}, p string, h http.Handler) {\n${indent([...before, `at := ${path}`, this.mountAt("r", "at", "h")].join("\n"))}\n}`,
      );
      return services.flatMap((v) => [
        ...v.lines,
        `${name}(${r.name}, ${at(`${r.prefix}/${this.id("s")}`)}, ${v.handler})`,
      ]);
    },
    /** Services kept in a list that a loop mounts. */
    svcModules: (r, s) => {
      const a = this.service(s, this.pick(SERVICES));
      const b = this.service(s, this.pick(SERVICES));
      if (a === null || b === null) {
        return null;
      }
      const m = this.id("m");
      const rows = [a, b].map(
        (v) => `\t{"${r.prefix}/${this.id("s")}", ${v.handler}},`,
      );
      return [
        ...a.lines,
        ...b.lines,
        `for _, ${m} := range []struct {\n\tpath string\n\th http.Handler\n}{\n${rows.join("\n")}\n} {\n\t${this.mountAt(r.name, `${m}.path`, `${m}.h`)}\n}`,
      ];
    },
    /** A server struct that keeps the router and mounts what it is given. */
    svcServerMount: (r, s) => {
      const v = this.service(s, this.pick(SERVICES));
      if (v === null) {
        return null;
      }
      const type = this.named(s, "t");
      const srv = this.id("srv");
      this.declare(s, `type ${type} struct {\n\trouter ${r.type}\n}`);
      this.declare(
        s,
        `func (s *${type}) MountRouter(path string, h http.Handler) {\n\t${this.mountAt("s.router", "path", "h")}\n}`,
      );
      return [
        ...v.lines,
        `${srv} := &${type}{router: ${r.name}}`,
        `${srv}.MountRouter("${r.prefix}/${this.id("s")}", ${v.handler})`,
      ];
    },
    /** One group for each version in a list. */
    svcVersions: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const v = this.id("v");
      const list = `[]string{"/${this.id("v")}", "/${this.id("v")}"}`;
      const inner = { ...s, depth: s.depth + 1 };
      const own: Router = {
        name: "g",
        type: this.lib === "gin" ? "*web.RouterGroup" : "chi.Router",
        prefix: "",
      };
      const lines = this.any(2)
        ? [this.helper(own, inner)("g")]
        : this.route(own, inner);
      if (this.lib === "chi") {
        return [
          `for _, ${v} := range ${list} {\n\t${r.name}.Route(${v}, func(g chi.Router) {\n${indent(indent(lines.join("\n")))}\n\t})\n}`,
        ];
      }
      const at = this.any(2) ? `"/api" + ${v}` : v;
      return [
        `for _, ${v} := range ${list} {\n${indent([`g := ${r.name}.Group(${at})`, ...lines].join("\n"))}\n}`,
      ];
    },
    /** A list of middleware kept in a variable, added to before it is used. */
    svcMwVar: (r, s) => this.mwList(r, s, false),
    svcMwBranch: (r, s) => this.mwList(r, s, true),
    /** Handlers on a struct built with what they depend on, and handlers a function builds from it. */
    svcDeps: (r, s) => {
      const type = this.named(s, "Api");
      const make = this.named(s, "newApi");
      const [method, built, made] = [
        this.named(s, "m"),
        this.named(s, "m"),
        this.named(s, "mk"),
      ];
      const body = `${this.handlerType} {\n\treturn func(${this.params}) {\n\t}\n}`;
      this.declare(s, `type ${type} struct {\n\tname string\n}`);
      this.declare(
        s,
        `func ${make}(name string) *${type} { return &${type}{name: name} }`,
      );
      this.declare(s, `func (t *${type}) ${method}(${this.params}) {}`);
      this.declare(s, `func (t *${type}) ${built}(n int) ${body}`);
      this.declare(s, `func ${made}(t *${type}) ${body}`);
      const routes = (name: string, on: string): string[] =>
        [`${on}.${method}`, `${on}.${built}(1)`, `${made}(${on})`].flatMap(
          (h) => this.routeTo({ ...r, name }, h),
        );
      if (this.any(2)) {
        const v = this.id("api");
        return [`${v} := ${make}("x")`, ...routes(r.name, v)];
      }
      const reg = this.named(s, "reg");
      this.declare(
        s,
        `func ${reg}(r ${r.type}, t *${type}) {\n${indent(routes("r", "t").join("\n"))}\n}`,
      );
      return [`${reg}(${r.name}, ${make}("x"))`];
    },
    /** A handler struct that puts its own routes on the router it is given, through an interface or not. */
    svcRegister: (r, s) => {
      const type = this.named(s, "t");
      const g = this.group({ ...r, name: "r" }, s);
      const method = this.named(s, "m");
      this.declare(s, `type ${type} struct{}`);
      this.declare(s, `func (t *${type}) ${method}(${this.params}) {}`);
      this.declare(
        s,
        `func (t *${type}) RegisterRoutes(r ${r.type}) {\n${indent([...g.lines, ...this.routeTo(g.router, `t.${method}`)].join("\n"))}\n}`,
      );
      if (this.any(2)) {
        return [`(&${type}{}).RegisterRoutes(${r.name})`];
      }
      const face = this.named(s, "Reg");
      const all = this.named(s, "all");
      this.declare(
        s,
        `type ${face} interface {\n\tRegisterRoutes(r ${r.type})\n}`,
      );
      this.declare(
        s,
        `func ${all}(r ${r.type}, each ...${face}) {\n\tfor _, one := range each {\n\t\tone.RegisterRoutes(r)\n\t}\n}`,
      );
      return [`${all}(${r.name}, &${type}{})`];
    },
    changedRouter: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const group = (on: string): string =>
        this.lib === "gin"
          ? `${on}.Group("/${this.id("s")}")`
          : `${on}.With(${this.mwDecl(s)})`;
      return this.changed(s, r, {
        name: "g",
        type: this.lib === "gin" ? "*web.RouterGroup" : "chi.Router",
        first: group(r.name),
        next: group(this.any(2) ? "g" : r.name),
        use: this.routeTo({ ...r, name: "g" }, this.funcDecl(s)),
      });
    },
    changedHandler: (r, s) =>
      this.changed(s, r, {
        name: "h",
        type: this.handlerType,
        first: this.funcDecl(s),
        next: this.funcDecl(s),
        use: this.routeTo(r, "h"),
      }),
    changedMount: (r, s) => {
      const first = this.service(s, "returns");
      const next = this.any(2)
        ? `${this.mwDecl(s)}(h)`
        : this.service(s, "returns")?.handler;
      return first === null || next === undefined
        ? null
        : [
            ...this.changed(s, r, {
              name: "h",
              type: "http.Handler",
              first: first.handler,
              next,
              use: this.mountOn(r, "h", s),
            }),
            // Serves the first router too, since suss lists a router nothing serves at its own paths.
            ...this.mountOn(r, first.handler, s),
          ];
    },
    changedMw: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const [seg, h] = [this.seg(), this.funcDecl(s)];
      return this.changed(s, r, {
        name: "m",
        type: this.mwType,
        first: this.mwDecl(s),
        next: this.mwDecl(s),
        use: [
          this.lib === "gin"
            ? `${r.name}.GET("${seg}", m, ${h})`
            : `${r.name}.With(m).Get("${seg}", ${h})`,
        ],
      });
    },
    changedPath: (r, s) =>
      this.changed(s, r, {
        name: "p",
        type: "string",
        first: `"/${this.id("s")}"`,
        next: this.pick([`"/${this.id("s")}" + p`, `"/${this.id("s")}"`]),
        use: this.routeAt(r, "p", s),
      }),
    /** A path kept in a config struct, which a helper reads and something may set again. */
    changedField: (r, s) => {
      const type = this.named(s, "conf");
      const add = this.named(s, "add");
      const v = this.id("cfg");
      const base = (): string =>
        this.any(2) ? 'os.Getenv("BASE_PATH")' : `"/${this.id("s")}"`;
      this.declare(s, `type ${type} struct {\n\tBase string\n}`);
      this.declare(
        s,
        `func ${add}(r ${this.paramType(r)}, cfg *${type}, p string) {\n${indent(this.routeAt({ ...r, name: "r" }, "cfg.Base+p", s).join("\n"))}\n}`,
      );
      const call = (on: string): string =>
        `${add}(${r.name}, ${on}, "/${this.id("p")}")`;
      const next = this.pick([
        `${v}.Base + "/api"`,
        `"/" + strings.Trim(${v}.Base, "/")`,
        base(),
        base(),
      ]);
      const set = `${v}.Base = ${next}`;
      return [
        `${v} := &${type}{Base: ${base()}}`,
        ...this.pick([
          [set, call(v)],
          [call(v), set, call(v)],
          [this.inBranch(set), call(v)],
          [call(v), call(`&${type}{Base: ${base()}}`)],
        ]),
      ];
    },
    /** A handler struct whose field one statement or two give a router. */
    changedKept: (r, s) => {
      const [first, second] = [
        this.service(s, "returns"),
        this.service(s, "returns"),
      ];
      if (first === null || second === null) {
        return null;
      }
      const type = this.named(s, "Kept");
      const make = this.named(s, "make");
      const acts = this.any(2) ? '\tw.Header().Set("a", "b")\n' : "";
      this.declare(s, `type ${type} struct {\n\th http.Handler\n}`);
      this.declare(
        s,
        `func (t *${type}) ServeHTTP(${NET}) {\n${acts}\tt.h.ServeHTTP(w, r)\n}`,
      );
      this.declare(
        s,
        `func ${make}() *${type} {\n\treturn &${type}{h: ${first.handler}}\n}`,
      );
      const v = this.id("v");
      const again = this.pick([
        second.handler,
        `${this.mwDecl(s)}(${v}.h)`,
        `${this.mwDecl(s)}(${second.handler})`,
      ]);
      return this.any(3)
        ? [
            ...this.mountOn(r, `${make}()`, s),
            ...this.mountOn(r, `&${type}{h: ${second.handler}}`, s),
          ]
        : [
            `${v} := ${make}()`,
            `${v}.h = ${again}`,
            ...this.mountOn(r, v, s),
            // Serves the router the field had first too, since suss lists a router nothing serves at its own paths.
            ...this.mountOn(r, `${make}()`, s),
          ];
    },
    /** A package's config that something may set again, read off a call, an element, a dereference or a string parameter, from its own package or another. */
    changedRead: (r, s) => {
      const inside: Scope = this.any(2) ? { ...s, pkg: "api" } : s;
      const from = inside.pkg === s.pkg ? "" : `${inside.pkg}.`;
      const type = this.named(inside, "conf");
      const current = this.named(inside, "cur");
      const [get, use, load] = [
        this.named(inside, "get"),
        this.named(inside, "use"),
        this.named(inside, "load"),
      ];
      const path = (): string => `"/${this.id("s")}"`;
      for (const text of [
        `type ${type} struct {\n\tBase string\n}`,
        `var ${current} = &${type}{Base: ${path()}}`,
        `func ${get}() *${type} {\n\treturn ${current}\n}`,
        `func (c *${type}) ${use}(b string) {\n\tc.Base = b\n}`,
        `func ${load}() {\n\t${current}.Base = ${path()}\n}`,
      ]) {
        this.declare(inside, text);
      }
      const v = this.id("v");
      const all = `${v} := []*${from}${type}{${from}${current}}`;
      const [before, read] = this.pick([
        [[], `${from}${current}.Base`],
        [[], `${from}${get}().Base`],
        [[all], `${v}[0].Base`],
        [[`${v} := ${from}${current}`], `(*${v}).Base`],
      ] as [string[], string][]);
      const set = this.pick([
        `${from}${current}.Base = ${path()}`,
        `${from}${current}.${use}(${path()})`,
        `${from}${load}()`,
      ]);
      const mount = this.named(s, "mount");
      this.declare(
        s,
        `func ${mount}(r ${this.paramType(r)}, base string) {\n${indent(this.routeAt({ ...r, name: "r" }, 'base+"/x"', s).join("\n"))}\n}`,
      );
      const route = this.any(2)
        ? [`${mount}(${r.name}, ${read})`]
        : this.routeAt(r, `${read}+"/x"`, s);
      return this.pick([
        [...before, set, ...route],
        [...before, this.inBranch(set), ...route],
        [...before, ...route, set],
        [...before, ...route],
      ]);
    },
    /** A group kept in a struct's field or a package's variable, which something may put in another group before its routes are added. */
    changedGroup: (r, s) => {
      if (this.lib === "mux") {
        return null;
      }
      const group = (on: string): string =>
        this.lib === "gin"
          ? `${on}.Group("/${this.id("s")}")`
          : `${on}.With(${this.mwDecl(s)})`;
      const type = this.lib === "gin" ? "*web.RouterGroup" : "chi.Router";
      const routes = (on: string): string[] =>
        this.routeTo({ ...r, name: on }, this.funcDecl(s));
      const kept = this.named(s, "kept");
      const narrow = this.named(s, "narrow");
      if (this.any(2)) {
        this.declare(s, `var ${kept} ${type}`);
        this.declare(s, `func ${narrow}() {\n\t${kept} = ${group(kept)}\n}`);
        const set = this.pick([`${kept} = ${group(kept)}`, `${narrow}()`]);
        return [
          `${kept} = ${group(r.name)}`,
          ...this.pick([[set], [this.inBranch(set)], []]),
          ...routes(kept),
        ];
      }
      const v = this.id("v");
      this.declare(s, `type ${kept} struct {\n\tg ${type}\n}`);
      this.declare(
        s,
        `func (t *${kept}) ${narrow}() {\n\tt.g = ${group("t.g")}\n}`,
      );
      const set = this.pick([
        `${v}.g = ${group(`${v}.g`)}`,
        `${v}.${narrow}()`,
      ]);
      return [
        `${v} := &${kept}{g: ${group(r.name)}}`,
        ...this.pick([[set], [this.inBranch(set)], []]),
        ...routes(`${v}.g`),
      ];
    },
    /** A handler or middleware in a struct's field that a method or an option function may set again. */
    changedSetter: (r, s) => {
      const isMiddleware = this.lib !== "mux" && this.any(2);
      const type = isMiddleware ? this.mwType : this.handlerType;
      const one = (): string =>
        isMiddleware ? this.mwDecl(s) : this.funcDecl(s);
      const [kept, use, option] = [
        this.named(s, "kept"),
        this.named(s, "use"),
        this.named(s, "with"),
      ];
      this.declare(s, `type ${kept} struct {\n\tf ${type}\n}`);
      this.declare(s, `func (t *${kept}) ${use}(f ${type}) {\n\tt.f = f\n}`);
      this.declare(
        s,
        `func ${option}(f ${type}) func(*${kept}) {\n\treturn func(t *${kept}) {\n\t\tt.f = f\n\t}\n}`,
      );
      const v = this.id("v");
      const set = this.pick([
        `${v}.f = ${one()}`,
        `${v}.${use}(${one()})`,
        `${option}(${one()})(${v})`,
      ]);
      const added = `${v}.f`;
      const chained =
        this.lib === "gin"
          ? `${r.name}.GET("${this.seg()}", ${added}, ${this.funcDecl(s)})`
          : `${r.name}.With(${added}).Get("${this.seg()}", ${this.funcDecl(s)})`;
      const route = isMiddleware ? [chained] : this.routeTo(r, added);
      return [
        `${v} := &${kept}{f: ${one()}}`,
        ...this.pick([
          [set, ...route],
          [this.inBranch(set), ...route],
          [...route, set],
          route,
        ]),
      ];
    },
    changedElement: (r, s) => this.pathList(r, s, true),
    changedList: (r, s) => this.pathList(r, s, false),
  };
  private routeAt(r: Router, path: string, s: Scope): string[] {
    return this.route(r, s, {
      path: this.lib === "mux" ? `"GET ${r.prefix}" + ${path}` : path,
    });
  }
  /** A loop over a list of paths, one of which is written again or some of which are appended, always or in a branch. */
  private pathList(r: Router, s: Scope, isElement: boolean): string[] {
    const paths = this.id("paths");
    const path = (): string => `"/${this.id("s")}"`;
    const set = isElement
      ? `${paths}[${this.rnd(2)}] = ${path()}`
      : `${paths} = append(${paths}, ${this.any(2) ? path() : `[]string{${path()}, ${path()}}...`})`;
    const loop = `for _, p := range ${paths} {\n${indent(this.routeAt(r, "p", s).join("\n"))}\n}`;
    return [
      `${paths} := []string{${path()}, ${path()}}`,
      ...this.pick([
        [set, loop],
        [this.inBranch(set), loop],
        [loop, set],
      ]),
    ];
  }
  /** Uses a name that is set again after it first has a value: always, in a branch, or around a closure, as a local or as a helper's parameter. */
  private changed(
    s: Scope,
    r: Router,
    {
      name,
      type,
      first,
      next,
      use,
    }: {
      name: string;
      type: string;
      first: string;
      next: string;
      use: string[];
    },
  ): string[] {
    const set = `${name} = ${next}`;
    const runs = this.id("run");
    const closure = `${runs} := func() {\n${indent(use.join("\n"))}\n}`;
    const body = this.pick([
      [set, ...use],
      [this.inBranch(set), ...use],
      [set, closure, `${runs}()`],
      [closure, set, `${runs}()`],
    ]);
    if (this.any(2)) {
      return [
        `{\n${indent([`var ${name} ${type} = ${first}`, ...body].join("\n"))}\n}`,
      ];
    }
    const fn = this.named(s, "again");
    this.declare(
      s,
      `func ${fn}(${r.name} ${this.paramType(r)}, ${name} ${type}) {\n${indent(body.join("\n"))}\n}`,
    );
    return [`${fn}(${r.name}, ${first})`];
  }
  private mountedService(r: Router, s: Scope, kind: Service): string[] | null {
    const v = this.service(s, kind);
    return v === null ? null : [...v.lines, ...this.mountOn(r, v.handler, s)];
  }
  /** What a helper makes of the path it takes as `p`, and how its callers write that path. */
  private pathMade(based: boolean): {
    before: string[];
    path: string;
    at: (path: string) => string;
  } {
    const base = 'os.Getenv("BASE_PATH")';
    const isPassed = based && this.any(3);
    const made = this.pick(
      based && !isPassed
        ? [
            `${base} + p`,
            `path.Join(${base}, p)`,
            `path.Join("/", ${base}, p)`,
            `path.Join(${base}, "v", p)`,
          ]
        : ["p", '"/v" + p', 'path.Join("/v", p)', 'p + "/x"'],
    );
    const kept = this.id("q");
    const ways = [
      { before: [], path: made },
      { before: [`${kept} := ${made}`], path: kept },
      { before: [`p = ${made}`], path: "p" },
      { before: [`p = ${made}`, `${kept} := p + "/y"`], path: kept },
      { before: [`if ${this.env()} {\n\tp = ${made}\n}`], path: "p" },
    ];
    return {
      ...this.pick(ways),
      at: (path) => (isPassed ? `${base}+"${path}"` : `"${path}"`),
    };
  }
  /** A function that registers a route at the path it is given, called once to three times. */
  private pathHelper(r: Router, s: Scope, based: boolean): string[] {
    const name = this.named(s, "add");
    const { before, path, at } = this.pathMade(based);
    const route = (from: string): string[] =>
      this.route({ ...r, name: "r" }, s, {
        path: this.lib === "mux" ? `"GET ${r.prefix}" + ${from}` : from,
      });
    const last = route(path);
    const body = [
      ...(this.any(3) ? route("p") : []),
      ...before,
      ...(this.lib === "chi" && this.any(2)
        ? [`r.Group(func(r chi.Router) {\n${indent(last.join("\n"))}\n})`]
        : last),
    ];
    this.declare(
      s,
      `func ${name}(r ${this.paramType(r)}, p string) {\n${indent(body.join("\n"))}\n}`,
    );
    return Array.from(
      { length: 1 + this.rnd(3) },
      // suss reads the `//` of `"/a/" + "/x"` as one slash, which DESIGN.md says.
      () => `${name}(${r.name}, ${at(this.seg().replace(/\/$/, ""))})`,
    );
  }
  private mountAt(on: string, path: string, h: string): string {
    return this.lib === "chi"
      ? `${on}.Mount(${path}, ${h})`
      : `${on}.Handle(${path}+"/", http.StripPrefix(${path}, ${h}))`;
  }
  /** A piece of a service that serves its own router, as an expression to mount. */
  private service(
    s: Scope,
    kind: Service,
  ): { lines: string[]; handler: string } | null {
    if (this.lib === "gin") {
      return null;
    }
    const own = this.router(s, "r");
    const type = this.named(s, "Svc");
    const name = this.named(s, "new");
    const inner = { ...s, depth: s.depth + 1 };
    const body = [...own.lines, ...this.body(own.router, inner, 1)];
    const wrap = this.any(3) ? this.mwDecl(s) : null;
    const served = wrap === null ? "r" : `${wrap}(r)`;
    const declare = (head: string, ...lines: string[]): void =>
      this.declare(s, `func ${head} {\n${indent(lines.join("\n"))}\n}`);
    const forwardsTo = (field: string, fieldType: string): void => {
      this.declare(s, `type ${type} struct {\n\t${field} ${fieldType}\n}`);
      declare(`(t *${type}) ServeHTTP(${NET})`, `t.${field}.ServeHTTP(w, r)`);
    };
    const isMade = { lines: [], handler: `${name}()` };
    const kinds: Record<Service, () => { lines: string[]; handler: string }> = {
      returns: () => {
        declare(`${name}() http.Handler`, ...body, `return ${served}`);
        return isMade;
      },
      /** A function literal that hands each request to the router. */
      forwards: () => {
        declare(
          `${name}() http.Handler`,
          ...body,
          "return http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {\n\tr.ServeHTTP(w, q)\n})",
        );
        return isMade;
      },
      /** A resource with a Routes method that builds and returns its router. */
      routes: () => {
        this.declare(s, `type ${type} struct{}`);
        declare(
          `(t ${type}) Routes() ${wrap === null ? own.router.type : "http.Handler"}`,
          ...body,
          `return ${served}`,
        );
        const v = this.id("v");
        return this.any(2)
          ? { lines: [], handler: `${type}{}.Routes()` }
          : { lines: [`${v} := ${type}{}`], handler: `${v}.Routes()` };
      },
      /** A struct that embeds http.Handler, set to its own routes. */
      embeds: () => {
        this.declare(s, `type ${type} struct {\n\thttp.Handler\n}`);
        declare(
          `(t *${type}) routes() http.Handler`,
          ...body,
          `return ${served}`,
        );
        declare(
          `${name}() *${type}`,
          `t := &${type}{}`,
          "t.Handler = t.routes()",
          "return t",
        );
        return isMade;
      },
      /** Middleware written as a struct with a next field. */
      wraps: () => {
        forwardsTo("next", "http.Handler");
        declare(
          `${name}() http.Handler`,
          ...body,
          `return &${type}{next: ${served}}`,
        );
        return isMade;
      },
      /** A struct whose own ServeHTTP hands each request to its router. */
      serves: () => {
        forwardsTo("router", own.router.type);
        declare(`${name}() *${type}`, ...body, `return &${type}{router: r}`);
        return isMade;
      },
    };
    return kinds[kind]();
  }
  private mwList(r: Router, s: Scope, inBranch: boolean): string[] {
    const v = this.id("mws");
    const first = `${v} := []${this.mwType}{${this.mwDecl(s)}}`;
    const add = `${v} = append(${v}, ${this.mwDecl(s)})`;
    const lines = [first, inBranch ? `if ${this.env()} {\n\t${add}\n}` : add];
    if (this.lib === "mux") {
      const h = this.id("h");
      return [
        ...lines,
        `var ${h} http.Handler = http.HandlerFunc(${this.funcDecl(s)})`,
        `for _, m := range ${v} {\n\t${h} = m(${h})\n}`,
        `${r.name}.Handle("GET ${r.prefix}${this.seg()}", ${h})`,
      ];
    }
    if (this.lib === "chi") {
      return [
        ...lines,
        `${r.name}.With(${v}...).Get("${this.seg()}", ${this.funcDecl(s)})`,
      ];
    }
    const g = this.id("g");
    const own: Router = { name: g, type: "*web.RouterGroup", prefix: "" };
    const at = `"/${this.id("s")}"`;
    return [
      ...lines,
      ...(this.any(2)
        ? [`${g} := ${r.name}.Group(${at}, ${v}...)`]
        : [`${g} := ${r.name}.Group(${at})`, `${g}.Use(${v}...)`]),
      ...this.route(own, s),
    ];
  }
  private routeTo(r: Router, h: string): string[] {
    if (this.lib === "gin") {
      return [`${r.name}.GET("${this.seg()}", ${h})`];
    }
    return [
      this.lib === "chi"
        ? `${r.name}.Get("${this.seg()}", ${h})`
        : `${r.name}.HandleFunc("GET ${r.prefix}${this.seg()}", ${h})`,
    ];
  }
  private router(
    _scope: Scope,
    name = this.id("sub"),
  ): { lines: string[]; router: Router } {
    const built = {
      gin: "web.New()",
      chi: "chi.NewRouter()",
      mux: this.on.has("muxSpelling")
        ? this.pick(["&http.ServeMux{}", "new(http.ServeMux)", `&${name}v`])
        : "http.NewServeMux()",
    }[this.lib];
    return {
      lines: [
        ...(built.endsWith("v") ? [`var ${name}v http.ServeMux`] : []),
        `${name} := ${built}`,
      ],
      router: {
        name,
        type: { gin: "*web.Engine", chi: "chi.Router", mux: "*http.ServeMux" }[
          this.lib
        ],
        prefix: "",
      },
    };
  }
  /** The one route a function with `path` and `h` parameters registers. */
  private routeGiven(r: Router, scope: Scope): string[] {
    return this.route(r, scope, {
      path: this.lib === "mux" ? `"GET ${r.prefix}" + path` : "path",
      handler: "h",
    });
  }
  /** A route under the `prefix` its function is passed, or null for a ServeMux, which has no groups. */
  private underPrefix(r: Router): string[] | null {
    if (this.lib === "mux") {
      return null;
    }
    return this.lib === "gin"
      ? [`g := ${r.name}.Group(prefix)`, "g.GET(path, h)"]
      : [`${r.name}.Route(prefix, func(r chi.Router) {\n\tr.Get(path, h)\n})`];
  }
  /**
   * A struct that keeps the router in a field, set where the struct is
   * written, by a method, or by a method's callback. Null anywhere but in
   * `main`, since a second struct of the type has a router of its own.
   */
  private server(
    r: Router,
    scope: Scope,
  ): {
    readonly lines: string[];
    readonly v: string;
    readonly type: string;
    /** The router as a method of the struct writes it, and as `main` does. */
    readonly inside: Router;
    readonly outside: Router;
  } | null {
    if (scope.depth > 0) {
      return null;
    }
    const type = this.id("srv");
    const v = this.id("s");
    this.declare(scope, `type ${type} struct {\n\tr ${r.type}\n}`);
    const made = {
      v,
      type,
      inside: { ...r, name: "s.r" },
      outside: { ...r, name: `${v}.r` },
    };
    if (this.any(3)) {
      return { ...made, lines: [`${v} := &${type}{r: ${r.name}}`] };
    }
    const set = this.id("set");
    const isCallback = this.lib === "chi" && this.any(2);
    const body = isCallback
      ? `r.Route("/${this.id("s")}", func(r chi.Router) {\n\ts.r = r\n})`
      : "s.r = r";
    this.declare(
      scope,
      `func (s *${type}) ${set}(r ${r.type}) {\n${indent(body)}\n}`,
    );
    return { ...made, lines: [`${v} := &${type}{}`, `${v}.${set}(${r.name})`] };
  }
  /** One or two routes on a ServeMux, or on net/http's own for `http`. */
  private onServeMux(on: string, s: Scope): string[] {
    const h = this.named(s, "d");
    this.declare(s, `func ${h}(${NET}) {}`);
    const at = `/${this.id("p")}`;
    return this.pick([
      () => [`${on}.HandleFunc("GET ${at}", ${h})`],
      () => [
        `${on}.Handle("${at}", ${this.mwDecl(s, "server")}(http.HandlerFunc(${h})))`,
      ],
      () => {
        const v = this.id("v");
        return [
          `for _, ${v} := range []string{"${at}", "/${this.id("p")}"} {\n\t${on}.HandleFunc("GET " + ${v}, ${h})\n}`,
        ];
      },
    ])();
  }
  private onDefaultMux(s: Scope): string[] {
    return this.pick([
      () => this.onServeMux("http", s),
      () => this.onServeMux("http.DefaultServeMux", s),
      () => {
        const v = this.id("v");
        return [
          `${v} := http.DefaultServeMux`,
          ...this.onServeMux(v, s),
          ...this.onServeMux("http", s),
        ];
      },
      () => {
        const name = this.named(s, "reg");
        this.declare(
          s,
          `func ${name}(m *http.ServeMux) {\n${indent(this.onServeMux("m", s).join("\n"))}\n}`,
        );
        return [`${name}(http.DefaultServeMux)`];
      },
      () => {
        this.declare(
          s,
          `func init() {\n${indent(this.onServeMux("http", s).join("\n"))}\n}`,
        );
        return [];
      },
      () => {
        const [sub, at] = [this.id("sub"), `/${this.id("s")}`];
        return [
          `${sub} := http.NewServeMux()`,
          ...this.onServeMux(sub, s),
          `http.Handle("${at}/", http.StripPrefix("${at}", ${sub}))`,
        ];
      },
    ])();
  }
  private servesDefaultMux(s: Scope): string[] {
    const wrapped = (): string =>
      `${this.mwDecl(s, "server")}(http.DefaultServeMux)`;
    const v = this.id("srv");
    return this.pick([
      () => ['go http.ListenAndServe(":82", nil)'],
      () => ['go http.ListenAndServe(":82", http.DefaultServeMux)'],
      () => [`go http.ListenAndServe(":82", ${wrapped()})`],
      () => [`${v} := &http.Server{Addr: ":83"}`, `go ${v}.ListenAndServe()`],
      () => [
        `${v} := &http.Server{Addr: ":84"}`,
        `${v}.Handler = ${wrapped()}`,
        `go ${v}.ListenAndServe()`,
      ],
      () => [
        `${v} := http.NewServeMux()`,
        `${v}.Handle("/${v}/", http.StripPrefix("/${v}", http.DefaultServeMux))`,
        `go http.ListenAndServe(":85", ${v})`,
      ],
      () => {
        const name = this.named(s, "listen");
        this.declare(
          s,
          `func ${name}(h http.Handler) {\n\tgo http.ListenAndServe(":86", h)\n}`,
        );
        return [`${name}(${this.any(2) ? "nil" : wrapped()})`];
      },
      () => [
        `var ${v} http.Handler`,
        this.inBranch(`${v} = http.NewServeMux()`),
        `go http.ListenAndServe(":88", ${v})`,
      ],
    ])();
  }
  /** A server with a ServeMux of its own, given in each way a server is given one. */
  private servesOwn(s: Scope): string[] {
    const [m, v] = [this.id("m"), this.id("srv")];
    return [
      `${m} := http.NewServeMux()`,
      ...this.onServeMux(m, s),
      ...this.pick([
        () => [`go http.ListenAndServe(":91", ${m})`],
        () => [
          `${v} := &http.Server{Addr: ":92", Handler: ${m}}`,
          `go ${v}.ListenAndServe()`,
        ],
        () => [
          `${v} := &http.Server{Addr: ":93"}`,
          `${v}.Handler = ${m}`,
          `go ${v}.ListenAndServe()`,
        ],
        () => {
          const name = this.named(s, "listen");
          this.declare(
            s,
            `func ${name}(h http.Handler) {\n\tgo http.ListenAndServe(":94", h)\n}`,
          );
          return [`${name}(${m})`];
        },
        () => [
          `var ${v} http.Handler`,
          `${v} = ${m}`,
          `go http.ListenAndServe(":95", ${v})`,
        ],
        () => {
          const type = this.named(s, "srvs");
          this.declare(s, `type ${type} struct {\n\tsrv *http.Server\n}`);
          this.declare(
            s,
            `func (t *${type}) set(h http.Handler) { t.srv.Handler = h }`,
          );
          return [
            `${v} := &${type}{srv: &http.Server{Addr: ":96"}}`,
            `${v}.set(${m})`,
            `go ${v}.srv.ListenAndServe()`,
          ];
        },
      ])(),
    ];
  }
  private mountOn(r: Router, handler: string, scope: Scope): string[] {
    const at = `/${this.id("s")}`;
    const h = this.chance("mountWrapped", 2)
      ? `${this.mwDecl(scope)}(${handler})`
      : handler;
    if (this.lib === "chi") {
      return [`${r.name}.Mount("${at}", ${h})`];
    }
    return [
      `${r.name}.Handle("${r.prefix}${at}/", http.StripPrefix("${r.prefix}${at}", ${h}))`,
    ];
  }
  private mounted(r: Router, s: Scope, twice: boolean): string[] | null {
    if (this.lib === "gin") {
      return null;
    }
    const sub = this.router(s);
    const inner = { ...s, depth: s.depth + 1 };
    const before = this.any(2);
    const mount = [
      ...this.mountOn(r, sub.router.name, s),
      ...(twice ? this.mountOn(r, sub.router.name, s) : []),
    ];
    const body = this.body(sub.router, inner, 1);
    return [
      ...sub.lines,
      ...(before ? [...body, ...mount] : [...mount, ...body]),
    ];
  }

  /** The results and the body of a function, which now and then has a name for its result and a bare `return`. */
  private returning(type: string, lines: readonly string[], value: string) {
    const isBare = this.any(4);
    const ends = isBare ? [`gave = ${value}`, "return"] : [`return ${value}`];
    const body = indent([...lines, ...ends].join("\n"));
    return `${isBare ? `(gave ${type})` : type} {\n${body}\n}`;
  }

  /**
   * A function that is handed something and gives something back, as
   * `NewAPI(admin)` and `withAuth(router)` do. gin's routers aren't
   * handlers, so its functions are handed a group and give back a group.
   */
  private passing(
    s: Scope,
    before: string[],
    takes: { type: string; form: "one" | "list" | "field" },
  ): {
    type: string;
    /** Whether it uses every element of a longer list. */
    takesMore: boolean;
    call: (given: string, more: string[]) => string;
  } {
    const { type, form } = takes;
    const name = this.named(s, "pass");
    const deps = this.named(s, "Deps");
    const out = this.named(s, "Out");
    const inner = { ...s, depth: s.depth + 1 };
    const isGin = this.lib === "gin";
    const given = { one: "in", list: "in[0]", field: "in.H" }[form];
    const own = this.router(inner, "own");
    const base = isGin ? "web.IRouter" : "http.Handler";
    const wrapped = (h: string): string =>
      isGin
        ? `${h}.Group("/${this.id("s")}", ${this.mwDecl(s)})`
        : `${this.mwDecl(s)}(${h})`;
    const lines: string[] = [];
    let takesMore = false;
    const gives = this.pick(["same", "mounts", "wraps"] as const);
    const made = {
      same: () => given,
      wraps: () => wrapped(given),
      mounts: () => {
        if (isGin) {
          lines.push(`own := ${given}.Group("/${this.id("s")}")`);
          const group = { name: "own", type: "web.IRouter", prefix: "" };
          lines.push(...(this.any(2) ? this.route(group, inner) : []));
          return "own";
        }
        const paths = [`"/${this.id("s")}"`, `"/${this.id("s")}"`];
        takesMore = form === "list" && this.any(2);
        const mounts = takesMore
          ? [
              `paths := []string{${paths.join(", ")}}`,
              `for i, one := range in {\n\t${this.mountAt("own", "paths[i]", "one")}\n}`,
            ]
          : [this.mountAt("own", paths[0] ?? "", given)];
        lines.push(
          ...own.lines,
          ...(this.any(2) ? this.route(own.router, inner) : []),
          ...mounts,
        );
        return this.any(3) ? wrapped("own") : "own";
      },
    }[gives]();
    const isRouter = made === "own" || (made === "in" && type !== base);
    const keeps = this.any(3);
    const result = isRouter && !isGin && this.any(2) ? own.router.type : base;
    const gave = keeps ? `*${out}` : result;
    let value = made;
    if (keeps) {
      this.declare(s, `type ${out} struct {\n\tH ${base}\n}`);
      const isSet = this.any(2);
      value = isSet ? "out" : `&${out}{H: ${made}}`;
      lines.push(...(isSet ? [`out := &${out}{}`, `out.H = ${made}`] : []));
    }
    if (form === "field") {
      this.declare(s, `type ${deps} struct {\n\tH ${type}\n}`);
    }
    const taken = { one: type, list: `[]${type}`, field: deps }[form];
    const signature = `(in ${taken}) ${this.returning(gave, lines, value)}`;
    const kind = this.pick(["function", "method", "literal"] as const);
    let callee = name;
    if (kind === "literal") {
      before.push(`${name} := func${signature}`);
    } else if (kind === "method") {
      const { v, type: on } = this.struct(s, before);
      this.declare(s, `func (t *${on}) ${name}${signature}`);
      callee = `${v}.${name}`;
    } else {
      this.declare(s, `func ${name}${signature}`);
    }
    return {
      type: keeps ? base : result,
      takesMore,
      call: (value, more) => {
        const handed = {
          one: value,
          list: `[]${type}{${[value, ...more].join(", ")}}`,
          field: `${deps}{H: ${value}}`,
        }[form];
        return `${callee}(${handed})${keeps ? ".H" : ""}`;
      },
    };
  }

  /** What suss loses: a router made by one of two types behind an interface. */
  private lostRouter(r: Router, s: Scope, type: string): string {
    const isGin = this.lib === "gin";
    const pick = this.named(s, "pick");
    const face = this.named(s, "Maker");
    const signature = `Make(${isGin ? "in web.IRouter" : ""}) ${type}`;
    this.declare(s, `type ${face} interface {\n\t${signature}\n}`);
    const [one, two] = [0, 1].map(() => {
      const made = this.named(s, "Made");
      const own = this.router(s, "own");
      const lines = isGin
        ? [`own := in.Group("/${this.id("s")}")`]
        : [...own.lines, ...this.route(own.router, s)];
      this.declare(s, `type ${made} struct{}`);
      this.declare(
        s,
        `func (m ${made}) ${signature} {\n${indent([...lines, "return own"].join("\n"))}\n}`,
      );
      return made;
    });
    this.declare(
      s,
      `func ${pick}() ${face} {\n\tif ${this.env()} {\n\t\treturn ${one}{}\n\t}\n\treturn ${two}{}\n}`,
    );
    const lost = `${pick}().Make(${isGin ? r.name : ""})`;
    if (this.any(3)) {
      return lost;
    }
    // One suss follows, which a branch may replace with the one it loses.
    const own = this.router(s, "own");
    const known = isGin ? `r.Group("/${this.id("s")}")` : "own";
    const lines = isGin ? [] : [...own.lines, ...this.route(own.router, s)];
    const either = this.named(s, "either");
    const replaced = `if ${this.env()} {\n\tgave = ${pick}().Make(${isGin ? "r" : ""})\n}`;
    this.declare(
      s,
      `func ${either}(${isGin ? "r web.IRouter" : ""}) (gave ${type}) {\n${indent([...lines, `gave = ${known}`, replaced, "return"].join("\n"))}\n}`,
    );
    return `${either}(${isGin ? r.name : ""})`;
  }

  /** A router or group with a route, in a name or straight from the function that builds it. */
  private handedRouter(r: Router, s: Scope, before: string[]): string {
    if (this.lib === "gin") {
      if (this.any(3)) {
        return r.name;
      }
      const group = this.group(r, s);
      before.push(...group.lines);
      return group.router.name;
    }
    const own = this.router(s, this.any(3) ? "own" : this.id("sub"));
    if (own.router.name === "own") {
      const name = this.named(s, "new");
      this.declare(
        s,
        `func ${name}() ${this.returning(own.router.type, [...own.lines, ...this.route(own.router, s)], "own")}`,
      );
      return `${name}()`;
    }
    before.push(...own.lines, ...this.route(own.router, s));
    return own.router.name;
  }

  /** What a function gave back, put to use: mounted, served, or handed to a function that does. */
  private putToUse(
    r: Router,
    s: Scope,
    { made, type }: { made: readonly string[]; type: string },
  ): string[] {
    const inner = { ...s, depth: s.depth + 1 };
    const goes = this.pick(["mounted", "served", "passedOn"] as const);
    const isGin = this.lib === "gin";
    const helper = this.named(s, "use");
    if (goes === "passedOn") {
      const own = { name: "in", type, prefix: "" };
      const body = isGin
        ? this.route(own, inner)
        : [this.mountAt("r", "path", "in")];
      const params = isGin
        ? "in web.IRouter"
        : `r ${r.type}, path string, in http.Handler`;
      this.declare(
        s,
        `func ${helper}(${params}) {\n${indent(body.join("\n"))}\n}`,
      );
    }
    return made.flatMap((value) => {
      const name = this.id("made");
      const isNamed = this.any(2) || isGin;
      const h = isNamed ? name : value;
      const own = { name, type, prefix: "" };
      const isRouter = type !== "http.Handler";
      const uses = {
        mounted: () => (isGin ? [] : this.mountOn(r, h, s)),
        served: () =>
          isGin
            ? []
            : [`go http.ListenAndServe(":${8000 + this.rnd(900)}", ${h})`],
        passedOn: () => [
          isGin
            ? `${helper}(${h})`
            : `${helper}(${r.name}, "${r.prefix}/${this.id("s")}", ${h})`,
        ],
      }[goes]();
      return [
        ...(isNamed ? [`${name} := ${value}`] : []),
        ...(isNamed && isRouter && (goes !== "passedOn" || this.any(2))
          ? this.route(own, s)
          : []),
        ...uses,
      ];
    });
  }

  /** A function that builds a router at each call, or with gin a group on the router it is handed. */
  private builder(s: Scope): { lines: string[]; build: string; type: string } {
    const isGin = this.lib === "gin";
    const own = this.router(s, "own");
    const type = isGin ? "*web.RouterGroup" : own.router.type;
    const param = isGin ? "r web.IRouter" : "";
    const made = isGin
      ? [`own := r.Group("/${this.id("s")}")`]
      : [...own.lines];
    const router: Router = { name: "own", type, prefix: "" };
    const inside = { ...s, depth: s.depth + 1 };
    const body = this.any(2) ? this.body(router, inside, 1) : [];
    const signature = `(${param}) ${this.returning(type, [...made, ...body], "own")}`;
    const name = this.named(s, "build");
    const form = this.pick(["function", "deep", "method", "literal"] as const);
    if (form === "literal") {
      return { lines: [`${name} := func${signature}`], build: name, type };
    }
    if (form === "method") {
      const lines: string[] = [];
      const { v, type: on } = this.struct(s, lines);
      this.declare(s, `func (t *${on}) ${name}${signature}`);
      return { lines, build: `${v}.${name}`, type };
    }
    this.declare(s, `func ${name}${signature}`);
    if (form === "function") {
      return { lines: [], build: name, type };
    }
    const outer = this.named(s, "build");
    this.declare(
      s,
      `func ${outer}(${param}) ${type} {\n\treturn ${name}(${isGin ? "r" : ""})\n}`,
    );
    return { lines: [], build: outer, type };
  }

  /** A function that returns a router below the one it is passed, at the path it is passed. */
  private pathBuilder(
    r: Router,
    s: Scope,
  ): { lines: string[]; build: string; type: string } {
    const own = this.router(s, "own");
    const type = this.lib === "gin" ? "*web.RouterGroup" : own.router.type;
    const made = {
      gin: [`own := r.Group("/" + v)`],
      chi: [...own.lines, `r.Mount("/"+v, own)`],
      mux: [
        ...own.lines,
        `r.Handle("${r.prefix}/"+v+"/", http.StripPrefix("${r.prefix}/"+v, own))`,
      ],
    }[this.lib];
    const router: Router = { name: "own", type, prefix: "" };
    const body = this.any(3)
      ? this.route(router, { ...s, depth: s.depth + 1 })
      : [];
    const from = this.lib === "gin" ? "web.IRouter" : r.type;
    const signature = `(r ${from}, v string) ${type} {\n${indent([...made, ...body, "return own"].join("\n"))}\n}`;
    const name = this.named(s, "under");
    if (this.any(4)) {
      const lines: string[] = [];
      const { v, type: on } = this.struct(s, lines);
      this.declare(s, `func (t *${on}) ${name}${signature}`);
      return { lines, build: `${v}.${name}`, type };
    }
    this.declare(s, `func ${name}${signature}`);
    if (this.any(3)) {
      const outer = this.named(s, "under");
      this.declare(
        s,
        `func ${outer}(r ${from}, v string) ${type} {\n\treturn ${name}(r, "x"+v)\n}`,
      );
      return { lines: [], build: outer, type };
    }
    return { lines: [], build: name, type };
  }

  /** The whole program, as the text of each file. */
  program(): Record<string, string> {
    const main: Scope = { pkg: "main", depth: 0, self: null };
    const lines: string[] = [];
    let r: Router;
    if (this.on.has("pkgRouter") || this.on.has("initUse")) {
      const own = this.router(main, "router");
      r = own.router;
      this.declare(main, `var ${own.lines[0]?.replace(":=", "=")}`);
      if (this.on.has("initUse")) {
        this.declare(
          main,
          `func init() {\n${indent((this.lib === "mux" || this.any(3) ? this.route(r, main) : this.use(r, main)).join("\n"))}\n}`,
        );
      }
    } else {
      const own = this.router(main, "r");
      r = own.router;
      lines.push(...own.lines);
    }
    lines.push(...this.body(r, main, this.size));
    if (this.on.has("deadUse")) {
      this.declare(
        main,
        `func ${this.id("unused")}(${r.name} ${r.type}) {\n${indent([...this.use(r, main), ...this.route(r, main)].join("\n"))}\n}`,
      );
    }

    if (this.on.has("ryer") && this.lib !== "gin") {
      // The server is built by a function that puts the middleware on last and returns an http.Handler.
      const wraps = Array.from(
        { length: 1 + this.rnd(3) },
        () => `h = ${this.mwDecl(main)}(h)`,
      );
      const add = this.any(2)
        ? (() => {
            const more = this.body(
              { ...r, name: "m" },
              { ...main, depth: 1 },
              2,
            );
            this.declare(
              main,
              `func addRoutes(m ${r.type}) {\n${indent(more.join("\n"))}\n}`,
            );
            return [`addRoutes(${r.name})`];
          })()
        : [];
      this.declare(
        main,
        `func NewServer() http.Handler {\n${indent([...lines, ...add, `var h http.Handler = ${r.name}`, ...wraps, "return h"].join("\n"))}\n}`,
      );
      lines.splice(
        0,
        lines.length,
        "srv := NewServer()",
        ...(this.any(2)
          ? ["server := &http.Server{Handler: srv}", "server.ListenAndServe()"]
          : ['http.ListenAndServe(":80", srv)']),
      );
    } else if (this.on.has("returnErr")) {
      this.declare(
        main,
        `func setup() (${r.type}, error) {\n${indent([...lines, `return ${r.name}, nil`].join("\n"))}\n}`,
      );
      lines.splice(
        0,
        lines.length,
        "app, err := setup()",
        "if err != nil {\n\tlog.Fatal(err)\n}",
        ...(this.any(2) ? this.route({ ...r, name: "app" }, main) : []),
        'http.ListenAndServe(":80", app)',
      );
    } else if (this.on.has("serveReturned")) {
      const wrap = this.any(2) && this.lib !== "gin" ? this.mwDecl(main) : null;
      this.declare(
        main,
        `func build() ${wrap === null ? r.type : "http.Handler"} {\n${indent([...lines, `return ${wrap === null ? r.name : `${wrap}(${r.name})`}`].join("\n"))}\n}`,
      );
      lines.splice(
        0,
        lines.length,
        ...(this.any(2)
          ? ['http.ListenAndServe(":80", build())']
          : ["app := build()", 'http.ListenAndServe(":80", app)']),
      );
    } else {
      lines.push(...this.serve(r, main));
    }
    this.declare(main, `func main() {\n${indent(lines.join("\n"))}\n}`);
    if (this.on.has("tests")) {
      this.test(r);
    }

    const files: Record<string, string> = {};
    const split = this.any(3);
    const own = this.decls.main ?? [];
    if (split) {
      const half = own.filter((_, i) => i % 2 === 0);
      files["main.go"] =
        `package main\n\n${own.filter((_, i) => i % 2 === 1).join("\n\n")}`;
      files[this.any(2) ? "app.go" : "zz.go"] =
        `package main\n\n${half.join("\n\n")}`;
    } else {
      files["main.go"] = `package main\n\n${own.join("\n\n")}`;
    }
    if (this.decls.api?.length > 0) {
      files["api/api.go"] = `package api\n\n${this.decls.api?.join("\n\n")}`;
    }
    if (this.decls.shared !== undefined) {
      files["shared/shared.go"] =
        `package shared\n\n${this.decls.shared.join("\n\n")}`;
    }
    if (this.decls.ops !== undefined) {
      files["cmd/ops/main.go"] =
        `package main\n\n${this.decls.ops.join("\n\n")}`;
    }
    if (this.tests.length > 0) {
      files["main_test.go"] = `package main\n\n${this.tests.join("\n\n")}`;
    }
    return files;
  }
  private serve(r: Router, s: Scope): string[] {
    // gin's own middleware isn't net/http's, so what goes around the server is always declared as net/http's.
    const wrap = (h: string): string => `${this.mwDecl(s, "server")}(${h})`;
    const canWrap = true;
    if (this.on.has("inServeMux") && this.lib !== "mux") {
      const at = `/${this.id("s")}`;
      const h = this.any(2) ? wrap(r.name) : r.name;
      const strip = this.any(4) ? "/" : at;
      const outer = this.any(3) ? wrap("root") : "root";
      return [
        "root := http.NewServeMux()",
        strip === "/"
          ? `root.Handle("/", ${h})`
          : `root.Handle("${at}/", http.StripPrefix("${at}", ${h}))`,
        `http.ListenAndServe(":80", ${outer})`,
      ];
    }
    if (this.on.has("serveTwo")) {
      const other = this.router(s, "admin");
      return [
        ...other.lines,
        ...this.route(other.router, s),
        `go http.ListenAndServe(":81", ${canWrap && this.any(2) ? wrap("admin") : "admin"})`,
        `http.ListenAndServe(":80", ${r.name})`,
      ];
    }
    if (this.on.has("serveHelper")) {
      const inside = canWrap && this.any(2);
      this.declare(
        s,
        `func listen(h http.Handler) {\n\thttp.ListenAndServe(":80", ${inside ? wrap("h") : "h"})\n}`,
      );
      return [`listen(${canWrap && this.any(2) ? wrap(r.name) : r.name})`];
    }
    if (this.on.has("serveVar") && canWrap) {
      const cond = this.any(3);
      const last = `h = ${wrap("h")}`;
      return [
        `var h http.Handler = ${this.any(2) ? wrap(r.name) : r.name}`,
        cond ? `if ${this.env()} {\n\t${last}\n}` : last,
        ...(this.any(3) ? this.route(r, s) : []),
        'http.ListenAndServe(":80", h)',
      ];
    }
    const h =
      this.on.has("serveWrapped") && canWrap
        ? wrap(this.any(3) ? wrap(r.name) : r.name)
        : r.name;
    if (this.on.has("serveServer")) {
      return this.any(2)
        ? [
            `server := &http.Server{Addr: ":80", Handler: ${h}}`,
            "server.ListenAndServe()",
          ]
        : [
            "server := &http.Server{}",
            `server.Handler = ${h}`,
            "server.ListenAndServe()",
          ];
    }
    return this.lib === "gin" && this.any(2)
      ? [`${r.name}.Run(":80")`]
      : [`http.ListenAndServe(":80", ${h})`];
  }
  private test(r: Router): void {
    const t = this.id("Test");
    const isShared = this.on.has("pkgRouter") || this.on.has("initUse");
    const lines: string[] = [];
    const own = isShared
      ? r
      : this.router({ pkg: "main", depth: 0, self: null }, "r").router;
    if (!isShared) {
      lines.push(
        ...this.router({ pkg: "main", depth: 0, self: null }, "r").lines,
      );
    }
    const decls = this.decls.main ?? [];
    this.decls.main = this.tests;
    const helpers = decls.flatMap(
      (d) =>
        new RegExp(
          `^func (reg\\d+)\\(\\w+ ${r.type.replace(/[*.]/g, "\\$&")}\\) \\{`,
        ).exec(d)?.[1] ?? [],
    );
    lines.push(...this.use(own, { pkg: "main", depth: 0, self: null }));
    if (helpers.length > 0) {
      lines.push(`${this.pick(helpers)}(${own.name})`);
    }
    lines.push(...this.route(own, { pkg: "main", depth: 0, self: null }));
    this.decls.main = decls;
    this.tests.push(
      `func ${t}(t *testing.T) {\n${indent(lines.join("\n"))}\n}`,
    );
  }
}

/** A program from a seed: a library, a few features and what they come to. */
export function programFrom(
  seed: number,
  only: { lib?: Lib; features?: readonly string[]; size?: number } = {},
): { lib: Lib; features: string[]; files: Record<string, string> } {
  const rnd = rndFrom(seed);
  for (let i = 0; i < 5; i += 1) {
    rnd(10);
  }
  const lib = only.lib ?? pickFrom<Lib>(["gin", "chi", "mux"], rnd);
  const picked = new Set<string>(
    only.features?.length ? [pickFrom(only.features, rnd)] : [],
  );
  const most = 2 + rnd(5);
  while (picked.size < most) {
    picked.add(pickFrom(FEATURES, rnd));
  }
  if (rnd(2) === 0) {
    picked.add("use");
  }
  const features = [...picked];
  return {
    lib,
    features,
    files: new Gen(rnd, lib, features, only.size ?? 1 + rnd(3)).program(),
  };
}
