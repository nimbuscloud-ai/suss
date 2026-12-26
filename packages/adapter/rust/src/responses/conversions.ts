/**
 * How the project's own types become responses. A handler can return any
 * type with an impl of the library's trait, and a `?` turns one error
 * type into another through `From`, so both are calls that no line of
 * the handler writes:
 *
 *     impl From<sqlx::Error> for AppError { fn from(e: sqlx::Error) -> Self { .. } }
 *     impl IntoResponse for AppError { fn into_response(self) -> Response { .. } }
 *
 * A variant with `#[from]` on its field is a `From` as well, which
 * thiserror writes.
 */

import { nameOriginsOf } from "@suss/recognize/ops";
import { askResolution } from "@suss/resolution";

import { boundImplBlocksOf, factSourceOf, rustNodeAt } from "../factSource.js";
import { typeNameNode } from "../facts/names.js";
import { valuesIn } from "../facts/values.js";
import { attributesIn } from "../macros/attributes.js";
import { identifierName } from "../modules.js";
import { pathOfOrigin } from "../values/rows.js";

import type { Database } from "@suss/datalog";
import type { RustNode } from "../parser.js";
import type { RustResponseWords } from "../values/responses.js";

/** One way an error of another type becomes a value of this one. */
interface FromError {
  /** The type it converts from, as written. */
  readonly source: RustNode;
  /** The `from` function, or the variant that takes the error. */
  readonly made: RustNode;
}

/** What a type of the project is turned into, and what is turned into it. */
interface TypeConversions {
  readonly item: RustNode;
  /** The method the library calls to get a response, or null for a type with none. */
  readonly toResponse: RustNode | null;
  readonly fromErrors: readonly FromError[];
}

export interface ProjectConversions {
  /** The method that turns a value of a type into a response, or null. */
  toResponse(item: RustNode): RustNode | null;
  /** The function or the variant that makes a value of `item` out of an error of a written type, or null. */
  fromError(item: RustNode, source: RustNode): RustNode | null;
  /** The one type with a response of its own that has every one of these variants, or that is the struct of this name. */
  typeWith(names: readonly string[]): RustNode | null;
}

/** The names a value of a type can be made with: an enum's variants, or a struct's own name. */
export function constructorsOf(item: RustNode): ReadonlySet<string> {
  const made =
    item.type === "enum_item"
      ? valuesIn(item.childForFieldName("body")).filter(
          (child) => child.type === "enum_variant",
        )
      : [item];
  return new Set(
    made.flatMap((one) => {
      const name = one.childForFieldName("name");
      return name === null ? [] : [identifierName(name.text)];
    }),
  );
}

/** The full paths a written type is imported from, `sqlx::Error`, or none for a type of the project. */
export function importedPathsOf(type: RustNode, db: Database): string[] {
  const name = typeNameNode(type);
  const key = name === null ? null : factSourceOf(db).keyOf(name);
  return key === null
    ? []
    : nameOriginsOf(db, key).map((origin) =>
        origin.name === "*" ? origin.module : pathOfOrigin(origin),
      );
}

/** Whether two written types are one type: the same item, the same import, or for a type written alike in both places, the same text. */
function isSameType(one: RustNode, other: RustNode, db: Database): boolean {
  const { itemOfType } = factSourceOf(db);
  const [left, right] = [itemOfType(one), itemOfType(other)];
  if (left !== null || right !== null) {
    return left?.id === right?.id && left?.tree === right?.tree;
  }
  const paths = importedPathsOf(one, db);
  return paths.length > 0
    ? importedPathsOf(other, db).some((path) => paths.includes(path))
    : one.text === other.text;
}

/** The function a block gives a trait's method, by its name. */
function methodIn(block: RustNode, name: string): RustNode | null {
  return (
    valuesIn(block.childForFieldName("body")).find(
      (member) =>
        member.type === "function_item" &&
        member.childForFieldName("name")?.text === name,
    ) ?? null
  );
}

/** What `impl From<E> for T` converts from, or null for a block of any other trait. */
function fromBlock(block: RustNode): FromError | null {
  const trait = block.childForFieldName("trait");
  const made = methodIn(block, "from");
  const [source] = valuesIn(trait?.childForFieldName("type_arguments") ?? null);
  return made !== null &&
    source !== undefined &&
    typeNameNode(trait)?.text === "From"
    ? { source, made }
    : null;
}

/** The variants of an enum with `#[from]` on their one field. */
function fromFields(item: RustNode): FromError[] {
  return valuesIn(item.childForFieldName("body")).flatMap((variant) => {
    const body = variant.childForFieldName("body");
    const [source, ...more] = body?.childrenForFieldName("type") ?? [];
    const marked = (body?.namedChildren ?? []).some(
      (child) =>
        child.type === "attribute_item" &&
        attributesIn(child).some(({ path }) => path === "from"),
    );
    return variant.type === "enum_variant" &&
      marked &&
      source !== undefined &&
      more.length === 0
      ? [{ source, made: variant }]
      : [];
  });
}

/** The conversions the project's impl blocks write, read once for a run. */
export function projectConversions(
  db: Database,
  { converts }: RustResponseWords,
): ProjectConversions {
  const { keyOf } = factSourceOf(db);
  const blocksOf = (keys: readonly string[]): RustNode[] =>
    keys.flatMap((key) => rustNodeAt(db, key) ?? []);
  const implemented = [...boundImplBlocksOf(db)].flatMap(([key, blocks]) => {
    const item = rustNodeAt(db, key);
    return item === null ? [] : [{ item, blocks: blocksOf(blocks) }];
  });
  const candidates = implemented.flatMap(({ blocks }) =>
    blocks.filter((block) => methodIn(block, converts.method) !== null),
  );
  askResolution(
    db,
    candidates.flatMap((block) => {
      const name = typeNameNode(block.childForFieldName("trait"));
      return name === null ? [] : (keyOf(name) ?? []);
    }),
    "wantedNameOrigin",
  );
  const isConverting = (block: RustNode): boolean => {
    const trait = block.childForFieldName("trait");
    return (
      trait !== null &&
      importedPathsOf(trait, db).some((path) => converts.paths.includes(path))
    );
  };
  const types = implemented.map(({ item, blocks }): TypeConversions => {
    const converting = blocks.find(isConverting);
    return {
      item,
      toResponse:
        converting === undefined ? null : methodIn(converting, converts.method),
      fromErrors: [
        ...blocks.flatMap((block) => fromBlock(block) ?? []),
        ...fromFields(item),
      ],
    };
  });
  const typeOf = (item: RustNode): TypeConversions | undefined =>
    types.find((one) => one.item.id === item.id && one.item.tree === item.tree);
  return {
    toResponse: (item) => typeOf(item)?.toResponse ?? null,
    fromError: (item, source) =>
      typeOf(item)?.fromErrors.find((one) => isSameType(one.source, source, db))
        ?.made ?? null,
    typeWith: (names) => {
      const having = types.filter(({ item, toResponse }) => {
        const own = constructorsOf(item);
        return toResponse !== null && names.every((name) => own.has(name));
      });
      const [only] = having;
      return only !== undefined && having.length === 1 ? only.item : null;
    },
  };
}
