/**
 * A Go project read into facts and bound for the fact source, for a test
 * of what a pack declared with `@suss/recognize` reads over Go. Every
 * project has a go.mod for `example.com/app`, so a made-up library such
 * as `example.com/relay` is a package outside the run.
 */

import { factCallOps, factValueOps } from "@suss/recognize/ops";

import { bindGoProject, factSourceOf } from "../factSource.js";
import { nodeKey } from "../facts/names.js";
import { goModuleOps } from "../pack.js";
import { goFixture } from "./goProject.js";

import type { CallOps, ModuleOps, ValueOps } from "@suss/extractor";
import type { GoFactSource } from "../factSource.js";
import type { GoPackFile } from "../pack.js";
import type { GoFixture } from "./goProject.js";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

export interface PackProject extends GoFixture {
  readonly source: GoFactSource;
  /** Every file of the run as the pack runner reads it, shown by its path in the project. */
  files(): GoPackFile[];
  /** The module ops for one file. */
  module(relative: string): ModuleOps;
  /** The call ops for the call that starts at the `nth` `text` in a file. */
  call(relative: string, text: string, nth?: number): CallOps;
  /** The call ops for every call a file writes as `callee(`, in source order. */
  calls(relative: string, callee: string): CallOps[];
  /** The value ops for the node of `type` that starts at the `nth` `text` in a file. */
  value(relative: string, text: string, type: string, nth?: number): ValueOps;
}

const open: GoFixture[] = [];

/** Writes the files with a go.mod, reads them into facts and binds the fact source. */
export async function packProject(
  files: Record<string, string>,
): Promise<PackProject> {
  const fixture = await goFixture({ "go.mod": GO_MOD, ...files });
  open.push(fixture);
  bindGoProject(fixture.db, {
    files: fixture.read.files,
    facts: fixture.facts,
  });
  const source = factSourceOf(fixture.db);
  const parsed = (relative: string) => {
    const found = fixture.read.files.find(
      (file) => file.path === fixture.path(relative),
    );
    if (found === undefined) {
      throw new Error(`${relative} was not read`);
    }
    return found;
  };
  const call = (relative: string, text: string, nth?: number): CallOps => {
    const node = fixture.node(relative, text, "call_expression", nth);
    const ops = factCallOps(nodeKey(fixture.path(relative), node), source);
    if (ops === null) {
      throw new Error(`no call facts at ${text} in ${relative}`);
    }
    return ops;
  };
  return {
    ...fixture,
    source,
    files: () =>
      fixture.read.files.map((file) => ({
        parsed: file,
        displayPath: file.path.slice(fixture.root.length + 1),
      })),
    module: (relative) => goModuleOps(parsed(relative), fixture.db),
    call,
    calls: (relative, callee) => {
      const written = parsed(relative).root.text.split(`${callee}(`).length - 1;
      return Array.from({ length: written }, (_, nth) =>
        call(relative, `${callee}(`, nth),
      );
    },
    value: (relative, text, type, nth) =>
      factValueOps(fixture.key(relative, text, type, nth), source),
  };
}

/** Removes every project written since the last call. */
export function removePackProjects(): void {
  for (const fixture of open.splice(0)) {
    fixture.remove();
  }
}
