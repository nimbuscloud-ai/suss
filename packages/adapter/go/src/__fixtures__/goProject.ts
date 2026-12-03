/**
 * A Go project written to a temporary folder and read into facts, for a
 * test of which declaration a name refers to. It finds a node by the
 * text it spans, and asks the shared resolution rules where a node's
 * value comes from.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Database } from "@suss/datalog";
import { askResolution } from "@suss/resolution";

import { emitGoFacts, readGoFiles } from "../facts/modules.js";
import { nodeKey } from "../facts/names.js";
import { discoverGoProject } from "../project.js";

import type { GoFacts, GoFilesRead, GoParse } from "../facts/modules.js";
import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";

export interface GoFixture {
  readonly root: string;
  readonly db: Database;
  readonly read: GoFilesRead;
  readonly facts: GoFacts;
  /** The absolute path of a file of the project. */
  path(relative: string): string;
  /** What a file of the project can see. */
  names(relative: string): GoFileNames;
  /** The node of `type` that starts where the `nth` `text` in a file starts, counting from zero. */
  node(relative: string, text: string, type: string, nth?: number): GoNode;
  /** The key of that node. */
  key(relative: string, text: string, type: string, nth?: number): string;
  /** The keys a node's value comes to, through every hop the rules take. */
  comesTo(key: string): string[];
  /** The functions a node resolves to. */
  resolvesTo(key: string): string[];
  /** The module and name each import behind a node comes from, as `module.name`. */
  comesFrom(key: string): string[];
  /** For a property read, each object it reads off and a member there that another member overrides, joined by a space. */
  overridden(key: string): string[];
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

/** Where the `nth` `text` starts in `source`, counting from zero, or -1. */
function nthIndexOf(source: string, text: string, nth: number): number {
  let at = source.indexOf(text);
  for (let seen = 0; seen < nth && at !== -1; seen += 1) {
    at = source.indexOf(text, at + 1);
  }
  return at;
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

export async function goFixture(
  files: Record<string, string>,
  parse?: GoParse,
): Promise<GoFixture> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-go-names-")),
  );
  writeFiles(root, files);
  const project = discoverGoProject(root);
  const read = await readGoFiles(project, parse);
  const db = new Database();
  const facts = emitGoFacts(db, project, read);

  const node = (
    relative: string,
    text: string,
    type: string,
    nth = 0,
  ): GoNode => {
    const tree = read.files.find(
      (one) => one.path === path.join(root, relative),
    )?.root;
    const at = tree === undefined ? -1 : nthIndexOf(tree.text, text, nth);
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

  return {
    root,
    db,
    read,
    facts,
    path: (relative) => path.join(root, relative),
    names: (relative) => {
      const names = facts.files.get(path.join(root, relative));
      if (names === undefined) {
        throw new Error(`${relative} was not read`);
      }
      return names;
    },
    node,
    key: (relative, text, type, nth) =>
      nodeKey(path.join(root, relative), node(relative, text, type, nth)),
    comesTo: (key) =>
      answers(db, key, "wanted", "wantedComesTo", (row) => String(row[1])),
    resolvesTo: (key) =>
      answers(db, key, "wanted", "wantedResolves", (row) => String(row[1])),
    comesFrom: (key) =>
      answers(
        db,
        key,
        "wantedOrigin",
        "wantedComesFrom",
        (row) => `${row[1]}.${row[2]}`,
      ),
    overridden: (key) =>
      answers(
        db,
        key,
        "wanted",
        "wantedReadsOverridden",
        (row) => `${row[1]} ${row[2]}`,
      ),
    rows: (relation, key) =>
      db
        .lookup(relation, 0, key)
        .map((row) => row.slice(1).join(" "))
        .sort(),
    remove: () => {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
