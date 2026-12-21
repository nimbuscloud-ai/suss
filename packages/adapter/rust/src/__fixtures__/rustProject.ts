/**
 * A Rust project written to a temporary folder and read into facts, for
 * a test of which declaration a name refers to. It finds a node by the
 * text it spans, and asks the shared resolution rules where a node's
 * value comes from.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Database } from "@suss/datalog";
import { askResolution } from "@suss/resolution";

import { nodeKey } from "../facts/keys.js";
import { emitRustFacts, readRustFiles } from "../facts/modules.js";
import { discoverRustProject } from "../project.js";

import type {
  RustFactOptions,
  RustFacts,
  RustFilesRead,
  RustParse,
} from "../facts/modules.js";
import type { NameRead } from "../facts/names.js";
import type { RustNode } from "../parser.js";

export interface RustFixture {
  readonly root: string;
  readonly db: Database;
  readonly read: RustFilesRead;
  readonly facts: RustFacts;
  /** The absolute path of a file of the project. */
  path(relative: string): string;
  /** The node of `type` that starts where `text` first starts in a file. */
  node(relative: string, text: string, type: string): RustNode;
  /** The key of that node. */
  key(relative: string, text: string, type: string): string;
  /** The read recorded at that node. */
  readAt(relative: string, text: string, type: string): NameRead;
  /** The keys a node's value comes to, through every hop the rules take. */
  comesTo(key: string): string[];
  /** The functions a node resolves to. */
  resolvesTo(key: string): string[];
  /** The module and name each import behind a node comes from, as `module name`. */
  comesFrom(key: string): string[];
  /** The rest of each row of a relation whose first column is `key`, joined by spaces. */
  rows(relation: string, key: string): string[];
  /** Removes the folder. */
  remove(): void;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function answers(
  db: Database,
  key: string,
  asking: string,
  relation: string,
  render: (row: readonly unknown[]) => string,
): string[] {
  askResolution(db, [key], asking);
  return [...new Set(db.lookup(relation, 0, key).map(render))].sort();
}

export const CARGO_TOML =
  '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n';

export function lines(...text: string[]): string {
  return `${text.join("\n")}\n`;
}

export async function rustFixture(
  files: Record<string, string>,
  parse?: RustParse,
  options: RustFactOptions = {},
): Promise<RustFixture> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-rust-names-")),
  );
  writeFiles(root, { "Cargo.toml": CARGO_TOML, ...files });
  const project = discoverRustProject(root);
  const read = await readRustFiles(project, parse);
  const db = new Database();
  const facts = emitRustFacts(db, project, read, {
    ...options,
    recordReads: true,
  });

  const node = (relative: string, text: string, type: string): RustNode => {
    const tree = read.files.find(
      (one) => one.path === path.join(root, relative),
    )?.root;
    const at = tree === undefined ? -1 : tree.text.indexOf(text);
    const spanning =
      tree === undefined || at === -1
        ? null
        : tree.descendantForIndex(at, at + text.length);
    const found = [spanning, ...(spanning?.descendantsOfType(type) ?? [])].find(
      (one) => one?.type === type && one.startIndex === at,
    );
    if (found === undefined || found === null) {
      throw new Error(`no ${type} starts at ${text} in ${relative}`);
    }
    return found;
  };
  const key = (relative: string, text: string, type: string) =>
    nodeKey(path.join(root, relative), node(relative, text, type));

  return {
    root,
    db,
    read,
    facts,
    path: (relative) => path.join(root, relative),
    node,
    key,
    readAt: (relative, text, type) => {
      const wanted = key(relative, text, type);
      const found = facts.reads.find((one) => one.key === wanted);
      if (found === undefined) {
        throw new Error(`no read of ${text} in ${relative}`);
      }
      return found;
    },
    comesTo: (asked) =>
      answers(db, asked, "wanted", "wantedComesTo", (row) => String(row[1])),
    resolvesTo: (asked) =>
      answers(db, asked, "wanted", "wantedResolves", (row) => String(row[1])),
    comesFrom: (asked) =>
      answers(
        db,
        asked,
        "wantedOrigin",
        "wantedComesFrom",
        (row) => `${row[1]} ${row[2]}`,
      ),
    rows: (relation, asked) =>
      db
        .lookup(relation, 0, asked)
        .map((row) => row.slice(1).join(" "))
        .sort(),
    remove: () => {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
