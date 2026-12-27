/**
 * Which module an import or a re-export loads.
 *
 * While somebody is typing, the path can be missing, or be a name or a
 * number, and ts-morph throws when it is asked about one of those. Every
 * reader asks here instead, and gets undefined.
 */

import { ts } from "ts-morph";

import { rememberedByChecker } from "../checkerMemo.js";

import type {
  ExportDeclaration,
  ImportDeclaration,
  SourceFile,
} from "ts-morph";

export type LoadsModule = ImportDeclaration | ExportDeclaration;

/** The module as the statement writes it. */
export function moduleSpecifierOf(statement: LoadsModule): string | undefined {
  const written = statement.compilerNode.moduleSpecifier;
  return written !== undefined && ts.isStringLiteral(written)
    ? written.text
    : undefined;
}

/** The file the statement loads, when the project has it. */
export const moduleFileOf = rememberedByChecker(
  (statement: LoadsModule): SourceFile | undefined =>
    moduleSpecifierOf(statement) === undefined
      ? undefined
      : statement.getModuleSpecifierSourceFile(),
);

/** Whether an export takes its names from another module, even when that module's path isn't finished. */
export function isReExport(statement: ExportDeclaration): boolean {
  return statement.compilerNode.moduleSpecifier !== undefined;
}
