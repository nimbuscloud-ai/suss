/**
 * Which Go types a request handler is written as, so a call handed a
 * handler can be told from a factory handed a function of some other
 * kind. `auth(list)` wraps `list` when `auth` takes an `http.Handler`,
 * and `showUser(loadUser)` makes a handler of its own when `showUser`
 * takes a `func(string) (User, error)`.
 *
 * net/http's own types count in every project, since any library's
 * routes can run an `http.Handler`. A pack adds its library's. A type the
 * project declares counts when what it is declared as does.
 */

import { factSourceOf } from "./factSource.js";
import { baseOfType } from "./facts/names.js";

import type { Database } from "@suss/datalog";
import type { GoPackFile } from "./pack.js";
import type { GoNode } from "./parser.js";

/** The types one library's handlers are written as. */
export interface GoHandlerType {
  /** The import paths the types come from. */
  readonly importedFrom: readonly string[];
  /** The types a handler has, `HandlerFunc` for gin, and the router's own when the library serves through one. */
  readonly named: readonly string[];
  /**
   * The types a handler function takes, in order, `Context` for gin. A
   * function that takes others beside them still counts, since projects
   * put a context of their own in front.
   */
  readonly takes: readonly string[];
}

const NET_HTTP: GoHandlerType = {
  importedFrom: ["net/http"],
  named: ["Handler", "HandlerFunc", "ServeMux"],
  takes: ["ResponseWriter", "Request"],
};

/** The method net/http calls to serve a request. */
export const SERVE_HTTP = "ServeHTTP";

/** How many declared names a type is followed through, so a type that refers to itself stops. */
const TYPE_DEPTH = 8;

/** One parameter a function writes. An unnamed one has the name null. */
export interface GoParameter {
  readonly name: string | null;
  readonly type: GoNode | null;
  readonly variadic: boolean;
}

/** Each parameter a function or a function type writes, in order. */
export function parametersWritten(fn: GoNode): GoParameter[] {
  return (fn.childForFieldName("parameters")?.namedChildren ?? []).flatMap(
    (declaration): GoParameter[] => {
      const type = declaration.childForFieldName("type");
      const variadic = declaration.type === "variadic_parameter_declaration";
      const names = declaration.childrenForFieldName("name");
      return names.length === 0
        ? [{ name: null, type, variadic }]
        : names.map((name) => ({ name: name.text, type, variadic }));
    },
  );
}

/** Reads the types of one run's files. */
export interface GoHandlerTypes {
  /** Whether a type is one a handler is written as. */
  readonly isHandler: (type: GoNode) => boolean;
  /** Whether a function, a function literal or a function type takes what a handler takes. */
  readonly takesRequest: (fn: GoNode) => boolean;
  /** Whether a type is `http.Server`, whose `Handler` is what it serves, or a struct that embeds one. */
  readonly isServer: (type: GoNode) => boolean;
  /** Every name a type that is a server can be written with. */
  readonly serverNames: () => ReadonlySet<string>;
}

export function goHandlerTypes(
  files: readonly GoPackFile[],
  db: Database,
  own: GoHandlerType | undefined,
): GoHandlerTypes {
  const libraries = own === undefined ? [NET_HTTP] : [NET_HTTP, own];
  const fileByRoot = new Map(
    files.map(({ parsed }) => [parsed.root.id, parsed]),
  );
  const aliases = typeAliases(files);
  let servers: ReadonlySet<string> | null = null;
  const serverNames = (): ReadonlySet<string> => {
    servers ??= namesOfServers(files);
    return servers;
  };

  const importsOf = (written: GoNode): string[] => {
    const file = fileByRoot.get(written.tree.rootNode.id)?.path;
    const from = written.childForFieldName("package")?.text;
    return db
      .lookup("imports", 0, `${file}#${from}`)
      .map((row) => String(row[1]));
  };

  /** What `type Next = http.Handler` is written as, or null for a type that isn't an alias of the project's. */
  const aliasOf = (written: GoNode): GoNode | null => {
    const isQualified = written.type === "qualified_type";
    const name = isQualified ? written.childForFieldName("name") : written;
    const packages = isQualified
      ? importsOf(written)
      : [fileByRoot.get(written.tree.rootNode.id)?.packageDir];
    const [behind = null] = packages.flatMap(
      (from) => aliases.get(`${from}#${name?.text}`) ?? [],
    );
    return behind;
  };

  /** The type a name is written as, with any pointer taken off and any alias followed. */
  const writtenAs = (type: GoNode): GoNode => {
    let written = baseOfType(type);
    for (let depth = 0; depth < TYPE_DEPTH; depth += 1) {
      const behind = aliasOf(written);
      if (behind === null) {
        return written;
      }
      written = baseOfType(behind);
    }
    return written;
  };

  const isNamed = (
    type: GoNode,
    library: GoHandlerType,
    names: readonly string[],
  ): boolean => {
    const written = writtenAs(type);
    const name = written.childForFieldName("name")?.text;
    return (
      written.type === "qualified_type" &&
      name !== undefined &&
      names.includes(name) &&
      importsOf(written).some((from) => library.importedFrom.includes(from))
    );
  };

  const isType = (
    type: GoNode,
    names: (library: GoHandlerType) => readonly string[],
  ): boolean => libraries.some((one) => isNamed(type, one, names(one)));

  const takesRequest = (fn: GoNode): boolean => {
    const written = parametersWritten(fn);
    return (
      givesNoValue(fn) &&
      libraries.some((library) => {
        const [...left] = library.takes;
        for (const { type } of written) {
          const [next] = left;
          if (
            type !== null &&
            next !== undefined &&
            isNamed(type, library, [next])
          ) {
            left.shift();
          }
        }
        return left.length === 0;
      })
    );
  };

  const isHandler = (type: GoNode, depth = 0): boolean => {
    const written = writtenAs(type);
    if (isType(written, (library) => library.named)) {
      return true;
    }
    if (written.type === "function_type") {
      return takesRequest(written);
    }
    if (written.type === "interface_type") {
      return written.namedChildren.some((member) =>
        member.type === "method_elem"
          ? member.childForFieldName("name")?.text === SERVE_HTTP
          : member.namedChildren.some((one) => isHandler(one, depth + 1)),
      );
    }
    const declared =
      depth < TYPE_DEPTH ? factSourceOf(db).resolveType(written) : null;
    return declared !== null && isHandler(declared, depth + 1);
  };

  return {
    isHandler: (type) => isHandler(type),
    takesRequest,
    serverNames,
    isServer: (type) => {
      // Following a name asks the facts, and nearly every struct literal in a project would ask.
      if (!mentionsAny(type, serverNames())) {
        return false;
      }
      const declared = factSourceOf(db).resolveType(type) ?? type;
      return [type, ...embeddedIn(declared)].some((one) =>
        isNamed(one, NET_HTTP, ["Server"]),
      );
    },
  };
}

/**
 * Every name a server's type can have: `Server`, and each type the
 * project writes as one of these names or embeds one in. The package is
 * left out, so a name here may still be something else.
 */
function namesOfServers(files: readonly GoPackFile[]): ReadonlySet<string> {
  const declared = files.flatMap(({ parsed }) =>
    parsed.root
      .descendantsOfType(["type_spec", "type_alias"])
      .flatMap((spec) => {
        const name = spec?.childForFieldName("name")?.text;
        const type = spec?.childForFieldName("type");
        return name === undefined || type === null || type === undefined
          ? []
          : [
              {
                name,
                from: type.type === "struct_type" ? embeddedIn(type) : [type],
              },
            ];
      }),
  );
  const names = new Set(["Server"]);
  let size = 0;
  while (size < names.size) {
    size = names.size;
    for (const { name, from } of declared) {
      if (from.some((type) => mentionsAny(type, names))) {
        names.add(name);
      }
    }
  }
  return names;
}

function mentionsAny(type: GoNode, names: ReadonlySet<string>): boolean {
  return [type, ...type.descendantsOfType("type_identifier")].some(
    (one) => one !== null && names.has(one.text),
  );
}

/** The types a struct embeds, whose fields are its own as well. */
function embeddedIn(type: GoNode): GoNode[] {
  const fields =
    type.type === "struct_type"
      ? type.namedChildren.flatMap((list) => list.namedChildren)
      : [];
  return fields.flatMap((field) => {
    const embedded = field.childForFieldName("type");
    const isEmbedded =
      field.type === "field_declaration" &&
      field.childrenForFieldName("name").length === 0;
    return isEmbedded && embedded !== null ? [embedded] : [];
  });
}

/** The type each package-level alias is written as, by the alias's package directory and name. */
function typeAliases(files: readonly GoPackFile[]): Map<string, GoNode> {
  const declared = files.flatMap(({ parsed }) =>
    parsed.root.namedChildren
      .filter((child) => child.type === "type_declaration")
      .flatMap((declaration) => declaration.namedChildren)
      .filter((spec) => spec.type === "type_alias")
      .map((spec) => ({ dir: parsed.packageDir, spec })),
  );
  return new Map(
    declared.flatMap(({ dir, spec }) => {
      const name = spec.childForFieldName("name")?.text;
      const type = spec.childForFieldName("type");
      return type === null ? [] : [[`${dir}#${name}`, type] as const];
    }),
  );
}

/**
 * Whether a function returns nothing or only an error, as a handler does.
 * One that returns anything else reads something out of the request, as
 * `func(c *gin.Context) (User, error)` does.
 */
function givesNoValue(fn: GoNode): boolean {
  const result = fn.childForFieldName("result");
  if (result === null) {
    return true;
  }
  const only =
    result.type === "parameter_list"
      ? result.namedChildren.map((one) => one.childForFieldName("type"))
      : [result];
  return only.every((type) => type?.text === "error");
}
