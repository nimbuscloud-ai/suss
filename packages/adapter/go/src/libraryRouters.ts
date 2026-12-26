/**
 * Routers a Go program has without calling a function that builds one.
 *
 * `var mux http.ServeMux` and `&http.ServeMux{}` each make a router, and
 * net/http builds one of its own, `http.DefaultServeMux`, which
 * `http.HandleFunc("/items", list)` registers on. A route table starts
 * from the call that builds a router, so this states one for each.
 *
 * The rows go in before a table reads anything. The library's own router
 * gets one call for the whole program, written at the first import of the
 * library, since every package in the program shares it.
 */

import { factCallOps, factValueOps } from "@suss/recognize/ops";

import { factSourceOf } from "./factSource.js";
import {
  enclosingFunction,
  localNameKey,
  nameKey,
  nodeKey,
} from "./facts/names.js";
import { importsOf } from "./nameUses.js";

import type { Database } from "@suss/datalog";
import type { CallOps, RouteTableDeclaration } from "@suss/extractor";
import type { GoParsedFile } from "./facts/modules.js";
import type { Written } from "./nameUses.js";
import type { GoNode } from "./parser.js";

/** A router the library builds for the whole program, as net/http does its default ServeMux. */
export interface GoSharedRouter {
  /** The variable it is in, `DefaultServeMux`. */
  readonly named: string;
  /** The table's root it is one of, `NewServeMux`. The library's functions named after the table's roles register on it. */
  readonly builtBy: string;
  /** The patterns a package registers on it when it is imported, by the package's import path, as `net/http/pprof` does. */
  readonly registeredBy?: Readonly<Record<string, readonly string[]>>;
}

/** The library's own router, as the run's files use it. */
export interface SharedRouter {
  /** The call stated for it, and the file that call is stated in. */
  readonly site: string;
  readonly file: string;
  /** Each place the variable it is in is written. */
  readonly named: readonly Written[];
  /** The methods that register on it. */
  readonly roles: ReadonlySet<string>;
}

/** A pattern an imported package registers on the library's own router, and where it is imported. */
export interface RegisteredByImport {
  readonly path: string;
  readonly file: string;
  readonly line: number;
  readonly written: string;
  /** The import. */
  readonly node: GoNode;
}

/** What a table says that these routers are found by. */
export interface RouterMaking {
  readonly table: Pick<RouteTableDeclaration, "from" | "roles"> & {
    readonly roots: Pick<RouteTableDeclaration["roots"], "kinds">;
  };
  readonly sharedRouter?: GoSharedRouter;
}

export interface LibraryRouters {
  /** The calls stated for the routers a file makes, by the file's path. */
  readonly madeIn: (file: string) => readonly CallOps[];
  /** The call with the library's own router as its receiver, for one that registers there, and the call as it is otherwise. */
  readonly onShared: (ops: CallOps, call: GoNode, file: string) => CallOps;
  /** The library's own router when a table declares one that the program uses, by the call stated for it. */
  readonly shared: SharedRouter | null;
  /** What production code's imports register on that router. */
  readonly byImport: readonly RegisteredByImport[];
}

export function libraryRouters(
  files: readonly GoParsedFile[],
  tables: readonly RouterMaking[],
  db: Database,
): LibraryRouters {
  const made = new Map<string, string[]>();
  const add = (file: string, key: string): void => {
    made.set(file, [...(made.get(file) ?? []), key]);
  };
  let shared: SharedRouter | null = null;
  const registering = new Map<string, ReadonlySet<string>>();
  for (const { table, sharedRouter } of tables) {
    const library = table.from ?? [];
    const importing = files.filter((file) =>
      file.imports.some(({ path }) => library.includes(path)),
    );
    for (const file of importing) {
      for (const key of routersDeclared(file, table, db)) {
        add(file.path, key);
      }
    }
    if (sharedRouter !== undefined) {
      const roles = new Set(Object.keys(table.roles));
      const stated = stateShared(importing, library, sharedRouter, db);
      if (stated !== null) {
        add(stated.file, stated.site);
        shared = { ...stated, roles };
        for (const module of library) {
          registering.set(module, roles);
        }
      }
    }
  }
  return {
    shared,
    byImport: tables.flatMap(({ sharedRouter }) =>
      registeredByImports(files, sharedRouter?.registeredBy ?? {}),
    ),
    madeIn: (file) =>
      (made.get(file) ?? []).flatMap(
        (key) => factCallOps(key, factSourceOf(db)) ?? [],
      ),
    onShared: (ops, call, file) => {
      const callee = call.childForFieldName("function");
      const named = callee?.childForFieldName("field")?.text ?? "";
      const isRegistering =
        shared !== null &&
        callee?.type === "selector_expression" &&
        importsOf(callee.childForFieldName("operand"), file, db).some((from) =>
          registering.get(from)?.has(named),
        );
      return isRegistering && shared !== null
        ? registeredOn(ops, shared.site, db)
        : ops;
    },
  };
}

/** The patterns each imported package registers, at each production file that imports it. */
function registeredByImports(
  files: readonly GoParsedFile[],
  registeredBy: Readonly<Record<string, readonly string[]>>,
): RegisteredByImport[] {
  const production = files.filter((file) => file.testCode === null);
  return Object.entries(registeredBy).flatMap(([module, paths]) => {
    const imported = production.flatMap((file) =>
      file.imports
        .filter((one) => one.path === module)
        .map(({ node }) => ({
          node,
          file: file.path,
          line: node.startPosition.row + 1,
        })),
    );
    return imported.flatMap((at) =>
      paths.map((path) => ({ path, written: module, ...at })),
    );
  });
}

function registeredOn(ops: CallOps, router: string, db: Database): CallOps {
  const source = factSourceOf(db);
  return Object.create(ops, {
    receiver: { value: () => factCallOps(router, source) },
    receiverCalls: { value: () => [] },
    receiverValue: { value: () => factValueOps(router, source) },
  }) as CallOps;
}

/** States a call for each variable declared with a root's type and no value, and gives those with the literals of one. */
function routersDeclared(
  file: GoParsedFile,
  { from = [], roots }: RouterMaking["table"],
  db: Database,
): string[] {
  const isRouters = (type: GoNode | null): type is GoNode =>
    type?.type === "qualified_type" &&
    Object.hasOwn(roots.kinds, type.childForFieldName("name")?.text ?? "") &&
    importedPaths(type.childForFieldName("package"), file.path, db).some(
      (path) => from.includes(path),
    );
  const kinds = Object.keys(roots.kinds);
  const literals = nodesOf(file, "composite_literal", kinds)
    .filter((literal) => isRouters(literal.childForFieldName("type")))
    .map((literal) => nodeKey(file.path, literal));
  const variables = nodesOf(file, "var_spec", kinds).flatMap((spec) => {
    const type = spec.childForFieldName("type");
    if (!isRouters(type) || spec.childForFieldName("value") !== null) {
      return [];
    }
    const alias = type.childForFieldName("package")?.text ?? "";
    const kind = type.childForFieldName("name")?.text ?? "";
    const fn = enclosingFunction(spec);
    return namesDeclared(spec, file).map(({ site, key }) => {
      stateBuilt(site, { file, alias, kind }, db);
      db.add("binds", [key, site]);
      // Each run of the function around it builds another one.
      if (fn !== null) {
        db.add("makesCall", [nodeKey(file.path, fn), site]);
      }
      return site;
    });
  });
  return [...literals, ...variables];
}

/** Each name a `var` declares: where it is written, and the key every read of it has. */
export function namesDeclared(
  spec: GoNode,
  file: GoParsedFile,
): { site: string; key: string }[] {
  return spec
    .childrenForFieldName("name")
    .filter((name) => name !== null)
    .map((name) => ({
      site: nodeKey(file.path, name),
      key:
        localNameKey(file.path, name, name.text) ??
        nameKey(file.packageDir, name.text),
    }));
}

/** States one call for the library's own router, and that each read of its variable is that call. Null when no file imports the library. */
function stateShared(
  importing: readonly GoParsedFile[],
  library: readonly string[],
  { named, builtBy }: GoSharedRouter,
  db: Database,
): Omit<SharedRouter, "roles"> | null {
  const usable = importing.filter(
    (file) => aliasesIn(file.path, library, db).length > 0,
  );
  const first = usable.find((file) => file.testCode === null) ?? usable[0];
  const spec = first?.imports.find((one) => library.includes(one.path))?.node;
  if (first === undefined || spec === undefined) {
    return null;
  }
  const site = nodeKey(first.path, spec);
  const [alias = ""] = aliasesIn(first.path, library, db);
  stateBuilt(site, { file: first, alias, kind: builtBy }, db);
  const written: Written[] = [];
  for (const file of importing) {
    // `http.DefaultServeMux = mux` would make every read of the name `mux`, the ones before it too.
    for (const alias of aliasesIn(file.path, library, db)) {
      const on = `${file.path}#${alias}`;
      const stored = db.lookup("storesProperty", 0, on);
      db.retract(
        "storesProperty",
        stored.filter(([, field]) => field === named),
      );
    }
    for (const read of nodesOf(file, "selector_expression", [named])) {
      const isShared =
        read.childForFieldName("field")?.text === named &&
        importsOf(read.childForFieldName("operand"), file.path, db).some(
          (path) => library.includes(path),
        );
      if (isShared) {
        db.add("binds", [nodeKey(file.path, read), site]);
        written.push({ node: read, file });
      }
    }
  }
  return { file: first.path, site, named: written };
}

/** The rows a call of `alias.kind()` written at the site would have. */
function stateBuilt(
  site: string,
  { file, alias, kind }: { file: GoParsedFile; alias: string; kind: string },
  db: Database,
): void {
  const callee = `${site}#${alias}.${kind}`;
  db.add("writtenValue", [site]);
  db.add("call", [site, callee]);
  db.add("callArgCount", [site, "0"]);
  db.add("callOutsideMethod", [site]);
  if (file.testCode === null) {
    db.add("callOutsideTests", [site]);
  }
  db.add("readsProperty", [callee, `${file.path}#${alias}`, kind]);
}

/** The names a file imports one of the modules under. */
function aliasesIn(
  file: string,
  modules: readonly string[],
  db: Database,
): string[] {
  const prefix = `${file}#`;
  return modules
    .flatMap((module) => db.lookup("imports", 1, module))
    .map((row) => String(row[0]))
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
}

function importedPaths(
  alias: GoNode | null,
  file: string,
  db: Database,
): string[] {
  return alias === null
    ? []
    : db
        .lookup("imports", 0, `${file}#${alias.text}`)
        .map((row) => String(row[1]));
}

const textOf = new WeakMap<GoParsedFile, string>();

/** The nodes of a type in a file that mentions one of the names. Walking a whole file costs far more than looking for a name in its text. */
export function nodesOf(
  file: GoParsedFile,
  type: string,
  names: Iterable<string>,
): GoNode[] {
  const text = textOf.get(file) ?? file.root.text;
  textOf.set(file, text);
  return [...names].some((name) => text.includes(name))
    ? file.root.descendantsOfType(type).filter((node) => node !== null)
    : [];
}
