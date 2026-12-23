/**
 * Reads which database a project's TypeORM connection uses from the
 * `type` in the options it hands `TypeOrmModule.forRoot(...)`,
 * `TypeOrmModule.forRootAsync(...)` or `new DataSource(...)`. `suss init`
 * calls this to fill in `storageSystem` for the pack.
 *
 * Only a `type` written as a string counts, anywhere inside those
 * options, so the object a `forRootAsync` factory returns is read too. A
 * type read from the environment, a driver this pack has no storage
 * system for, or drivers for more than one kind of database mean the
 * project does not say.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { ProjectValues } from "@suss/ir-core";
import type { ts } from "ts-morph";

const load = createRequire(import.meta.url);

/** Loaded on the first use, because `suss init` and `suss check` import this pack's declaration for every project. */
function compiler(): typeof ts {
  return (load("ts-morph") as typeof import("ts-morph")).ts;
}

/** The storage system behind each TypeORM driver the pack can pair. */
const STORAGE_SYSTEM_OF_DRIVER: Record<string, string> = {
  postgres: "postgresql",
  "aurora-postgres": "postgresql",
  mysql: "mysql",
  mariadb: "mysql",
  "aurora-mysql": "mysql",
  sqlite: "sqlite",
  "better-sqlite3": "sqlite",
  sqljs: "sqlite",
};

/** Drivers TypeORM ships that the pack has no storage system for. */
const UNPAIRED_DRIVERS = new Set([
  "cockroachdb",
  "mssql",
  "oracle",
  "sap",
  "spanner",
  "mongodb",
]);

const CONNECTION_FACTORIES = new Set(["forRoot", "forRootAsync"]);

/** Installed packages, and the tests, whose connections are often to a database the app does not run on. */
const SKIPPED_FOLDERS = new Set(["node_modules", "__tests__", "test", "tests"]);

const SOURCE_FILE = /\.(?:[cm]?ts|[cm]?js)$/;

const TEST_FILE = /\.(?:spec|test)\.[cm]?[jt]s$/;

/**
 * `{ storageSystem }` for the one kind of database the project's TypeORM
 * connections use, or null when the project does not say.
 */
export function storageSystemFromDataSource(
  projectRoot: string,
): ProjectValues | null {
  const systems = new Set<string>();
  let first: string | null = null;
  for (const file of sourceFilesUnder(projectRoot)) {
    const text = fs.readFileSync(file, "utf8");
    if (!text.includes("typeorm")) {
      continue;
    }
    for (const driver of driversIn(file, text)) {
      if (UNPAIRED_DRIVERS.has(driver)) {
        return null;
      }
      const system = STORAGE_SYSTEM_OF_DRIVER[driver];
      if (system !== undefined) {
        systems.add(system);
        first ??= file;
      }
    }
  }
  const [only] = systems;
  return systems.size === 1 && only !== undefined && first !== null
    ? {
        values: { storageSystem: only },
        from: `the connection type in ${path.relative(projectRoot, first)}`,
      }
    : null;
}

function sourceFilesUnder(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && !SKIPPED_FOLDERS.has(entry.name)) {
        files.push(...sourceFilesUnder(full));
      }
      continue;
    }
    if (
      entry.isFile() &&
      SOURCE_FILE.test(entry.name) &&
      !TEST_FILE.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      files.push(full);
    }
  }
  return files;
}

/** Every string `type` inside the options of a connection the file makes. */
function driversIn(file: string, text: string): string[] {
  const { createSourceFile, forEachChild, ScriptTarget } = compiler();
  const source = createSourceFile(file, text, ScriptTarget.Latest);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const options = connectionOptionsOf(node);
    if (options !== undefined) {
      found.push(...stringTypesIn(options, source));
    }
    forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function connectionOptionsOf(node: ts.Node): ts.Expression | undefined {
  const {
    isCallExpression,
    isIdentifier,
    isNewExpression,
    isPropertyAccessExpression,
  } = compiler();
  if (
    isNewExpression(node) &&
    isIdentifier(node.expression) &&
    node.expression.text === "DataSource"
  ) {
    return node.arguments?.[0];
  }
  if (
    isCallExpression(node) &&
    isPropertyAccessExpression(node.expression) &&
    CONNECTION_FACTORIES.has(node.expression.name.text) &&
    isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "TypeOrmModule"
  ) {
    return node.arguments[0];
  }
  return undefined;
}

function stringTypesIn(options: ts.Node, source: ts.SourceFile): string[] {
  const { forEachChild, isPropertyAssignment, isStringLiteralLike } =
    compiler();
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      isPropertyAssignment(node) &&
      node.name.getText(source) === "type" &&
      isStringLiteralLike(node.initializer)
    ) {
      found.push(node.initializer.text);
    }
    forEachChild(node, visit);
  };
  visit(options);
  return found;
}
