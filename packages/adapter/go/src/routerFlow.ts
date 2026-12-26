/**
 * Where a router goes once a call builds it, for the calls whose router
 * the facts don't settle. `s.router.Use(auth)` is on whatever was put in
 * `router`, so its middleware is unread for every router that may be
 * there, and a route made on `s.router` is listed with no path.
 *
 * A router is followed forward from the call that builds it: through
 * names, fields, package variables, arguments of project functions and
 * what those return. Where it goes into anything else, a map, a channel
 * or another library's call, it may come out anywhere, so any router
 * that wasn't followed from a call may be it.
 */

import {
  coversCall,
  isDeferredCall,
  loopAround,
  runsByReturn,
} from "./branches.js";
import { goCallerReads } from "./callerReads.js";
import { goNodeAt } from "./factSource.js";
import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import { parametersWritten, SERVE_HTTP } from "./handlerTypes.js";
import { resultNamed } from "./namedResults.js";
import {
  declarationOf,
  importsOf,
  isMemberOf,
  isPackageName,
  nameCalled,
} from "./nameUses.js";
import {
  fieldsOf,
  functionAtKey,
  functionRun,
  goRouterTypes,
} from "./routerTypes.js";
import { bindingNameOf, localDeclarationFor } from "./values/bindings.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { declaredValueOf, writesIn } from "./values/writes.js";
import { mayBeLost, mayDifferByRun } from "./valuesLost.js";

import type { Database } from "@suss/datalog";
import type {
  BuildsLink,
  CallOps,
  RouteRole,
  RouterFlow,
  RouterWritten,
  RouteTableDeclaration,
} from "@suss/extractor";
import type { GoParsedFile } from "./facts/modules.js";
import type { StructFields } from "./fieldSets.js";
import type { HandlerRead } from "./handlerReads.js";
import type { GoMounts, MountWritten } from "./mountReads.js";
import type { PackageVariables } from "./namesSetAgain.js";
import type { NameUses, Written } from "./nameUses.js";
import type { GoPackFile, GoRoutePattern } from "./pack.js";
import type { GoNode } from "./parser.js";
import type { PathReaders } from "./pathReads.js";
import type { ExpressionType } from "./routerTypes.js";
import type { LostSources } from "./valuesLost.js";
import type { WhenUsed } from "./whenUsed.js";

/** One a router may be the value of, with which result it is when it is a call that gives back several. */
interface Followed extends Written {
  readonly result: number;
}

/** Where one router goes. */
interface Reach {
  /** Each expression the router may be the value of. */
  readonly at: ReadonlySet<string>;
  /** Whether it is kept in a field or a package variable, or goes somewhere this doesn't follow. */
  readonly leaves: boolean;
}

const NET_HTTP = "net/http";

/** The functions of net/http that serve a handler and give back an error, not another handler. */
const SERVES = /^(ListenAndServe|Serve)/;

/** The expressions that give back the router they are written around. */
const SAME_VALUE: ReadonlySet<string> = new Set([
  "parenthesized_expression",
  "type_assertion_expression",
  "unary_expression",
]);

/** What uses an expression without keeping it. */
const KEEPS_NOTHING: ReadonlySet<string> = new Set([
  "binary_expression",
  "expression_statement",
  "defer_statement",
]);

/** What the readers of one run's routers share. */
interface FlowSources extends LostSources {
  readonly table: RouteTableDeclaration;
  readonly mayRunUnseen: (site: string) => boolean;
}

/** The flow a table asks for, with what placing a mounted router asks as well. */
export interface GoRouterFlow extends RouterFlow {
  /** Each handler a mount may serve. */
  readonly mounted: (mount: MountWritten) => readonly HandlerRead[];
  /** Whether an argument suss couldn't follow to a handler may be the router a call builds. */
  readonly mayPass: (call: CallOps, at: number, built: string) => boolean;
  /** Whether an expression suss couldn't follow to a handler, by its key, may be the router a call builds. */
  readonly mayBeAt: (expression: string, built: string) => boolean;
  /** Whether a mount, on a router the calls build more than once, may be given a different handler for each. */
  readonly isOnItsOwnCopy: (
    mount: CallOps,
    through: readonly CallOps[],
  ) => boolean;
}

/** What every table of a run reads mounts and paths with. */
interface FlowReaders {
  readonly mounts: GoMounts;
  readonly paths: PathReaders;
  readonly uses: () => NameUses;
  readonly variables: () => PackageVariables;
  readonly fields: StructFields;
  readonly whenUsed: WhenUsed;
}

export function goRouterFlow(
  run: readonly GoPackFile[],
  db: Database,
  pattern: GoRoutePattern,
  { mounts, paths, uses, variables, fields, whenUsed }: FlowReaders,
): GoRouterFlow {
  const { table } = pattern;
  const files = run.map(({ parsed }) => parsed);
  const byPath = new Map(files.map((file) => [file.path, file]));
  const unseen = new Map<string, boolean>();
  const sources: FlowSources = {
    db,
    table,
    fields,
    variables,
    isLibrarys: (call) =>
      (roleOf(call.node, table) !== undefined ||
        buildsLinkOf(call.node, table) !== undefined) &&
      isOnRouter(call, sources),
    types: goRouterTypes(files, db, table, pattern.handlerType, variables),
    get uses() {
      return uses();
    },
    fileOf: (site) => byPath.get(site.slice(0, site.lastIndexOf(":"))),
    mayRunUnseen: (site) => {
      const known = unseen.get(site) ?? isReferredTo(site, sources);
      unseen.set(site, known);
      return known;
    },
  };
  const hands = (call: GoNode): boolean => handsToCallback(call, table);
  const callAt = (site: string): Written | null => {
    const node = goNodeAt(db, site);
    const file = sources.fileOf(site);
    return node === null || file === undefined ? null : { node, file };
  };
  const { mayBeSame, mayComeTo } = sameRouters(sources);
  const mounted: GoRouterFlow["mounted"] = (mount) => mounts(mount, pattern);
  const typeAt = (expression: string | null): ExpressionType | null => {
    const written = expression === null ? null : callAt(expression);
    return written === null
      ? null
      : sources.types.typeOf(written.node, written.file.path);
  };
  const mayPass: GoRouterFlow["mayPass"] = (call, at, built) => {
    const on = goNodeAt(db, call.site?.() ?? "");
    const written = on === null ? undefined : argumentsOf(on)[at];
    const expression = expressionOn(call.site?.() ?? "", at, sources);
    const type = typeAt(expression);
    // Most routes take a function, so one whose type didn't read is taken for one unless a call makes it.
    const isAny =
      on !== null &&
      (roleOf(on, table)?.role === "mount" ||
        written?.type === "call_expression");
    return (
      expression !== null &&
      (type === null ? isAny : sources.types.canBeRouter(type)) &&
      mayComeTo(built, expression)
    );
  };
  return {
    mounted,
    mayPass,
    mayBeAt: (expression, built) => {
      const type = typeAt(expression);
      return (
        (type === null || sources.types.canBeRouter(type)) &&
        mayComeTo(built, expression)
      );
    },
    isOnItsOwnCopy: (mount, through) => {
      const at = callAt(mount.site?.() ?? "");
      return (
        through.some((call) => runsAgain(call.site?.() ?? "", sources)) &&
        (at === null || mayDifferByRun(at, sources))
      );
    },
    ...paths,
    mayMount: (call, at, router) => {
      const built = router.site?.() ?? "";
      const reads = mounted({ call, at });
      return (
        reads.some((read) => read.router === built) ||
        (reads.some((read) => read.unfollowed && read.repeats !== true) &&
          mayPass(call, at, built))
      );
    },
    isOnRouter: (router) => {
      if (!("passedTo" in router)) {
        const call = "on" in router ? router.on : router.built;
        const at = callAt(call.site?.() ?? "");
        return at !== null && isOnRouter(at, sources);
      }
      const call = callAt(router.passedTo.site?.() ?? "");
      const passed =
        call === null ? undefined : argumentsOf(call.node)[router.at];
      const type =
        call === null || passed === undefined
          ? null
          : sources.types.typeOf(passed, call.file.path);
      return type === null || sources.types.canBeRouter(type);
    },
    mayBeSame,
    mayRunUnseen: sources.mayRunUnseen,
    ...goCallerReads(db, whenUsed),
    isDeferred: (site) => {
      const node = goNodeAt(db, site);
      return node !== null && isDeferredCall(node);
    },
    loopAround: (site) => {
      const node = goNodeAt(db, site);
      const loop = node === null ? null : loopAround(node);
      const file = sources.fileOf(site);
      return loop === null || file === undefined
        ? null
        : nodeKey(file.path, loop);
    },
    covers: (before, after) => {
      const [first, second] = [goNodeAt(db, before), goNodeAt(db, after)];
      return first === null || second === null
        ? "always"
        : coversCall(first, second, hands);
    },
    runsByReturn: (site) => {
      const node = goNodeAt(db, site);
      return node === null ? "always" : runsByReturn(node, hands);
    },
  };
}

/** The role a call has in the table, going by its method's name alone. */
function roleOf(
  call: GoNode,
  { roles }: RouteTableDeclaration,
): RouteRole | undefined {
  const field = call.childForFieldName("function")?.childForFieldName("field");
  const name = field?.text ?? "";
  return Object.hasOwn(roles, name) ? roles[name] : undefined;
}

/** The `builds` link a call invokes, going by its method's name alone. */
function buildsLinkOf(
  call: GoNode,
  table: RouteTableDeclaration,
): BuildsLink | undefined {
  const field = call.childForFieldName("function")?.childForFieldName("field");
  return buildsLinkNamed(field?.text ?? "", table);
}

function buildsLinkNamed(
  name: string,
  { roles }: RouteTableDeclaration,
): BuildsLink | undefined {
  if (name === "") {
    return undefined;
  }
  for (const role of Object.values(roles)) {
    if (role.role === "builds" && Object.hasOwn(role.links, name)) {
      return role.links[name];
    }
  }
  return undefined;
}

function buildsLinkNames({ roles }: RouteTableDeclaration): string[] {
  return Object.values(roles).flatMap((role) =>
    role.role === "builds" ? Object.keys(role.links) : [],
  );
}

function peelBuildsRouteOperand(
  written: GoNode | null,
  table: RouteTableDeclaration,
): GoNode | null {
  let at = written;
  while (at !== null) {
    const node = peelParens(at);
    const link =
      node.type === "call_expression" ? buildsLinkOf(node, table) : undefined;
    if (link === undefined || link.scopes === true) {
      return at;
    }
    at = operandOf(node);
  }
  return null;
}

/** Whether a call runs a function it is given in place, with the router it makes, as chi's `Route` does. */
function handsToCallback(call: GoNode, table: RouteTableDeclaration): boolean {
  const role = roleOf(call, table);
  return role?.role === "scopes" && role.children.in === "callback";
}

/** What a call's method is read off, or null for a call to a plain name. */
function operandOf(call: GoNode): GoNode | null {
  return (
    call.childForFieldName("function")?.childForFieldName("operand") ?? null
  );
}

/** Whether a call's method is read off one of the table's routers, off a struct that embeds one, or off an interface a router has the method of. */
function isOnRouter({ node, file }: Written, { types }: FlowSources): boolean {
  const operand = operandOf(node);
  const type = operand === null ? null : types.typeOf(operand, file.path);
  const struct = type === null ? null : types.structOf(type);
  const callee = node.childForFieldName("function");
  const method = callee?.childForFieldName("field")?.text ?? "";
  return (
    type !== null &&
    (types.isRouter(type) ||
      (struct !== null && types.routersEmbedded(struct).length > 0) ||
      types.takesHandlerIn(type, method))
  );
}

/** Whether two routers may be one, for the middleware on the second and the routes on the first. */
function sameRouters(sources: FlowSources): {
  readonly mayBeSame: RouterFlow["mayBeSame"];
  /** Whether the router a call builds may be what an expression gives. */
  readonly mayComeTo: (built: string, expression: string) => boolean;
} {
  const { db, table, fileOf } = sources;
  const reaches = new Map<string, Reach>();
  let builders: readonly string[] | null = null;

  const reachOf = (call: string): Reach => {
    const known = reaches.get(call) ?? followed(call, sources);
    reaches.set(call, known);
    return known;
  };

  /** The calls in the files that build a router, or make one under another. */
  const everyBuilder = (): readonly string[] => {
    builders ??= [...sources.uses.calls].flatMap(([name, calls]) => {
      const isScope =
        (Object.hasOwn(table.roles, name) &&
          table.roles[name]?.role === "scopes") ||
        buildsLinkNamed(name, table)?.scopes === true;
      return calls
        .filter((one) =>
          Object.hasOwn(table.roots.kinds, name)
            ? importsOf(operandOf(one.node), one.file.path, db).some((from) =>
                table.from?.includes(from),
              )
            : isScope && isOnRouter(one, sources),
        )
        .map(({ node, file }) => nodeKey(file.path, node));
    });
    return builders;
  };

  /** Whether every value an expression may have is a router built in its own function, so what calls the function doesn't matter. */
  const isBuiltHere = (
    written: GoNode,
    file: string,
    passed: ReadonlySet<string> = new Set(),
  ): boolean => {
    const node = peelParens(written);
    if (node.type === "call_expression") {
      const on = peelBuildsRouteOperand(operandOf(node), table);
      const isChild =
        roleOf(node, table) !== undefined ||
        buildsLinkOf(node, table) !== undefined;
      return (
        everyBuilder().includes(nodeKey(file, node)) &&
        (!isChild || (on !== null && isBuiltHere(on, file, passed)))
      );
    }
    const local = node.type === "identifier" ? localDeclarationFor(node) : null;
    const fn = local === null ? null : enclosingFunction(local.name);
    if (local === null || fn === null) {
      return false;
    }
    const name = bindingNameOf(local.name);
    const found = writesIn(fn).get(name);
    const isKnown = found !== undefined && !found.addressed;
    return (
      passed.has(name) ||
      (isKnown &&
        found.writes.every((write) => {
          const value = declaredValueOf(write) ?? null;
          return (
            value !== null &&
            isBuiltHere(value, file, new Set([...passed, name]))
          );
        }))
    );
  };

  /** The calls that may have built the router an expression gives, or null when none was followed to it, or not every one can be. */
  const builtAt = (expression: string): readonly string[] | null => {
    const node = goNodeAt(db, expression);
    const fn = node === null ? null : enclosingFunction(node);
    const file = fileOf(expression);
    const isUnseen =
      node !== null &&
      fn !== null &&
      file !== undefined &&
      !isBuiltHere(node, file.path) &&
      sources.mayRunUnseen(nodeKey(file.path, fn));
    const found = everyBuilder().filter((call) =>
      reachOf(call).at.has(expression),
    );
    const isWhole =
      found.length > 0 &&
      !isUnseen &&
      node !== null &&
      file !== undefined &&
      !mayBeLost({ node, file }, sources);
    return isWhole ? found : null;
  };

  const builtBy = (router: RouterWritten): readonly string[] | null => {
    if ("built" in router) {
      return [router.built.site?.() ?? ""];
    }
    const call = "on" in router ? router.on : router.passedTo;
    const at = "on" in router ? null : router.at;
    const expression = expressionOn(call.site?.() ?? "", at, sources);
    return expression === null ? null : builtAt(expression);
  };

  /** The calls with those that built each router further out, whose middleware the routes run behind as well. */
  const withOuter = (calls: readonly string[]): ReadonlySet<string> | null => {
    const every = new Set<string>();
    const pending = [...calls];
    for (let call = pending.pop(); call !== undefined; call = pending.pop()) {
      const node = goNodeAt(db, call);
      if (every.has(call)) {
        continue;
      }
      every.add(call);

      const isChild =
        node !== null &&
        (roleOf(node, table) !== undefined ||
          buildsLinkOf(node, table) !== undefined);
      if (!isChild) {
        continue;
      }
      const on = expressionOn(call, null, sources);
      const outer = on === null ? null : builtAt(on);
      if (outer === null) {
        return null;
      }
      pending.push(...outer);
    }
    return every;
  };

  return {
    mayBeSame: (one, other) => {
      const left = builtBy(one);
      const right = builtBy(other);
      if (left === null || right === null) {
        const known = left ?? right;
        return known === null || known.some((call) => reachOf(call).leaves);
      }
      const outer = withOuter(left);
      return outer === null
        ? right.some((call) => reachOf(call).leaves)
        : right.some((call) => outer.has(call));
    },
    mayComeTo: (built, expression) => {
      const { at: reached, leaves } = reachOf(built);
      return (
        reached.has(expression) || (leaves && builtAt(expression) === null)
      );
    },
  };
}

/** The key of what a call is made on, or of its argument at a position. */
function expressionOn(
  site: string,
  at: number | null,
  { db, fileOf }: FlowSources,
): string | null {
  const call = goNodeAt(db, site);
  const file = fileOf(site);
  const written =
    call === null || at === null
      ? operandOrNull(call)
      : (argumentsOf(call)[at] ?? null);
  return written === null || file === undefined
    ? null
    : nodeKey(file.path, peelParens(written));
}

function operandOrNull(call: GoNode | null): GoNode | null {
  return call === null ? null : operandOf(call);
}

/** Follows the router one call builds to every expression it may be the value of. */
function followed(call: string, sources: FlowSources): Reach {
  const node = goNodeAt(sources.db, call);
  const file = sources.fileOf(call);
  if (node === null || file === undefined) {
    return { at: new Set(), leaves: true };
  }
  const following = new Following(sources);
  following.pending.push({ node, file, result: 0 });
  if (handsToCallback(node, sources.table)) {
    following.intoCallbacks({ node, file });
  }
  return following.run();
}

/** What an expression's parent does with a router: gives it to the next expressions, or loses it. */
type Step = (one: Followed, parent: GoNode) => void;

class Following {
  readonly pending: Followed[] = [];
  private readonly at = new Set<string>();
  private readonly fields = new Set<string>();
  private leaves = false;

  constructor(private readonly sources: FlowSources) {}

  run(): Reach {
    for (
      let one = this.pending.pop();
      one !== undefined;
      one = this.pending.pop()
    ) {
      const key = nodeKey(one.file.path, one.node);
      const { parent } = one.node;
      if (!this.at.has(key) && parent !== null) {
        this.at.add(key);
        this.step(one, parent);
      }
    }
    return { at: this.at, leaves: this.leaves };
  }

  /** The functions a call hands its router to in place, each read from the first parameter. */
  intoCallbacks({ node, file }: Written): void {
    const { db } = this.sources;
    for (const argument of argumentsOf(node)) {
      if (argument.type === "func_literal") {
        this.intoParameter({ node: argument, file }, 0);
        continue;
      }

      const named =
        argument.type === "identifier" && localDeclarationOf(argument) === null
          ? functionAtKey(`${file.packageDir}#${argument.text}`, db)
          : null;
      const from = named === null ? undefined : this.sources.fileOf(named.site);
      if (named !== null && from !== undefined) {
        this.intoParameter({ node: named.node, file: from }, 0);
      }
    }
  }

  private step(one: Followed, parent: GoNode): void {
    if (SAME_VALUE.has(parent.type)) {
      this.pending.push({ ...one, node: parent });
      return;
    }
    const steps: Readonly<Record<string, Step>> = {
      selector_expression: this.offRouter,
      argument_list: this.intoCall,
      expression_list: this.intoList,
      literal_element: this.intoLiteral,
    };
    const step = steps[parent.type];
    const isDeclared = parent
      .childrenForFieldName("name")
      .some((name) => name.id === one.node.id);
    if (step !== undefined) {
      step(one, parent);
      return;
    }
    // `var mux http.ServeMux` is where that router is built.
    if (isDeclared) {
      this.readsOf(one);
      return;
    }
    this.leaves ||= !KEEPS_NOTHING.has(parent.type);
  }

  /** A method called on the router. What `r.Use(auth)` gives back is `r`, and a method passed on as a value may be called anywhere. */
  private readonly offRouter: Step = ({ file }, parent) => {
    const call = parent.parent;
    const isCalled =
      call?.type === "call_expression" &&
      call.childForFieldName("function")?.id === parent.id;
    if (!isCalled) {
      this.leaves = true;
      return;
    }
    // Whatever this function makes hands requests to the router, and that may be put anywhere.
    this.leaves ||= parent.childForFieldName("field")?.text === SERVE_HTTP;
    const role = roleOf(call, this.sources.table);
    const link = buildsLinkOf(call, this.sources.table);
    const givesItBack =
      role?.role === "wraps" ||
      (role?.role === "serves" && role.returnsRouter === true) ||
      (link !== undefined && link.scopes !== true);
    if (givesItBack) {
      this.pending.push({ node: call, file, result: 0 });
    }
  };

  private readonly intoCall: Step = ({ node, file }, list) => {
    const call = list.parent;
    const { db, table } = this.sources;
    const role = call === null ? undefined : roleOf(call, table)?.role;
    if (call === null || role === "mount" || role === "serves") {
      return;
    }
    const position = argumentsOf(call).findIndex((one) => one.id === node.id);
    const run = functionRun(nodeKey(file.path, call), db);
    const from = run === null ? undefined : this.sources.fileOf(run.site);
    if (run !== null && from !== undefined) {
      this.intoParameter({ node: run.node, file: from }, position);
      return;
    }
    const imported = importsOf(operandOf(call), file.path, db);
    if (!imported.includes(NET_HTTP)) {
      this.leaves = true;
      return;
    }
    const callee = call.childForFieldName("function");
    if (!SERVES.test(callee?.childForFieldName("field")?.text ?? "")) {
      // The handler `http.StripPrefix("/v1", api)` gives hands requests to `api`.
      this.pending.push({ node: call, file, result: 0 });
    }
  };

  /** A value returned or assigned. */
  private readonly intoList: Step = ({ node, file, result }, list) => {
    const values = list.namedChildren;
    const at =
      values.length === 1
        ? result
        : values.findIndex((value) => value.id === node.id);
    const holder = list.parent;
    if (holder === null || list.fieldName === "left") {
      return;
    }
    if (holder.type === "return_statement") {
      this.outOfFunction({ node: holder, file }, at);
      return;
    }
    const left =
      holder.type === "var_spec"
        ? holder.childrenForFieldName("name")
        : (holder.childForFieldName("left")?.namedChildren ?? []);
    const target = left[at];
    if (target === undefined) {
      this.leaves = true;
      return;
    }
    this.intoTarget({ node: peelParens(target), file });
  };

  private intoTarget({ node, file }: Written): void {
    if (node.type === "identifier") {
      this.readsOf({ node, file });
      return;
    }
    const { types } = this.sources;
    const operand = node.childForFieldName("operand");
    const type = operand === null ? null : types.typeOf(operand, file.path);
    const field = node.childForFieldName("field")?.text;
    if (field !== undefined && type !== null && types.isLibrarys(type)) {
      this.readsOfLibrarysField(field);
      return;
    }
    this.leaves = true;
    if (field !== undefined) {
      this.readsOfField(type === null ? null : types.structOf(type), field);
    }
  }

  private readonly intoLiteral: Step = (_, element) => {
    const { types } = this.sources;
    const place = fieldWritten(element);
    if (place?.field !== undefined && types.isLibrarys(place.type)) {
      this.readsOfLibrarysField(place.field);
      return;
    }
    this.leaves = true;
    const struct = place === null ? null : types.structOf(place.type);
    const field =
      place === null || struct === null
        ? undefined
        : (place.field ?? fieldsOf(struct)[place.at]?.name);
    if (field !== undefined) {
      this.readsOfField(struct, field);
    }
  };

  private outOfFunction({ node, file }: Written, result: number): void {
    const { uses, db, mayRunUnseen } = this.sources;
    const fn = enclosingFunction(node);
    const name = fn?.childForFieldName("name")?.text;
    if (fn === null || name === undefined) {
      this.leaves = true;
      return;
    }
    const site = nodeKey(file.path, fn);
    for (const call of uses.calls.get(name) ?? []) {
      const run = functionRun(nodeKey(call.file.path, call.node), db);
      if (run?.site === site) {
        this.pending.push({ ...call, result });
      }
    }
    this.leaves ||= mayRunUnseen(site);
  }

  private intoParameter({ node: fn, file }: Written, position: number): void {
    const written = parametersWritten(fn);
    const parameter = written[Math.min(position, written.length - 1)];
    if (parameter === undefined || parameter.variadic) {
      this.leaves = true;
      return;
    }
    this.readsUnder(fn, file, (read) => {
      const scope = localDeclarationOf(read)?.scope;
      return read.text === parameter.name && scope?.id === fn.id;
    });
  }

  private readsUnder(
    scope: GoNode,
    file: GoParsedFile,
    isRead: (read: GoNode) => boolean,
  ): void {
    for (const read of scope.descendantsOfType("identifier")) {
      if (read !== null && isRead(read)) {
        this.pending.push({ node: read, file, result: 0 });
      }
    }
  }

  /** Every read of a name, wherever in its function or its package that is. */
  private readsOf({ node, file }: Written): void {
    const { uses, db } = this.sources;
    const local = declarationOf(node);
    if (local !== null) {
      this.readsUnder(local.scope, file, (read) => {
        const found = localDeclarationOf(read)?.declaration.name.id;
        return read.text === node.text && found === local.name.id;
      });
      const fn = enclosingFunction(local.name);
      const result = fn === null ? null : resultNamed(local.name, fn);
      if (result !== null) {
        this.outOfFunction({ node: local.name, file }, result);
      }
      return;
    }
    this.leaves = true;
    const named = (uses.names.get(node.text) ?? []).filter((one) =>
      isPackageName(one, file),
    );
    const members = (uses.members.get(node.text) ?? []).filter((one) =>
      isMemberOf(one, file, db),
    );
    for (const one of [...named, ...members]) {
      this.pending.push({ ...one, result: 0 });
    }
  }

  /** Every read of a field of another library's struct, as `Handler` is of `http.Server`. No struct of the project's has it, unless it embeds the library's. */
  private readsOfLibrarysField(field: string): void {
    const { uses, types } = this.sources;
    for (const one of uses.members.get(field) ?? []) {
      const operand = one.node.childForFieldName("operand");
      const type =
        operand === null ? null : types.typeOf(operand, one.file.path);
      const struct = type === null ? null : types.structOf(type);
      const own = struct === null ? [] : fieldsOf(struct);
      if (!own.some(({ name }) => name === field)) {
        this.pending.push({ ...one, result: 0 });
      }
    }
  }

  /** Every read of a struct's field, and every router call on a struct that embeds it. A null struct is one whose type isn't known. */
  private readsOfField(struct: GoNode | null, field: string): void {
    const { uses, types, table } = this.sources;
    const key = `${struct === null ? "" : idOf(struct)}.${field}`;
    if (this.fields.has(key)) {
      return;
    }
    this.fields.add(key);
    const isSame = (type: GoNode | null): boolean =>
      struct === null ||
      type === null ||
      idOf(type) === idOf(struct) ||
      fieldsOf(type).some((inner) => inner.embedded);
    const structAt = (operand: GoNode | null, file: string): GoNode | null => {
      const type = operand === null ? null : types.typeOf(operand, file);
      return type === null ? null : types.structOf(type);
    };
    for (const one of uses.members.get(field) ?? []) {
      const operand = one.node.childForFieldName("operand");
      if (isSame(structAt(operand, one.file.path))) {
        this.pending.push({ ...one, result: 0 });
      }
    }
    for (const role of new Set([
      ...Object.keys(table.roles),
      ...buildsLinkNames(table),
    ])) {
      for (const { node, file } of uses.calls.get(role) ?? []) {
        const operand = operandOf(node);
        const on = structAt(operand, file.path);
        if (on !== null && types.routersEmbedded(on).includes(field)) {
          this.at.add(nodeKey(file.path, peelParens(operand ?? node)));
        }
      }
    }
  }
}

/** Whether something other than a call suss follows to it refers to the function at a site, so it may be called with anything. */
function isReferredTo(site: string, sources: FlowSources): boolean {
  const { db, uses, types, table } = sources;
  const fn = goNodeAt(db, site);
  const file = sources.fileOf(site);
  if (fn === null || file === undefined) {
    return false;
  }
  if (fn.type === "func_literal") {
    return !isCalledOrHanded(fn, table) && !uses.run.has(site);
  }
  const own = fn.childForFieldName("name");
  const name = own?.text ?? "";
  const isMethod = fn.type === "method_declaration";
  const isElsewhere = (operand: GoNode | null, at: string): boolean => {
    const type = operand === null ? null : types.typeOf(operand, at);
    return (
      (isMethod && importsOf(operand, at, db).length > 0) ||
      (type !== null && (types.isRouter(type) || types.isLibrarys(type)))
    );
  };
  const isUnseen = ({ node, file: at }: Written): boolean => {
    const operand = node.childForFieldName("operand");
    if (isElsewhere(operand, at.path)) {
      return false;
    }
    const call = node.parent;
    const isCallee =
      call?.type === "call_expression" &&
      call.childForFieldName("function")?.id === node.id;
    if (!isCallee) {
      return !isCalledOrHanded(node, table);
    }
    // One call through an interface can run this method when the facts settle it to another type's.
    const type = operand === null ? null : types.typeOf(operand, at.path);
    const isOnInterface = type !== null && types.isInterface(type);
    return (
      functionRun(nodeKey(at.path, call), db) === null ||
      (isMethod && isOnInterface && !uses.run.has(site))
    );
  };
  const named = (uses.names.get(name) ?? []).filter(
    (one) => !isMethod && one.node.id !== own?.id && isPackageName(one, file),
  );
  const members = (uses.members.get(name) ?? []).filter(
    (one) => isMethod || isMemberOf(one, file, db),
  );
  return [...named, ...members].some(isUnseen);
}

/** Whether a program runs a call more than once, in a loop or in a function several calls reach. */
function runsAgain(site: string, { db, uses, fileOf }: FlowSources): boolean {
  const passed = new Set<string>();
  for (let at: string | null = site; at !== null && !passed.has(at); ) {
    passed.add(at);
    const node = goNodeAt(db, at);
    const file = fileOf(at);
    if (node === null || file === undefined) {
      return false;
    }
    if (loopAround(node) !== null) {
      return true;
    }

    const fn = enclosingFunction(node);
    const name = fn === null ? "" : (nameCalled(fn) ?? "");
    const own = fn === null ? "" : nodeKey(file.path, fn);
    const callers = (uses.calls.get(name) ?? [])
      .map((call) => nodeKey(call.file.path, call.node))
      .filter((call) => functionRun(call, db)?.site === own);
    if (callers.length > 1) {
      return true;
    }
    at = callers[0] ?? null;
  }
  return false;
}

/** Whether a function is called where it is written, or handed to a call that runs it with a router of its own. */
function isCalledOrHanded(fn: GoNode, table: RouteTableDeclaration): boolean {
  const { parent } = fn;
  const call = parent?.type === "argument_list" ? parent.parent : null;
  return (
    parent?.type === "call_expression" ||
    (call !== null && handsToCallback(call, table))
  );
}

/** The type a literal's element is written in, with the field it is given to by name, or its position. Null for a field's name. */
function fieldWritten(
  element: GoNode,
): { type: GoNode; field?: string; at: number } | null {
  const keyed =
    element.parent?.type === "keyed_element" ? element.parent : null;
  const own = keyed ?? element;
  const type = own.parent?.parent?.childForFieldName("type") ?? null;
  const key = keyed?.namedChildren[0];
  if (type === null || key?.id === element.id) {
    return null;
  }
  const at = (own.parent?.namedChildren ?? []).findIndex(
    (one) => one.id === own.id,
  );
  return { type, at, ...(key === undefined ? {} : { field: key.text }) };
}

function idOf(node: GoNode): string {
  return `${node.tree.rootNode.id}:${node.startIndex}`;
}
