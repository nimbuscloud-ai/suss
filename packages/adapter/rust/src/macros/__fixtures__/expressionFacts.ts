/** States the expression facts of one Rust source for a test, and shows each key as the text it covers. */

import { Database } from "@suss/datalog";

import { emitExpressionFacts } from "../../facts/macros.js";
import { parseRustSync, preloadRustGrammar } from "../../parser.js";

import type { MacroRead } from "../../facts/values.js";
import type { RustNode } from "../../parser.js";
import type { MacroDeclaration } from "../forms.js";

const PATH = "src/shop.rs";

export interface FactsOf {
  readonly db: Database;
  /** The path every key is made with. */
  readonly path: string;
  readonly root: RustNode;
  readonly macros: readonly MacroRead[];
  /** The rows of a relation, each key shown as the text it covers. */
  rows(relation: string): string[][];
  /** The rows of a relation whose first column covers `text`. */
  rowsAt(relation: string, text: string): string[][];
  /** The text a key covers. */
  textOf(key: string): string;
}

export interface FactsOptions {
  readonly inTests?: boolean;
  readonly macros?: readonly MacroDeclaration[];
}

export async function expressionFacts(
  source: string,
  options: FactsOptions = {},
): Promise<FactsOf> {
  await preloadRustGrammar();
  const root = parseRustSync(source).rootNode;
  const db = new Database();
  const { macros } = emitExpressionFacts({
    db,
    path: PATH,
    root,
    inTests: options.inTests ?? false,
    macros: options.macros ?? [],
  });
  const textOf = (key: string): string => {
    const span = new RegExp(`^${PATH}:(\\d+)-(\\d+)$`).exec(key);
    return span === null ? key : source.slice(Number(span[1]), Number(span[2]));
  };
  const rows = (relation: string): string[][] =>
    db.facts(relation).map((row) => row.map((atom) => textOf(String(atom))));
  return {
    db,
    path: PATH,
    root,
    macros,
    rows,
    rowsAt: (relation, text) =>
      rows(relation).filter(([first]) => first === text),
    textOf,
  };
}
