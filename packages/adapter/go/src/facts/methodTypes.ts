/**
 * The parameter and result types of each method an interface may ask for,
 * written the same way wherever the code spells them: `*Item` in the
 * package that declares it and `*model.Item` in one that imports it.
 *
 * A type is left out when suss can't say it differs from another: a type
 * parameter, a struct or interface written out in place, a type declared
 * inside a function, and a C type.
 */

import { libraryTypeText } from "../standardLibrary.js";
import { parameterDeclarations } from "./items.js";
import { interfaceMethodNames } from "./libraryValues.js";
import { importedPackageOf, isExported, nodeKey, readName } from "./names.js";

import type { Database } from "@suss/datalog";
import type { GoNode } from "../parser.js";
import type { GoPackageScope } from "./modules.js";
import type { GoFileNames, GoImportBinding } from "./names.js";

/** Where a type is written, and what a name in it can refer to. */
interface TypePlace {
  readonly file: GoFileNames;
  readonly files: ReadonlyMap<string, GoFileNames>;
  /** By the key a file reads the package under. */
  readonly scopes: ReadonlyMap<string, GoPackageScope>;
  /** The aliases gone through to get here, so one that leads to itself ends. */
  readonly through: readonly string[];
}

/**
 * States `resultCount` and `methodType` for each method of a name some
 * interface in the run lists or embeds. Runs after every file is walked,
 * since an alias can be declared in any of them.
 */
export function emitMethodTypes(
  db: Database,
  packages: readonly GoPackageScope[],
  files: ReadonlyMap<string, GoFileNames>,
): void {
  const names = interfaceMethodNames(db);
  if (names.size === 0) {
    return;
  }
  const scopes = new Map(
    packages.flatMap((scope) =>
      [scope.key, scope.testView].flatMap((key) =>
        key === null ? [] : [[key, scope] as const],
      ),
    ),
  );
  for (const { path, root } of packages.flatMap((scope) => scope.files)) {
    const file = files.get(path);
    if (file === undefined) {
      continue;
    }
    const place = { file, files, scopes, through: [] };
    for (const method of root.descendantsOfType(METHODS)) {
      const name = method.childForFieldName("name")?.text ?? "";
      if (names.has(name)) {
        emitTypesOf(db, place, method);
        emitDeclaringPackage(db, place, method, name);
      }
    }
  }
}

const METHODS = ["method_declaration", "method_elem"];

/**
 * An unexported method belongs to the package that declares it, so `get`
 * in one package never implements an interface that lists `get` in
 * another. The package is stated beside the types and compared like one.
 */
function emitDeclaringPackage(
  db: Database,
  { file, scopes }: TypePlace,
  method: GoNode,
  name: string,
): void {
  const scope = scopes.get(file.package.key);
  if (scope !== undefined && !isExported(name)) {
    db.add("methodType", [
      nodeKey(file.path, method),
      "declared in",
      scope.key,
    ]);
  }
}

function emitTypesOf(db: Database, place: TypePlace, method: GoNode): void {
  const key = nodeKey(place.file.path, method);
  const results = resultTexts(place, method);
  db.add("resultCount", [key, String(results.length)]);
  const positions = [
    ...parameterTexts(place, method.childForFieldName("parameters")).map(
      (text, at) => [String(at), text] as const,
    ),
    ...results.map((text, at) => [`result ${at}`, text] as const),
  ];
  for (const [position, text] of positions) {
    if (text !== null) {
      db.add("methodType", [key, position, text]);
    }
  }
}

/** One text for each parameter a list declares, `(a, b int)` two of them. */
function parameterTexts(
  place: TypePlace,
  list: GoNode | null,
): (string | null)[] {
  return parameterDeclarations(list).flatMap((declaration) => {
    const text = textAt(place, declaration.childForFieldName("type"));
    const variadic = declaration.type === "variadic_parameter_declaration";
    const whole = text !== null && variadic ? `...${text}` : text;
    const names = declaration.childrenForFieldName("name").length;
    return Array<string | null>(Math.max(1, names)).fill(whole);
  });
}

function resultTexts(place: TypePlace, fn: GoNode): (string | null)[] {
  const result = fn.childForFieldName("result");
  if (result === null) {
    return [];
  }
  return result.type === "parameter_list"
    ? parameterTexts(place, result)
    : [textAt(place, result)];
}

function textAt(
  place: TypePlace,
  type: GoNode | null | undefined,
): string | null {
  return type === null || type === undefined
    ? null
    : (TEXT_OF[type.type]?.(place, type) ?? null);
}

/** The parts of a type joined into one text, or null when one of them has none. */
function joined(
  parts: readonly (string | null)[],
  write: (texts: readonly string[]) => string,
): string | null {
  const texts = parts.filter((part) => part !== null);
  return texts.length === parts.length ? write(texts) : null;
}

const firstChild = (place: TypePlace, type: GoNode): string | null =>
  textAt(place, type.namedChildren[0]);

const TEXT_OF: Record<
  string,
  (place: TypePlace, type: GoNode) => string | null
> = {
  type_identifier: nameText,
  qualified_type: (place, type) => {
    const name = type.childForFieldName("name")?.text;
    const from = importedPackageOf(
      place.file,
      type.childForFieldName("package"),
    );
    return from === null || name === undefined
      ? null
      : importedText(place, from.binding, name);
  },
  generic_type: (place, type) =>
    joined(
      [
        textAt(place, type.childForFieldName("type")),
        ...(type.childForFieldName("type_arguments")?.namedChildren ?? []).map(
          (argument) => textAt(place, argument),
        ),
      ],
      ([base, ...rest]) => `${base}[${rest.join(",")}]`,
    ),
  type_elem: (place, type) =>
    type.namedChildren.length === 1 ? firstChild(place, type) : null,
  parenthesized_type: firstChild,
  pointer_type: (place, type) =>
    joined([firstChild(place, type)], ([to]) => `*${to}`),
  slice_type: (place, type) =>
    joined(
      [textAt(place, type.childForFieldName("element"))],
      ([of]) => `[]${of}`,
    ),
  array_type: (place, type) => {
    const length = type.childForFieldName("length");
    return length?.type === "int_literal"
      ? joined(
          [textAt(place, type.childForFieldName("element"))],
          ([of]) => `[${numberWritten(length.text)}]${of}`,
        )
      : null;
  },
  map_type: (place, type) =>
    joined(
      [
        textAt(place, type.childForFieldName("key")),
        textAt(place, type.childForFieldName("value")),
      ],
      ([key, value]) => `map[${key}]${value}`,
    ),
  channel_type: (place, type) => {
    const value = type.childForFieldName("value");
    const arrows = value === null ? "" : arrowsBefore(type, value);
    return joined([textAt(place, value)], ([of]) => `${arrows} ${of}`);
  },
  function_type: (place, type) => {
    const results = resultTexts(place, type);
    const parameters = parameterTexts(
      place,
      type.childForFieldName("parameters"),
    );
    return joined(
      [...parameters, ...results],
      (texts) =>
        `func(${texts.slice(0, parameters.length).join(",")})(${texts.slice(parameters.length).join(",")})`,
    );
  },
  struct_type: (_place, type) =>
    type.namedChildren[0]?.namedChildren.length === 0 ? "struct{}" : null,
  interface_type: (_place, type) =>
    type.namedChildren.length === 0 ? EMPTY_INTERFACE : null,
};

/** The number an integer literal writes: 16 for `16`, `0x10`, `1_6` and `020`, which is octal. */
function numberWritten(literal: string): number {
  const digits = literal.replaceAll("_", "");
  return /^0\d/.test(digits) ? Number.parseInt(digits, 8) : Number(digits);
}

/** `chan`, `<-chan` or `chan<-`, as a channel type is written before its element. */
function arrowsBefore(type: GoNode, value: GoNode): string {
  return type.text
    .slice(0, value.startIndex - type.startIndex)
    .replace(/\s/g, "");
}

const EMPTY_INTERFACE = "interface{}";

/** The built-in names that are another name for a type. */
const BUILT_IN_ALIASES: Readonly<Record<string, string>> = {
  any: EMPTY_INTERFACE,
  byte: "uint8",
  rune: "int32",
};

function nameText(place: TypePlace, name: GoNode): string | null {
  const read = readName(place.file, name);
  if (read.kind === "universe") {
    return BUILT_IN_ALIASES[name.text] ?? name.text;
  }

  if (read.kind === "package") {
    return declaredText(place, place.file.package.key, name.text);
  }
  return read.kind === "dotImport"
    ? importedText(place, read.binding, name.text)
    : null;
}

/** What `import "C"` brings in. Each package gets its own copy of a C type, so `C.int` in two of them is two types. */
const CGO = "C";

function importedText(
  place: TypePlace,
  from: GoImportBinding,
  name: string,
): string | null {
  if (from.scope !== null) {
    return declaredText(place, from.scope, name);
  }
  return from.path === CGO ? null : libraryTypeText(from.path, name);
}

/** The text of a type a package in the run declares, which for an alias is the text of the type it is another name for. */
function declaredText(
  place: TypePlace,
  packageKey: string,
  name: string,
): string | null {
  const scope = place.scopes.get(packageKey);
  const declared = scope?.items.declarations.get(name) ?? [];
  if (scope === undefined || declared.length === 0) {
    return null;
  }

  const text = `${scope.key}.${name}`;
  if (declared.every((one) => one.kind !== "alias")) {
    return text;
  }

  if (place.through.includes(text)) {
    return null;
  }
  const through = [...place.through, text];
  const texts = new Set(
    declared.map((one) => {
      const file = place.files.get(one.file);
      return file === undefined
        ? null
        : textAt({ ...place, file, through }, one.type);
    }),
  );
  const [only] = texts;
  return texts.size === 1 && only !== undefined ? only : null;
}
