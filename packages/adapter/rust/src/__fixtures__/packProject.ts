/**
 * A Rust project read into facts and bound for the fact source, for a
 * test of what a pack declared with `@suss/recognize` reads over Rust.
 * Its manifest requires each crate the tests write, made up or not, so
 * each one is a crate outside the run.
 */

import { expect } from "vitest";

import { factCallOps, nodesUnder } from "@suss/recognize/ops";

import { bindRustProject, factSourceOf } from "../factSource.js";
import { fileStart, nodeKey } from "../facts/keys.js";
import { rustModuleOps, rustPackRows, rustReadSites } from "../pack.js";
import { CARGO_TOML, rustFixture } from "./rustProject.js";

import type { CallOps, ModuleOps } from "@suss/extractor";
import type { PackWords } from "@suss/resolution";
import type { RustFactSource } from "../factSource.js";
import type { RustFactOptions } from "../facts/modules.js";
import type { MacroDeclaration } from "../macros/forms.js";
import type { RustPack, RustPackFile } from "../pack.js";
import type { RustNode } from "../parser.js";
import type { RustFixture } from "./rustProject.js";

const CRATES = [
  "acme",
  "axum",
  "lib",
  "mem",
  "relay",
  "reqwest",
  "serde",
  "serde_json",
  "srv",
  "tokio",
];

const MANIFEST = `${CARGO_TOML}\n[dependencies]\n${CRATES.map((name) => `${name} = "1"\n`).join("")}`;

/** `json!`, as a serde_json pack declares it. */
export const JSON_MACROS: readonly MacroDeclaration[] = [
  { path: ["serde_json::json", "json"], form: "jsonBody" },
];

export interface PackProject extends RustFixture {
  readonly source: RustFactSource;
  /** Every file of the run as the pack runner reads it, shown by its path in the project. */
  files(): RustPackFile[];
  /** The module ops for one file. */
  module(relative: string): ModuleOps;
  /** The node of `type` that starts at the first `text` in a file, in a macro's arguments too. */
  nodeAt(relative: string, text: string, type: string): RustNode;
  /** The key of that node. */
  keyAt(relative: string, text: string, type: string): string;
  /** The call ops for every call a file writes as `callee(`, in source order. */
  calls(relative: string, callee: string): CallOps[];
}

const open: RustFixture[] = [];

const children = (node: RustNode): readonly RustNode[] => node.namedChildren;

/** Writes the files with a manifest, reads them into facts and binds the fact source. */
export async function packProject(
  files: Record<string, string>,
  options: RustFactOptions = {},
  words: PackWords = {},
  packs: readonly RustPack[] = [],
): Promise<PackProject> {
  const fixture = await rustFixture(
    { "Cargo.toml": MANIFEST, ...files },
    undefined,
    options,
  );
  open.push(fixture);
  bindRustProject(fixture.db, {
    files: fixture.read.files,
    facts: fixture.facts,
    words,
    rows: rustPackRows(packs),
  });
  const source = factSourceOf(fixture.db);
  const parsed = (relative: string) =>
    present(
      fixture.read.files.find((file) => file.path === fixture.path(relative)),
      `${relative} was not read`,
    );
  const nodeAt: PackProject["nodeAt"] = (relative, text, type) => {
    const { root } = parsed(relative);
    const at = root.text.indexOf(text);
    const inMacros = nodesUnder<RustNode>(
      root,
      (node) => node.type === "macro_invocation",
      children,
    ).flatMap(rustReadSites);
    return present(
      [...root.descendantsOfType(type), ...inMacros].find(
        (node) => node.type === type && fileStart(node) === at,
      ),
      `no ${type} starts at ${text} in ${relative}`,
    );
  };
  const keyAt: PackProject["keyAt"] = (relative, text, type) =>
    nodeKey(fixture.path(relative), nodeAt(relative, text, type));
  return {
    ...fixture,
    source,
    files: () =>
      fixture.read.files.map((file) => ({
        parsed: file,
        displayPath: file.path.slice(fixture.root.length + 1),
      })),
    module: (relative) => rustModuleOps(parsed(relative), fixture.db),
    nodeAt,
    keyAt,
    calls: (relative, callee) =>
      parsed(relative)
        .root.descendantsOfType("call_expression")
        .filter((node) => node.childForFieldName("function")?.text === callee)
        .map((node) => {
          const key = nodeKey(fixture.path(relative), node);
          return present(factCallOps(key, source), `no call facts at ${key}`);
        }),
  };
}

function present<T>(found: T | null | undefined, missing: string): T {
  expect(found, missing).toBeTruthy();
  return found as T;
}

/** Removes every project written since the last call. */
export function removePackProjects(): void {
  for (const fixture of open.splice(0)) {
    fixture.remove();
  }
}
