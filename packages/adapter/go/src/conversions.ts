/**
 * Which calls convert a value and leave it what it was. `chi.Router(root)`
 * is written the way a call is, and gives back `root`.
 *
 * suss doesn't read a library's source, so it goes by the rest of the
 * program. A Go package has one thing of each name, so a name written as
 * a type anywhere, as in `func routes(r chi.Router)`, is a type here too.
 *
 * A type the project declares has methods of its own, so `logged(list)`
 * isn't `list` once `logged` has a `ServeHTTP`. Only an interface or an
 * alias keeps the value.
 */

import { localDeclarationOf } from "./facts/names.js";
import { importsOf } from "./nameUses.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";

import type { Database } from "@suss/datalog";
import type { GoParsedFile } from "./facts/modules.js";
import type { GoNode } from "./parser.js";

/** The type a call converts its argument to, or null for any other call. */
export type ConvertedTo = (call: GoNode, file: string) => GoNode | null;

const readers = new WeakMap<Database, ConvertedTo>();

/** Every library's router types ask the same question, so a program has one reader. */
export function conversionsIn(
  files: readonly GoParsedFile[],
  db: Database,
): ConvertedTo {
  const known = readers.get(db) ?? conversionReader(files, db);
  readers.set(db, known);
  return known;
}

function conversionReader(
  files: readonly GoParsedFile[],
  db: Database,
): ConvertedTo {
  const packageOf = new Map(files.map((one) => [one.path, one.packageDir]));
  const types = new Map<string, GoNode | null>();
  const once = (key: string, find: () => GoNode | null): GoNode | null => {
    const found = types.has(key) ? (types.get(key) ?? null) : find();
    types.set(key, found);
    return found;
  };
  let mentions: ReadonlyMap<string, readonly GoParsedFile[]> | null = null;
  const librarys = (module: string, name: string): GoNode | null => {
    mentions ??= uncalledMembers(files);
    for (const file of mentions.get(name) ?? []) {
      const type = file.root
        .descendantsOfType("qualified_type")
        .find(
          (one) =>
            one?.childForFieldName("name")?.text === name &&
            db
              .lookup(
                "imports",
                0,
                `${file.path}#${one.childForFieldName("package")?.text}`,
              )
              .some((row) => row[1] === module),
        );
      if (type != null) {
        return type;
      }
    }
    return null;
  };
  return (call, file) => {
    const callee = call.childForFieldName("function");
    if (callee === null || argumentsOf(call).length !== 1) {
      return null;
    }
    const type = peelParens(callee);
    if (type.type === "selector_expression") {
      const name = type.childForFieldName("field")?.text ?? "";
      const [from] = importsOf(type.childForFieldName("operand"), file, db);
      return from === undefined
        ? null
        : once(`${from}.${name}`, () => librarys(from, name));
    }
    if (type.type !== "identifier" || localDeclarationOf(type) !== null) {
      return null;
    }
    const inPackage = packageOf.get(file);
    return once(`${inPackage}#${type.text}`, () =>
      keptBy(
        type.text,
        files.filter((one) => one.packageDir === inPackage),
      ),
    );
  };
}

/** The files that write a member of something without calling it, by the member's name. Looking through the text costs far less than walking the tree for every name. */
function uncalledMembers(
  files: readonly GoParsedFile[],
): ReadonlyMap<string, readonly GoParsedFile[]> {
  const found = new Map<string, GoParsedFile[]>();
  for (const file of files) {
    const names = file.root.text.matchAll(/\.([A-Z]\w*)\b(?!\()/g);
    for (const name of new Set(Array.from(names, ([, one = ""]) => one))) {
      found.set(name, [...(found.get(name) ?? []), file]);
    }
  }
  return found;
}

/** The interface or the alias a package declares under a name, or null for anything else. */
function keptBy(name: string, files: readonly GoParsedFile[]): GoNode | null {
  for (const { root } of files) {
    for (const declaration of root.namedChildren) {
      const spec =
        declaration.type === "type_declaration"
          ? declaration.namedChildren.find(
              (one) => one.childForFieldName("name")?.text === name,
            )
          : undefined;
      const type = spec?.childForFieldName("type") ?? null;
      if (spec !== undefined && type !== null) {
        const keeps =
          spec.type === "type_alias" || type.type === "interface_type";
        return keeps ? type : null;
      }
    }
  }
  return null;
}
